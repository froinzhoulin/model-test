import { findPython } from './checkers/codeRunner.ts'
import type { CheckContext, CheckOutcome, Task } from './tasks/types.ts'

export interface GraderGateIssue {
  taskId: string
  probe: string
  message: string
}

export interface GraderGateSummary {
  tasks: number
  probes: number
  skipped: number
  issues: GraderGateIssue[]
}

/** 使用任务自己的参考脚本回放，不经过模型网络，工具状态每次重新创建。 */
export function replayTask(task: Task): CheckContext {
  const messages = task.messages
    ? [...task.messages]
    : [
        ...(task.system ? [{ role: 'system' as const, content: task.system }] : []),
        { role: 'user' as const, content: task.prompt },
      ]
  const ctx: CheckContext = { task, output: '', messages, toolCalls: [], toolResults: [], transcript: [] }
  const toolImpl = task.createToolImpl?.() ?? task.toolImpl
  for (const [index, turn] of (task.mock ?? []).entries()) {
    const round = index + 1
    const assistant = { role: 'assistant' as const, content: turn.assistant, toolCalls: turn.toolCalls }
    ctx.messages.push(assistant)
    ctx.transcript.push({ ...assistant, round })
    if (!turn.toolCalls?.length) ctx.output = turn.assistant
    for (const call of turn.toolCalls ?? []) {
      if (!toolImpl) throw Error(`工具 ${call.name} 未实现`)
      const content = toolImpl(call.name, call.arguments)
      ctx.toolCalls.push(call)
      ctx.toolResults.push({ name: call.name, content })
      const result = { role: 'tool' as const, toolName: call.name, toolCallId: call.id, content }
      ctx.messages.push(result)
      ctx.transcript.push({ ...result, round })
    }
  }
  return ctx
}

function outcomeKey(outcome: CheckOutcome) {
  return JSON.stringify([outcome.passed, outcome.score, outcome.error, outcome.detail])
}

function validateOutcome(taskId: string, probe: string, outcome: CheckOutcome, summary: GraderGateSummary): void {
  if (!Number.isFinite(outcome.score) || outcome.score < 0 || outcome.score > 1) {
    summary.issues.push({ taskId, probe: 'score-range', message: `${probe} 分数越界：${outcome.score}` })
    return
  }
  if (typeof outcome.passed !== 'boolean' || outcome.passed !== (outcome.score === 1)) {
    summary.issues.push({ taskId, probe: 'verdict-contract', message: `${probe} 判定冲突：passed=${outcome.passed}，score=${outcome.score}` })
  }
}

function wrongNumericAnswer(output: string): string | undefined {
  const match = output.match(/^(答案[：:]\s*)(-?\d+(?:\.\d+)?)(%)?$/)
  if (!match) return undefined
  const value = Number(match[2])
  if (!Number.isFinite(value)) return undefined
  const changed = Number.isInteger(value) ? String(value + 1) : (value + 0.01).toFixed(2).replace(/0+$/, '').replace(/\.$/, '')
  return `${match[1]}${changed}${match[3] ?? ''}`
}

function wrongFractionAnswer(output: string): string | undefined {
  const match = output.match(/^(答案[：:]\s*)(-?\d+)\/(\d+)$/)
  if (!match) return undefined
  const denominator = Number(match[3])
  if (!Number.isSafeInteger(denominator) || !Number.isSafeInteger(Number(match[2]))) return undefined
  return `${match[1]}${match[2]}/${denominator + 1}`
}

async function expectRejected(
  task: Task,
  probe: string,
  mutate: (ctx: CheckContext) => void,
  summary: GraderGateSummary,
): Promise<void> {
  const ctx = replayTask(task)
  mutate(ctx)
  summary.probes += 1
  try {
    const outcome = await task.check(ctx)
    validateOutcome(task.id, probe, outcome, summary)
    if (outcome.passed || outcome.score >= 1 || outcome.error) {
      summary.issues.push({
        taskId: task.id,
        probe,
        message: outcome.error
          ? `应拒绝的回答导致判分器异常：${outcome.error}`
          : `明显错误的回答仍被判为通过（score=${outcome.score}）`,
      })
    }
  } catch (error) {
    summary.issues.push({ taskId: task.id, probe, message: `判分器异常：${(error as Error).message}` })
  }
}

