import type { AttemptResult, CostControlSnapshot, ModelConfig, Pricing, RunConfig, RunReport, TokenUsage } from './types.ts'
import type { Task as EvalTask } from './tasks/types.ts'
import type { ChatRequest } from './providers/types.ts'
import { completedAttempts } from './failures.ts'
import { ResourceLimitError } from './resources.ts'

export function validatePricing(p: unknown): Pricing | undefined {
  if (p === undefined || p === null) return undefined
  const x = p as Pricing
  const cached = x.cachedInputPerMillion
  if (!/^[A-Z]{3}$/.test(x.currency) ||
      ![x.inputPerMillion, x.outputPerMillion].every(v => typeof v === 'number' && Number.isFinite(v) && v >= 0) ||
      (cached !== undefined && (typeof cached !== 'number' || !Number.isFinite(cached) || cached < 0))) {
    throw Error('价格需包含三位大写币种及非负的每百万输入/输出/缓存输入 token 单价')
  }
  return {
    currency: x.currency,
    inputPerMillion: x.inputPerMillion,
    outputPerMillion: x.outputPerMillion,
    ...(cached !== undefined ? { cachedInputPerMillion: cached } : {}),
  }
}

/** 按给定单价估算一次用量费用；缺少单价或用量字段时返回 null，不补零。 */
export function costOfUsage(usage: TokenUsage | undefined, pricing: Pricing | undefined): number | null {
  if (!pricing || !usage) return null
  const { promptTokens, completionTokens } = usage
  if (![promptTokens, completionTokens].every(v => typeof v === 'number' && Number.isFinite(v) && v >= 0)) return null
  const prompt = promptTokens as number
  const completion = completionTokens as number
  const cachedRaw = usage.cachedPromptTokens
  const cached = typeof cachedRaw === 'number' && Number.isFinite(cachedRaw) && cachedRaw > 0
    ? Math.min(cachedRaw, prompt)
    : 0
  const cachedPrice = pricing.cachedInputPerMillion ?? pricing.inputPerMillion
  return ((prompt - cached) * pricing.inputPerMillion + cached * cachedPrice + completion * pricing.outputPerMillion) / 1e6
}

export function costSummary(report: RunReport, modelId: string) {
  const rows = report.results.filter(r => r.modelId === modelId)
  const attempts = rows.flatMap(completedAttempts)
  const price = report.config.models.find(m => m.id === modelId)?.pricing
  const valid = (a: AttemptResult) => !a.error && a.tokens?.complete !== false && [a.tokens?.promptTokens, a.tokens?.completionTokens].every(x => typeof x === 'number' && Number.isFinite(x) && x >= 0)
  const known = attempts.filter(valid)
  const input = known.reduce((s, a) => s + a.tokens!.promptTokens!, 0)
  const output = known.reduce((s, a) => s + a.tokens!.completionTokens!, 0)
  const cachedInput = known.reduce((s, a) => s + (typeof a.tokens?.cachedPromptTokens === 'number' && Number.isFinite(a.tokens.cachedPromptTokens) ? a.tokens.cachedPromptTokens : 0), 0)
  const reportedCost = price
    ? (known.length ? known.reduce((s, a) => s + (costOfUsage(a.tokens, price) ?? 0), 0) : null)
    : null
  const successes = attempts.filter(a => !a.error && a.passed).length
  return {
    currency: price?.currency ?? null,
    reportedCost,
    priced: !!price,
    inputTokens: input,
    outputTokens: output,
    cachedInputTokens: cachedInput,
    knownAttempts: known.length,
    totalAttempts: attempts.length,
    coverage: attempts.length ? known.length / attempts.length : null,
    costPerPass: price && known.length === attempts.length && successes ? reportedCost! / successes : null,
    latencyPerPassMs: successes ? attempts.reduce((s, a) => s + a.latencyMs, 0) / successes : null,
  }
}

export interface CostBudget { currency: string; maxCost: number }

