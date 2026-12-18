import type { ModelConfig } from '../types.ts'
import { inferParameterFix } from './compat.ts'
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

const MAX_PARAMETER_ADJUSTMENTS = 3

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
 * 若供应商因模型不支持某个参数而返回 400（例如推理模型拒绝 temperature 或 max_tokens），
 * 会移除/改名该参数后重试，并在后续请求中记住调整。
 */
export class OpenAICompatibleClient implements ChatClient {
  readonly kind = 'openai' as const
  readonly modelId: string
  private cfg: ModelConfig
  private url: string
  private headers: Record<string, string>
  private unsupported = new Set<string>()
  private renamed = new Map<string, string>()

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

  private buildBody(req: ChatRequest): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model: this.cfg.model,
      messages: mapMessages(req.messages),
      ...(this.cfg.params ?? {}),
      ...(req.extra ?? {}),
    }
    for (const key of this.unsupported) delete body[key]
    for (const [from, to] of this.renamed) {
      if (from in body) {
        if (!(to in body)) body[to] = body[from]
        delete body[from]
      }
    }
    if (req.tools?.length) {
      body.tools = req.tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.parameters },
      }))
      if (body.tool_choice === undefined) body.tool_choice = 'auto'
    }
    if (req.temperature !== undefined && !this.unsupported.has('temperature')) body.temperature = req.temperature
    if (req.maxTokens !== undefined) {
      if (this.unsupported.has('max_tokens') && this.unsupported.has('max_completion_tokens')) {
        if (req.costControl) throw new ProviderError('模型接口拒绝输出上限参数，费用控制已阻止无上限重试', 400)
        delete body.max_tokens
        delete body.max_completion_tokens
      } else {
        const target = this.renamed.get('max_tokens')
          ?? (this.unsupported.has('max_tokens') ? 'max_completion_tokens'
            : 'max_completion_tokens' in body ? 'max_completion_tokens' : 'max_tokens')
        delete body.max_tokens
        body[target] = req.maxTokens
      }
    }
    if (req.stop?.length && !this.unsupported.has('stop')) body.stop = req.stop
    if (req.seed !== undefined && !this.unsupported.has('seed')) body.seed = req.seed
    return body
  }

  async chat(req: ChatRequest): Promise<ChatResponse> {
    const adjustments: string[] = []
    let json: unknown
    for (let attempt = 0; ; attempt++) {
      try {
        json = await postJson(this.url, this.headers, this.buildBody(req), {
          signal: req.signal,
          onHttpAttempt: req.onHttpAttempt,
          timeoutMs: this.cfg.timeoutMs ?? 60_000,
          maxRetries: req.costControl?.remainingRetries() ?? this.cfg.maxRetries ?? 2,
          maxConcurrent: this.cfg.providerConcurrency,
        })
        break
      } catch (error) {
        const fix = attempt < MAX_PARAMETER_ADJUSTMENTS ? inferParameterFix(error) : undefined
        if (!fix) throw error
        if (fix.replace) {
          this.renamed.set(fix.replace.from, fix.replace.to)
          this.unsupported.delete(fix.replace.from)
        }
        if (fix.drop) this.unsupported.add(fix.drop)
        if (!adjustments.includes(fix.note)) adjustments.push(fix.note)
      }
    }

    const parsed = json as {
      choices?: Array<{ finish_reason?: string; message?: { reasoning_content?: string | null; content?: string | null; tool_calls?: OpenAIToolCall[] } }>
      usage?: {
        prompt_tokens?: number
        completion_tokens?: number
        total_tokens?: number
        prompt_tokens_details?: { cached_tokens?: number }
      }
    }

    const choice = parsed.choices?.[0]
    if (!choice) {
      throw new ProviderError('接口响应缺少 choices 字段，请检查是否选择了正确的接口协议')
    }
    const cached = parsed.usage?.prompt_tokens_details?.cached_tokens
    return {
      content: choice.message?.content ?? '',
      reasoningContent: choice.message?.reasoning_content,
      finishReason: choice.finish_reason,
      toolCalls: parseToolCalls(choice.message?.tool_calls),
      usage: parsed.usage
        ? {
            promptTokens: parsed.usage.prompt_tokens,
            completionTokens: parsed.usage.completion_tokens,
            totalTokens: parsed.usage.total_tokens,
            ...(typeof cached === 'number' && Number.isFinite(cached) && cached >= 0 ? { cachedPromptTokens: cached } : {}),
          }
        : undefined,
      ...(adjustments.length ? { adjustments } : {}),
      raw: json,
    }
  }
}
