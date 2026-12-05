/**
 * 答案协议与等价判定。
 *
 * 背景：原来的判定器靠「输出文本里是否出现某个字符串」判分，
 * 于是「答案不是 2/5，而是 3/10」也会被判满分 —— 这是子串匹配的典型失效模式。
 *
 * 这一层把「模型答了什么」拆成四步：
 *   1. 定位答案片段：协议行（`答案：X`）> 最后一行 > 全文；
 *   2. 归一化：LaTeX、全角、千分位、常见写法；
 *   3. 语义化切分：按小句切开，判断每个候选项是被肯定还是被否定；
 *   4. 等价比对：数值比数值，文本比文本，而不是比字面量。
 */

import { numbersClose } from '../util/text.ts'

/* ------------------------------------------------------------------ */
/* 归一化                                                              */
/* ------------------------------------------------------------------ */

/** 全角字符转半角（！-～ 覆盖全角字母、数字与标点）。 */
export function toHalfWidth(text: string): string {
  return text.replace(/[！-～]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
}

/**
 * 把数学写法归一化成普通文本：
 * `\frac{2}{5}` → `2/5`，`\left( \right)` → `()`，`15\%` → `15%`，`$x$` → `x`。
 */
export function normalizeMathText(text: string): string {
  let s = toHalfWidth(text)
  s = s.replace(/\\left|\\right/g, '')
  s = s.replace(/\\[!,;:]/g, '')
  s = s.replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '$1/$2')
  s = s.replace(/\\[dt]?frac\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/g, '$1/$2')
  s = s.replace(/\\text\s*\{([^{}]*)\}/g, '$1')
  s = s.replace(/\\mathrm\s*\{([^{}]*)\}/g, '$1')
  s = s.replace(/\\(?:cdot|times)/g, '*').replace(/\\div/g, '/')
  s = s.replace(/\\%/g, '%')
  s = s.replace(/\\([{}])/g, '$1')
  s = s.replace(/\\\(?/g, '').replace(/\\\)?/g, '')
  s = s.replace(/\\\[/g, '').replace(/\\\]/g, '')
  s = s.replace(/\$/g, '')
  s = s.replace(/ /g, ' ')
  return s
}

