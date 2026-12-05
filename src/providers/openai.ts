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

interface OpenAIToolCall {
  id?: string
  type?: string
  function?: { name?: string; arguments?: string }
}

function mapMessages(messages: ChatMessage[]): unknown[] {
  return messages.map((m) => {
    if (m.role === 'tool') {
      return { role: 'tool', tool_call_id: m.toolCallId ?? '', content: m.content }
    }
    if (m.role === 'assistant' && m.toolCalls?.length) {
      return {
        role: 'assistant',
        ...(m.reasoningContent !== undefined ? { reasoning_content: m.reasoningContent } : {}),
        content: m.content ?? '',
        tool_calls: m.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.name, arguments: JSON.stringify(tc.arguments ?? {}) },
        })),
      }
    }
    return { role: m.role, content: m.content, ...(m.role === 'assistant' && m.reasoningContent !== undefined ? { reasoning_content: m.reasoningContent } : {}) }
  })
}

function parseToolCalls(raw: OpenAIToolCall[] | undefined): ToolCall[] {
  if (!raw) return []
  return raw
    .filter((tc) => tc?.function?.name)
    .map((tc, i) => {
      let args: Record<string, unknown> = {}
      try {
        args = tc.function?.arguments ? JSON.parse(tc.function.arguments) : {}
      } catch {
        args = { _raw: tc.function?.arguments }
      }
      return { id: tc.id ?? `call_${i}`, name: tc.function!.name!, arguments: args }
    })
}

/**
 * OpenAI 兼容客户端。
 * 通过 baseUrl 即可指向 OpenAI / DeepSeek / 通义 / vLLM / Ollama(兼容模式) 等任意端点。
 */
export class OpenAICompatibleClient implements ChatClient {
  readonly kind = 'openai' as const
  readonly modelId: string
  private cfg: ModelConfig
  private url: string
  private headers: Record<string, string>

  constructor(cfg: ModelConfig) {
    this.cfg = cfg
    this.modelId = cfg.id
    const base = trimSlash(cfg.baseUrl ?? 'https://api.openai.com/v1')
    this.url = `${base}/chat/completions`
    this.headers = {
      ...(cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {}),
      ...(cfg.headers ?? {}),
    }
  }

  async chat(req: ChatRequest): Promise<ChatResponse> {
    const body: Record<string, unknown> = {
      model: this.cfg.model,
      messages: mapMessages(req.messages),
      ...(this.cfg.params ?? {}),
      ...(req.extra ?? {}),
    }
    if (req.tools?.length) {
      body.tools = req.tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.parameters },
      }))
      body.tool_choice = 'auto'
    }
    if (req.temperature !== undefined) body.temperature = req.temperature
    if (req.maxTokens !== undefined) { if ('max_completion_tokens' in body) body.max_completion_tokens = req.maxTokens; else body.max_tokens = req.maxTokens }
    if (req.stop?.length) body.stop = req.stop
    if (req.seed !== undefined) body.seed = req.seed

    const json = (await postJson(this.url, this.headers, body, {
      signal: req.signal,
      onHttpAttempt: req.onHttpAttempt,
      timeoutMs: this.cfg.timeoutMs ?? 60_000,
      maxRetries: this.cfg.maxRetries ?? 2,
    })) as {
      choices?: Array<{ finish_reason?: string; message?: { reasoning_content?: string | null; content?: string | null; tool_calls?: OpenAIToolCall[] } }>
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
    }

    const choice = json.choices?.[0]
    if (!choice) {
      throw new ProviderError('接口响应缺少 choices 字段，请检查是否选择了正确的接口协议')
    }
    return {
      content: choice.message?.content ?? '',
      reasoningContent: choice.message?.reasoning_content,
      finishReason: choice.finish_reason,
      toolCalls: parseToolCalls(choice.message?.tool_calls),
      usage: json.usage
        ? {
            promptTokens: json.usage.prompt_tokens,
            completionTokens: json.usage.completion_tokens,
            totalTokens: json.usage.total_tokens,
          }
        : undefined,
      raw: json,
    }
  }
}
