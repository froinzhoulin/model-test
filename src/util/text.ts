/** 文本处理工具：规范化、抽取代码/JSON、计数、相似度。 */

/** 折叠所有空白为单个空格并去除首尾空白。 */
export function normalizeWs(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** 归一化用于答案比对：全角转半角、去空白、统一大小写。 */
export function normalizeAnswer(text: string): string {
  return text
    .replace(/[！-～]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/　/g, ' ')
    .replace(/[\s\u3000]+/g, '')
    .toLowerCase()
}

/** 去掉 markdown 代码围栏，保留其中的内容。 */
export function stripFences(text: string): string {
  return text.replace(/```[^\n]*\n?/g, '').replace(/```/g, '')
}

/**
 * 抽取代码块。若模型没有使用围栏，则尝试从第一个可能的代码起点截取。
 */
export function extractCode(text: string, lang?: string): string {
  const fence = new RegExp('```(?:' + (lang ?? '[a-zA-Z0-9_+-]*') + ')\\s*\\n([\\s\\S]*?)(?:```|$)', 'g')
  const blocks: string[] = []
  let m: RegExpExecArray | null
  while ((m = fence.exec(text)) !== null) {
    blocks.push(m[1])
  }
  if (blocks.length === 1) return blocks[0].trim()

  // 多块时只保留「包含声明」的块：模型常在代码后面再贴一段用法示例，
  // 把示例一起执行可能直接抛错，反而让正确实现拿 0 分。
  if (blocks.length > 1) {
    const declared = blocks.filter((b) => /\b(function|class|def)\b/.test(b))
    return (declared.length ? declared : blocks).join('\n\n').trim()
  }

  const fenced = text.match(/```[\s\S]*?```/g)
  if (fenced && fenced.length > 0) {
    return fenced.map((b) => b.replace(/```[^\n]*\n?/g, '').replace(/```/g, '')).join('\n\n').trim()
  }

  // 无围栏：抓取第一个 function/class/const 声明之后的内容
  const start = text.search(/(function|class|const|let|var|def)\s/)
  if (start >= 0) return text.slice(start).trim()

  // 剩下的可能只是散文（模型答非所问）。当成代码返回只会换来一句
  // 莫名其妙的语法错误，不如返回空，让判定器报「未能提取到代码」。
  const body = text.trim()
  const hasKeyword = /(function|class|def\s|=>)/.test(body)
  const hasBlock = body.includes('{') && body.includes('}')
  return hasKeyword || hasBlock ? body : ''
}

/** 尝试从文本中解析出 JSON（支持 ```json 围栏与前后夹杂说明文字）。 */
export function extractJson(text: string): { ok: true; value: unknown } | { ok: false; error: string } {
  const candidates: string[] = []
  const fenced = text.match(/```(?:json)?\s*\n?([\s\S]*?)```/g)
  if (fenced) {
    for (const f of fenced) candidates.push(f.replace(/```(?:json)?\s*\n?/g, '').replace(/```/g, ''))
  }
  candidates.push(text)

  for (const c of candidates) {
    const trimmed = c.trim()
    try {
      return { ok: true, value: JSON.parse(trimmed) }
    } catch {
      // 继续尝试括号配对截取
    }
    const firstObj = trimmed.indexOf('{')
    const firstArr = trimmed.indexOf('[')
    const start = firstObj >= 0 && (firstArr < 0 || firstObj < firstArr) ? firstObj : firstArr
    if (start < 0) continue
    const open = trimmed[start]
    const close = open === '{' ? '}' : ']'
    let depth = 0
    let inStr = false
    let esc = false
    for (let i = start; i < trimmed.length; i++) {
      const ch = trimmed[i]
      if (esc) { esc = false; continue }
      if (ch === '\\') { esc = true; continue }
      if (ch === '"') { inStr = !inStr; continue }
      if (inStr) continue
      if (ch === open) depth++
      else if (ch === close) {
        depth--
        if (depth === 0) {
          try {
            return { ok: true, value: JSON.parse(trimmed.slice(start, i + 1)) }
          } catch {
            break
          }
        }
      }
    }
  }
  return { ok: false, error: '无法解析为 JSON' }
}

/** 统计英文单词数（连续字母数字视为一个词）。 */
export function countWords(text: string): number {
  const matches = text.match(/[A-Za-z0-9][A-Za-z0-9'’-]*/g)
  return matches ? matches.length : 0
}

/** 统计中文字符数。 */
export function countChineseChars(text: string): number {
  const matches = text.match(/[一-鿿]/g)
  return matches ? matches.length : 0
}

/** 提取文本中第一个数字（支持负数、小数、百分号、千分位）。 */
export function firstNumber(text: string): number | null {
  const m = text.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/)
  return m ? Number(m[0]) : null
}

/** 提取文本中最后一个数字。 */
export function lastNumber(text: string): number | null {
  const all = text.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/g)
  return all ? Number(all[all.length - 1]) : null
}

/** 提取所有数字。 */
export function allNumbers(text: string): number[] {
  const all = text.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/g)
  return all ? all.map(Number) : []
}

/**
 * 数值比较。
 * tol 一律按「绝对误差」解释（另加一个极小的相对项吸收浮点误差），
 * 不能把它当相对容差用 —— 否则 0.5 会变成 ±50%，把明显错误的答案放进来。
 */
export function numbersClose(a: number, b: number, tol = 1e-9): boolean {
  if (Number.isNaN(a) || Number.isNaN(b)) return false
  if (a === b) return true
  const diff = Math.abs(a - b)
  const epsilon = 1e-9 * Math.max(1, Math.abs(a), Math.abs(b))
  return diff <= tol + epsilon
}

/** Levenshtein 编辑距离。 */
export function levenshtein(a: string, b: string): number {
  if (a === b) return 0
  if (a.length === 0) return b.length
  if (b.length === 0) return a.length
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      cur[j] = Math.min(cur[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost)
    }
    prev = cur
  }
  return prev[b.length]
}

/** 0~1 的字符串相似度。 */
export function similarity(a: string, b: string): number {
  const x = normalizeWs(a).toLowerCase()
  const y = normalizeWs(b).toLowerCase()
  if (!x.length && !y.length) return 1
  const max = Math.max(x.length, y.length)
  return max === 0 ? 1 : 1 - levenshtein(x, y) / max
}

/** 把任意值渲染成可读字符串，缺失值显示为 (缺失) 而不是 undefined。 */
export function show(v: unknown): string {
  if (v === undefined) return '(缺失)'
  if (v === null) return 'null'
  if (typeof v === 'string') return v
  try {
    return JSON.stringify(v) ?? String(v)
  } catch {
    return String(v)
  }
}

/** 按行拆分并去掉空行与常见的列表符号。 */export function bulletLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .map((l) => l.replace(/^(?:[-*•–—]|\d+[.)])\s+/, ''))
}
