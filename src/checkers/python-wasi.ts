import { createReadStream, readFileSync } from 'node:fs'
import { readFile, realpath, stat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { runSandbox } from './processRunner.ts'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import type { PythonCase, SandboxResult } from './codeRunner.ts'

export interface PythonRuntimeInfo {
  backend: 'wasmtime-wasi'
  engineVersion: string
  pythonVersion: string
  engineSha256: string
  moduleSha256: string
  stdlibSha256: string
}
type Runtime = { info: PythonRuntimeInfo; engine: string; module: string; stdlib: string }
const defaultRoot = fileURLToPath(new URL('../../.runtimes/python-wasi/', import.meta.url))
const bootstrap = readFileSync(new URL('./python-wasi-bootstrap.py', import.meta.url), 'utf8')
const verified = new Set<string>()
const failed = (error: string): SandboxResult => ({ passed: 0, total: 0, failures: [], logs: [], error })
const hashCache = new Map<string, { stamp: string; hash: string }>()
async function hash(file: string): Promise<string> {
  const info = await stat(file), stamp = `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`
  const cached = hashCache.get(file)
  if (cached?.stamp === stamp) return cached.hash
  const digest = createHash('sha256')
  for await (const chunk of createReadStream(file)) digest.update(chunk)
  const value = digest.digest('hex')
  if (hashCache.size > 32) hashCache.clear()
  hashCache.set(file, { stamp, hash: value })
  return value
}

async function loadRuntime(root: string): Promise<Runtime | null> {
  try {
    const resolvedRoot = await realpath(root)
    const manifest = JSON.parse(await readFile(path.join(resolvedRoot, 'manifest.json'), 'utf8'))
    if (manifest.schemaVersion !== 1 || manifest.backend !== 'wasmtime-wasi' ||
        manifest.engineVersion !== '50.0.1' || manifest.pythonVersion !== '3.15.2') return null
    const files: Record<string, string> = {}
    for (const key of ['engine', 'module', 'stdlib']) {
      const item = manifest.files?.[key]
      if (!item || typeof item.path !== 'string' || !/^[a-f0-9]{64}$/.test(item.sha256)) return null
      const file = await realpath(path.resolve(resolvedRoot, item.path))
      const relative = path.relative(resolvedRoot, file)
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || !(await stat(file)).isFile() || await hash(file) !== item.sha256) return null
      files[key] = file
    }
    if (path.basename(files.stdlib) !== 'python315.zip') return null
    return { engine: files.engine, module: files.module, stdlib: files.stdlib,
      info: { backend: 'wasmtime-wasi', engineVersion: manifest.engineVersion, pythonVersion: manifest.pythonVersion,
        engineSha256: manifest.files.engine.sha256, moduleSha256: manifest.files.module.sha256, stdlibSha256: manifest.files.stdlib.sha256 } }
  } catch { return null }
}

function execute(runtime: Runtime, code: string, args: unknown[], timeoutMs: number, signal?: AbortSignal) {
  // Only the standard-library directory is exposed during trusted bootstrap.
  // The bootstrap loads that archive into memory and closes all directory FDs
  // BEFORE exec(model_code). No network, environment, subprocesses or host files.
  return runSandbox(runtime.engine, ['run', '-C', 'cache=n,compiler=winch',
    '-W', 'max-memory-size=134217728,threads=n,shared-memory=n,timeout=' + Math.max(1, Math.floor(timeoutMs)) + 'ms',
    '-S', 'inherit-network=n,tcp=n,udp=n,http=n,allow-ip-name-lookup=n,inherit-env=n,threads=n,hostcall-fuel=33554432',
    '--dir', path.dirname(runtime.stdlib) + '::/usr/local/lib', runtime.module, '-I', '-S', '-B', '-c', bootstrap],
  { input: JSON.stringify({ code, args }), timeoutMs: Math.max(1, Math.floor(timeoutMs)), memoryMiB: 384, signal })
}

/** Availability means verified files AND an actual, capability-revoked Python startup. */
export async function inspectPython(root = defaultRoot): Promise<{ runtime: PythonRuntimeInfo | null; error?: string }> {
  const runtime = await loadRuntime(root)
  if (!runtime) return { runtime: null, error: '运行时文件缺失、版本不支持或 SHA-256 校验失败' }
  const fingerprint = JSON.stringify([runtime.engine, runtime.module, runtime.stdlib, runtime.info])
  if (!verified.has(fingerprint)) {
    const probe = await execute(runtime, 'import sys\ndef sort_versions(): return [sys.platform, sys.version_info[:3]]', [], 10000)
    if (probe.error || probe.status !== 0) return { runtime: null,
      error: (probe.error?.message ?? probe.stderr).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').slice(-2000) || '启动进程异常退出' }
    try {
      if (JSON.stringify(JSON.parse(probe.stdout)) !== '["wasi",[3,15,2]]') return { runtime: null, error: '运行时返回了非预期平台或 Python 版本' }
    } catch { return { runtime: null, error: '启动探针没有返回有效 JSON' } }
    verified.add(fingerprint)
  }
  return { runtime: runtime.info }
}

export async function findPython(root = defaultRoot): Promise<PythonRuntimeInfo | null> {
  return (await inspectPython(root)).runtime
}

/** Expected answers stay in the Node parent; each case gets a fresh WASM process. */
export async function runPythonTests(code: string, cases: PythonCase[], timeoutMs = 8000, runtimeRoot = defaultRoot, signal?: AbortSignal): Promise<SandboxResult> {
  if (!await findPython(runtimeRoot)) return failed('Python 安全执行不可用：请先运行 npm run setup:python；无需 Docker，不回退到宿主 Python')
  const runtime = await loadRuntime(runtimeRoot)
  if (!runtime) return failed('Python 安全执行不可用：运行时文件校验失败，请重新运行 npm run setup:python')
  const failures: SandboxResult['failures'] = []
  const deadline = Date.now() + timeoutMs
  for (const test of cases) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) return failed('Python WASI 执行超时')
    const child = await execute(runtime, code, test.args, remaining, signal)
    if (child.error || child.status !== 0) {
      const detail = (child.error?.message ?? child.stderr).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').slice(-500)
      return failed('Python WASI 执行失败或超时：' + detail)
    }
    try {
      if (JSON.stringify(JSON.parse(child.stdout)) !== JSON.stringify(test.expected)) failures.push({ name: test.name, message: '函数返回值与预期不一致' })
    } catch { failures.push({ name: test.name, message: '函数没有返回有效 JSON 值' }) }
  }
  return { passed: cases.length - failures.length, total: cases.length, failures, logs: [] }
}
