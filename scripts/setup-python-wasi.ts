import { mkdir, readFile, writeFile, chmod } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { zipStdlib } from './zip-stdlib.ts'
import { extractZipArchive } from './zip-extract.ts'

// Portable, project-local runtimes; no registry, PATH or system feature changes.
const root = fileURLToPath(new URL('../.runtimes/python-wasi/', import.meta.url))

const WASMTIME_50 = 'https://github.com/bytecodealliance/wasmtime/releases/download/v50.0.1'
const wasmtimeAssets: Record<string, { file: string; format: 'zip' | 'tar.xz'; executable: string; sha256: string }> = {
  'win32-x64': { file: 'wasmtime-v50.0.1-x86_64-windows.zip', format: 'zip', executable: 'wasmtime-v50.0.1-x86_64-windows/wasmtime.exe',
    sha256: 'c3646ee2de8cfcefe532e75852e1fd2728d78c3fcc43251794803a698d1c30ca' },
  'linux-x64': { file: 'wasmtime-v50.0.1-x86_64-linux.tar.xz', format: 'tar.xz', executable: 'wasmtime-v50.0.1-x86_64-linux/wasmtime',
    sha256: '685466455dd42a14774a86c36c8f2e45cbb9bd6d92a850139315df60a75498a5' },
  'linux-arm64': { file: 'wasmtime-v50.0.1-aarch64-linux.tar.xz', format: 'tar.xz', executable: 'wasmtime-v50.0.1-aarch64-linux/wasmtime',
    sha256: 'd737e077416d78fbfb0a008229ec27d6a0fd5a4924874b8c38b293c850cf4094' },
  'darwin-x64': { file: 'wasmtime-v50.0.1-x86_64-macos.tar.xz', format: 'tar.xz', executable: 'wasmtime-v50.0.1-x86_64-macos/wasmtime',
    sha256: 'ea1818fa8cbb51524847ab2ad22197e0051594fdc96cbd0cc2afb65832e11925' },
  'darwin-arm64': { file: 'wasmtime-v50.0.1-aarch64-macos.tar.xz', format: 'tar.xz', executable: 'wasmtime-v50.0.1-aarch64-macos/wasmtime',
    sha256: '960e5216c7ebd7e9b45e6561d15821b8b801b7d54aee28c7b91921aeb30c65c8' },
}
const platformKey = `${process.platform}-${process.arch}`
const wasmtime = wasmtimeAssets[platformKey]
if (!wasmtime) {
  throw new Error(`此安装脚本支持 Windows x64、Linux x64/arm64 与 macOS x64/arm64（当前 ${platformKey}）。运行时适配不能回退为宿主 Python。`)
}
const wasmtimeArchive = wasmtime.format === 'zip' ? 'wasmtime.zip' : 'wasmtime.tar.xz'
const artifacts = [
  { name: wasmtimeArchive, folder: 'engine', format: wasmtime.format,
    url: `${WASMTIME_50}/${wasmtime.file}`, sha256: wasmtime.sha256 },
  { name: 'python.zip', folder: 'python', format: 'zip' as const,
    url: 'https://github.com/brettcannon/cpython-wasi-build/releases/download/v3.15.2/python-3.15.2-wasi_sdk-33.zip',
    sha256: 'b8a63559c56760bbdc310dedb74fd69d10bcbafae26b705bea0ad353ad256888' },
]
await mkdir(root, { recursive: true })
for (const artifact of artifacts) {
  const archive = path.join(root, artifact.name)
  let bytes = existsSync(archive) ? await readFile(archive) : null
  if (!bytes || createHash('sha256').update(bytes).digest('hex') !== artifact.sha256) {
    console.log('下载并校验 ' + artifact.name)
    const response = await fetch(artifact.url, { signal: AbortSignal.timeout(120000) })
    if (!response.ok) throw new Error('运行时下载失败：HTTP ' + response.status)
    bytes = Buffer.from(await response.arrayBuffer())
    if (createHash('sha256').update(bytes).digest('hex') !== artifact.sha256) throw new Error('运行时 SHA-256 校验失败：' + artifact.name)
    await writeFile(archive, bytes)
  }
  const destination = path.join(root, artifact.folder)
  await mkdir(destination, { recursive: true })
  if (artifact.format === 'zip') {
    await extractZipArchive(bytes, destination)
  } else {
    const extracted = spawnSync('tar', ['-xf', archive, '-C', destination], { encoding: 'utf8', timeout: 120000, maxBuffer: 1024 * 1024 })
    if (extracted.error || extracted.status !== 0) throw new Error('解压失败：' + artifact.name + ' ' + (extracted.error?.message ?? extracted.stderr))
  }
  console.log('已就绪：' + artifact.folder)
}
if (process.platform !== 'win32') await chmod(path.join(root, 'engine', wasmtime.executable), 0o755)
const stdlibDir = path.join(root, 'stdlib')
await mkdir(stdlibDir, { recursive: true })
const stdlibZip = path.join(stdlibDir, 'python315.zip')
await writeFile(stdlibZip, await zipStdlib(path.join(root, 'python/lib/python3.15')))
const files = {} as Record<string, { path: string; sha256: string }>
for (const [key, relative] of Object.entries({ engine: 'engine/' + wasmtime.executable,
  module: 'python/python.wasm', stdlib: 'stdlib/python315.zip' })) {
  files[key] = { path: relative, sha256: createHash('sha256').update(await readFile(path.join(root, relative))).digest('hex') }
}
await writeFile(path.join(root, 'manifest.json'), JSON.stringify({ schemaVersion: 1, backend: 'wasmtime-wasi',
  engineVersion: '50.0.1', pythonVersion: '3.15.2', files, sources: artifacts.map(({ url, sha256 }) => ({ url, sha256 })) }, null, 2))
const { inspectPython } = await import('../src/checkers/python-wasi.ts')
const { runtime: ready, error } = await inspectPython()
if (!ready) throw new Error('运行时文件已安装，但启动验收未通过：' + error)
console.log('Python ' + ready.pythonVersion + ' / Wasmtime ' + ready.engineVersion + ' 已就绪，无需 Docker。')
