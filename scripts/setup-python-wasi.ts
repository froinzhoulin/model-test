import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { zipStdlib } from './zip-stdlib.ts'

// Portable, project-local runtimes; no registry, PATH or system feature changes.
const root = fileURLToPath(new URL('../.runtimes/python-wasi/', import.meta.url))
const artifacts = [
  { name: 'wasmtime.zip', folder: 'engine',
    url: 'https://github.com/bytecodealliance/wasmtime/releases/download/v50.0.1/wasmtime-v50.0.1-x86_64-windows.zip',
    sha256: 'c3646ee2de8cfcefe532e75852e1fd2728d78c3fcc43251794803a698d1c30ca' },
  { name: 'python.zip', folder: 'python',
    url: 'https://github.com/brettcannon/cpython-wasi-build/releases/download/v3.15.2/python-3.15.2-wasi_sdk-33.zip',
    sha256: 'b8a63559c56760bbdc310dedb74fd69d10bcbafae26b705bea0ad353ad256888' },
]
if (process.platform !== 'win32' || process.arch !== 'x64') {
  throw new Error('此安装脚本目前支持 Windows x64。运行时适配不能回退为宿主 Python。')
}
await mkdir(root, { recursive: true })
for (const artifact of artifacts) {
  const zip = path.join(root, artifact.name)
  let bytes = existsSync(zip) ? await readFile(zip) : null
  if (!bytes || createHash('sha256').update(bytes).digest('hex') !== artifact.sha256) {
    console.log('下载并校验 ' + artifact.name)
    const response = await fetch(artifact.url, { signal: AbortSignal.timeout(120000) })
    if (!response.ok) throw new Error('运行时下载失败：HTTP ' + response.status)
    bytes = Buffer.from(await response.arrayBuffer())
    if (createHash('sha256').update(bytes).digest('hex') !== artifact.sha256) throw new Error('运行时 SHA-256 校验失败：' + artifact.name)
    await writeFile(zip, bytes)
  }
  const quote = (s: string) => "'" + s.replace(/'/g, "''") + "'"
  const extracted = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "$ErrorActionPreference = 'Stop'; Expand-Archive -LiteralPath " + quote(zip) + ' -DestinationPath ' + quote(path.join(root, artifact.folder)) + ' -Force'],
  { encoding: 'utf8', windowsHide: true, timeout: 60000, maxBuffer: 1024 * 1024 })
  if (extracted.error || extracted.status !== 0) throw new Error('解压失败：' + artifact.name + ' ' + (extracted.error?.message ?? extracted.stderr))
  console.log('已就绪：' + artifact.folder)
}
const stdlibDir = path.join(root, 'stdlib')
await mkdir(stdlibDir, { recursive: true })
const stdlibZip = path.join(stdlibDir, 'python315.zip')
await writeFile(stdlibZip, await zipStdlib(path.join(root, 'python/lib/python3.15')))
const files = {} as Record<string, { path: string; sha256: string }>
for (const [key, relative] of Object.entries({ engine: 'engine/wasmtime-v50.0.1-x86_64-windows/wasmtime.exe',
  module: 'python/python.wasm', stdlib: 'stdlib/python315.zip' })) {
  files[key] = { path: relative, sha256: createHash('sha256').update(await readFile(path.join(root, relative))).digest('hex') }
}
await writeFile(path.join(root, 'manifest.json'), JSON.stringify({ schemaVersion: 1, backend: 'wasmtime-wasi',
  engineVersion: '50.0.1', pythonVersion: '3.15.2', files, sources: artifacts.map(({ url, sha256 }) => ({ url, sha256 })) }, null, 2))
const { inspectPython } = await import('../src/checkers/python-wasi.ts')
const { runtime: ready, error } = await inspectPython()
if (!ready) throw new Error('运行时文件已安装，但启动验收未通过：' + error)
console.log('Python ' + ready.pythonVersion + ' / Wasmtime ' + ready.engineVersion + ' 已就绪，无需 Docker。')
