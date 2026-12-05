/**
 * 本地预览服务器（开发辅助，不属于评测产品本身）。
 *
 * 用法：
 *   node scripts/serve-report.ts [根目录] [端口]
 *
 * 默认把 reports/ 目录用 HTTP 暴露出来，方便在浏览器里点开报告。
 * `/` 会自动跳到最近一次运行的全量报告。
 */
import http from 'node:http'
import { readFile, readdir, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'

const root = path.resolve(process.argv[2] ?? 'reports')
const port = Number(process.argv[3] ?? 43130)
const host = '127.0.0.1'

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jsonl': 'text/plain; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
}

/** 最近一次运行目录（按目录名排序，带 -2 后缀的排在后面）。 */
async function latestRun(): Promise<string | null> {
  if (!existsSync(root)) return null
  const entries = (await readdir(root, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).sort()
  return entries.length ? entries[entries.length - 1] : null
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

async function listing(dir: string, urlPath: string): Promise<string> {
  const entries = (await readdir(dir, { withFileTypes: true }))
    .filter((e) => e.isDirectory() || /\.(html|json|jsonl)$/.test(e.name))
    .sort((a, b) => (a.isDirectory() === b.isDirectory() ? a.name.localeCompare(b.name) : a.isDirectory() ? -1 : 1))

  const items = entries
    .map((e) => {
      const href = `${urlPath.replace(/\/$/, '')}/${encodeURIComponent(e.name)}${e.isDirectory() ? '/' : ''}`
      return `<li><a href="${href}">${escapeHtml(e.name)}${e.isDirectory() ? '/' : ''}</a></li>`
    })
    .join('')

  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>报告预览</title>
<style>
body{font:14px/1.6 "Segoe UI",system-ui,sans-serif;margin:40px auto;max-width:760px;color:#111820;background:#EAEEF1}
h1{font-size:20px;border-bottom:2px solid #111820;padding-bottom:8px}
code{font-family:Consolas,monospace;font-size:12px;color:#46545F}
ul{list-style:none;padding:0}
li{padding:6px 0;border-bottom:1px solid #D4DAE0}
a{color:#0A6C8C;text-decoration:none}
a:hover{text-decoration:underline}
</style></head><body>
<h1>报告预览</h1>
<p><code>${escapeHtml(urlPath)}</code></p>
<ul>${items}</ul>
</body></html>`
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', `http://${host}:${port}`)
    let rel = decodeURIComponent(url.pathname)

    if (rel === '/') {
      const latest = await latestRun()
      if (!latest) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('reports/ 目录里还没有运行结果')
        return
      }
      res.writeHead(302, { location: `/${encodeURIComponent(latest)}/report.html` })
      res.end()
      return
    }

    const target = path.resolve(root, '.' + rel)
    // 目录穿越防护
    if (!target.startsWith(root)) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('禁止访问')
      return
    }

    const info = await stat(target).catch(() => null)
    if (!info) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end(`找不到 ${rel}`)
      return
    }

    if (info.isDirectory()) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(await listing(target, rel))
      return
    }

    const body = await readFile(target)
    res.writeHead(200, {
      'content-type': MIME[path.extname(target).toLowerCase()] ?? 'application/octet-stream',
      'content-length': body.length,
      'cache-control': 'no-store',
    })
    res.end(body)
  } catch (err) {
    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
    res.end(`服务器错误: ${(err as Error).message}`)
  }
})

server.listen(port, host, () => {
  console.log(`报告预览已启动: http://${host}:${port}/`)
  console.log(`根目录: ${root}`)
})
