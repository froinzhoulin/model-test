import { classifyFailure, completedAttempts } from './failures.ts'
/**
 * 重判：用当前判定器给已有运行结果重新打分。
 *
 * 用途：改完判定器后，不必重新调用模型，直接拿历史输出重算一遍，
 * 就能看到「同一批答案在新旧判定器下的分数差异」。
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { ChatMessage, ToolCall } from './providers/types.ts'
import { GRADER_VERSION, taskInputHash } from './provenance.ts'
import { buildTasks, DEFAULT_SEED } from './tasks/index.ts'
import { selectTasksForProfile, type StoredTaskSet } from './taskSets.ts'
import type { CheckContext, Task } from './tasks/types.ts'
import type { AttemptResult, RunReport, TaskResult, TranscriptEntry } from './types.ts'

export interface RejudgeRow {
  taskId: string
  dimension: string
  title: string
  modelId: string
  oldScore: number
  oldPassed: boolean
  newScore: number
  newPassed: boolean
  /** 分数是否变化。 */
  changed: boolean
  /** 新判定器的说明。 */
  detail: string
  /** 重复采样重判后的明细，用于同步报告中的通过率与逐次结果。 */
  attempts?: AttemptResult[]
}

export interface RejudgeOutcome {
  rows: RejudgeRow[]
  /** 按模型汇总的新旧总分。 */
  summary: Array<{
    modelId: string
    oldScore: number
    newScore: number
    oldPassed: number
    newPassed: number
    total: number
  }>
  /** 有变化的题目数。 */
  changedCount: number
  /** 无法重判的条目（任务已删除、调用失败等）。 */
  skipped: Array<{ taskId: string; modelId: string; reason: string }>
}

/** 从 transcript 里还原模型输出与工具调用。 */
export function reconstructContext(task: Task, transcript: TranscriptEntry[] | undefined): CheckContext {
  const entries = transcript ?? []
  const assistants = entries.filter((e) => e.role === 'assistant')
  const output = assistants.length ? assistants[assistants.length - 1].content : ''

  const toolCalls: ToolCall[] = []
  let seq = 0
  for (const e of assistants) {
    for (const c of e.toolCalls ?? []) {
      seq += 1
      toolCalls.push({
        id: `replayed_${seq}`,
        name: c.name,
        arguments: (c.arguments ?? {}) as Record<string, unknown>,
      })
    }
  }

  const toolResults = entries
    .filter((e) => e.role === 'tool')
    .map((e) => ({ name: e.toolName ?? 'tool', content: e.content }))

  const messages: ChatMessage[] = entries.map((e) => ({
    role: e.role === 'assistant' ? 'assistant' : e.role === 'tool' ? 'tool' : 'user',
    content: e.content,
    ...(e.toolName ? { toolName: e.toolName } : {}),
  }))

  return {
    task,
    output,
    messages,
    toolCalls,
    toolResults,
    transcript: entries,
  }
}

/** 读取一次运行的原始记录（raw.jsonl）。 */
export async function readRawResults(runDir: string): Promise<TaskResult[]> {
  const file = path.join(runDir, 'raw.jsonl')
  const text = await readFile(file, 'utf8')
  const out: TaskResult[] = []
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim()
    if (!t) continue
    try {
      out.push(JSON.parse(t) as TaskResult)
    } catch {
      // 单行损坏不影响其它条目
    }
  }
  return out
}

