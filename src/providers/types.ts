import type { ProviderKind, TokenUsage, TimingEvent } from '../types.ts'
import type { Task } from '../tasks/types.ts'

export interface ToolSpec {
  name: string
  description: string
  /** JSON Schema 描述参数。 */
  parameters: Record<string, unknown>
}

export interface ToolCall {
  id: string
  name: string
  arguments: Record<string, unknown>
}

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool'

export interface ChatMessage {
  reasoningContent?: string | null
  /** 原生协议要求原样回传的内容块；只用于请求往返，不写入报告。 */
  providerContent?: unknown[]
  role: ChatRole
  content: string
  /** assistant 消息发出的工具调用。 */
  toolCalls?: ToolCall[]
  /** tool 消息对应的调用 id。 */
  toolCallId?: string
  /** tool 消息对应的工具名。 */
  toolName?: string
}

export interface ChatRequest {
  onHttpAttempt?: (event: TimingEvent) => void
  signal?: AbortSignal
  messages: ChatMessage[]
  tools?: ToolSpec[]
  temperature?: number
  maxTokens?: number
  /** 费用控制要求保留输出上限，兼容性重发也必须共用同一笔 HTTP 重试预留。 */
  costControl?: { remainingRetries: () => number }
  stop?: string[]
  seed?: number
  /** 合并进请求体的额外字段。 */
  extra?: Record<string, unknown>
}

export interface ChatResponse {
  reasoningContent?: string | null
  providerContent?: unknown[]
  finishReason?: string
  content: string
  toolCalls: ToolCall[]
  usage?: TokenUsage
  /** 因供应商拒绝参数而自动调整的记录。 */
  adjustments?: string[]
  raw?: unknown
}

/** 统一的模型调用接口。 */
export interface ChatClient {
  readonly kind: ProviderKind
  readonly modelId: string
  chat(req: ChatRequest): Promise<ChatResponse>
  /** 在每个任务开始前调用，用于注入上下文（如 mock 脚本）。 */
  prepare?(task: Task): void
}

/** 供应商错误，携带 HTTP 状态码方便定位。 */
export class ProviderError extends Error {
  status?: number
  body?: string
  constructor(message: string, status?: number, body?: string) {
    super(message)
    this.name = 'ProviderError'
    this.status = status
    this.body = body
  }
}
