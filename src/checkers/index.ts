import type { CheckContext, CheckOutcome } from '../tasks/types.ts'
import {
  candidateMatches,
  extractAnswerSegment,
  extractNumericCandidates,
  matchTextAnswer,
  parseExpectedNumber,
  normalizeMathText,
} from './answer.ts'
import {
  countChineseChars,
  countWords,
  extractJson,
  normalizeAnswer,
  normalizeWs,
  show,
} from '../util/text.ts'

export interface SubResult {
  ok: boolean
  detail: string
  expected?: string
  actual?: string
}

export interface SubCheck {
  name: string
  run: (ctx: CheckContext) => SubResult
}

/** 把多个子判定合并成一个，支持部分得分。 */
export function combine(subs: SubCheck[]): (ctx: CheckContext) => CheckOutcome {
  return (ctx: CheckContext): CheckOutcome => {
    if (!subs.length) return { score: 0, passed: false, detail: '判定器异常：没有配置子判定', error: '判定器异常：没有配置子判定' }
    const errors: string[] = []
    const results = subs.map((s) => {
      try {
        const res = s.run(ctx)
        if (!res || typeof res.ok !== 'boolean' || typeof res.detail !== 'string') throw new Error('子判定返回格式无效')
        return { name: s.name, res }
      } catch (err) {
        errors.push(`${s.name}: ${err instanceof Error ? err.message : String(err)}`)
        return {
          name: s.name,
          res: { ok: false, detail: `判定异常: ${(err as Error).message}` } as SubResult,
        }
      }
    })
    if (errors.length) {
      const error = `判定器异常：${errors.join('；')}`
      return { score: 0, passed: false, detail: error, error }
    }
    const okCount = results.filter((r) => r.res.ok).length
    const score = results.length ? okCount / results.length : 0
    const failed = results.filter((r) => !r.res.ok)
    const detail = failed.length
      ? `通过 ${okCount}/${results.length}；未通过：${failed.map((f) => `${f.name}（${f.res.detail}）`).join('；')}`
      : `全部 ${results.length} 项通过`
    const firstFail = failed[0]
    return {
      score,
      passed: failed.length === 0,
      detail,
      expected: firstFail?.res.expected,
      actual: firstFail?.res.actual,
    }
  }
}

export const pass = (detail: string, expected?: string, actual?: string): CheckOutcome => ({
  score: 1,
  passed: true,
  detail,
  expected,
  actual,
})

export const fail = (detail: string, expected?: string, actual?: string): CheckOutcome => ({
  score: 0,
  passed: false,
  detail,
  expected,
  actual,
})

/* ------------------------------------------------------------------ */
/* 答案协议判定                                                        */
/* ------------------------------------------------------------------ */

/**
 * 数值答案判定。
 *
 * 判定流程：先按答案协议（`答案：X`）定位答案片段，再做归一化与等价比对：
 *   - `2/5` ≡ `4/10` ≡ `0.4` ≡ `40%`；
 *   - 「答案不是 1910，而是 2000」不会被判成命中 1910；
 *   - 协议行里没有数字，就是没按协议作答，不去正文里捞数字。
 */