/** 用当前判定器重判一次运行。 */
export async function rejudgeRun(runDir: string, customTaskSets: StoredTaskSet[] = []): Promise<RejudgeOutcome> {
  const raw = await readRawResults(runDir)
  let saved: RunReport | undefined
  let seed = DEFAULT_SEED
  try {
    const report = JSON.parse(await readFile(path.join(runDir, 'results.json'), 'utf8')) as RunReport
    saved = report
    seed = report.config?.seed ?? DEFAULT_SEED
  } catch (err) {
    // 旧运行可能只保留 raw.jsonl；其它读取或解析错误不能静默使用错误的题集。
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
  const taskMap = new Map((saved ? selectTasksForProfile({seed,seeds:saved.config.seeds,profile:saved.config.profile}, customTaskSets) : buildTasks(seed)).map((t) => [t.id, t]))

  const rows: RejudgeRow[] = []
  const skipped: RejudgeOutcome['skipped'] = []

  for (const r of raw) {
    const task = taskMap.get(r.taskId)
    if (!task) {
      skipped.push({ taskId: r.taskId, modelId: r.modelId, reason: '题目已不存在，跳过' })
      continue
    }
    const oldTask = saved?.tasks.find(t => t.id === r.taskId)
    if (oldTask && (oldTask.inputHash ? oldTask.inputHash !== taskInputHash(task) : oldTask.prompt !== task.prompt)) {
      skipped.push({ taskId: r.taskId, modelId: r.modelId, reason: '题面或工具条件已变化，不能用新任务标准重判旧回答；需要重新评测' })
      continue
    }
    if (r.error) {
      skipped.push({ taskId: r.taskId, modelId: r.modelId, reason: `上次调用失败：${r.error}` })
      continue
    }

    const judged: AttemptResult[] = []
    for (const attempt of r.attempts?.length ? r.attempts : [r]) {
      // 调用失败没有可重判的输出，仍作为一次失败采样参与汇总。
      if (attempt.error) {
        judged.push({ ...attempt, score: 0, passed: false })
        continue
      }
      try {
        const outcome = await task.check(reconstructContext(task, attempt.transcript))
        judged.push({ ...attempt, ...outcome, failureKind: outcome.error ? classifyFailure(new Error(outcome.error)) : outcome.passed ? undefined : 'answer_incorrect', actual: outcome.actual ?? attempt.actual })
      } catch (err) {
        judged.push({ ...attempt, score: 0, passed: false, detail: `判定器异常：${(err as Error).message}` })
      }
    }
    const savedAttempts = completedAttempts({ ...r, attempts: judged })
    if (!savedAttempts.length) {
      skipped.push({ taskId: r.taskId, modelId: r.modelId, reason: '尚无已完成样本' })
      continue
    }
    const okCount = savedAttempts.filter((a) => a.passed).length
    const newScore = savedAttempts.reduce((sum, a) => sum + a.score, 0) / savedAttempts.length
    const planned = r.plannedSamples ?? judged.length
    const newPassed = okCount === planned
    const detail = savedAttempts.length < planned
      ? `已完成 ${savedAttempts.length}/${planned} 次采样，已通过 ${okCount} 次；仍有样本待续跑`
      : r.attempts?.length
        ? (newPassed ? `${judged.length} 次采样全部通过`
          : `${judged.length} 次采样通过 ${okCount} 次；失败原因：${judged.filter((a) => !a.passed).map((a) => a.detail.slice(0, 60)).join(' | ')}`)
        : judged[0].detail

    rows.push({
      taskId: r.taskId,
      dimension: r.dimension,
      title: r.title,
      modelId: r.modelId,
      oldScore: r.score,
      oldPassed: r.passed,
      newScore,
      newPassed,
      changed: Math.abs(newScore - r.score) > 1e-9 || newPassed !== r.passed,
      detail,
      ...(r.attempts?.length ? { attempts: judged } : {}),
    })
  }

  const modelIds = [...new Set(rows.map((r) => r.modelId))]
  const summary = modelIds.map((modelId) => {
    const mine = rows.filter((r) => r.modelId === modelId)
    const n = mine.length || 1
    return {
      modelId,
      oldScore: mine.reduce((s, r) => s + r.oldScore, 0) / n,
      newScore: mine.reduce((s, r) => s + r.newScore, 0) / n,
      oldPassed: mine.filter((r) => r.oldPassed).length,
      newPassed: mine.filter((r) => r.newPassed).length,
      total: mine.length,
    }
  })

  return { rows, summary, changedCount: rows.filter((r) => r.changed).length, skipped }
}

/** 用新判定器的结果覆盖一份报告，供重新出图。 */
export function applyRejudge(report: RunReport, outcome: RejudgeOutcome): RunReport {
  const byKey = new Map(outcome.rows.map((r) => [`${r.modelId}::${r.taskId}`, r]))
  const results = report.results.map((r) => {
    const hit = byKey.get(`${r.modelId}::${r.taskId}`)
    if (!hit) return r
    const saved = completedAttempts({ ...r, attempts: hit.attempts })
    return {
      ...r, score: hit.newScore, passed: hit.newPassed, detail: hit.detail,
      ...(hit.attempts ? {
        attempts: hit.attempts,
        passRate: saved.length ? saved.filter((a) => a.passed).length / saved.length : undefined,
        passAtK: saved.some((a) => a.passed),
      } : {}),
    }
  })

  const models = report.models.map((m) => {
    const mine = results.filter((r) => r.modelId === m.modelId && completedAttempts(r).length)
    const byDimension: Record<string, { score: number; passed: number; total: number }> = {}
    for (const dim of Object.keys(m.byDimension)) {
      const subset = mine.filter((r) => r.dimension === dim)
      if (!subset.length) continue
      byDimension[dim] = {
        score: subset.reduce((s, r) => s + r.score, 0) / subset.length,
        passed: subset.filter((r) => r.passed).length,
        total: subset.length,
      }
    }
    return {
      ...m,
      score: mine.length ? mine.reduce((s, r) => s + r.score, 0) / mine.length : 0,
      passed: mine.filter((r) => r.passed).length,
      byDimension,
    }
  })

  return { ...report, config: { ...report.config, graderVersion: GRADER_VERSION }, models, results }
}
