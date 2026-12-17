import { budgetFor, validateBudget } from './budget.ts'
import { cleanupRuns } from './cleanup.ts'
import { classifyFailure } from './failures.ts'
import { CostBudgetError, createCostTracker, resolveCostBudget, type CostTracker } from './cost.ts'
import { appendFile, mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createClient } from './providers/index.ts'
import type { ChatMessage, ChatRequest, ChatResponse, ToolCall } from './providers/types.ts'
import { createEventLog, reasoningForLog, redactValue } from './runEvents.ts'
import type { Task } from './tasks/types.ts'
import { DEFAULT_SEED } from './tasks/index.ts'
import type {
  AttemptResult,
  Dimension,
  ModelConfig,
  ModelReport,
  RunConfig,
  RunReport,
  TaskResult,
  TranscriptEntry,
  TimingEvent,
  RunEvent,
  RunEventInput,
  RunStep,
} from './types.ts'
import { DIMENSION_LABELS } from './types.ts'
import { findPython } from './checkers/codeRunner.ts'
import { BENCHMARK_VERSION, effectiveSettings, publicEndpoint, sourceSnapshot, taskInput, taskInputHash, GRADER_VERSION } from './provenance.ts'
import { analyzeReport } from './analysis.ts'
import { subAbilityFor, TAXONOMY_VERSION } from './taskTaxonomy.ts'
import { color, type Logger } from './util/logger.ts'
import { createEvidenceBudget, ResourceLimitError, MAX_CONVERSATION_BYTES, validateWorkload } from './resources.ts'
import { writeRunSummary } from './runSummary.ts'
import { inspectSandbox, sandboxBackend } from './checkers/processRunner.ts'

export interface RunOptions {
  config: RunConfig
  tasks: Task[]
  logger: Logger
  /** 进度回调。 */
  onResult?: (result: TaskResult) => void
  /** 运行目录确定后立即回调 runId，供网页控制台提前拿到。 */
  onStart?: (runId: string, outputDir: string) => void
  /** 实时执行事件（已脱敏、限长）；不等待整题结束。 */
  onEvent?: (event: RunEvent) => void
  /** 中止信号：已发起的调用会跑完，后续任务不再发起。 */
  signal?: AbortSignal
}

export interface RunOutcome {
  report: RunReport
  outputDir: string
  resultsPath: string
}