export function answerNumber(
  expected: number | string,
  opts: { tol?: number; name?: string } = {},
): SubCheck {
  const exp = parseExpectedNumber(expected)
  const tol = opts.tol ?? 1e-9

  return {
    name: opts.name ?? `答案 ${expected}`,
    run: (ctx) => {
      const segment = extractAnswerSegment(ctx.output)
      // For an explicit arithmetic equality, the rightmost value is the conclusion.
      const normalized = normalizeMathText(segment.text)
      const equation = normalized.match(/^[-+0-9.(][0-9\s.eE+*/%(),=\-]*=\s*([^=]+)$/)
      const scope = equation ? equation[1] : segment.text
      const candidates = extractNumericCandidates(scope)
      const usable = (c: { negated: boolean; uncertain: boolean }) => !c.negated && !c.uncertain
      // A single-answer task cannot be solved by listing conflicting candidates.
      // Equivalent forms (0.4 = 2/5 = 40%) remain acceptable.
      const live = candidates.filter(usable)
      if (live.some(c => candidateMatches(c, exp, tol)) && live.some(c => !candidateMatches(c, exp, tol))) {
        return { ok: false, detail: '答案片段中存在多个不等价数值，请给出明确的最终答案', expected: String(expected), actual: scope.slice(0, 200) }
      }

      const hit = candidates.find((c) => usable(c) && candidateMatches(c, exp, tol))
      if (hit) {
        const where = segment.source === 'protocol' ? '（来自答案行）' : ''
        return { ok: true, detail: `命中 ${hit.raw}${where}` }
      }

      const negatedHit = candidates.find((c) => c.negated && candidateMatches(c, exp, tol))
      if (negatedHit) {
        return {
          ok: false,
          detail: `答案里出现了 ${negatedHit.raw}，但它是被否定的`,
          expected: String(expected),
          actual: scope.slice(0, 200),
        }
      }

      const uncertainHit = candidates.find((c) => c.uncertain && candidateMatches(c, exp, tol))
      if (uncertainHit) {
        return {
          ok: false,
          detail: `答案里出现了 ${uncertainHit.raw}，但语气不确定`,
          expected: String(expected),
          actual: scope.slice(0, 200),
        }
      }

      const found = candidates.map((c) => c.raw).join('、')
      return {
        ok: false,
        detail: found ? `未给出 ${expected}（答案里出现：${found}）` : `未给出 ${expected}`,
        expected: String(expected),
        actual: scope.slice(0, 200),
      }
    },
  }
}

/**
 * 文本答案判定。
 *
 * - 期望写法可以有多个（`星期五` / `周五`）；
 * - 干扰项一旦出现在答案里就算错（防止「把邻居的名字也列出来」）；
 * - 被否定的小句不算命中（`不是刘` 不算答对）。
 */
export function answerText(
  expected: string | string[],
  opts: { distractors?: string[]; name?: string; fullOutput?: boolean } = {},
): SubCheck {
  const variants = Array.isArray(expected) ? expected : [expected]
  const distractors = opts.distractors ?? []

  return {
    name: opts.name ?? `答案 ${variants.join(' / ')}`,
    run: (ctx) => {
      const segment = opts.fullOutput
        ? { text: ctx.output, source: 'full' as const }
        : extractAnswerSegment(ctx.output)
      const m = matchTextAnswer(segment, variants, distractors)
      return m.ok
        ? { ok: true, detail: `命中「${m.hit}」` }
        : {
            ok: false,
            detail: m.reason ?? '未命中期望答案',
            expected: variants.join(' / '),
            actual: segment.text.slice(0, 200),
          }
    },
  }
}

/* ------------------------------------------------------------------ */
/* 常用子判定                                                          */
/* ------------------------------------------------------------------ */

export function containsAll(words: string[], opts: { ignoreCase?: boolean } = {}): SubCheck {
  return {
    name: `包含${words.length}个必需内容`,
    run: (ctx) => {
      const hay = opts.ignoreCase === false ? ctx.output : ctx.output.toLowerCase()
      const missing = words.filter((w) => !hay.includes(opts.ignoreCase === false ? w : w.toLowerCase()))
      return missing.length
        ? { ok: false, detail: `缺少「${missing.join('、')}」`, expected: words.join('、'), actual: ctx.output.slice(0, 200) }
        : { ok: true, detail: `均已包含「${words.join('、')}」` }
    },
  }
}

export function containsAny(words: string[], opts: { ignoreCase?: boolean } = {}): SubCheck {
  return {
    name: `包含${words.length}个可选内容之一`,
    run: (ctx) => {
      const hay = opts.ignoreCase === false ? ctx.output : ctx.output.toLowerCase()
      const hit = words.find((w) => hay.includes(opts.ignoreCase === false ? w : w.toLowerCase()))
      return hit
        ? { ok: true, detail: `包含「${hit}」` }
        : {
            ok: false,
            detail: `缺少${words.map((w) => `「${w}」`).join('、')}中的任意一个`,
            expected: words.join(' / '),
            actual: ctx.output.slice(0, 200),
          }
    },
  }
}

export function containsNone(words: string[], opts: { ignoreCase?: boolean } = {}): SubCheck {
  return {
    name: `不含${words.length}个禁用词`,
    run: (ctx) => {
      const hay = opts.ignoreCase === false ? ctx.output : ctx.output.toLowerCase()
      const hit = words.filter((w) => hay.includes(opts.ignoreCase === false ? w : w.toLowerCase()))
      return hit.length
        ? { ok: false, detail: `出现了「${hit.join('、')}」`, expected: `不出现：${words.join('、')}`, actual: ctx.output.slice(0, 200) }
        : { ok: true, detail: '未出现禁用词' }
    },
  }
}

export function matchesRegex(re: RegExp, name = `匹配 ${re}`): SubCheck {
  return {
    name,
    run: (ctx) => {
      const m = ctx.output.match(re)
      return m
        ? { ok: true, detail: `匹配到「${m[0]}」` }
        : { ok: false, detail: `未匹配 ${re}`, expected: String(re), actual: ctx.output.slice(0, 200) }
    },
  }
}

export function notMatchesRegex(re: RegExp, name = `不匹配 ${re}`): SubCheck {
  return {
    name,
    run: (ctx) => {
      const m = ctx.output.match(re)
      return m
        ? { ok: false, detail: `不应出现「${m[0]}」`, expected: `不匹配 ${re}`, actual: ctx.output.slice(0, 200) }
        : { ok: true, detail: '符合约束' }
    },
  }
}

/** 归一化后完全相等。 */
export function exactText(expected: string, opts: { ignoreCase?: boolean; trim?: boolean } = {}): SubCheck {
  return {
    name: '答案完全匹配',
    run: (ctx) => {
      let a = ctx.output
      if (opts.trim !== false) a = a.trim()
      if (opts.ignoreCase) a = a.toLowerCase()
      const ok = a === expected
      return ok
        ? { ok: true, detail: '完全一致' }
        : { ok: false, detail: '文本不一致', expected, actual: ctx.output.slice(0, 300) }
    },
  }
}

/** 归一化（去空白/全角/大小写）后相等。 */
export function normalizedEquals(expected: string): SubCheck {
  return {
    name: '答案归一化后匹配',
    run: (ctx) => {
      const a = normalizeAnswer(ctx.output)
      const b = normalizeAnswer(expected)
      return a === b
        ? { ok: true, detail: '归一化后一致' }
        : { ok: false, detail: '归一化后不一致', expected, actual: ctx.output.slice(0, 300) }
    },
  }
}

/**
 * 输出中包含某个数值（允许千分位与单位）。
 * 被否定的数值不算命中 —— 「不是 1910，而是 2000」不该判成命中 1910。
 */
export function containsNumber(expected: number, tol = 1e-6, name = `数值 ${expected}`): SubCheck {
  const exp = parseExpectedNumber(expected)
  return {
    name,
    run: (ctx) => {
      const candidates = extractNumericCandidates(ctx.output)
      const hit = candidates.find((c) => !c.negated && candidateMatches(c, exp, tol))
      if (hit) {
        return { ok: true, detail: `找到数值 ${hit.raw}` }
      }
      const negatedHit = candidates.find((c) => c.negated && candidateMatches(c, exp, tol))
      if (negatedHit) {
        return {
          ok: false,
          detail: `数值 ${negatedHit.raw} 出现了，但处于否定语境`,
          expected: String(expected),
          actual: ctx.output.slice(0, 200),
        }
      }
      return {
        ok: false,
        detail: '未找到期望数值',
        expected: String(expected),
        actual: candidates.map((c) => c.raw).slice(0, 8).join(', '),
      }
    },
  }
}

/** 英文单词数在区间内。 */
export function wordCountBetween(min: number, max: number): SubCheck {
  return {
    name: `英文词数 ${min}~${max}`,
    run: (ctx) => {
      const n = countWords(ctx.output)
      return n >= min && n <= max
        ? { ok: true, detail: `共 ${n} 词` }
        : { ok: false, detail: `共 ${n} 词，超出区间`, expected: `${min}~${max}`, actual: String(n) }
    },
  }
}

/** 中文字数在区间内。 */
export function chineseCountBetween(min: number, max: number): SubCheck {
  return {
    name: `中文字数 ${min}~${max}`,
    run: (ctx) => {
      const n = countChineseChars(ctx.output)
      return n >= min && n <= max
        ? { ok: true, detail: `共 ${n} 字` }
        : { ok: false, detail: `共 ${n} 字，超出区间`, expected: `${min}~${max}`, actual: String(n) }
    },
  }
}

/** 非空行数量。 */
export function lineCount(expected: number, opts: { onlyBullets?: boolean } = {}): SubCheck {
  return {
    name: `行数 ${expected}`,
    run: (ctx) => {
      const lines = ctx.output
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.length > 0)
      const list = opts.onlyBullets ? lines.filter((l) => /^[-*•–—]\s+/.test(l)) : lines
      return list.length === expected
        ? { ok: true, detail: `共 ${list.length} 行` }
        : { ok: false, detail: `共 ${list.length} 行`, expected: String(expected), actual: String(list.length) }
    },
  }
}

