import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { readFile, mkdir, access, rename, unlink, readdir, stat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

interface ChildResult { stdout: string; stderr: string; status: number | null; error?: Error }
interface ChildOptions { input: string; timeoutMs: number; memoryMiB: number; signal?: AbortSignal }
const env = () => process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}
const MAX_IO = 1024 * 1024

/** 当前平台使用的隔离后端名称；同时写入运行快照用于可追溯。 */
export function sandboxBackend(platform = process.platform, arch = process.arch): string {
  if (platform === 'win32') return arch === 'x64' ? 'windows-job-node-permission-vm' : 'unavailable'
  if (platform === 'linux' || platform === 'darwin') return 'posix-rss-node-permission-vm'
  return 'unavailable'
}

/** Linux 读取 /proc，macOS 使用 ps；仅用于 POSIX 上的父进程常驻内存监控。 */
function residentBytes(pid: number): number | undefined {
  if (process.platform === 'linux') {
    try {
      const status = readFileSync(`/proc/${pid}/status`, 'utf8')
      const match = status.match(/^VmRSS:\s+(\d+)\s+kB$/m)
      return match ? Number(match[1]) * 1024 : undefined
    } catch { return undefined }
  }
  if (process.platform === 'darwin') {
    try {
      const result = spawnSync('/bin/ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8', timeout: 1000, windowsHide: true })
      const kb = Number(result.stdout.trim())
      return Number.isFinite(kb) && kb > 0 ? kb * 1024 : undefined
    } catch { return undefined }
  }
  return undefined
}

/** No shell, inherited credentials or unbounded output; cancellation waits for process exit. */
function execute(file: string, args: string[], options: ChildOptions): Promise<ChildResult> {
  return new Promise(resolve => {
    const posix = process.platform !== 'win32'
    const child = spawn(file, args, { windowsHide: true, env: env(), stdio: ['pipe', 'pipe', 'pipe'], ...(posix ? { detached: true } : {}) })
    const out: Buffer[] = [], err: Buffer[] = []
    let bytes = 0, error: Error | undefined
    const stop = (reason: Error) => {
      error ??= reason
      if (posix && child.pid) {
        // POSIX 上以下 detached 创建进程组，连同可能派生的子进程一起终止。
        try { process.kill(-child.pid, 'SIGKILL') }
        catch { try { child.kill('SIGKILL') } catch { /* 进程可能已退出 */ } }
      } else {
        try { child.kill('SIGKILL') } catch { /* 进程可能已退出 */ }
      }
    }
    const timer = setTimeout(() => stop(new Error('沙箱执行超时')), Math.max(1, options.timeoutMs))
    let monitor: ReturnType<typeof setInterval> | undefined
    if (posix) {
      // Windows 由 Job Object 限制提交内存；Linux/macOS 由父进程定期检查子进程 RSS。
      monitor = setInterval(() => {
        if (!child.pid) return
        const rss = residentBytes(child.pid)
        if (rss !== undefined && rss > options.memoryMiB * 1024 * 1024) {
          stop(new Error(`沙箱内存超过 ${options.memoryMiB} MiB 上限`))
        }
      }, 50)
      monitor.unref?.()
    }
    const aborted = () => stop(new Error('沙箱执行已取消'))
    options.signal?.addEventListener('abort', aborted, { once: true })
    if (options.signal?.aborted) aborted()
    const capture = (target: Buffer[]) => (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes > MAX_IO) stop(new Error('沙箱输出超过 1 MiB 上限 (ENOBUFS)'))
      else target.push(chunk)
    }
    child.stdout.on('data', capture(out)); child.stderr.on('data', capture(err))
    child.on('error', reason => { error ??= reason })
    child.stdin.on('error', () => {})
    child.on('close', status => {
      clearTimeout(timer); if (monitor) clearInterval(monitor)
      options.signal?.removeEventListener('abort', aborted)
      resolve({ stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), status, error })
    })
    child.stdin.end(options.input)
  })
}