/** 费用上限要求所有参评模型都配置了同一币种的单价，否则无法可靠计算。 */
export function resolveCostBudget(config: Pick<RunConfig, 'models' | 'maxCost'>): CostBudget | null {
  if (config.maxCost === undefined) return null
  if (typeof config.maxCost !== 'number' || !Number.isFinite(config.maxCost) || config.maxCost <= 0) {
    throw Error('费用上限 maxCost 必须为正数')
  }
  const missing = config.models.filter(m => !m.pricing)
  if (missing.length) {
    throw Error('已设置费用上限，但以下模型未配置单价：' + missing.map(m => m.label || m.id).join('、'))
  }
  const currencies = [...new Set(config.models.map(m => m.pricing!.currency))]
  if (currencies.length !== 1) {
    throw Error('已设置费用上限，但参评模型使用不同币种：' + currencies.join('、'))
  }
  return { currency: currencies[0]!, maxCost: config.maxCost }
}

export class CostBudgetError extends ResourceLimitError {}

export interface CostReservation {
  readonly amount: number
  readonly active: boolean
  /** 用量已知时按实际费用结算并退回未用预留；用量缺失时保守地记满整笔预留。 */
  settle(usage: TokenUsage | undefined, pricing?: Pricing, unknownAttempts?: number): number | null
  /** 确定请求未产生计费时释放整笔预留。 */
  release(): void
  /** 请求已提交但结果可能计费且用量不可得时，按整笔预留保守记账。 */
  unknown(attempts?: number): void
}

export interface RequestCostEstimate {
  promptTokens: number
  /** 单次请求所有候选的输出令牌上限合计。 */
  maxCompletionTokens: number
  maxAttempts: number
  amount: number
}

const MONEY_EPSILON = 1e-12

/**
 * 运行期费用账本。
 *
 * 每次真实模型调用之前先按“完整输入 + 最大输出 + 配置的 HTTP 重试次数”预留；
 * 只有在已用、在途预留与新预留之和不超过上限时才允许发起请求，因此并发调用也不能
 * 同时穿透同一个上限。返回用量后再用实际费用结算并退回差额。
 */