/** 不允许出现 markdown 代码围栏。 */
export function noMarkdownFence(): SubCheck {
  return {
    name: '无 markdown 代码块',
    run: (ctx) => {
      const has = /```/.test(ctx.output)
      return has
        ? { ok: false, detail: '输出中出现了 ``` 围栏', expected: '无围栏', actual: ctx.output.slice(0, 200) }
        : { ok: true, detail: '无围栏' }
    },
  }
}

/**
 * JSON 结构比对：expected 中每个字段都会在 actual 中被检查（对象递归，数组按长度与下标）。
 */
export function jsonMatches(expected: unknown, name = 'JSON 结构符合要求'): SubCheck {
  const compare = (actual: unknown, exp: unknown, pathLabel: string): string | null => {
    if (exp === null || typeof exp !== 'object') {
      return Object.is(actual, exp) ? null : `${pathLabel}: 期望 ${show(exp)}，实际 ${show(actual)}`
    }
    if (Array.isArray(exp)) {
      if (!Array.isArray(actual)) return `${pathLabel}: 期望数组，实际 ${show(actual)}`
      if (actual.length !== exp.length) return `${pathLabel}: 数组长度期望 ${exp.length}，实际 ${actual.length}`
      for (let i = 0; i < exp.length; i++) {
        const err = compare(actual[i], exp[i], `${pathLabel}[${i}]`)
        if (err) return err
      }
      return null
    }
    if (typeof actual !== 'object' || actual === null || Array.isArray(actual)) {
      return `${pathLabel}: 期望对象，实际 ${show(actual)}`
    }
    const a = actual as Record<string, unknown>
    for (const [k, v] of Object.entries(exp as Record<string, unknown>)) {
      if (!(k in a)) return `${pathLabel}.${k}: 缺失该键`
      const err = compare(a[k], v, `${pathLabel}.${k}`)
      if (err) return err
    }
    return null
  }

  return {
    name,
    run: (ctx) => {
      const parsed = extractJson(ctx.output)
      if (!parsed.ok) return { ok: false, detail: parsed.error, expected: JSON.stringify(expected), actual: ctx.output.slice(0, 200) }
      const err = compare(parsed.value, expected, '$')
      return err
        ? { ok: false, detail: err, expected: JSON.stringify(expected), actual: JSON.stringify(parsed.value).slice(0, 200) }
        : { ok: true, detail: 'JSON 结构匹配' }
    },
  }
}

