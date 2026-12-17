import type { ModelConfig } from '../types.ts'
import { postJson, trimSlash } from './http.ts'
import {
  ProviderError,
  type ChatClient,
  type ChatMessage,
  type ChatRequest,
  type ChatResponse,
  type ToolCall,
} from './types.ts'

/** Ollama 原生 /api/chat 客户端（本地模型离线评测）。 */
export class OllamaClient implements ChatClient {
  readonly kind = 'ollama' as const
  readonly modelId: string
  private cfg: ModelConfig
  private url: string
  private headers: Record<string, string>

  constructor(cfg: ModelConfig) {
    this.cfg = cfg
    this.modelId = cfg.id
    const base = trimSlash(cfg.baseUrl ?? 'http://127.0.0.1:11434')
    this.url = `${base}/api/chat`
    this.headers = { ...(cfg.headers ?? {}) }
  }

  async chat(req: ChatRequest): Promise<ChatResponse> {
    const messages = req.messages.map((m) => {
      const base: Record<string, unknown> = { role: m.role, content: m.content }
      if (m.role === 'assistant' && m.reasoningContent != null) base.thinking = m.reasoningContent
      if (m.role === 'assistant' && m.toolCalls?.length) {
        base.tool_calls = m.toolCalls.map((tc) => ({
          function: { name: tc.name, arguments: tc.arguments ?? {} },
        }))
      }
      return base
    })

    const options: Record<string, unknown> = { ...((this.cfg.params?.options as Record<string, unknown>) ?? {}) }
    if (req.temperature !== undefined) options.temperature = req.temperature
    if (req.maxTokens !== undefined) options.num_predict = req.maxTokens

    const body: Record<string, unknown> = {
      model: this.cfg.model,
      messages,
      stream: false,
      options,
      ...(this.cfg.params ?? {}),
      ...(req.extra ?? {}),
    }
    body.options = options
    if (req.tools?.length) body.tools = req.tools
    if (req.stop?.length) body.options = { ...options, stop: req.stop }

    const json = (await postJson(this.url, this.headers, body, {
      signal: req.signal,
      onHttpAttempt: req.onHttpAttempt,
      timeoutMs: this.cfg.timeoutMs ?? 120_000,
      maxRetries: this.cfg.maxRetries ?? 1,
      maxConcurrent: this.cfg.providerConcurrency,
    })) as {
      message?: {
        content?: string
        thinking?: string
        tool_calls?: Array<{ function?: { name?: string; arguments?: unknown } }>
      }
      done_reason?: string
      prompt_eval_count?: number
      eval_count?: number
      error?: string
    }

    if (json.error) {
      throw new ProviderError(`Ollama 返回错误: ${json.error}`, 400)
    }
    if (!json.message) {
      throw new ProviderError('接口响应缺少 message 字段，请检查是否选择了正确的接口协议')
    }

    const toolCalls: ToolCall[] = (json.message.tool_calls ?? [])
      .filter((tc) => tc?.function?.name)
      .map((tc, i) => {
        const args = tc.function?.arguments
        return {
          id: `call_${i}`,
          name: tc.function!.name!,
          arguments:
            args && typeof args === 'object' ? (args as Record<string, unknown>) : parseMaybeJson(args),
        }
      })

    return {
      reasoningContent: json.message.thinking,
      finishReason: json.done_reason,
      content: json.message.content ?? '',
      toolCalls,
      usage: {
        promptTokens: json.prompt_eval_count,
        completionTokens: json.eval_count,
        totalTokens: (json.prompt_eval_count ?? 0) + (json.eval_count ?? 0),
      },
      raw: json,
    }
  }
}

function parseMaybeJson(v: unknown): Record<string, unknown> {
  if (typeof v === 'string') {
    try {
      return JSON.parse(v)
    } catch {
      return { _raw: v }
    }
  }
  return {}
}
