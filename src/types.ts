/**
 * 全局共享类型定义。
 * 说明：本项目零运行时依赖，直接用 Node 原生类型剥离运行 .ts 文件，
 * 因此只能使用「可擦除」的 TS 语法（禁 enum / namespace / 构造器参数属性）。
 */

export type ProviderKind = 'openai' | 'anthropic' | 'ollama' | 'mock'

export type Dimension = 'reasoning' | 'instruction' | 'coding' | 'context' | 'tools'
export type BuiltinProfile = 'full' | 'quick' | 'challenge' | 'holdout' | 'project' | 'business'
export type RunProfile = BuiltinProfile | `custom:${string}`

export const DIMENSIONS: Dimension[] = ['reasoning', 'instruction', 'coding', 'context', 'tools']

export const DIMENSION_LABELS: Record<Dimension, string> = {
  reasoning: '推理与数学',
  instruction: '指令遵循',
  coding: '编码能力',
  context: '长上下文',
  tools: '工具调用',
}

/** 单个被测模型的配置。 */
export interface Pricing {
  currency: string
  inputPerMillion: number
  outputPerMillion: number
  /** 缓存命中输入 token 的每百万单价；未配置时按标准输入单价估算。 */
  cachedInputPerMillion?: number
}

export interface ModelConfig {
  pricing?: Pricing
  /** 机器可读的唯一 id，用于文件名与结果索引。 */
  id: string
  /** 展示名。 */
  label: string
  provider: ProviderKind
  /** 传给后端的模型名。 */
  model: string
  /** OpenAI 兼容端点需带 /v1；Anthropic 需带 /v1；Ollama 需带根地址。 */
  baseUrl?: string
  /** 支持 ${ENV_VAR} 占位符，运行时从环境变量展开。 */
  apiKey?: string
  /** 单次请求超时（毫秒）。 */
  timeoutMs?: number
  /** 网络错误重试次数。 */
  maxRetries?: number
  /** 同一供应商接口（按 origin 归并）的最大并发请求数。 */
  providerConcurrency?: number
  /** 附加到请求体的默认参数（temperature / top_p / max_tokens 等）。 */
  params?: Record<string, unknown>
  /** 自定义 HTTP 头。 */
  headers?: Record<string, string>
  notes?: string
}

/** 一次评测运行的配置。 */
export interface RunConfig {
  profile?: RunProfile
  models: ModelConfig[]
  /** 只跑这些维度；缺省跑全部。 */
  dimensions?: Dimension[]
  /** 只跑这些任务 id；缺省跑全部。 */
  taskIds?: string[]
  /** 并发度。 */
  concurrency?: number
  /** 全局温度覆盖。 */
  temperature?: number
  requestTimeoutMs?: number
  taskTimeoutMs?: number
  maxTokens?: number
  /** 报告输出目录。 */
  outputDir?: string
  /** 任务生成随机种子，保证可复现。 */
  seeds?: number[]
  seed?: number
  /** 每个 (模型 × 任务) 的采样次数，默认 1；大于 1 时可统计 pass@1 / pass@n。 */
  repeat?: number
  /** 失败重试次数上限（模型调用级）。 */
  maxRetries?: number
  /** 同一供应商接口（按 origin 归并）的最大并发请求数。 */
  providerConcurrency?: number
  /** 估算费用上限（按模型配置的单价计算；达到后不再发起新的采样）。 */
  maxCost?: number
  /** 从配置文件加载的自定义题集，仅供任务选择使用，不写入报告快照。 */
  taskSets?: import('./taskSets.ts').StoredTaskSet[]
}

/** 报告中使用的原始配置快照（已展开密钥）。 */
export interface RunConfigSnapshot {
  maxRetries?: number
  taxonomyVersion?: string
  runtime?: { node: string; jsSandbox: string; pythonImageId?: string | null; python?: import('./checkers/python-wasi.ts').PythonRuntimeInfo | null }
  profile?: RunProfile
  plannedTaskIds?: string[]
  benchmarkVersion?: string
  graderVersion?: string
  sourceHash?: string
  dimensions?: Dimension[]
  taskIds?: string[]
  concurrency: number
  temperature?: number
  requestTimeoutMs?: number
  taskTimeoutMs?: number
  maxTokens?: number
  seeds?: number[]
  seed: number
  /** 每个任务的采样次数。 */
  repeat?: number
  providerConcurrency?: number
  maxCost?: number
  models: Array<{
    id: string
    label: string
    provider: ProviderKind
    model: string
    baseUrl?: string
    notes?: string
    pricing?: Pricing
    effective?: { requestTimeoutMs: number; taskTimeoutMs: number; maxRetries: number; providerConcurrency?: number; sampling: Record<string, unknown>; omittedParameters: number }
  }>
}

export interface TokenUsage {
  complete?: boolean
  promptTokens?: number
  completionTokens?: number
  totalTokens?: number
  /** promptTokens 中命中缓存的输入 token 数（若供应商返回）。 */
  cachedPromptTokens?: number
}