let hostPromise: Promise<string> | undefined
async function windowsHost(): Promise<string> {
  if (!hostPromise) hostPromise = (async () => {
    const source = fileURLToPath(new URL('./windows-job.cs', import.meta.url))
    const digest = createHash('sha256').update(await readFile(source)).digest('hex').slice(0, 16)
    const root = fileURLToPath(new URL('../../.runtimes/windows-sandbox/', import.meta.url))
    const host = path.join(root, `job-host-${digest}.exe`)
    try { await access(host); return host } catch { /* compile trusted source once */ }
    await mkdir(root, { recursive: true })
    const compiler = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
    const temporary = path.join(root, `build-${randomUUID()}.exe`)
    try {
      const result = await execute(compiler, ['/nologo', '/optimize+', '/target:exe', '/platform:x64', '/out:' + temporary, source],
        { input: '', timeoutMs: 30_000, memoryMiB: 128 })
      if (result.error || result.status !== 0) throw Error('无法准备 Windows 内存隔离器：' + (result.error?.message ?? result.stdout + result.stderr).slice(0, 800))
      try { await rename(temporary, host) } catch (error) { try { await access(host) } catch { throw error } }
      // Old helper versions are disposable; current and recently used versions remain intact.
      for (const entry of await readdir(root, { withFileTypes: true })) {
        if (!entry.isFile() || !/^job-host-[a-f0-9]{16}\.exe$/.test(entry.name) || entry.name === path.basename(host)) continue
        const old = path.join(root, entry.name)
        if (Date.now() - (await stat(old)).mtimeMs > 30 * 86400_000) await unlink(old).catch(() => {})
      }
      return host
    } finally { await unlink(temporary).catch(() => {}) }
  })().catch(error => { hostPromise = undefined; throw error })
  return hostPromise
}

// CPU graders have a separate queue; a large model concurrency cannot spawn dozens of sandboxes.
let running = 0
const waiters: Array<() => void> = []
async function acquire(signal?: AbortSignal) {
  signal?.throwIfAborted()
  if (running < 2) { running++; return }
  await new Promise<void>((resolve, reject) => {
    const ready = () => { signal?.removeEventListener('abort', abort); resolve() }
    const abort = () => { const i = waiters.indexOf(ready); if (i >= 0) waiters.splice(i, 1); reject(signal?.reason ?? Error('已取消')) }
    waiters.push(ready); signal?.addEventListener('abort', abort, { once: true })
  })
}
function release() { const next = waiters.shift(); if (next) next(); else running-- }

let readiness: Promise<{ available: boolean; error?: string }> | undefined
/** Check isolation before sending paid coding requests; never silently run without a sandbox. */
export function inspectSandbox(): Promise<{ available: boolean; error?: string }> {
  return readiness ??= (async () => {
    const backend = sandboxBackend()
    if (backend === 'unavailable') return { available: false, error: `进程隔离支持 Windows x64、Linux 与 macOS（当前 ${process.platform} ${process.arch}）` }
    try {
      if (process.platform === 'win32') {
        const host = await windowsHost()
        const result = await execute(host, [String(128 * 1024 * 1024), process.execPath, '--permission', '--max-old-space-size=64', '-e', 'process.stdout.write("ready")'],
          { input: '', timeoutMs: 5000, memoryMiB: 128 })
        if (result.error || result.status !== 0 || result.stdout !== 'ready') throw Error(result.error?.message ?? result.stderr.slice(0, 500))
        return { available: true }
      }
      // POSIX 探针：确认 Node 权限模型确实拒绝读取未授权文件，而不是静默降级。
      const probeTarget = fileURLToPath(new URL('./js-worker.mjs', import.meta.url))
      const probe = `const fs=process.getBuiltinModule('node:fs');let blocked=false;try{fs.readFileSync(${JSON.stringify(probeTarget)});}catch{blocked=true;}process.stdout.write(blocked?'ready':'unsafe')`
      const result = await execute(process.execPath, ['--permission', '--max-old-space-size=64', '-e', probe],
        { input: '', timeoutMs: 5000, memoryMiB: 128 })
      if (result.error || result.status !== 0 || result.stdout !== 'ready') {
        throw Error(result.error?.message ?? (result.stdout === 'unsafe' ? 'Node 权限模型未阻止未授权文件读取' : result.stderr.slice(0, 500)))
      }
      return { available: true }
    } catch (error) { readiness = undefined; return { available: false, error: (error as Error).message } }
  })()
}

export async function runSandbox(file: string, args: string[], options: ChildOptions): Promise<ChildResult> {
  if (Buffer.byteLength(options.input) > MAX_IO) return { stdout: '', stderr: '', status: null, error: Error('沙箱输入超过 1 MiB 上限') }
  let acquired = false
  try {
    await acquire(options.signal); acquired = true
    const backend = sandboxBackend()
    if (backend === 'unavailable') throw Error('当前平台尚未配置进程隔离器，已拒绝执行模型代码')
    options.signal?.throwIfAborted()
    if (process.platform === 'win32') {
      const host = await windowsHost()
      return await execute(host, [String(options.memoryMiB * 1024 * 1024), file, ...args], options)
    }
    return await execute(file, args, options)
  } catch (error) { return { stdout: '', stderr: '', status: null, error: error instanceof Error ? error : Error(String(error)) } }
  finally { if (acquired) release() }
}
