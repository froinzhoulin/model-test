/**
 * 判分器新旧对比表。
 *
 * 这里复刻了 P0 之前的判定逻辑（子串 / 数值包含匹配），
 * 与当前判定器跑同一批构造答案，直接给出「旧判 / 新判」对照。
 *
 * 运行：node scripts/grader-matrix.ts
 */
import { answerNumber, answerText } from '../src/checkers/index.ts'
import { ALL_TASKS } from '../src/tasks/index.ts'
import { CONTEXT_ANSWERS } from '../src/tasks/context.ts'
import type { CheckContext, Task } from '../src/tasks/types.ts'

/* ---------- 旧判定器复刻 ---------- */

/** 旧版：输出里出现某个字符串就算命中。 */
function oldIncludes(output: string, needle: string): boolean {
  return output.includes(needle)
}

/** 旧版：输出里出现某个数值就算命中（不区分语境）。 */
function oldContainsNumber(output: string, expected: number): boolean {
  const nums = (output.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number)
  return nums.some((n) => Math.abs(n - expected) < 1e-9)
}

/** 旧版：分数 / 小数 / 百分数任一形式命中即可。 */
function oldFractionEquals(output: string, variants: string[], value: number): boolean {
  const compact = output.replace(/\s+/g, '')
  if (variants.some((v) => compact.includes(v))) return true
  const nums = (compact.match(/\d+(?:\.\d+)?/g) ?? []).map(Number)
  return nums.some((n) => Math.abs(n - value) < 1e-9)
}

/* ---------- 构造用例 ---------- */

interface Case {
  taskId: string
  label: string
  output: string
  /** 正确做法应该是判对还是判错。 */
  shouldPass: boolean
  oldVerdict: () => boolean
}

const CASES: Case[] = [
  {
    taskId: 'rsn-005',
    label: '正确，但写成 LaTeX \\frac{2}{5}',
    output: '答案：\\frac{2}{5}',
    shouldPass: true,
    oldVerdict: () => oldFractionEquals('答案：\\frac{2}{5}', ['2/5', '40%'], 0.4),
  },
  {
    taskId: 'rsn-005',
    label: '正确，但写成 4/10',
    output: '答案：4/10',
    shouldPass: true,
    oldVerdict: () => oldFractionEquals('答案：4/10', ['2/5', '40%'], 0.4),
  },
  {
    taskId: 'rsn-005',
    label: '「答案不是 2/5，而是 3/10」',
    output: '答案不是 2/5，而是 3/10',
    shouldPass: false,
    oldVerdict: () => oldFractionEquals('答案不是 2/5，而是 3/10', ['2/5', '40%'], 0.4),
  },
  {
    taskId: 'rsn-001',
    label: '「不是 1910 件，而是 2000 件」',
    output: '答案：不是 1910 件，而是 2000 件',
    shouldPass: false,
    oldVerdict: () => oldContainsNumber('答案：不是 1910 件，而是 2000 件', 1910),
  },
  {
    taskId: 'rsn-006',
    label: '「不是 46 个，是 45 个」',
    output: '答案：不是 46 个，是 45 个',
    shouldPass: false,
    oldVerdict: () => oldContainsNumber('答案：不是 46 个，是 45 个', 46),
  },
  {
    taskId: 'ctx-001',
    label: '把搜索到的邻居名字也列出来',
    output: `答案：${CONTEXT_ANSWERS.needleDistractors[0]}、${CONTEXT_ANSWERS.needleOwner}`,
    shouldPass: false,
    oldVerdict: () => oldIncludes(
      `答案：${CONTEXT_ANSWERS.needleDistractors[0]}、${CONTEXT_ANSWERS.needleOwner}`,
      CONTEXT_ANSWERS.needleOwner,
    ),
  },
  {
    taskId: 'rsn-005',
    label: '正确，写成 40%',
    output: '答案：40%',
    shouldPass: true,
    oldVerdict: () => oldFractionEquals('答案：40%', ['2/5', '40%'], 0.4),
  },
  {
    taskId: 'rsn-001',
    label: '正确，带千分位 1,910',
    output: '答案：1,910',
    shouldPass: true,
    oldVerdict: () => oldContainsNumber('答案：1,910', 1910),
  },
]

/* ---------- 新判定器 ---------- */

function ctxFor(taskId: string, output: string): CheckContext {
  const task = ALL_TASKS.find((t) => t.id === taskId)
  if (!task) throw new Error(`题目不存在：${taskId}`)
  return {
    task,
    output,
    messages: [],
    toolCalls: [],
    toolResults: [],
    transcript: [],
  }
}

async function newVerdict(taskId: string, output: string): Promise<boolean> {
  const ctx = ctxFor(taskId, output)
  const outcome = await ALL_TASKS.find((t) => t.id === taskId)!.check(ctx)
  return outcome.passed
}

/* ---------- 输出 ---------- */

const pad = (s: string, w: number) => {
  const width = [...s].reduce((n, ch) => n + (/[⺀-鿿＀-￯]/.test(ch) ? 2 : 1), 0)
  return s + ' '.repeat(Math.max(0, w - width))
}

console.log('')
console.log('判分器新旧对比（同一批构造答案）')
console.log('')
console.log(
  pad('题目', 10) + pad('构造答案', 34) + pad('应判', 8) + pad('旧判', 8) + pad('新判', 8) + '结论',
)
console.log('─'.repeat(84))

let fixed = 0
let broken = 0
for (const c of CASES) {
  const oldV = c.oldVerdict()
  const newV = await newVerdict(c.taskId, c.output)
  const verdict = newV === c.shouldPass ? (oldV === c.shouldPass ? '两版一致' : '新判修正') : '新判回归'
  if (newV === c.shouldPass && oldV !== c.shouldPass) fixed += 1
  if (newV !== c.shouldPass) broken += 1
  console.log(
    pad(c.taskId, 10) +
      pad(c.label, 34) +
      pad(c.shouldPass ? '判对' : '判错', 8) +
      pad(oldV ? '判对' : '判错', 8) +
      pad(newV ? '判对' : '判错', 8) +
      verdict,
  )
}

console.log('')
console.log(`新判修正 ${fixed} 条；新判与预期不符 ${broken} 条。`)