export interface TranscriptEntry {
  role: string
  content: string
  /** 仅保存接口实际返回的可读推理说明，不包含签名或加密块。 */
  reasoningContent?: string
  round?: number
  toolCalls?: Array<{ id?: string; name: string; arguments: unknown }>
  toolCallId?: string
  toolName?: string
  error?: string
  /** 协议参数被供应商拒绝后自动调整的记录（例如移除 temperature）。 */
  adjustments?: string[]
  startedAt?: string
  endedAt?: string
  durationMs?: number
}

/** 按发生顺序写入 events.jsonl 的执行日志。 */
export interface RunEvent {
  seq: number
  runId: string
  at: string
  kind: 'attempt_start' | 'model_start' | 'http_end' | 'reasoning' | 'model_end' | 'tool_start' | 'tool_end' | 'grader_start' | 'attempt_end' | 'error'
  modelId: string
  taskId: string
  taskTitle: string
  attempt: number
  attempts: number
  message: string
  round?: number
  name?: string
  callId?: string
  arguments?: string
  content?: string
  error?: string
  durationMs?: number
  retry?: number
  status?: number
  finishReason?: string
  usage?: TokenUsage
  passed?: boolean
  score?: number
  truncated?: boolean
}

export type RunEventInput = Omit<RunEvent, 'seq' | 'runId' | 'at'>
export type RunStep = Omit<RunEventInput, 'modelId' | 'taskId' | 'taskTitle' | 'attempt' | 'attempts'>

export interface TimingEvent {
  phase: 'model' | 'http' | 'tool' | 'grader'
  startedAt: string
  endedAt: string
  durationMs: number
  round?: number
  retry?: number
  status?: number
  retryAfterMs?: number
  name?: string
  error?: string
}

/** 单次采样的结果（repeat > 1 时一个任务会有多条）。 */
export interface AttemptResult {
  /** 从 1 开始的计划序号，定向续跑可能留下空缺。 */
  sampleNumber?: number
  /** 仅保留中止证据，统计时跳过。 */
  incomplete?: boolean
  trace?: TimingEvent[]
  passed: boolean
  score: number
  detail: string
  expected?: string
  actual?: string
  latencyMs: number
  tokens?: TokenUsage
  failureKind?: import("./failures.ts").FailureKind
  error?: string
  transcript?: TranscriptEntry[]
}

/** 单个 (模型 × 任务) 的评测结果。 */
export interface TaskResult {
  trace?: TimingEvent[]
  taskId: string
  dimension: Dimension
  title: string
  difficulty: number
  modelId: string
  passed: boolean
  /** 0 ~ 1 的得分；重复采样时是各次得分的平均（pass@1 的期望）。 */
  score: number
  /** 人类可读的判定说明。 */
  detail: string
  /** 通过率 = 通过次数 / 采样次数。 */
  passRate?: number
  /** 至少有一次通过（pass@n）。 */
  passAtK?: boolean
  /** 计划采样次数；中断后续跑时用于区分“未跑完”和“已跑完全部失败”。 */
  plannedSamples?: number
  /** 已保存的有效采样次数。 */
  completedSamples?: number
  /** 每一次采样的明细。 */
  attempts?: AttemptResult[]
  expected?: string
  actual?: string
  latencyMs: number
  tokens?: TokenUsage
  failureKind?: import("./failures.ts").FailureKind
  error?: string
  transcript?: TranscriptEntry[]
}

/** 费用上限的运行期账本快照。spent 包含 confirmedCost 与 unknownChargedCost。 */
export interface CostControlSnapshot {
  currency: string
  maxCost: number
  spent: number
  reserved: number
  confirmedCost: number
  unknownChargedCost: number
  unknownUsage: number
  blockedReservations: number
  exceeded: boolean
}

export interface DimensionScore {
  score: number
  passed: number
  total: number
}

export interface ModelReport {
  modelId: string
  label: string
  provider: ProviderKind
  model: string
  /** 总分（所有任务得分的平均）。 */
  score: number
  passed: number
  total: number
  byDimension: Record<string, DimensionScore>
  totalTokens: number
  totalLatencyMs: number
  errorCount: number
}

/** 报告数据契约：HTML 报告与 JSON 明细共用这一份结构。 */
export interface RunReport {
  stopReason?: string
  /** 估算费用上限的账本；旧报告没有此字段。 */
  costControl?: CostControlSnapshot
  runId: string
  startedAt: string
  finishedAt: string
  durationMs: number
  toolVersion: string
  config: RunConfigSnapshot
  models: ModelReport[]
  tasks: Array<{
    subAbility?: string
    difficultyBasis?: string
    version?: string
    id: string
    dimension: Dimension
    title: string
    difficulty: number
    prompt: string
    executionRuntime?: 'python'
    familyId?: string
    variantSeed?: number
    inputHash?: string
    system?: string
    messages?: import("./providers/types.ts").ChatMessage[]
    tools?: import("./providers/types.ts").ToolSpec[]
    maxToolRounds?: number
    timeoutMs?: number
  }>
  results: TaskResult[]
}