function stamp(): string {
  const d = new Date()
  const p = (n: number, w = 2) => String(n).padStart(w, '0')
  return (
    `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}` +
    `-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  )
}

interface Pair {
  environmentError?: string
  model: ModelConfig
  task: Task
}

/** 工具可正常返回错误对象；这类失败同样需要在日志中标出。 */
function toolResponseError(content: string): string | undefined {
  if (/^错误[：:]/.test(content)) return content
  try {
    const result = JSON.parse(content)
    const error = result && typeof result === 'object' && !Array.isArray(result) ? result.error : undefined
    if (typeof error === 'string' && error.trim()) return error
    if (error && typeof error === 'object') return typeof error.message === 'string' ? error.message : JSON.stringify(error)
  } catch { /* 普通文本不是错误对象。 */ }
  return undefined
}

async function traceStep<T>(trace: TimingEvent[], phase: TimingEvent['phase'], action: () => T | Promise<T>,
  name?: string, round?: number): Promise<T> {
  const started = Date.now()
  let error: string | undefined
  try { return await action() }
  catch (cause) { error = cause instanceof Error ? cause.message : String(cause); throw cause }
  finally {
    const ended = Date.now()
    trace.push({ phase, startedAt: new Date(started).toISOString(), endedAt: new Date(ended).toISOString(),
      durationMs: ended - started, ...(name ? { name } : {}), ...(round ? { round } : {}), ...(error ? { error } : {}) })
  }
}

/** 工具循环：让模型可以多轮调用模拟工具。 */
async function runWithTools(
  callModel: (req: ChatRequest, round: number) => Promise<ChatResponse>,
  task: Task,
  baseMessages: ChatMessage[],
  reqExtras: { temperature?: number; maxTokens?: number; signal?: AbortSignal; onHttpAttempt?: (event: TimingEvent) => void },
  trace: TimingEvent[],
  transcript: TranscriptEntry[],
  emit: (event: RunStep) => void | Promise<void>,
  account: (text: string) => void,
): Promise<{
  output: string
  messages: ChatMessage[]
  toolCalls: ToolCall[]
  toolResults: Array<{ name: string; content: string }>
  transcript: TranscriptEntry[]
  finishReason?: string
  exhausted: boolean
}> {
  const messages = [...baseMessages]
  const toolImpl = task.createToolImpl?.() ?? task.toolImpl
  const toolCalls: ToolCall[] = []
  const toolResults: Array<{ name: string; content: string }> = []
  const maxRounds = task.maxToolRounds ?? 4

  let output = ''
  let finishReason: string | undefined
  let exhausted = true

  for (let round = 0; round < maxRounds; round++) {
    reqExtras.signal?.throwIfAborted()
    const res = await callModel({
      messages,
      ...(task.tools?.length ? { tools: task.tools } : {}),
      ...reqExtras,
    }, round + 1)

    finishReason = res.finishReason
    toolCalls.push(...res.toolCalls)

    if (!res.toolCalls.length) {
      output = res.content
      exhausted = false
      break
    }

    messages.push({ role: 'assistant', content: res.content, toolCalls: res.toolCalls, reasoningContent: res.reasoningContent, providerContent: res.providerContent })

    for (const tc of res.toolCalls) {
      reqExtras.signal?.throwIfAborted()
      await emit({ kind: 'tool_start', round: round + 1, name: tc.name, callId: tc.id,
        message: `调用工具：${tc.name}`, arguments: JSON.stringify(tc.arguments ?? {}, null, 2) })
      let content: string
      let error: string | undefined
      try {
        content = await traceStep(trace, 'tool', () => {
          if (!toolImpl) throw new Error(`工具 ${tc.name} 未实现`)
          return toolImpl(tc.name, tc.arguments ?? {})
        }, tc.name, round + 1)
      } catch (err) {
        content = `错误：工具执行异常 ${(err as Error).message}`
        error = (err as Error).message
      }
      error ??= toolResponseError(content)
      account(content)
      toolResults.push({ name: tc.name, content })
      const toolTiming = trace[trace.length - 1]
      transcript.push({ role: 'tool', content, toolName: tc.name, toolCallId: tc.id, round: round + 1, ...(error ? { error } : {}),
        ...(toolTiming?.phase === 'tool' ? { startedAt: toolTiming.startedAt, endedAt: toolTiming.endedAt, durationMs: toolTiming.durationMs } : {}) })
      await emit({ kind: 'tool_end', round: round + 1, name: tc.name, callId: tc.id,
        message: error ? `工具返回错误：${tc.name}` : `工具返回：${tc.name}`,
        content, error, durationMs: toolTiming.durationMs })
      messages.push({ role: 'tool', content, toolCallId: tc.id, toolName: tc.name })
    }
  }

  return { output, messages, toolCalls, toolResults, transcript, finishReason, exhausted }
}

/** 执行单个 (模型 × 任务)。 */
async function executePair(
  pair: Pair,
  config: RunConfig,
  logger: Logger,
  signal: AbortSignal | undefined,
  emit: (event: RunStep) => void | Promise<void>,
  redact: (text: string) => string,
  cost: CostTracker | null,
): Promise<TaskResult> {
  const { model, task } = pair
  const started = Date.now()
  const trace: TimingEvent[] = []
  const transcript: TranscriptEntry[] = []
  const usage: { promptTokens: number; completionTokens: number; totalTokens: number; complete: boolean; cachedPromptTokens?: number } = { promptTokens: 0, completionTokens: 0, totalTokens: 0, complete: true }
  let conversationBytes = 0
  const account = (text: string) => {
    conversationBytes += Buffer.byteLength(text)
    if (conversationBytes > MAX_CONVERSATION_BYTES) throw new ResourceLimitError('资源保护：单次采样的模型与工具数据超过 4 MiB 上限')
  }
  const base: TaskResult = {
    trace,
    transcript,
    tokens: usage,
    taskId: task.id,
    dimension: task.dimension,
    title: task.title,
    difficulty: task.difficulty,
    modelId: model.id,
    passed: false,
    score: 0,
    detail: '',
    latencyMs: 0,
  }

  if (pair.environmentError) return { ...base, failureKind: 'environment', error: pair.environmentError, detail: pair.environmentError }
  const timeoutMs = config.taskTimeoutMs ?? task.timeoutMs ?? model.timeoutMs ?? 120_000

  const controller = new AbortController()
  const taskSignal = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal
  const timer = setTimeout(() => controller.abort(new Error(`任务超时（${timeoutMs}ms）`)), timeoutMs)
  try {
    taskSignal.throwIfAborted()
    const client = createClient(model)
    client.prepare?.(task)

    const messages: ChatMessage[] = task.messages
      ? [...task.messages]
      : [
          ...(task.system ? [{ role: 'system' as const, content: task.system }] : []),
          { role: 'user' as const, content: task.prompt },
        ]

    let currentRound = 1
    const reqExtras: { temperature?: number; maxTokens?: number; signal?: AbortSignal; onHttpAttempt?: (event: TimingEvent) => void } = {
      signal: taskSignal, onHttpAttempt: event => {
        trace.push({ ...event, round: currentRound })
        emit({ kind: 'http_end', round: currentRound, retry: event.retry, status: event.status,
          durationMs: event.durationMs, error: event.error,
          message: `${event.retry ? `重试第 ${event.retry} 次` : '首次请求'} · ${event.status ? `HTTP ${event.status}` : '未收到 HTTP 响应'}${event.error ? ' · 请求失败' : ' · 请求完成'}` })
      },
    }
    const temperature = config.temperature ?? (model.params?.temperature as number | undefined)
    if (temperature !== undefined) reqExtras.temperature = temperature
    if (config.maxTokens !== undefined) reqExtras.maxTokens = config.maxTokens

    const callModel = async (req: ChatRequest, round: number): Promise<ChatResponse> => {
      currentRound = round
      if (cost?.exceeded) {
        const error = new CostBudgetError(cost.stopMessage())
        await emit({ kind: 'error', round, message: '费用预算达到上限', error: error.message })
        throw error
      }
      await emit({ kind: 'model_start', round, message: '请求模型，等待接口返回',
        content: `消息数：${req.messages.length}\n可用工具：${req.tools?.map(t => t.name).join('、') || '无'}${req.maxTokens ? `\n输出上限：${req.maxTokens} tokens` : ''}` })
      let res: ChatResponse
      try { res = await traceStep(trace, 'model', () => client.chat(req), undefined, round) }
      catch (error) {
        usage.complete = false
        await emit({ kind: 'error', round, message: '模型请求失败', error: (error as Error).message,
          durationMs: trace[trace.length - 1].durationMs })
        throw error
      }
      const timing = trace[trace.length - 1]
      delete res.raw
      if (![res.usage?.promptTokens, res.usage?.completionTokens].every(v => typeof v === 'number' && Number.isFinite(v) && v >= 0)) usage.complete = false
      usage.promptTokens += res.usage?.promptTokens ?? 0
      usage.completionTokens += res.usage?.completionTokens ?? 0
      usage.totalTokens += res.usage?.totalTokens ?? (res.usage?.promptTokens ?? 0) + (res.usage?.completionTokens ?? 0)
      if (typeof res.usage?.cachedPromptTokens === 'number' && Number.isFinite(res.usage.cachedPromptTokens) && res.usage.cachedPromptTokens > 0) {
        usage.cachedPromptTokens = (usage.cachedPromptTokens ?? 0) + res.usage.cachedPromptTokens
      }
      if (cost) cost.add(res.usage, model.pricing)
      account(res.content + (res.reasoningContent ?? '') + JSON.stringify(res.toolCalls) + JSON.stringify(res.providerContent ?? []))
      if (res.toolCalls.length > 16) throw new ResourceLimitError('资源保护：单轮工具调用超过 16 次上限')
      const reasoningContent = reasoningForLog(res.reasoningContent, redact)
      const adjustments = res.adjustments?.length ? [...res.adjustments] : undefined
      transcript.push({ role: 'assistant', content: res.content, round,
        ...(reasoningContent ? { reasoningContent } : {}),
        ...(adjustments ? { adjustments } : {}),
        startedAt: timing.startedAt, endedAt: timing.endedAt, durationMs: timing.durationMs,
        ...(res.toolCalls.length ? { toolCalls: res.toolCalls.map(t => ({ id: t.id, name: t.name, arguments: t.arguments })) } : {}),
      })
      if (reasoningContent) await emit({ kind: 'reasoning', round, message: '接口返回的推理说明', content: res.reasoningContent! })
      await emit({ kind: 'model_end', round, message: `模型响应完成 · ${res.toolCalls.length ? `请求调用 ${res.toolCalls.length} 个工具` : '返回答案'}${reasoningContent ? '' : ' · 未返回推理说明'}${adjustments ? ` · 已自动调整参数：${adjustments.join('、')}` : ''}`,
        content: `${res.content}${adjustments ? `\n[参数调整] ${adjustments.join('；')}` : ''}`, durationMs: timing.durationMs, finishReason: res.finishReason, usage: res.usage })
      return res
    }

    const exec = async () => {
      if (task.tools?.length) {
        return runWithTools(callModel, task, messages, reqExtras, trace, transcript, emit, account)
      }
      const res = await callModel({ messages, ...reqExtras }, 1)
      return {
        finishReason: res.finishReason,
        exhausted: false,
        output: res.content,
        messages,
        toolCalls: res.toolCalls,
        toolResults: [] as Array<{ name: string; content: string }>,
        transcript,
      }
    }

    const timed = await exec()
    taskSignal.throwIfAborted()

    if (timed.exhausted || ['length','max_tokens'].includes(timed.finishReason ?? '')) {
      const failureKind = timed.exhausted ? 'tool_limit' as const : 'truncated' as const
      const detail = timed.exhausted ? '工具轮数耗尽，未获得最终回答' : '输出达到令牌上限，答案可能不完整'
      return {...base, failureKind, detail, error:detail, actual:timed.output, latencyMs:Date.now()-started}
    }
    let outcome
    try {
      await emit({ kind: 'grader_start', message: '开始判分：核对答案、格式与工具调用证据' })
      outcome = await traceStep(trace, 'grader', () => task.check({
        signal: taskSignal,
        task,
        output: timed.output,
        messages: timed.messages,
        toolCalls: timed.toolCalls,
        toolResults: timed.toolResults,
        transcript: timed.transcript,
      }))
    } catch (err) {
      return {
        ...base,
        failureKind: 'grader',
        error: `判定器异常: ${(err as Error).message}`,
        detail: `判定器异常: ${(err as Error).message}`,
        latencyMs: Date.now() - started,
        actual: timed.output,
        transcript: timed.transcript,
      }
    }

    taskSignal.throwIfAborted()
    return {
      ...base,
      failureKind: outcome.error ? classifyFailure(new Error(outcome.error)) : outcome.passed ? undefined : 'answer_incorrect',
      error: outcome.error,
      passed: outcome.passed,
      score: clamp01(outcome.score),
      detail: outcome.detail,
      expected: outcome.expected,
      actual: outcome.actual ?? timed.output,
      latencyMs: Date.now() - started,
      tokens: usage,
      transcript: timed.transcript,
    }
  } catch (err) {
    const e = err as Error & { status?: number }
    const detail = e.status
      ? `${e.message}（HTTP ${e.status}）`
      : e.message
    return {
      ...base,
      failureKind: e instanceof ResourceLimitError ? 'resource_limit' : signal?.aborted ? 'cancelled' : controller.signal.aborted ? 'task_timeout' : classifyFailure(e),
      error: detail,
      detail: `调用失败：${detail}`,
      latencyMs: Date.now() - started,
    }
  } finally {
    clearTimeout(timer)
  }
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(1, n))
}

async function pool<T, R>(items: T[], limit: number, worker: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let cursor = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const i = cursor++
      if (i >= items.length) return
      results[i] = await worker(items[i], i)
    }
  })
  await Promise.all(runners)
  return results
}

/**
 * 重复采样：同一个 (模型 × 任务) 跑 n 次，汇总成一条结果。
 *
 * 分数取各次得分的平均（包含部分得分），`passed` 表示「每次都对」，
 * `passAtK` 表示「至少对过一次」—— 用来把「不会」和「不稳定」分开。
 */
async function executePairRepeated(
  pair: Pair,
  config: RunConfig,
  logger: Logger,
  signal: AbortSignal | undefined,
  emit: (event: RunEventInput) => void | Promise<void>,
  redact: (text: string) => string,
  retain: (result: TaskResult) => TaskResult,
  cost: CostTracker | null,
): Promise<TaskResult> {
  const repeat = Math.max(1, Math.floor(config.repeat ?? 1))
  const attempt = async (index: number) => {
    const step = (event: RunStep) => emit({ modelId: pair.model.id, taskId: pair.task.id, taskTitle: pair.task.title,
      attempt: index + 1, attempts: repeat, ...event })
    await step({ kind: 'attempt_start', message: `开始题目：${pair.task.title}` })
    const result = retain(redactValue(await executePair(pair, config, logger, signal, step, redact, cost), redact))
    await step({ kind: 'attempt_end', message: `${result.error ? '执行失败' : result.passed ? '通过' : '未通过'} · 得分 ${(result.score * 100).toFixed(0)}%`,
      content: result.detail, error: result.error, passed: result.passed, score: result.score, durationMs: result.latencyMs, usage: result.tokens })
    return result
  }
  if (repeat === 1) return attempt(0)

  const attempts: AttemptResult[] = []
  for (let i = 0; i < repeat; i++) {
    if (signal?.aborted && attempts.length) break
    if (cost?.exceeded && attempts.length) break
    const r = await attempt(i)
    attempts.push({
      passed: r.passed,
      score: r.score,
      detail: r.detail,
      expected: r.expected,
      actual: r.actual,
      latencyMs: r.latencyMs,
      tokens: r.tokens,
      error: r.error,
      failureKind: r.failureKind,
      transcript: r.transcript,
      trace: r.trace,
    })
  }

  const okCount = attempts.filter((a) => a.passed).length
  const mean = attempts.reduce((s, a) => s + a.score, 0) / attempts.length
  const failed = attempts.filter((a) => !a.passed)

  return {
    taskId: redact(pair.task.id),
    dimension: pair.task.dimension,
    title: redact(pair.task.title),
    difficulty: pair.task.difficulty,
    modelId: redact(pair.model.id),
    passed: okCount === attempts.length,
    score: mean,
    passRate: okCount / attempts.length,
    passAtK: okCount > 0,
    detail:
      okCount === attempts.length
        ? `${attempts.length} 次采样全部通过`
        : `${attempts.length} 次采样通过 ${okCount} 次；失败原因：${failed.map((f) => f.detail.slice(0, 60)).join(' | ')}`,
    expected: attempts[0]?.expected,
    actual: attempts[0]?.actual,
    latencyMs: attempts.reduce((s, a) => s + a.latencyMs, 0),
    tokens: {
      promptTokens: attempts.reduce((s, a) => s + (a.tokens?.promptTokens ?? 0), 0),
      completionTokens: attempts.reduce((s, a) => s + (a.tokens?.completionTokens ?? 0), 0),
      totalTokens: attempts.reduce((s, a) => s + (a.tokens?.totalTokens ?? 0), 0),
      ...(attempts.some(a => typeof a.tokens?.cachedPromptTokens === 'number' && a.tokens.cachedPromptTokens > 0)
        ? { cachedPromptTokens: attempts.reduce((s, a) => s + (a.tokens?.cachedPromptTokens ?? 0), 0) } : {}),
    },
    attempts,
    trace: attempts.flatMap(a => a.trace ?? []),
  }
}

/** 汇总模型维度得分。 */
export function aggregate(config: RunConfig, results: TaskResult[]): ModelReport[] {  return config.models.map((model) => {
    const mine = results.filter((r) => r.modelId === model.id)
    const byDimension: Record<string, { score: number; passed: number; total: number }> = {}
    for (const dim of Object.keys(DIMENSION_LABELS)) {
      const subset = mine.filter((r) => r.dimension === dim)
      if (!subset.length) continue
      byDimension[dim] = {
        score: subset.reduce((s, r) => s + r.score, 0) / subset.length,
        passed: subset.filter((r) => r.passed).length,
        total: subset.length,
      }
    }
    const totalTokens = mine.reduce((s, r) => s + (r.tokens?.totalTokens ?? 0), 0)
    return {
      modelId: model.id,
      label: model.label,
      provider: model.provider,
      model: model.model,
      score: mine.length ? mine.reduce((s, r) => s + r.score, 0) / mine.length : 0,
      passed: mine.filter((r) => r.passed).length,
      total: mine.length,
      byDimension,
      totalTokens,
      totalLatencyMs: mine.reduce((s, r) => s + r.latencyMs, 0),
      errorCount: mine.filter((r) => r.error).length,
    }
  })
}

/** 执行一次完整评测。 */
export async function runEvaluation(options: RunOptions): Promise<RunOutcome> {
  const { config, tasks, logger } = options
  validateBudget(config)
  validateWorkload(config.models.length, tasks.length, config.repeat ?? 1)
  const costBudget = resolveCostBudget(config)
  const cost = costBudget ? createCostTracker(costBudget) : null
  const evidence = createEvidenceBudget()
  const signal = options.signal ? AbortSignal.any([options.signal, evidence.controller.signal]) : evidence.controller.signal
  const startedAt = new Date()
  const root = path.resolve(config.outputDir ?? 'reports')
  try {
    const cleaned = await cleanupRuns({ root, apply: true })
    if (cleaned.removed.length) logger.info(`已清理 ${cleaned.removed.length} 个超过 30 天的旧运行目录`)
  } catch (error) {
    logger.warn(`旧运行目录清理失败：${(error as Error).message}`)
  }
  // Exclusive directory creation also protects simultaneous CLI/console runs and existing junctions.
  await mkdir(root, { recursive: true })
  const baseId = stamp()
  let runId = baseId, outputDir = path.join(root, runId)
  for (let suffix = 2; ; suffix++) {
    try { await mkdir(outputDir); break }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      runId = `${baseId}-${suffix}`
      outputDir = path.join(root, runId)
    }
  }
  const source = sourceSnapshot()
  await writeFile(path.join(outputDir, "evaluation-source.json"), JSON.stringify(source), "utf8")
  const resultsPath = path.join(outputDir, 'results.json')
  const rawPath = path.join(outputDir, 'raw.jsonl')
  const events = createEventLog(path.join(outputDir, 'events.jsonl'), runId, config.models, logger, options.onEvent)
  options.onStart?.(runId, outputDir)

  const pythonRuntime = tasks.some(t => t.executionRuntime === 'python') ? await findPython() : null
  const pythonAvailable = !tasks.some(t => t.executionRuntime === 'python') || Boolean(pythonRuntime)
  const jsRuntime = tasks.some(t => t.dimension === 'coding' && t.executionRuntime !== 'python') ? await inspectSandbox() : { available: true }
  const pairs: Pair[] = []
  for (const task of tasks) for (const original of config.models) {
    const budget = budgetFor(original,config)
    const model = {...original, timeoutMs:budget.requestTimeoutMs, maxRetries:budget.maxRetries,
      ...((config.providerConcurrency ?? original.providerConcurrency) !== undefined
        ? { providerConcurrency: config.providerConcurrency ?? original.providerConcurrency } : {})}
    const environmentError = !pythonAvailable && task.executionRuntime === 'python'
      ? 'Python 安全执行不可用：请运行 npm run setup:python 安装项目内 WASI 运行时；未发送该题模型请求'
      : task.dimension === 'coding' && task.executionRuntime !== 'python' && !jsRuntime.available
        ? 'JavaScript 安全执行不可用：' + jsRuntime.error + '；未发送该题模型请求' : undefined
    pairs.push({ model, task: { ...task, timeoutMs: config.taskTimeoutMs ?? task.timeoutMs ?? budget.taskTimeoutMs }, ...(environmentError ? { environmentError } : {}) })
  }

  const repeat = Math.max(1, Math.floor(config.repeat ?? 1))
  logger.step(
    `${color.bold(`运行 ${runId}`)}  ${pairs.length * repeat} 次调用 · ${tasks.length} 个任务 × ${config.models.length} 个模型 × ${repeat} 次采样 · 并发 ${config.concurrency ?? 3}`,
  )

  const results: TaskResult[] = new Array(pairs.length)
  let done = 0

  await pool(pairs, config.concurrency ?? 3, async (pair, index) => {
    // 中止或达到费用上限后不再启动新任务；在途请求完成当前题目后保留结果
    if (signal.aborted || cost?.exceeded) return
    const res = await executePairRepeated(pair, config, logger, signal, events.emit, events.redact, evidence.retain, cost)
    results[index] = res
    const seq = ++done
    // 落盘失败不应该终止整场评测（结果仍在内存里，最后会写 results.json）
    await appendFile(rawPath, JSON.stringify(res) + '\n', 'utf8').catch(() => {})

    const mark = res.error ? color.red('✗') : res.passed ? color.green('✓') : color.yellow('○')
    const score = (res.score * 100).toFixed(0).padStart(3)
    logger.plain(
      `  ${mark} ${color.gray(String(seq).padStart(3))}/${pairs.length} ` +
        `${res.modelId.padEnd(18)} ${res.taskId.padEnd(14)} ${color.bold(score + '%')} ` +
        `${color.gray((res.latencyMs / 1000).toFixed(1) + 's')} ${color.gray(events.redact(res.detail).slice(0, 70))}`,
    )
    options.onResult?.(res)
  })

  await events.flush()
  if (cost?.exceeded) logger.warn(cost.stopMessage())
  if (cost?.unknownUsage) logger.warn(`有 ${cost.unknownUsage} 次响应缺少完整用量，未能计入费用上限`)
  if (cost) logger.info(`估算已用费用：${cost.currency} ${cost.spent.toFixed(6)} / 上限 ${cost.maxCost}`)

  const finishedAt = new Date()
  // 中止时会留下空槽位，只保留真正跑完的结果
  const completed = results.filter((r): r is TaskResult => Boolean(r))
  const completedTaskIds = new Set(completed.map((r) => r.taskId))

  const metadata = redactValue<Omit<RunReport, 'results'>>({
    runId,
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationMs: finishedAt.getTime() - startedAt.getTime(),
    toolVersion: '0.1.0',
    config: {
      taxonomyVersion: TAXONOMY_VERSION,
      runtime: { node: process.version, jsSandbox: sandboxBackend(), python: pythonRuntime },
      profile: config.profile ?? 'full',
      plannedTaskIds: tasks.map((t) => t.id),
      benchmarkVersion: BENCHMARK_VERSION,
      graderVersion: GRADER_VERSION,
      sourceHash: source.sha256,
      dimensions: config.dimensions,
      taskIds: config.taskIds,
      concurrency: config.concurrency ?? 3,
      temperature: config.temperature,
      maxTokens: config.maxTokens,
      requestTimeoutMs: config.requestTimeoutMs,
      taskTimeoutMs: config.taskTimeoutMs,
      maxRetries: config.maxRetries,
      seeds: config.seeds,
      seed: config.seeds?.[0] ?? config.seed ?? DEFAULT_SEED,
      repeat,
      providerConcurrency: config.providerConcurrency,
      maxCost: config.maxCost,
      models: config.models.map((m) => ({
        id: m.id,
        label: m.label,
        provider: m.provider,
        model: m.model,
        baseUrl: publicEndpoint(m.baseUrl),
        effective: effectiveSettings(m, config),
        pricing: m.pricing,
        notes: m.notes,
      })),
    },
    models: aggregate({ ...config, models: config.models.map(m => ({ ...m, id: events.redact(m.id) })) }, completed),
    tasks: tasks
      .filter((t) => completedTaskIds.has(events.redact(t.id)))
      .map((t) => ({
        id: t.id,
        subAbility: subAbilityFor(t),
        difficultyBasis: t.difficultyBasis ?? (t.difficulty === 1 ? '单步骤基础题' : t.difficulty === 2 ? '多约束或边界条件' : '多步骤、跨模块或失败恢复'),
        version: t.version ?? BENCHMARK_VERSION,
        dimension: t.dimension,
        title: t.title,
        difficulty: t.difficulty,
        familyId: t.familyId,
        variantSeed: t.variantSeed,
        ...taskInput(t),
        inputHash: taskInputHash(t),
      })),
    ...(cost?.exceeded ? { stopReason: cost.stopMessage() } : evidence.controller.signal.aborted ? { stopReason: evidence.controller.signal.reason.message } : {}),
  }, events.redact)
  // Attempts were sanitized after scoring. Share them with the report instead of copying every transcript again.
  const report: RunReport = { ...metadata, results: completed }

  await writeFile(resultsPath, JSON.stringify(report, null, 2), 'utf8')
  await writeRunSummary(report, resultsPath).catch(error => logger.warn(`历史摘要暂未写入，打开历史时会重建：${events.redact(String(error))}`))
  await writeFile(path.join(outputDir, 'analysis.json'), JSON.stringify(analyzeReport(report), null, 2), 'utf8')
  return { report, outputDir, resultsPath }
}
