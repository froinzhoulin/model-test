import { setTimeout as delay } from 'node:timers/promises'
import { ProviderError } from './types.ts'
import type { TimingEvent } from '../types.ts'
import { fetchGuarded, HttpBoundaryError, readResponseText, MAX_RESPONSE_BYTES } from '../util/safeHttp.ts'
import { logRedactor } from '../runEvents.ts'

export interface HttpOptions {
  onHttpAttempt?: (event: TimingEvent) => void
  signal?: AbortSignal
  timeoutMs: number
  maxRetries: number
  /** 返回 429/5xx 时是否重试，默认 true。 */
  retryOnStatus?: boolean
}


/**
 * fetch 抛出的 TypeError 只有一个笼统的 "fetch failed"，
 * 真正的原因（ECONNREFUSED / ENOTFOUND / 证书错误）在 err.cause 里。
 * 把它挖出来，否则用户无法判断是地址写错还是网络不通。
 */
function describeFetchError(err: unknown): string {
  const base = err instanceof Error ? err.message : String(err)
  const cause = (err as { cause?: unknown })?.cause
  if (!cause) return base
  const code = (cause as { code?: string })?.code
  const msg = cause instanceof Error ? cause.message : String(cause)
  if (code && !msg.includes(code)) return `${base} (${code}: ${msg})`
  if (code) return `${base} (${code})`
  return `${base} (${msg})`
}

/** 去掉结尾斜杠，方便拼接路径。 */
export function trimSlash(url: string): string {
  return url.replace(/\/+$/, '')
}

/**
 * 带超时与指数退避重试的 JSON POST。
 * 网络错误、429 与 5xx 视为可重试；4xx 直接抛出。
 */
export async function postJson(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  opts: HttpOptions,
): Promise<unknown> {
  const retryOnStatus = opts.retryOnStatus ?? true
  const redact = logRedactor([{ headers }])
  let lastError: unknown

  for (let attempt = 0; attempt <= opts.maxRetries; attempt++) {
    opts.signal?.throwIfAborted()
    const started = Date.now()
    let status: number | undefined
    let errorText: string | undefined
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs)
    try {
      const res = await fetchGuarded(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
        signal: opts.signal ? AbortSignal.any([controller.signal, opts.signal]) : controller.signal,
      })
      status = res.status
      const text = await readResponseText(res, res.ok ? MAX_RESPONSE_BYTES : 64 * 1024)

      if (!res.ok) {
        const safeText = redact(text)
        const retryable = retryOnStatus && (res.status === 429 || res.status >= 500)
        const err = new ProviderError(
          `HTTP ${res.status} ${redact(res.statusText)} — ${safeText.slice(0, 400)}`,
          res.status,
          safeText.slice(0, 2000),
        )
        errorText = err.message
        if (!retryable || attempt === opts.maxRetries) throw err
        lastError = err
      } else {
        if (!text.trim()) return {}
        try {
          return JSON.parse(text)
        } catch {
          const safeText = redact(text)
          throw new ProviderError(`响应不是合法 JSON: ${safeText.slice(0, 400)}`, res.status, safeText.slice(0, 2000))
        }
      }
    } catch (err) {
      errorText = err instanceof Error ? err.message : String(err)
      opts.signal?.throwIfAborted()
      const isAbort = err instanceof Error && err.name === 'AbortError'
      if (err instanceof HttpBoundaryError) throw new ProviderError(err.message, status)
      if (err instanceof ProviderError) {
        // 可重试状态在上方只记录 lastError；抛到这里的协议错误应直接返回。
        throw err
      } else if (attempt === opts.maxRetries) {
        throw new ProviderError(
          isAbort ? `请求超时（${opts.timeoutMs}ms）` : `网络错误: ${describeFetchError(err)}`,
        )
      }
      lastError = err
    } finally {
      clearTimeout(timer)
      const ended = Date.now()
      try { opts.onHttpAttempt?.({ phase: 'http', startedAt: new Date(started).toISOString(),
        endedAt: new Date(ended).toISOString(), durationMs: ended - started,
        retry: attempt, ...(status === undefined ? {} : { status }), ...(errorText ? { error: errorText } : {}) }) } catch { /* timing must not affect requests */ }
    }

    // 指数退避 + 抖动
    await delay(Math.min(8000, 500 * 2 ** attempt) + Math.floor(Math.random() * 250), undefined, { signal: opts.signal })
  }

  throw lastError instanceof Error
    ? lastError
    : new ProviderError('未知请求错误')
}