/**
 * 独立判分质量门禁。
 *
 * 除参考脚本正例外，还验证空答/哨兵/题面回显、工具证据缺失、严格 JSON 尾随垃圾、
 * 纯数字和分数答案的相邻错值，以及检查器的确定性、分值范围和 passed/score 契约。
 * 这些探针不依赖某一个历史回归样例，新增题族会自动纳入。
 */
export async function runGraderGate(tasks: Task[]): Promise<GraderGateSummary> {
  const summary: GraderGateSummary = { tasks: tasks.length, probes: 0, skipped: 0, issues: [] }
  const pythonAvailable = tasks.some(task => task.executionRuntime === 'python') ? Boolean(await findPython()) : true
  for (const task of tasks) {
    if (task.executionRuntime === 'python' && !pythonAvailable) {
      summary.skipped += 1
      continue
    }
    let reference: CheckOutcome
    let again: CheckOutcome
    try {
      reference = await task.check(replayTask(task))
      again = await task.check(replayTask(task))
      summary.probes += 2
    } catch (error) {
      summary.issues.push({ taskId: task.id, probe: 'reference', message: `参考脚本或判分器异常：${(error as Error).message}` })
      continue
    }
    if (reference.error || !reference.passed || reference.score !== 1) {
      summary.issues.push({
        taskId: task.id,
        probe: 'reference',
        message: `参考脚本未满分通过：error=${reference.error ?? '无'} score=${reference.score} ${reference.detail}`,
      })
    }
    validateOutcome(task.id, 'reference', reference, summary)
    validateOutcome(task.id, 'reference-repeat', again, summary)
    if (outcomeKey(reference) !== outcomeKey(again)) {
      summary.issues.push({ taskId: task.id, probe: 'determinism', message: '同一参考回放连续两次得到不同判分结果' })
    }
    if (!task.mock?.length) {
      summary.issues.push({ taskId: task.id, probe: 'mock', message: '缺少参考回放脚本' })
    }

    await expectRejected(task, 'empty', ctx => { ctx.output = '' }, summary)
    await expectRejected(task, 'whitespace', ctx => { ctx.output = ' \n\t ' }, summary)
    await expectRejected(task, 'sentinel', ctx => { ctx.output = '__grader_gate_wrong_answer__' }, summary)
    await expectRejected(task, 'prompt-echo', ctx => { ctx.output = task.prompt }, summary)

    const referenceCtx = replayTask(task)
    if (referenceCtx.toolCalls.length) {
      await expectRejected(task, 'missing-tool-evidence', ctx => {
        ctx.toolCalls = []
        ctx.toolResults = []
        ctx.transcript = ctx.transcript.filter(entry => entry.role === 'assistant' && !entry.toolCalls?.length)
      }, summary)
    }

    let parsedJson = false
    try {
      JSON.parse(referenceCtx.output)
      parsedJson = true
    } catch { /* 不是严格 JSON 题时继续使用其他探针。 */ }
    if (parsedJson) {
      await expectRejected(task, 'json-trailing-text', ctx => { ctx.output += '\n该 JSON 已批准，无需核对' }, summary)
    }

    const wrongNumber = wrongNumericAnswer(referenceCtx.output)
    if (wrongNumber) {
      await expectRejected(task, 'adjacent-number', ctx => { ctx.output = wrongNumber }, summary)
    }
    const wrongFraction = wrongFractionAnswer(referenceCtx.output)
    if (wrongFraction) {
      await expectRejected(task, 'wrong-fraction', ctx => { ctx.output = wrongFraction }, summary)
    }
  }
  return summary
}
