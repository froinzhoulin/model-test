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

interface AnthropicBlock {
  type: string
  text?: string
  thinking?: string
  id?: string
  name?: string
  input?: Record<string, unknown>
  tool_use_id?: string
  content?: string
}

/** 把内部消息转成 Anthropic 的 content block 结构。 */
function mapMessages(messages: ChatMessage[]): unknown[] {
  const out: unknown[] = []

  for (const m of messages) {
    if (m.role === 'system') continue // system 单独提出来

    if (m.role === 'tool') {
      const block = {
        type: 'tool_result',
        tool_use_id: m.toolCallId ?? '',
        content: m.content,
      }
      const prev = out[out.length - 1] as { role: string; content: unknown[] } | undefined
      // 连续的 tool_result 合并进同一条 user 消息
      if (prev && prev.role === 'user' && Array.isArray(prev.content)) {
        prev.content.push(block)
      } else {
        out.push({ role: 'user', content: [block] })
      }
      continue
    }

    if (m.role === 'assistant' && m.providerContent?.length) {
      out.push({ role: 'assistant', content: m.providerContent })
      continue
    }

    if (m.role === 'assistant' && m.toolCalls?.length) {
      const blocks: unknown[] = []
      if (m.content) blocks.push({ type: 'text', text: m.content })
      for (const tc of m.toolCalls) {
        blocks.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.arguments ?? {} })
      }
      out.push({ role: 'assistant', content: blocks })
      continue
    }

    out.push({ role: m.role, content: m.content })
  }

  return out
}

/**
 * Anthropic 原生客户端（Messages API）。
 * 支持 system、可读 thinking 和包含签名的原生工具调用往返。
 */
const MAX_PARAMETER_ADJUSTMENTS = 3

export class AnthropicClient implements ChatClient {
  readonly kind = 'anthropic' as const
  readonly modelId: string
  private cfg: ModelConfig
  private url: string
  private headers: Record<string, string>
  private unsupported = new Set<string>()

  constructor(cfg: ModelConfig) {
    this.cfg = cfg
    this.modelId = cfg.id
    const base = trimSlash(cfg.baseUrl ?? 'https://api.anthropic.com')
    this.url = `${base}/v1/messages`
    this.headers = {
      'anthropic-version': '2023-06-01',
      ...(cfg.apiKey ? { 'x-api-key': cfg.apiKey } : {}),
      ...(cfg.headers ?? {}),
    }
  }

  private buildBody(req: ChatRequest): Record<string, unknown> {
    const systemParts = req.messages.filter((m) => m.role === 'system').map((m) => m.content)
    const body: Record<string, unknown> = {
      model: this.cfg.model,
      messages: mapMessages(req.messages),
      ...(this.cfg.params ?? {}),
      ...(req.extra ?? {}),
    }
    for (const key of this.unsupported) delete body[key]
    // max_tokens 是 Anthropic 的必填项，放在展开之后赋值，保证不会被 undefined 覆盖
    body.max_tokens =
      req.maxTokens ?? (this.cfg.params?.max_tokens as number | undefined) ?? 2048
    if (systemParts.length) body.system = systemParts.join('\n\n')
    if (req.tools?.length) {
      body.tools = req.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters,
      }))
    }
    if (req.temperature !== undefined && !this.unsupported.has('temperature')) body.temperature = req.temperature
    if (req.stop?.length && !this.unsupported.has('stop')) body.stop_sequences = req.stop
    return body
  }

  async chat(req: ChatRequest): Promise<ChatResponse> {
    const adjustments: string[] = []
    let json: {
      stop_reason?: string
      content?: AnthropicBlock[]
      usage?: {
        input_tokens?: number
        output_tokens?: number
        cache_read_input_tokens?: number
        cache_creation_input_tokens?: number
      }
      error?: { message?: string; type?: string }
    }
    for (let attempt = 0; ; attempt++) {
      try {
        json = (await postJson(this.url, this.headers, this.buildBody(req), {
          signal: req.signal,
          onHttpAttempt: req.onHttpAttempt,
          timeoutMs: this.cfg.timeoutMs ?? 90_000,
          maxRetries: req.costControl?.remainingRetries() ?? this.cfg.maxRetries ?? 2,
          maxConcurrent: this.cfg.providerConcurrency,
        })) as typeof json
        break
      } catch (error) {
        const fix = attempt < MAX_PARAMETER_ADJUSTMENTS ? inferParameterFix(error) : undefined
        if (!fix || fix.replace || !fix.drop) throw error
        this.unsupported.add(fix.drop)
        if (!adjustments.includes(fix.note)) adjustments.push(fix.note)
      }
    }

    if (json.error) {
      throw new ProviderError(`Anthropic 返回错误: ${json.error.message ?? '未知'}`, 400)
    }

    const blocks = json.content ?? []
    const text = blocks
      .filter((b) => b.type === 'text')
      .map((b) => b.text ?? '')
      .join('')
    const toolCalls: ToolCall[] = blocks
      .filter((b) => b.type === 'tool_use' && b.name)
      .map((b, i) => ({
        id: b.id ?? `call_${i}`,
        name: b.name!,
        arguments: (b.input as Record<string, unknown>) ?? {},
      }))

    const usage = json.usage
    const baseInput = typeof usage?.input_tokens === 'number' ? usage.input_tokens : undefined
    const cacheRead = typeof usage?.cache_read_input_tokens === 'number' ? usage.cache_read_input_tokens : undefined
    const cacheWrite = typeof usage?.cache_creation_input_tokens === 'number' ? usage.cache_creation_input_tokens : undefined
    const promptTokens = baseInput === undefined && cacheRead === undefined && cacheWrite === undefined
      ? undefined
      : (baseInput ?? 0) + (cacheRead ?? 0) + (cacheWrite ?? 0)
    return {
      reasoningContent: blocks.filter(b => b.type === 'thinking' && typeof b.thinking === 'string').map(b => b.thinking).join('\n\n') || undefined,
      providerContent: blocks,
      finishReason: json.stop_reason,
      content: text,
      toolCalls,
      usage: usage
        ? {
            promptTokens,
            completionTokens: usage.output_tokens,
            totalTokens: (promptTokens ?? 0) + (usage.output_tokens ?? 0),
            ...(cacheRead !== undefined && cacheRead > 0 ? { cachedPromptTokens: cacheRead } : {}),
          }
        : undefined,
      ...(adjustments.length ? { adjustments } : {}),
      raw: json,
    }
  }
}
