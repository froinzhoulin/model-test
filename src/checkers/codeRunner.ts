import { fileURLToPath } from 'node:url'
import { runSandbox } from './processRunner.ts'

export interface SandboxResult {
  passed: number
  total: number
  failures: Array<{ name: string; message: string }>
  error?: string
  logs: string[]
}
const failed = (error: string): SandboxResult => ({ passed: 0, total: 0, failures: [], logs: [], error })

/** Resource-bounded subprocess; no keys or parent environment are forwarded. */
export async function runJsTests(code: string, testSource: string, timeoutMs = 5000, signal?: AbortSignal): Promise<SandboxResult> {
  const worker = fileURLToPath(new URL('./js-worker.mjs', import.meta.url))
  const child = await runSandbox(process.execPath, [
    '--permission', '--allow-fs-read=' + worker, '--max-old-space-size=128', worker,
  ], { input: JSON.stringify({ code, testSource, timeoutMs, memoryMiB: 128 }),
    timeoutMs: timeoutMs * 2 + 2000, memoryMiB: 128, signal,
  })
  if (child.error || child.status !== 0) return failed('JavaScript 隔离执行失败或超时: ' + (child.error?.message ?? child.stderr.slice(0, 400)))
  try { return JSON.parse(child.stdout) as SandboxResult } catch { return failed('JavaScript 隔离进程没有返回有效结果') }
}

export interface PythonCase { name: string; args: unknown[]; expected: unknown }

export { findPython, runPythonTests } from './python-wasi.ts'
