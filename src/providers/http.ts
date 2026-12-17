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
  /** 同一供应商接口（按 URL origin 归并）的最大并发请求数；未设置时不额外限制。 */
  maxConcurrent?: number
}

const MAX_RETRY_AFTER_MS = 120_000

interface GateWaiter {
  limit?: number
  signal?: AbortSignal
  onAbort?: () => void
  resolve: () => void
  reject: (reason: unknown) => void
}

interface GateState {
  active: number
  queue: GateWaiter[]
  /** 该供应商接口收到 429/503 后的共享冷却截止时间。 */
  cooldownUntil: number
  timer?: ReturnType<typeof setTimeout>
}

const gates = new Map<string, GateState>()

function gateKey(url: string): string {
  try { return new URL(url).origin } catch { return url }
}

function gateFor(url: string): GateState {
  const key = gateKey(url)
  let gate = gates.get(key)
  if (!gate) {
    gate = { active: 0, queue: [], cooldownUntil: 0 }
    gates.set(key, gate)
  }
  return gate
}

/** 仅供测试清理跨请求保留的限流状态。 */
export function resetProviderRateState(): void {
  for (const gate of gates.values()) if (gate.timer) clearTimeout(gate.timer)
  gates.clear()
}

function pump(gate: GateState): void {
  if (gate.timer) { clearTimeout(gate.timer); gate.timer = undefined }
  while (gate.queue.length) {
    const wait = gate.cooldownUntil - Date.now()
    if (wait > 0) {
      gate.timer = setTimeout(() => { gate.timer = undefined; pump(gate) }, wait)
      return
    }
    const waiter = gate.queue[0]!
    if (waiter.limit !== undefined && gate.active >= waiter.limit) return
    gate.queue.shift()
    if (waiter.signal && waiter.onAbort) waiter.signal.removeEventListener('abort', waiter.onAbort)
    gate.active += 1
    waiter.resolve()
  }
}

function acquireGate(url: string, limit: number | undefined, signal?: AbortSignal): Promise<() => void> {
  signal?.throwIfAborted()
  const gate = gateFor(url)
  return new Promise((resolve, reject) => {
    const waiter: GateWaiter = {
      limit,
      signal,
      resolve: () => resolve(() => { gate.active = Math.max(0, gate.active - 1); pump(gate) }),
      reject,
    }
    if (signal) {
      const onAbort = () => {
        const index = gate.queue.indexOf(waiter)
        if (index >= 0) gate.queue.splice(index, 1)
        reject(signal.reason ?? new Error('已取消'))
        pump(gate)
      }
      waiter.onAbort = onAbort
      signal.addEventListener('abort', onAbort, { once: true })
    }
    gate.queue.push(waiter)
    pump(gate)
  })
}

function penalizeGate(url: string, ms: number): void {
  if (!(ms > 0)) return
  const gate = gateFor(url)
  const until = Date.now() + ms
  if (until > gate.cooldownUntil) gate.cooldownUntil = until
  pump(gate)
}

/** 解析 Retry-After：支持秒数与 HTTP-date；无法解析时返回 undefined。 */
export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined
  const text = value.trim()
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const ms = Math.round(Number(text) * 1000)
    return Number.isFinite(ms) ? Math.min(MAX_RETRY_AFTER_MS, Math.max(0, ms)) : undefined
  }
  const at = Date.parse(text)
  if (!Number.isFinite(at)) return undefined
  return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, at - now))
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
 * 带超时与退避重试的 JSON POST。
 * 网络错误、429 与 5xx 视为可重试；4xx 直接抛出。
 * 429/503 会按 Retry-After 等待，并让同一供应商 origin 的其他请求共享冷却时间。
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
    let release: (() => void) | undefined
    let started = 0
    let status: number | undefined
    let errorText: string | undefined
    let retryAfterMs: number | undefined
    let cooldownMs: number | undefined
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      release = await acquireGate(url, opts.maxConcurrent, opts.signal)
      started = Date.now()
      timer = setTimeout(() => controller.abort(), opts.timeoutMs)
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
        if (retryable) {
          retryAfterMs = parseRetryAfter(res.headers.get('retry-after'))
          cooldownMs = retryAfterMs ?? Math.min(8000, 500 * 2 ** attempt)
          if (res.status === 429 || res.status === 503) penalizeGate(url, cooldownMs)
        }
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
      if (timer) clearTimeout(timer)
      release?.()
      if (started) {
        const ended = Date.now()
        try { opts.onHttpAttempt?.({ phase: 'http', startedAt: new Date(started).toISOString(),
          endedAt: new Date(ended).toISOString(), durationMs: ended - started,
          retry: attempt, ...(status === undefined ? {} : { status }), ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
          ...(errorText ? { error: errorText } : {}) }) } catch { /* timing must not affect requests */ }
      }
    }

    // Retry-After 优先；否则指数退避 + 抖动。
    const waitMs = retryAfterMs !== undefined
      ? retryAfterMs
      : Math.min(8000, 500 * 2 ** attempt) + Math.floor(Math.random() * 250)
    await delay(waitMs, undefined, { signal: opts.signal })
  }

  throw lastError instanceof Error
    ? lastError
    : new ProviderError('未知请求错误')
}
