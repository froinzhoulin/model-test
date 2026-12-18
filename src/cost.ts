import type { AttemptResult, ModelConfig, Pricing, RunConfig, RunReport, TokenUsage } from './types.ts'
import type { Task as EvalTask } from './tasks/types.ts'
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
  const attempts: AttemptResult[] = rows.flatMap(r => r.attempts?.length ? r.attempts : [r])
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

/** 运行期累计估算费用；达到上限后由 runner 停止发起新的采样。 */
export function createCostTracker(budget: CostBudget) {
  let spent = 0
  let unknownUsage = 0
  let exceeded = false
  const stopMessage = () => `费用预算达到上限（${budget.currency} ${budget.maxCost}），已停止发起新的采样`
  return {
    currency: budget.currency,
    maxCost: budget.maxCost,
    get spent() { return spent },
    get unknownUsage() { return unknownUsage },
    get exceeded() { return exceeded },
    stopMessage,
    add(usage: TokenUsage | undefined, pricing: Pricing | undefined): number | null {
      const cost = costOfUsage(usage, pricing)
      if (cost === null) { unknownUsage += 1; return null }
      spent += cost
      if (spent >= budget.maxCost - 1e-12) exceeded = true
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

/** 启动前粗估费用：按题面字符估算输入、按典型/上限输出估算区间，不含工具多轮与重试。 */
export function estimateRunCost(config: RunConfig, tasks: EvalTask[]) {
  const repeat = Math.max(1, Math.floor(config.repeat ?? 1))
  const promptTokensPerSample = tasks.reduce((sum, task) => sum + estimateTokens(taskPromptText(task)), 0)
  const models = config.models.map(model => {
    const maxOutputTokens = config.maxTokens ?? modelOutputCeiling(model)
    const typicalOutput = Math.min(maxOutputTokens, 1024)
    const promptTokens = promptTokensPerSample * repeat
    const completionTokens = tasks.length * repeat * typicalOutput
    const upperCompletion = tasks.length * repeat * maxOutputTokens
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