export function createCostTracker(budget: CostBudget, initial?: CostControlSnapshot | null) {
  if (initial && initial.currency !== budget.currency) {
    throw Error(`费用账本币种不一致：${initial.currency} / ${budget.currency}`)
  }
  const restoredReserved = initial?.reserved ?? 0
  let confirmedCost = initial?.confirmedCost ?? 0
  let unknownChargedCost = initial?.unknownChargedCost ?? 0
  let unknownUsage = initial?.unknownUsage ?? 0
  let blockedReservations = initial?.blockedReservations ?? 0
  let reserved = 0
  let spent = confirmedCost + unknownChargedCost + restoredReserved
  // exceeded 是根据当前上限计算出的派生状态；续跑调高上限后应重新获得可用额度。
  let exceeded = spent >= budget.maxCost - MONEY_EPSILON
  if (restoredReserved > 0) {
    // 上次进程在请求在途时退出；无法知道供应商是否已计费，按预留上限保守计入。
    unknownChargedCost += restoredReserved
    unknownUsage += 1
  }
  let outputLimitError: string | undefined
  const stopMessage = () => outputLimitError ??
    `费用预算达到上限（${budget.currency} ${budget.maxCost}），下一次请求的预留上限无法满足，已停止发起新采样`
  const markExceeded = () => {
    if (spent + reserved >= budget.maxCost - MONEY_EPSILON) exceeded = true
  }
  const snapshot = (): CostControlSnapshot => ({
    currency: budget.currency,
    maxCost: budget.maxCost,
    spent,
    reserved,
    confirmedCost,
    unknownChargedCost,
    unknownUsage,
    blockedReservations,
    exceeded,
  })
  return {
    currency: budget.currency,
    maxCost: budget.maxCost,
    get spent() { return spent },
    get reserved() { return reserved },
    get confirmedCost() { return confirmedCost },
    get unknownChargedCost() { return unknownChargedCost },
    get unknownUsage() { return unknownUsage },
    get blockedReservations() { return blockedReservations },
    get exceeded() { return exceeded },
    stopMessage,
    stopForOutputOverrun(limit: number, reported: number) {
      exceeded = true
      outputLimitError = `接口回报的输出用量 ${reported} tokens 超出请求上限 ${limit} tokens，已按回报用量记账并停止新请求`
      return outputLimitError
    },
    snapshot,
    reserve(amount: number, maxAttempts = 1): CostReservation {
      if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) throw Error('费用预留金额必须是非负有限数')
      if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) throw Error('预留请求次数必须是正整数')
      if (exceeded || spent + reserved + amount > budget.maxCost + MONEY_EPSILON) {
        blockedReservations += 1
        exceeded = true
        throw new CostBudgetError(stopMessage())
      }
      reserved += amount
      let state: 'active' | 'settled' | 'released' = 'active'
      const close = (confirmed: number, uncertain: number, unknownCount: number) => {
        reserved = Math.max(0, reserved - amount)
        confirmedCost += confirmed
        unknownChargedCost += uncertain
        unknownUsage += unknownCount
        spent = confirmedCost + unknownChargedCost
        markExceeded()
      }
      return {
        get amount() { return amount },
        get active() { return state === 'active' },
        settle(usage, pricing, unknownAttempts = 0) {
          if (state !== 'active') return null
          if (!Number.isSafeInteger(unknownAttempts) || unknownAttempts < 0) throw Error('未知用量次数必须是非负整数')
          state = 'settled'
          const actual = costOfUsage(usage, pricing)
          if (actual === null) {
            close(0, amount, unknownAttempts + 1)
            return null
          }
          // 成功响应的 usage 只涵盖本次请求，早先超时或 5xx 的用量仍未知。
          close(actual, amount / maxAttempts * unknownAttempts, unknownAttempts)
          return actual
        },
        release() {
          if (state !== 'active') return
          state = 'released'
          reserved = Math.max(0, reserved - amount)
        },
        unknown(attempts = 1) {
          if (state !== 'active') return
          if (!Number.isSafeInteger(attempts) || attempts < 1) throw Error('未知用量次数必须是正整数')
          state = 'settled'
          close(0, amount, attempts)
        },
      }
    },
    add(usage: TokenUsage | undefined, pricing: Pricing | undefined): number | null {
      const cost = costOfUsage(usage, pricing)
      if (cost === null) { unknownUsage += 1; return null }
      spent += cost
      confirmedCost += cost
      if (spent >= budget.maxCost - MONEY_EPSILON) exceeded = true
      return cost
    },
  }
}

export type CostTracker = ReturnType<typeof createCostTracker>

function estimateTokens(text: string): number {
  let cjk = 0, other = 0
  for (const ch of text) {
    const code = ch.codePointAt(0)!
    if ((code >= 0x2E80 && code <= 0xA4CF) || (code >= 0xAC00 && code <= 0xD7A3) ||
        (code >= 0xF900 && code <= 0xFAFF) || (code >= 0xFE30 && code <= 0xFE4F) ||
        (code >= 0xFF00 && code <= 0xFFEF)) cjk += 1
    else other += 1
  }
  return Math.ceil(cjk + other / 4) + 8
}

function taskPromptText(task: EvalTask): string {
  return JSON.stringify({ prompt: task.prompt, system: task.system, messages: task.messages, tools: task.tools }) ?? ''
}

function modelOutputCeiling(model: ModelConfig): number {
  const { provider, params } = model
  let configured: unknown
  switch (provider) {
    case 'anthropic': configured = params?.max_tokens; break
    case 'openai': configured = params?.max_completion_tokens ?? params?.max_tokens; break
    case 'ollama': configured = (params?.options as Record<string, unknown> | undefined)?.num_predict; break
  }
  if (typeof configured === 'number' && Number.isSafeInteger(configured) && configured > 0) return configured
  return provider === 'anthropic' || provider === 'ollama' ? 2048 : 4096
}

