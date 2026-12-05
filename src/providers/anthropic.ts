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
export class AnthropicClient implements ChatClient {
  readonly kind = 'anthropic' as const
  readonly modelId: string
  private cfg: ModelConfig
  private url: string
  private headers: Record<string, string>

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

  async chat(req: ChatRequest): Promise<ChatResponse> {
    const systemParts = req.messages.filter((m) => m.role === 'system').map((m) => m.content)

    const body: Record<string, unknown> = {
      model: this.cfg.model,
      messages: mapMessages(req.messages),
      ...(this.cfg.params ?? {}),
      ...(req.extra ?? {}),
    }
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
    if (req.temperature !== undefined) body.temperature = req.temperature
    if (req.stop?.length) body.stop_sequences = req.stop

    const json = (await postJson(this.url, this.headers, body, {
      signal: req.signal,
      onHttpAttempt: req.onHttpAttempt,
      timeoutMs: this.cfg.timeoutMs ?? 90_000,
      maxRetries: this.cfg.maxRetries ?? 2,
    })) as {
      stop_reason?: string
      content?: AnthropicBlock[]
      usage?: { input_tokens?: number; output_tokens?: number }
      error?: { message?: string; type?: string }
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

    return {
      reasoningContent: blocks.filter(b => b.type === 'thinking' && typeof b.thinking === 'string').map(b => b.thinking).join('\n\n') || undefined,
      providerContent: blocks,
      finishReason: json.stop_reason,
      content: text,
      toolCalls,
      usage: json.usage
        ? {
            promptTokens: json.usage.input_tokens,
            completionTokens: json.usage.output_tokens,
            totalTokens: (json.usage.input_tokens ?? 0) + (json.usage.output_tokens ?? 0),
          }
        : undefined,
      raw: json,
    }
  }
}