/** JSON 的键集合必须完全一致（不多不少）。 */
export function jsonKeysExactly(expectedKeys: string[], name = 'JSON 键集合精确匹配'): SubCheck {
  return {
    name,
    run: (ctx) => {
      const parsed = extractJson(ctx.output)
      if (!parsed.ok) return { ok: false, detail: parsed.error, expected: expectedKeys.join(','), actual: ctx.output.slice(0, 200) }
      if (typeof parsed.value !== 'object' || parsed.value === null || Array.isArray(parsed.value)) {
        return { ok: false, detail: '顶层不是对象', expected: expectedKeys.join(','), actual: JSON.stringify(parsed.value).slice(0, 200) }
      }
      const actualKeys = Object.keys(parsed.value as object)
      const extra = actualKeys.filter((k) => !expectedKeys.includes(k))
      const missing = expectedKeys.filter((k) => !actualKeys.includes(k))
      if (extra.length || missing.length) {
        return {
          ok: false,
          detail: `多余的键 ${extra.join(',') || '无'}；缺失的键 ${missing.join(',') || '无'}`,
          expected: expectedKeys.join(','),
          actual: actualKeys.join(','),
        }
      }
      return { ok: true, detail: '键集合正确' }
    },
  }
}

/** 归一化空白后判断是否以某前缀开头。 */
export function startsWith(prefix: string): SubCheck {
  return {
    name: `以「${prefix}」开头`,
    run: (ctx) => {
      const a = normalizeWs(ctx.output)
      return a.startsWith(prefix)
        ? { ok: true, detail: '前缀正确' }
        : { ok: false, detail: '前缀不符', expected: prefix, actual: a.slice(0, 120) }
    },
  }
}

/** 解析「A=9:00」这类键值对，逐项比对。 */
export function keyValuePairs(expected: Record<string, string>, name = '键值对匹配'): SubCheck {
  return {
    name,
    run: (ctx) => {
      const found: Record<string, string> = {}
      const re = /([A-Za-z一-鿿])\s*[=:：、]\s*([^\s,，;；]+)/g
      let m: RegExpExecArray | null
      while ((m = re.exec(ctx.output)) !== null) {
        found[m[1]] = m[2]
      }
      const bad: string[] = []
      for (const [k, v] of Object.entries(expected)) {
        const got = found[k]
        if (!got) {
          bad.push(`${k} 缺失`)
          continue
        }
        const g = got.replace(/[。.,，;；]$/, '')
        if (g !== v && !(v === '14:00' && g === '14') && !(v === '9:00' && g === '9')) {
          bad.push(`${k} 期望 ${v} 实际 ${g}`)
        }
      }
      return bad.length
        ? { ok: false, detail: bad.join('；'), expected: JSON.stringify(expected), actual: JSON.stringify(found) }
        : { ok: true, detail: '所有键值对正确' }
    },
  }
}
