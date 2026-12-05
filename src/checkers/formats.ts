/** Strict parsing for tasks that explicitly prohibit surrounding prose/fences. */
export function parseStrictJson(text: string): { ok: true; value: unknown } | { ok: false; error: string } {
  try { return { ok: true, value: JSON.parse(text) } }
  catch { return { ok: false, error: '输出必须完整地构成一个 JSON 值，不能包含说明或代码围栏' } }
}

/** RFC-style CSV: quotes only at field start; quoted fields retain every character. */
export function parseCsv(text: string): { ok: true; rows: string[][] } | { ok: false; error: string } {
  const rows: string[][] = []
  let row: string[] = [], cell = '', state: 'start' | 'plain' | 'quoted' | 'closed' = 'start'
  const field = () => { row.push(cell); cell = ''; state = 'start' }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (state === 'quoted') {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++ } else state = 'closed'
      } else cell += ch
      continue
    }
    if (ch === ',') { field(); continue }
    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] !== '\n') return { ok: false, error: 'CSV 孤立回车' }
      if (ch === '\r') i++
      field(); rows.push(row); row = []; continue
    }
    if (ch === '"' && state === 'start') { state = 'quoted'; continue }
    if (ch === '"' || state === 'closed') return { ok: false, error: 'CSV 引号位置错误或闭引号后存在多余字符' }
    state = 'plain'; cell += ch
  }
  if (state === 'quoted') return { ok: false, error: 'CSV 双引号未闭合' }
  if (row.length || cell.length || state !== 'start') { field(); rows.push(row) }
  return { ok: true, rows }
}

/** Small, bounded XML schema parser. No DTD, external entities, or namespaces. */
export function checkRecordXml(output: string): { ok: boolean; detail: string } {
  const bad = (detail: string) => ({ ok: false, detail })
  let text = output.trim()
  // XML declaration and comments are XML syntax, not explanatory prose.
  text = text.replace(/^<\?xml\s+version=(?:"1\.0"|'1\.0')(?:\s+encoding=(?:"UTF-8"|'UTF-8'))?\s*\?>\s*/i, '')
  text = text.replace(/<!\[CDATA\[[\s\S]*?\]\]>|<!--(?:(?!--)[\s\S])*?-->/g, part => part.startsWith('<![CDATA[') ? part : '')
  const root = text.trim().match(/^<record\s*>([\s\S]*)<\/record\s*>$/)
  if (!root) return bad('必须是单一 record 根元素；不接受解释、围栏或 DTD')
  const values = new Map<string, string>()
  let body = root[1].trim()
  while (body) {
    const child = body.match(/^<(name|score)\s*>((?:<!\[CDATA\[[\s\S]*?\]\]>|[^<])*)<\/\1\s*>/)
    if (!child || values.has(child[1])) return bad('record 必须恰好包含一个 name 和一个 score，不得嵌套或重复')
    let invalid = false
    const value = child[2].replace(/<!\[CDATA\[([\s\S]*?)\]\]>|&([^;]*);|&/g, (all, cdata, entity) => {
      if (cdata !== undefined) return cdata
      const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
      if (entity in named) return named[entity]
      const code = /^#x[0-9a-f]+$/i.test(entity ?? '') ? parseInt(entity.slice(2), 16) : /^#\d+$/.test(entity ?? '') ? Number(entity.slice(1)) : NaN
      if (!Number.isInteger(code) || code <= 0 || code > 0x10ffff || code >= 0xd800 && code <= 0xdfff) { invalid = true; return '' }
      return String.fromCodePoint(code)
    })
    if (invalid || child[2].replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '').includes(']]>')) return bad('XML 字符或实体无效')
    values.set(child[1], value.trim())
    body = body.slice(child[0].length).trim()
  }
  return values.size === 2 && values.get('name') === '林晚' && values.get('score') === '92'
    ? { ok: true, detail: 'XML 结构与内容正确' } : bad('name 应为林晚、score 应为 92，且各出现一次')
}
