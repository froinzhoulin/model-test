import { appendFile } from 'node:fs/promises'
import { stripVTControlCharacters } from 'node:util'
import type { ModelConfig, RunEvent, RunEventInput } from './types.ts'
import type { Logger } from './util/logger.ts'

const SENSITIVE_NAMES = 'authorization|proxy-authorization|x-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret|cookie|set-cookie'
const SENSITIVE_FIELD = new RegExp('^(?:' + SENSITIVE_NAMES + ')$', 'i')
const SENSITIVE_JSON = new RegExp('("(?:' + SENSITIVE_NAMES + ')"\\s*:\\s*)"(?:\\\\.|[^"\\\\])*"', 'gi')
const TEXT_LIMIT = 16_000

/** Sanitize persisted/public copies only; scoring and provider conversations use originals. */
export function redactValue<T>(value: T, redact: (text: string) => string): T {
  const seen = new WeakMap<object, unknown>()
  const visit = (item: unknown, depth = 0, dynamicKeys = false): unknown => {
    if (typeof item === 'string') return redact(item)
    if (!item || typeof item !== 'object') return item
    if (depth > 64) return '[嵌套数据超过保存深度上限]'
    if (seen.has(item)) return seen.get(item)
    const result: unknown[] | Record<string, unknown> = Array.isArray(item) ? [] : {}
    seen.set(item, result)
    for (const [key, child] of Object.entries(item)) {
      // Report schema keys are structural. Only model-supplied argument keys may be rewritten.
      const safeKey = dynamicKeys && !Array.isArray(item) ? redact(key) : key
      Object.defineProperty(result, safeKey, { value: SENSITIVE_FIELD.test(key) ? '[已隐藏敏感字段]' : visit(child, depth + 1, dynamicKeys || key === 'arguments'),
        enumerable: true, configurable: true, writable: true })
    }
    return result
  }
  return visit(value) as T
}

/** 只作用于展示/日志副本；不改模型输入及判分证据。 */
export function logRedactor(models: Array<Pick<ModelConfig, 'apiKey' | 'headers'>>): (value: string) => string {
  const secrets = [...new Set(models.flatMap(model => [model.apiKey,
    ...Object.entries(model.headers ?? {}).filter(([key, value]) => typeof value === 'string' && /authorization|cookie|key|token|secret|password/i.test(key))
      .flatMap(([, value]) => [value, value.replace(/^(?:Bearer|Basic)\s+/i, '')]),
  ]).filter((value): value is string => typeof value === 'string' && Boolean(value))
    .flatMap(value => [value, value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (token, name) => process.env[name] ?? token)]).filter(Boolean))]
    .sort((a, b) => b.length - a.length)
    .map(value => ({ value, word: /^[A-Za-z0-9_]{1,7}$/.test(value)
      ? new RegExp('(?<![A-Za-z0-9_])' + value + '(?![A-Za-z0-9_])', 'g') : undefined }))
  return value => {
    let text = value
    for (const { value: secret, word } of secrets) {
      if (text.includes(secret)) text = word ? text.replace(word, '[已隐藏密钥]') : text.replaceAll(secret, '[已隐藏密钥]')
    }
    text = text.replace(SENSITIVE_JSON, '$1"[已隐藏敏感字段]"')
    return stripVTControlCharacters(text).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
  }
}

export function reasoningForLog(value: string | null | undefined, redact: (text: string) => string): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined
  const text = redact(value)
  return text.length > TEXT_LIMIT ? text.slice(0, TEXT_LIMIT) + '\n…（推理说明过长，已截断）' : text
}

export function createEventLog(file: string, runId: string, models: ModelConfig[], logger: Logger,
  onEvent?: (event: RunEvent) => void, startSequence = 0) {
  const redact = logRedactor(models)
  let sequence = Math.max(0, Math.floor(startSequence))
  let pending = Promise.resolve()
  let writeFailed = false
  return {
    redact,
    get seq() { return sequence },
    emit(input: RunEventInput) {
      const event: RunEvent = { ...input, seq: ++sequence, runId, at: new Date().toISOString() }
      // 每个事件限制总文本量，避免巨大工具输出拖慢轮询和撑满内存。
      let remaining = 24_000
      for (const key of Object.keys(event) as Array<keyof RunEvent>) {
        const value = event[key]
        if (typeof value !== 'string') continue
        if (['kind', 'at', 'runId'].includes(key)) continue
        const safe = redact(value)
        const detail = ['message', 'arguments', 'content', 'error'].includes(key)
        const limit = detail ? Math.max(0, Math.min(TEXT_LIMIT, remaining)) : 1000
        const clipped = safe.length > limit
        Object.assign(event, { [key]: clipped ? safe.slice(0, limit) + '\n…（日志内容已截断）' : safe })
        if (clipped) event.truncated = true
        if (detail) remaining -= Math.min(safe.length, limit)
      }
      const line = JSON.stringify(event) + '\n'
      pending = pending.then(() => appendFile(file, line, 'utf8')).catch(error => {
        if (!writeFailed) logger.warn(`执行日志写入失败：${redact(String(error))}；网页仍显示已接收的事件`)
        writeFailed = true
      })
      onEvent?.(event)
      const context = `${event.modelId} / ${event.taskId} / 采样 ${event.attempt}/${event.attempts}${event.round ? ` / 第 ${event.round} 轮` : ''}`
      const detail = event.arguments ?? event.content ?? event.error
      logger.plain(`  [${event.at}] ${context} · ${event.message}${event.durationMs === undefined ? '' : ` (${event.durationMs}ms)`}` +
        (detail ? `\n    ${detail.replace(/\s+/g, ' ').slice(0, 240)}${detail.length > 240 ? '…（详见执行日志）' : ''}` : ''))
      return pending
    },
    async flush() { await pending },
  }
}
