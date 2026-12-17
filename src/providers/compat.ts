import { ProviderError } from './types.ts'

/** 适配器可能发送、且供应商可能拒绝的参数名。 */
const PARAMETER_NAMES = [
  'temperature', 'top_p', 'top_k', 'seed', 'frequency_penalty', 'presence_penalty',
  'stop', 'stop_sequences', 'max_tokens', 'max_completion_tokens', 'reasoning_effort',
  'response_format', 'tool_choice', 'parallel_tool_calls', 'stream_options',
  'logprobs', 'top_logprobs', 'n',
]

export interface ParameterFix {
  /** 需要从后续请求体中移除的参数。 */
  drop?: string
  /** 需要改名重试的参数（例如 max_tokens → max_completion_tokens）。 */
  replace?: { from: string; to: string }
  note: string
}

function bodyParam(error: ProviderError): string | undefined {
  if (!error.body) return undefined
  try {
    const parsed = JSON.parse(error.body) as { error?: { param?: unknown }; param?: unknown; detail?: unknown }
    const candidates = [parsed?.error?.param, parsed?.param]
    if (Array.isArray(parsed?.detail)) {
      for (const item of parsed.detail) {
        if (item && typeof item === 'object' && typeof (item as { loc?: unknown }).loc !== 'undefined') {
          const loc = (item as { loc?: unknown[] }).loc
          if (Array.isArray(loc)) candidates.push(loc[loc.length - 1])
        }
      }
    }
    for (const candidate of candidates) {
      if (typeof candidate === 'string' && PARAMETER_NAMES.includes(candidate)) return candidate
    }
  } catch { /* 非 JSON 错误体按文本匹配。 */ }
  return undefined
}

/** 根据供应商 400 错误判断哪个请求参数不被支持，用于一次兼容性重试。 */
export function inferParameterFix(error: unknown): ParameterFix | undefined {
  if (!(error instanceof ProviderError) || error.status !== 400) return undefined
  const text = `${error.message}\n${error.body ?? ''}`

  if (/\bmax_tokens\b/i.test(text) && /\bmax_completion_tokens\b/i.test(text) &&
      /(not supported|unsupported|use\s+['"`]?max_completion_tokens|instead)/i.test(text)) {
    return { replace: { from: 'max_tokens', to: 'max_completion_tokens' }, note: 'max_tokens → max_completion_tokens' }
  }

  if (/\btemperature\b/i.test(text) &&
      /(only\s+be\s+set\s+to\s+1|thinking|not supported|unsupported|not permitted|not allowed|does not support)/i.test(text)) {
    return { drop: 'temperature', note: '移除不支持的参数 temperature' }
  }

  const param = bodyParam(error)
  if (param) return { drop: param, note: `移除不支持的参数 ${param}` }

  for (const name of PARAMETER_NAMES) {
    if (!new RegExp(`(?:^|[^A-Za-z0-9_])${name}(?:[^A-Za-z0-9_]|$)`, 'i').test(text)) continue
    const forward = new RegExp(`${name}[\\s\\S]{0,120}?(not supported|unsupported|not allowed|not permitted|unrecognized|unknown|does not support|extra inputs|invalid|must be)`, 'i')
    const reverse = new RegExp(`(unsupported|unrecognized|unknown|invalid|extra|unexpected)[^\\n]{0,120}?${name}`, 'i')
    if (forward.test(text) || reverse.test(text)) return { drop: name, note: `移除不支持的参数 ${name}` }
  }
  return undefined
}
