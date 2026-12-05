/** A redirect must never forward provider credentials to a different endpoint. */
export class HttpBoundaryError extends Error {}
export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024

export async function readResponseText(response: Response, limit = MAX_RESPONSE_BYTES): Promise<string> {
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel().catch(() => {})
    throw new HttpBoundaryError(`接口响应超过 ${limit} 字节上限，已停止读取`)
  }
  if (!response.body) return ''
  const reader = response.body.getReader(), decoder = new TextDecoder()
  const chunks: string[] = []
  let bytes = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > limit) throw new HttpBoundaryError(`接口响应超过 ${limit} 字节上限，已停止读取`)
      chunks.push(decoder.decode(value, { stream: true }))
    }
    chunks.push(decoder.decode())
    return chunks.join('')
  } catch (error) { await reader.cancel().catch(() => {}); throw error }
  finally { reader.releaseLock() }
}

export async function fetchGuarded(url: string, init: RequestInit): Promise<Response> {
  const endpoint = new URL(url)
  if (!['http:', 'https:'].includes(endpoint.protocol)) throw new HttpBoundaryError('模型接口只支持 HTTP 或 HTTPS')
  if (typeof init.body === 'string' && Buffer.byteLength(init.body) > 8 * 1024 * 1024) {
    throw new HttpBoundaryError('模型请求超过 8 MiB 上限，请减少上下文或工具数据')
  }
  const response = await fetch(url, { ...init, redirect: 'manual' })
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => {})
    throw new HttpBoundaryError('已阻止接口重定向，避免转发密钥；请将接口地址改为最终地址')
  }
  return response
}