/** 去掉空白与标点，只留下可比较的「词」。 */
export function normalizeAnswerText(text: string): string {
  return toHalfWidth(text)
    .replace(/[\s　]+/g, '')
    .replace(/[，。、；：？！“”‘’（）《》〈〉【】〔〕…—－·「」『』〔〕]/g, '')
    .replace(/[.,;:!?"'`~@#$%^&*_+=|\\/]/g, '')
    .toLowerCase()
}

/* ------------------------------------------------------------------ */
/* 答案片段定位                                                        */
/* ------------------------------------------------------------------ */

export type AnswerSource = 'protocol' | 'last-line' | 'full'

export interface AnswerSegment {
  /** 用于判定的文本片段。 */
  text: string
  /** 片段来源：协议行 / 最后一行 / 全文。 */
  source: AnswerSource
}

/** 协议标签：`答案：X`、`最终答案: X`、`Answer: X`、`答案是 X`。 */
const PROTOCOL_RE =
  /(?:最终答案|最终结论|答案|结论|答|answer|final\s*answer|result)\s*(?:是|为|[:：=＝])\s*(.+)$/i

/** 去掉 markdown 强调符号，方便识别 `**答案**：X`。 */
function stripEmphasis(line: string): string {
  return line.replace(/\*\*|__|`/g, '')
}

/**
 * 定位答案片段。
 * 优先取最后一条协议行（模型常常先在中间给一次结论、最后再修正一次）；
 * 没有协议时退回最后一行非空内容；再没有就用全文。
 */
export function extractAnswerSegment(text: string): AnswerSegment {
  const lines = text.split(/\r?\n/)

  for (let i = lines.length - 1; i >= 0; i--) {
    const line = stripEmphasis(lines[i])
    const m = line.match(PROTOCOL_RE)
    if (m) {
      const value = m[1].trim()
      if (value) return { text: value, source: 'protocol' }
    }
  }

  for (let i = lines.length - 1; i >= 0; i--) {
    const t = lines[i].trim()
    if (t) return { text: t, source: 'last-line' }
  }

  return { text: text.trim(), source: 'full' }
}

/* ------------------------------------------------------------------ */
/* 否定 / 纠正 / 不确定                                                */
/* ------------------------------------------------------------------ */

/** 否定标记：出现后，其后的候选项视为被否定。长标记必须排在短标记前面。 */
const NEGATION_MARKERS = [
  '而不是',
  '不是',
  '并非',
  '而非',
  '不为',
  '不等于',
  '不正确',
  '不成立',
  '无效',
  '不对',
  '算错',
  '有误',
  '错了',
  '错误',
  'incorrect',
  'wrong',
  'not',
  'no',
]

/** 纠正标记：出现后，其后的候选项重新算作肯定（`…，而是 X`）。 */
const CORRECTION_MARKERS = ['而是', '实际上', '其实', 'actually', 'instead']

/** 不确定标记：模型自己都不确定时不该算作答对。 */
const UNCERTAIN_MARKERS = ['可能', '也许', '或许', '大概', '大约', '不确定', '无法确定', '猜测', '我猜', '似乎', 'maybe', 'probably', 'perhaps', 'possibly', 'uncertain']

/** 跟在数字后面、表示「这个数字是错的」的尾巴。 */
const WRONG_TAIL = [
  /(?:不是|并非)\s*(?:答案|正确|对|是|了|值)/,
  /(?:错误|错了|有误|不正确|不对|算错)/,
]

/** 小句分隔符。 */
const CLAUSE_SPLIT = /[，,。；;、！？!?\n]/

/** 按小句切分。 */
export function splitClauses(text: string): string[] {
  return text
    .split(CLAUSE_SPLIT)
    .map((s) => s.trim())
    .filter(Boolean)
}

/** 在位置 i 处匹配标记；英文标记要求词边界，避免 `no` 命中 `notebook`。 */
function matchMarker(text: string, i: number, markers: string[]): string | null {
  for (const m of markers) {
    if (text.slice(i, i + m.length).toLowerCase() !== m) continue
    if (/^[a-z]/i.test(m)) {
      const prev = i > 0 ? text[i - 1] : ''
      const next = text[i + m.length] ?? ''
      if (/[\w]/.test(prev) || /[\w]/.test(next)) continue
    }
    return m
  }
  return null
}

function hasMarker(text: string, markers: string[]): boolean {
  for (let i = 0; i < text.length; i++) {
    if (matchMarker(text, i, markers)) return true
  }
  return false
}

/** 该小句是否被否定（出现过否定标记）。 */
export function isNegatedClause(clause: string): boolean {
  return hasMarker(clause, NEGATION_MARKERS)
}

/** 该小句是否带有不确定语气。 */
export function isUncertainClause(clause: string): boolean {
  return hasMarker(clause, UNCERTAIN_MARKERS)
}

/* ------------------------------------------------------------------ */
/* 数值候选项                                                          */
/* ------------------------------------------------------------------ */

export interface NumericCandidate {
  /** 归一化后的数值（百分号已折算、分数已相除）。 */
  value: number
  /** 原始写法里是否带百分号。 */
  isPercent: boolean
  /** 是否处于否定语境。 */
  negated: boolean
  /** 是否带有不确定语气。 */
  uncertain: boolean
  /** 原始片段。 */
  raw: string
}

/** 数字匹配：整数、小数、千分位、分数、百分数。 */
const NUM_RE =
  /(?<![\w.\-])([+-]?(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?)(?:\s*\/\s*([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?))?\s*(%)?(?![\d.eE])/g

/**
 * 抽取文本里的数值候选项，并标注每个候选项的肯定 / 否定 / 不确定状态。
 *
 * 否定判定同时覆盖两种语序：
 *   - 「不是 1910，而是 2000」→ 否定标记在数字**之前**；
 *   - 「1910 不是答案」→ 否定标记在数字**之后**。
 */
export function extractNumericCandidates(text: string): NumericCandidate[] {
  const s = normalizeMathText(text)
  if (!s.trim()) return []

  // ---- 逐位置记录「此处是否处于否定语境」 ----
  const negatedAt = new Array<boolean>(s.length).fill(false)
  const uncertainAt = new Array<boolean>(s.length).fill(false)
  let negated = false
  let uncertain = false
  let i = 0
  while (i < s.length) {
    const neg = matchMarker(s, i, NEGATION_MARKERS)
    if (neg) {
      negated = true
      uncertain = false
      i += neg.length
      continue
    }
    const cor = matchMarker(s, i, CORRECTION_MARKERS)
    if (cor) {
      negated = false
      i += cor.length
      continue
    }
    const unc = matchMarker(s, i, UNCERTAIN_MARKERS)
    if (unc) {
      uncertain = true
      i += unc.length
      continue
    }
    negatedAt[i] = negated
    uncertainAt[i] = uncertain
    i++
  }

  const out: NumericCandidate[] = []
  const re = new RegExp(NUM_RE.source, 'g')
  let m: RegExpExecArray | null
  while ((m = re.exec(s)) !== null) {
    const [whole, headNum, den, pct] = m
    const head = m.index
    const end = head + whole.length

    const base = Number(headNum.replace(/,/g, ''))
    if (!Number.isFinite(base)) continue
    const headText = headNum

    let value = base
    let isPercent = false
    if (den !== undefined) {
      const d = Number(den)
      if (!Number.isFinite(d) || d === 0) continue
      value = base / d
    }
    if (pct) {
      value /= 100
      isPercent = true
    }

    // 否定标记在数字之后：「1910 不是答案」
    let negatedByTail = false
    const tailRaw = s.slice(end, end + 14)
    const tail = tailRaw.split(CLAUSE_SPLIT)[0]
    if (tail && WRONG_TAIL.some((re2) => re2.test(tail))) negatedByTail = true

    out.push({
      value,
      isPercent,
      negated: negatedAt[head] || negatedByTail,
      uncertain: uncertainAt[head],
      raw: headText + (den !== undefined ? `/${den}` : '') + (pct ?? ''),
    })
    if (m.index === re.lastIndex) re.lastIndex++
  }
  return out
}

/* ------------------------------------------------------------------ */
/* 期望值解析与等价判定                                                */
/* ------------------------------------------------------------------ */

export interface ExpectedNumber {
  /** 期望值的规范形式。 */
  value: number
  /** 可接受的等价写法（数值层面）。 */
  variants: number[]
  /** 是否允许「百分之几」的写法。 */
  allowPercent: boolean
}

/**
 * 解析期望答案。
 * 数字 → 只有它自己；`0.4` 与 `2/5` 这类比值允许 `40%` 写法；`40%` 也允许裸写的 `40`。
 */
export function parseExpectedNumber(expected: number | string): ExpectedNumber {
  if (typeof expected === 'number') {
    const value = expected
    return {
      value,
      variants: [value],
      // 小于 1 的数按概率处理，允许写成百分数
      allowPercent: Math.abs(value) < 1,
    }
  }

  const raw = expected.trim()
  const s = normalizeMathText(raw)

  if (/%$/.test(s)) {
    const value = Number(s.replace(/[%\s,]/g, '')) / 100
    if (Number.isFinite(value)) {
      return { value, variants: [value, value * 100], allowPercent: true }
    }
  }

  const frac = s.match(/^(-?\d+(?:\.\d+)?)\s*\/\s*(-?\d+(?:\.\d+)?)$/)
  if (frac) {
    const value = Number(frac[1]) / Number(frac[2])
    if (Number.isFinite(value)) return { value, variants: [value], allowPercent: true }
  }

  const value = Number(s.replace(/[,\s]/g, ''))
  if (Number.isFinite(value)) {
    return { value, variants: [value], allowPercent: Math.abs(value) < 1 }
  }

  return { value: NaN, variants: [], allowPercent: false }
}

/** 数值接近（在给定容差内视为相等）。 */
export { numbersClose }

/** 候选项是否与期望值等价。 */
export function candidateMatches(
  candidate: NumericCandidate,
  expected: ExpectedNumber,
  tol = 1e-9,
): boolean {
  // 百分数在抽取时已归一化；裸写百分数的兼容值只适用于不带 % 的答案。
  if (candidate.isPercent) return numbersClose(candidate.value, expected.value, tol)
  return expected.variants.some((v) => numbersClose(candidate.value, v, tol))
}

/* ------------------------------------------------------------------ */
/* 文本答案命中                                                        */
/* ------------------------------------------------------------------ */

export interface TextMatch {
  ok: boolean
  /** 命中的写法。 */
  hit?: string
  /** 出现的干扰项。 */
  distractor?: string
  /** 失败原因。 */
  reason?: string
}

/** 去掉结尾的括注：`周航（记录 220）` → `周航`。 */
export function removeTrailingParens(text: string): string {
  return text.replace(/[（(][^（()）]*[)）]\s*$/g, '').trim()
}

/**
 * 在答案片段里找文本命中。
 *
 * 规则：
 *   - 被否定的小句不算命中（`不是周航` → 不算）；
 *   - 干扰项出现即判错（`许澈、周航` → 判错）；
 *   - 协议行整行相等时直接命中，否则按「包含」判定；
 *     干扰项 + 否定判定负责挡住「答案里同时出现对错两个 token」的情况。
 */
export function matchTextAnswer(
  segment: AnswerSegment,
  variants: string[],
  distractors: string[] = [],
): TextMatch {
  const accepted = variants.map((v) => normalizeAnswerText(v)).filter(Boolean)
  if (!accepted.length) return { ok: false, reason: '期望答案为空' }

  const clauses = splitClauses(segment.text)
  const live = clauses.filter((c) => !isNegatedClause(c))

  // 干扰项：出现在任何未被否定的小句里都算错
  for (const d of distractors) {
    const nd = normalizeAnswerText(d)
    if (!nd) continue
    for (const c of live) {
      if (normalizeAnswerText(c).includes(nd)) {
        return { ok: false, distractor: d, reason: `答案里混入了干扰项「${d}」` }
      }
    }
  }

  // 协议行：整行就是答案时直接命中
  if (segment.source === 'protocol') {
    const whole = normalizeAnswerText(segment.text)
    const stripped = normalizeAnswerText(removeTrailingParens(segment.text))
    for (const a of accepted) {
      if (a === whole || a === stripped) return { ok: true, hit: a }
    }
  }

  for (const c of live.filter((clause) => !isUncertainClause(clause))) {
    const nc = normalizeAnswerText(c)
    for (const a of accepted) {
      if (nc.includes(a)) return { ok: true, hit: a }
    }
  }

  return { ok: false, reason: '答案里没有出现期望内容' }
}