/** 启用费用控制时，预留所用的输出上限也必须发送给供应商。 */
export function requestOutputLimit(model: ModelConfig, config: Pick<RunConfig, 'maxTokens' | 'maxCost'>): number | undefined {
  return config.maxTokens ?? (config.maxCost !== undefined ? modelOutputCeiling(model) : undefined)
}

function completionCount(model: ModelConfig): number {
  const n = model.params?.n
  return model.provider === 'openai' && typeof n === 'number' && Number.isSafeInteger(n) && n > 1 ? n : 1
}

/**
 * 为一次外层模型请求计算预留上限。
 *
 * HTTP 客户端可能在内部重试，所以预留覆盖 maxRetries+1 次请求的完整输入和最大输出。
 * 参数兼容性调整只会发生在 4xx 拒绝时，视为未产生用量，不额外放大为一次计费用量。
 */
export function estimateRequestCost(model: ModelConfig, config: Pick<RunConfig, 'maxTokens'>, req: ChatRequest): RequestCostEstimate {
  const text = JSON.stringify({
    messages: req.messages,
    tools: req.tools,
    maxTokens: req.maxTokens,
    temperature: req.temperature,
    seed: req.seed,
    extra: req.extra,
  })
  const promptTokens = estimateTokens(text ?? '')
  const maxCompletionTokens = Math.max(1, req.maxTokens ?? config.maxTokens ?? modelOutputCeiling(model)) * completionCount(model)
  const maxAttempts = Math.max(1, (model.maxRetries ?? 0) + 1)
  const amount = costOfUsage(
    { promptTokens: promptTokens * maxAttempts, completionTokens: maxCompletionTokens * maxAttempts },
    model.pricing,
  )
  return {
    promptTokens,
    maxCompletionTokens,
    maxAttempts,
    amount: amount ?? Number.POSITIVE_INFINITY,
  }
}

/** 启动前粗估费用：按题面字符估算输入、按典型/上限输出估算区间，不含工具多轮与重试。 */
export function estimateRunCost(config: RunConfig, tasks: EvalTask[]) {
  const repeat = Math.max(1, Math.floor(config.repeat ?? 1))
  const promptTokensPerSample = tasks.reduce((sum, task) => sum + estimateTokens(taskPromptText(task)), 0)
  const models = config.models.map(model => {
    const maxOutputTokens = config.maxTokens ?? modelOutputCeiling(model)
    const typicalOutput = Math.min(maxOutputTokens, 1024)
    const promptTokens = promptTokensPerSample * repeat
    const outputs = tasks.length * repeat * completionCount(model)
    const completionTokens = outputs * typicalOutput
    const upperCompletion = outputs * maxOutputTokens
    return {
      modelId: model.id,
      label: model.label,
      currency: model.pricing?.currency ?? null,
      priced: Boolean(model.pricing),
      promptTokens,
      completionTokens,
      maxOutputTokens,
      estimatedCost: model.pricing ? costOfUsage({ promptTokens, completionTokens }, model.pricing) : null,
      upperBoundCost: model.pricing ? costOfUsage({ promptTokens, completionTokens: upperCompletion }, model.pricing) : null,
    }
  })
  const currencies = [...new Set(models.map(m => m.currency).filter((c): c is string => Boolean(c)))]
  const priced = models.length > 0 && models.every(m => m.estimatedCost !== null && m.upperBoundCost !== null) && currencies.length === 1
  return {
    note: '按题面字符数和配置单价粗估，典型输出按每样本最多 1024 tokens 计算。输出上限优先采用运行配置，其次采用模型配置，缺省时使用估算值。不含工具多轮、失败重试与缓存优惠。',
    priced,
    currency: priced ? currencies[0]! : null,
    totalEstimatedCost: priced ? models.reduce((s, m) => s + m.estimatedCost!, 0) : null,
    totalUpperBoundCost: priced ? models.reduce((s, m) => s + m.upperBoundCost!, 0) : null,
    models,
  }
}
