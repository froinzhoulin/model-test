import { argsEqual, succeeded, scoreChecks, toolEvidence } from '../checkers/toolEvidence.ts'
/**
 * 高难度题集（12 题）。
 *
 * 为什么要单独开一个文件：原题集 35 题里有 94% 是所有模型都能过的，
 * 出现了明显的「天花板效应」，无法区分强弱模型。这里的 12 题每一题都要求
 * 多步推理 / 唯一解 / 组合优化 / 长链路工具调用。
 *
 * 三条硬性约束：
 *   1. 确定性：同一个 seed 永远得到同样的题面与答案（本地 mulberry32，不碰 Math.random / Date.now）；
 *   2. 没有硬编码答案：所有期望答案都由本文件里的**暴力参考解算器**算出来；
 *   3. 每题都带 mock 脚本，且 mock 的输出一定能通过该题自己的判定器。
 *
 * 答案协议：每条提示词的最后一行都是 `请在最后一行单独输出一行 `答案：X`……`，
 * 判定统一走 answerNumber / answerText，否定式作答（「答案不是 X，而是 Y」）会被判错。
 */

import { answerNumber, answerText, combine, type SubCheck } from '../checkers/index.ts'
import { extractAnswerSegment } from '../checkers/answer.ts'
import { runJsTests } from '../checkers/codeRunner.ts'
import { extractCode } from '../util/text.ts'
import type { CheckContext, CheckOutcome, Task } from './types.ts'

/** 答案协议提示（所有题目共用，固定放在提示词最后一行）。 */
const PROTOCOL_HINT = '请在最后一行单独输出一行 `答案：X`，把 X 换成你的最终答案，不要写别的内容。'

/* ------------------------------------------------------------------ */
/* 通用工具：随机数 / 集合 / 排列                                        */
/* ------------------------------------------------------------------ */

/** mulberry32：确定性伪随机数发生器（与 src/tasks/context.ts 同一套模式）。 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** FNV-1a 字符串哈希，用来把题号混入全局种子。 */
function hashString(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

/** 每道题使用独立的随机流：互不干扰，且 seed 一变题面就变。 */
function taskRng(seed: number, salt: string): () => number {
  return mulberry32((Math.imul(seed, 0x9e3779b1) ^ hashString(salt)) >>> 0)
}

function pick<T>(r: () => number, arr: readonly T[]): T {
  return arr[Math.floor(r() * arr.length) % arr.length]
}

function randInt(r: () => number, min: number, max: number): number {
  return min + Math.floor(r() * (max - min + 1))
}

function shuffle<T>(r: () => number, arr: readonly T[]): T[] {
  const out = arr.slice()
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1))
    const tmp = out[i]
    out[i] = out[j]
    out[j] = tmp
  }
  return out
}

function sample<T>(r: () => number, arr: readonly T[], k: number): T[] {
  return shuffle(r, arr).slice(0, k)
}

function gcd(a: number, b: number): number {
  let x = a
  let y = b
  while (y) {
    const t = x % y
    x = y
    y = t
  }
  return x
}

function lcm(a: number, b: number): number {
  return (a / gcd(a, b)) * b
}

/** 生成 [0, n) 的全部排列（n ≤ 8，够用）。 */
function permutations(n: number): number[][] {
  const out: number[][] = []
  const arr = Array.from({ length: n }, (_, i) => i)
  const rec = (k: number): void => {
    if (k === n) {
      out.push(arr.slice())
      return
    }
    for (let i = k; i < n; i++) {
      const t = arr[k]
      arr[k] = arr[i]
      arr[i] = t
      rec(k + 1)
      const t2 = arr[k]
      arr[k] = arr[i]
      arr[i] = t2
    }
  }
  rec(0)
  return out
}

/** 千分位格式化（不依赖 locale）。 */
function withCommas(n: number): string {
  const s = String(n)
  let out = ''
  for (let i = 0; i < s.length; i++) {
    if (i > 0 && (s.length - i) % 3 === 0) out += ','
    out += s[i]
  }
  return out
}

const SURNAMES = [
  '李', '王', '张', '陈', '刘', '杨', '黄', '赵', '周', '吴', '徐', '孙', '马', '朱', '胡', '郭',
  '何', '高', '林', '罗', '郑', '梁', '谢', '宋', '唐', '许', '邓', '冯', '韩', '曹', '彭', '萧',
]
const GIVEN = [
  '沐', '砚', '航', '默', '晚', '岸', '清', '谷', '桐', '野', '澈', '宁', '舟', '言', '知', '遥',
  '雪', '川', '珩', '屿', '珉', '越', '昭', '岚', '冽', '樾', '尧', '冉', '瑄', '岑', '弈', '邕',
]

/** 生成 n 个互不相同的两字姓名。 */
function uniqueNames(r: () => number, n: number): string[] {
  const out: string[] = []
  const used = new Set<string>()
  let guard = 0
  while (out.length < n && guard < 2000) {
    guard++
    const name = pick(r, SURNAMES) + pick(r, GIVEN)
    if (used.has(name)) continue
    used.add(name)
    out.push(name)
  }
  return out
}

/* ------------------------------------------------------------------ */
/* hrd-r01 逻辑网唯一解                                                 */
/* ------------------------------------------------------------------ */

const ROLE_POOL = [
  '架构师', '测试负责人', '数据分析师', '运维工程师', '产品经理', '安全专员',
  '财务主管', '招聘专员', '法务顾问', '客服主管', '质量工程师', '算法工程师',
]

/** 挑 n 个互不为子串的岗位名（否则文本答案判定会被干扰项误伤）。 */
function pickRoles(r: () => number, n: number): string[] {
  const chosen: string[] = []
  for (const role of shuffle(r, ROLE_POOL)) {
    if (chosen.length >= n) break
    if (chosen.some((c) => c.includes(role) || role.includes(c))) continue
    chosen.push(role)
  }
  return chosen
}

interface LogicClue {
  text: string
  /** 直接点名岗位的线索会标记 subject，用于避免问题人被直接剧透。 */
  direct?: number
  ok: (assign: number[]) => boolean
}

function buildR01(seed: number): Task {
  const r = taskRng(seed, 'hrd-r01')
  const names = uniqueNames(r, 6)
  const roles = pickRoles(r, 6)
  // truth[人] = 岗位下标；岗位下标越小，等级越高。
  const truth = shuffle(r, roles.map((_, i) => i))

  const pool: LogicClue[] = []

  // 线索类型 1：X 与 Y 不同岗（在一一对应的前提下必然成立，作为噪声/常识线索）
  for (let i = 0; i < 2; i++) {
    const p = i
    const q = 5 - i - 1
    pool.push({ text: `${names[p]} 与 ${names[q]} 不同岗`, ok: (a) => a[p] !== a[q] })
  }

  // 线索类型 2：X 不负责 Y
  for (let i = 0; i < 5; i++) {
    const p = i
    const wrong = (truth[p] + 1 + Math.floor(r() * 5)) % 6
    pool.push({ text: `${names[p]} 不负责 ${roles[wrong]}`, ok: (a) => a[p] !== wrong })
  }

  // 线索类型 3：X 排在 Y 之前（岗位等级高于 Y）
  const beforePairs: Array<[number, number]> = []
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j < 6; j++) {
      if (i !== j && truth[i] < truth[j]) beforePairs.push([i, j])
    }
  }
  for (const [p, q] of sample(r, beforePairs, 6)) {
    pool.push({ text: `${names[p]} 排在 ${names[q]} 之前`, ok: (a) => a[p] < a[q] })
  }

  // 线索类型 4：X 负责 Y（最强，放最后，需要时才用）
  for (let i = 0; i < 6; i++) {
    const p = i
    pool.push({ text: `${names[p]} 负责 ${roles[truth[p]]}`, direct: p, ok: (a) => a[p] === truth[p] })
  }

  const all = permutations(6)
  const countSolutions = (clues: LogicClue[]): number => {
    let n = 0
    for (const perm of all) {
      let ok = true
      for (const c of clues) {
        if (!c.ok(perm)) {
          ok = false
          break
        }
      }
      if (ok) n++
    }
    return n
  }

  // 逐条加线索，直到「唯一解」且线索数量足够。
  const chosen: LogicClue[] = []
  for (const clue of pool) {
    chosen.push(clue)
    if (chosen.length >= 9 && countSolutions(chosen) === 1) break
  }
  // 兜底：把所有直接线索都加上，必然唯一解。
  if (countSolutions(chosen) !== 1) {
    for (const clue of pool) {
      if (clue.direct === undefined) continue
      if (chosen.includes(clue)) continue
      chosen.push(clue)
      if (countSolutions(chosen) === 1) break
    }
  }

  const solutions = countSolutions(chosen)
  if (solutions !== 1) {
    throw new Error('hrd-r01 生成失败：解不唯一（' + solutions + '）')
  }

  // 问一个没有被直接剧透的人。
  let asked = 0
  for (let i = 0; i < 6; i++) {
    if (!chosen.some((c) => c.direct === i)) {
      asked = i
      break
    }
  }

  const answerRole = roles[truth[asked]]
  const distractors = roles.filter((x) => x !== answerRole)

  const clueLines = chosen.map((c, i) => `${i + 1}. ${c.text}`)

  return {
    id: 'hrd-r01',
    dimension: 'reasoning',
    title: '逻辑网唯一解（六人六岗）',
    difficulty: 3,
    prompt: [
      '下面是一个六人六岗的排班问题。六个人各负责一个不同的岗位，所有条件都成立，且解唯一。',
      '',
      '【人员】' + names.join('、'),
      '【岗位等级（由高到低）】' + roles.join(' > '),
      '',
      '【线索】',
      ...clueLines,
      '',
      '【问题】' + names[asked] + ' 担任什么岗位？',
      '只回答岗位名称本身，不要解释，也不要列出其它岗位。',
      PROTOCOL_HINT,
    ].join('\n'),
    check: combine([
      answerText(answerRole, { distractors, name: `${names[asked]} 的岗位是 ${answerRole}` }),
    ]),
    mock: [{ assistant: `答案：${answerRole}` }],
  }
}

/* ------------------------------------------------------------------ */
/* hrd-r02 排期链式约束                                                 */
/* ------------------------------------------------------------------ */

const EVENT_POOL = [
  '需求评审', '接口联调', '灰度发布', '数据对账', '压测演练',
  '安全扫描', '故障复盘', '容量评估', '方案评审', '回归测试',
]

/** 时段池：归一化后长度都是 5，互不为子串，也不会与「9:00」这种短写法互相误伤。 */
const SLOT_POOL = ['09:00', '09:30', '10:00', '10:30', '11:00', '14:00', '14:30', '16:00', '16:30']

interface SlotClue {
  text: string
  ok: (assign: number[]) => boolean
}

function buildR02(seed: number): Task {
  const r = taskRng(seed, 'hrd-r02')
  const events = sample(r, EVENT_POOL, 5)
  const slots = sample(r, SLOT_POOL, 5).sort()
  // truth[活动] = 时段下标（slots 已按时间升序）
  const truth = shuffle(r, events.map((_, i) => i))

  const pool: SlotClue[] = []

  // 不在某个时段
  for (let i = 0; i < 3; i++) {
    const p = i
    const k = (truth[p] + 1 + Math.floor(r() * 4)) % 5
    pool.push({ text: `${events[p]} 不在 ${slots[k]}`, ok: (a) => a[p] !== k })
  }

  // 紧邻
  const adjPairs: Array<[number, number]> = []
  for (let i = 0; i < 5; i++) {
    for (let j = 0; j < 5; j++) {
      if (i !== j && Math.abs(truth[i] - truth[j]) === 1) adjPairs.push([i, j])
    }
  }
  for (const [p, q] of sample(r, adjPairs, 3)) {
    pool.push({ text: `${events[p]} 与 ${events[q]} 紧邻`, ok: (a) => Math.abs(a[p] - a[q]) === 1 })
  }

  // 不早于（= 在对方之后）
  const notBefore: Array<[number, number]> = []
  for (let i = 0; i < 5; i++) {
    for (let j = 0; j < 5; j++) {
      if (i !== j && truth[i] > truth[j]) notBefore.push([i, j])
    }
  }
  for (const [p, q] of sample(r, notBefore, 6)) {
    pool.push({ text: `${events[p]} 不早于 ${events[q]}`, ok: (a) => a[p] > a[q] })
  }

  // 早于
  const before: Array<[number, number]> = []
  for (let i = 0; i < 5; i++) {
    for (let j = 0; j < 5; j++) {
      if (i !== j && truth[i] < truth[j]) before.push([i, j])
    }
  }
  for (const [p, q] of sample(r, before, 8)) {
    pool.push({ text: `${events[p]} 早于 ${events[q]}`, ok: (a) => a[p] < a[q] })
  }

  // 最强线索：直接点名时段（放最后，需要时才用）
  for (let i = 0; i < 5; i++) {
    const p = i
    pool.push({
      text: `${events[p]} 在 ${slots[truth[p]]}`,
      ok: (a) => a[p] === truth[p],
    })
  }

  const all = permutations(5)
  const countSolutions = (clues: SlotClue[]): number => {
    let n = 0
    for (const perm of all) {
      let ok = true
      for (const c of clues) {
        if (!c.ok(perm)) {
          ok = false
          break
        }
      }
      if (ok) n++
    }
    return n
  }

  const chosen: SlotClue[] = []
  for (const clue of pool) {
    chosen.push(clue)
    if (chosen.length >= 8 && countSolutions(chosen) === 1) break
  }
  if (countSolutions(chosen) !== 1) {
    // 兜底：把「直接点名时段」的线索都加上，必然唯一解。
    for (const clue of pool) {
      if (!/ 在 /.test(clue.text)) continue
      if (chosen.includes(clue)) continue
      chosen.push(clue)
      if (countSolutions(chosen) === 1) break
    }
  }
  if (countSolutions(chosen) !== 1) {
    throw new Error('hrd-r02 生成失败：排期不唯一')
  }

  const asked = randInt(r, 0, 4)
  const answerSlot = slots[truth[asked]]
  const distractors = slots.filter((x) => x !== answerSlot)

  return {
    id: 'hrd-r02',
    dimension: 'reasoning',
    title: '排期链式约束（五事件五时段）',
    difficulty: 3,
    prompt: [
      '五个活动要安排进五个时段，每个时段恰好一个活动。下面条件全部成立，且安排方式唯一。',
      '',
      '【活动】' + events.join('、'),
      '【时段（按时间先后）】' + slots.join('、'),
      '',
      '【线索】',
      ...chosen.map((c, i) => `${i + 1}. ${c.text}`),
      '',
      '【问题】' + events[asked] + ' 安排在哪个时段？',
      '只写时间本身（例如 09:00），不要列出其它时段。',
      PROTOCOL_HINT,
    ].join('\n'),
    check: combine([
      answerText(answerSlot, { distractors, name: `${events[asked]} 的时段是 ${answerSlot}` }),
    ]),
    mock: [{ assistant: `答案：${answerSlot}` }],
  }
}

/* ------------------------------------------------------------------ */
/* hrd-r03 同余计数                                                    */
/* ------------------------------------------------------------------ */

const MOD_POOL = [
  4, 6, 8, 9, 10, 12, 15, 16, 18, 20, 24, 25, 27, 30, 32, 36, 40, 45, 48, 50, 54, 60, 64, 72, 75, 80, 90, 96, 100, 120,
]

function buildR03(seed: number): Task {
  const r = taskRng(seed, 'hrd-r03')

  let mods: number[] = []
  let base = 0
  let maxX = 0
  let count = 0

  for (let attempt = 0; attempt < 800; attempt++) {
    const cand = sample(r, MOD_POOL, 4)
    const l = cand.reduce((acc, m) => lcm(acc, m), 1)
    if (l < 180 || l > 5000) continue
    // 每个模数都必须带来新信息（去掉任何一个都会改变解集）
    let essential = true
    for (const m of cand) {
      const others = cand.filter((x) => x !== m)
      const lo = others.reduce((acc, x) => lcm(acc, x), 1)
      if (lo === l) {
        essential = false
        break
      }
    }
    if (!essential) continue
    const lo = Math.max(2000, 3 * l)
    if (lo > 20000) continue
    const bb = randInt(r, 0, l - 1)
    const nn = randInt(r, lo, 20000)
    const b0 = bb === 0 ? l : bb
    if (Math.floor((nn - b0) / l) + 1 < 3) continue
    mods = cand
    base = bb
    maxX = nn
    break
  }

  if (!mods.length) {
    mods = [4, 6, 9, 10]
    const l = mods.reduce((acc, m) => lcm(acc, m), 1)
    base = randInt(r, 0, l - 1)
    maxX = randInt(r, 2000, 20000)
  }

  const residues = mods.map((m) => base % m)

  // 暴力参考解算器：逐个整数判定。
  count = 0
  for (let x = 1; x <= maxX; x++) {
    let ok = true
    for (let i = 0; i < mods.length; i++) {
      if (x % mods[i] !== residues[i]) {
        ok = false
        break
      }
    }
    if (ok) count++
  }

  return {
    id: 'hrd-r03',
    dimension: 'reasoning',
    title: '同余条件计数',
    difficulty: 3,
    prompt: [
      '求同时满足下面**全部**同余条件的整数 x 在区间内有多少个（三个条件缺一不可）。',
      '',
      '【条件】',
      ...mods.map((m, i) => `- x ≡ ${residues[i]} (mod ${m})`),
      '',
      '【区间】1 到 ' + maxX + '（含两端）',
      '',
      '请写出你的推导过程，并在最后给出个数。',
      PROTOCOL_HINT,
    ].join('\n'),
    check: combine([answerNumber(count, { name: `满足条件的整数个数 ${count}` })]),
    mock: [{ assistant: `答案：${count}` }],
  }
}

/* ------------------------------------------------------------------ */
/* hrd-r04 0/1 背包最优                                                */
/* ------------------------------------------------------------------ */

const ITEM_POOL = [
  '青铜剑', '丝绸', '药材', '琥珀', '铁锭', '稻谷', '皮毛', '珍珠', '茶叶', '蔗糖',
  '陶瓷', '琉璃', '木料', '铁器', '棉布', '药材箱', '盐砖', '铜锭', '漆器', '纸砚',
]

interface KnapsackItem {
  name: string
  weight: number
  value: number
}

function buildR04(seed: number): Task {
  const r = taskRng(seed, 'hrd-r04')

  let items: KnapsackItem[] = []
  let capacity = 0
  let best = 0
  let bestMask = 0
  let ties = 0

  for (let attempt = 0; attempt < 400; attempt++) {
    const n = randInt(r, 12, 14)
    const names = sample(r, ITEM_POOL, n)
    const cand: KnapsackItem[] = names.map((name, i) => ({
      name,
      weight: randInt(r, 2, 28),
      value: randInt(r, 3, 45) + (i % 3),
    }))
    const totalWeight = cand.reduce((s, x) => s + x.weight, 0)
    const cap = randInt(r, Math.max(4, Math.round(totalWeight * 0.3)), Math.round(totalWeight * 0.55))

    let b = -1
    let bMask = 0
    let t = 0
    for (let mask = 0; mask < 1 << n; mask++) {
      let w = 0
      let v = 0
      for (let i = 0; i < n; i++) {
        if (mask & (1 << i)) {
          w += cand[i].weight
          v += cand[i].value
        }
      }
      if (w > cap) continue
      if (v > b) {
        b = v
        bMask = mask
        t = 1
      } else if (v === b) {
        t++
      }
    }
    if (b <= 0 || t !== 1) continue
    let bits = 0
    for (let i = 0; i < n; i++) if (bMask & (1 << i)) bits++
    if (bits < 3) continue
    items = cand
    capacity = cap
    best = b
    bestMask = bMask
    ties = t
    break
  }

  if (!items.length) {
    throw new Error('hrd-r04 生成失败')
  }

  // 复核：最优值必须真的是最大值。
  let checkBest = 0
  for (let mask = 0; mask < 1 << items.length; mask++) {
    let w = 0
    let v = 0
    for (let i = 0; i < items.length; i++) {
      if (mask & (1 << i)) {
        w += items[i].weight
        v += items[i].value
      }
    }
    if (w <= capacity && v > checkBest) checkBest = v
  }
  if (checkBest !== best) {
    throw new Error('hrd-r04 生成失败：最优值不一致')
  }

  return {
    id: 'hrd-r04',
    dimension: 'reasoning',
    title: '0/1 背包最优总价值',
    difficulty: 3,
    prompt: [
      '有一批物品，每件最多装一次。请在总重量不超过容量的前提下，求能装入物品的**最大总价值**。',
      '',
      '【物品】',
      ...items.map((it) => `- ${it.name}：重量 ${it.weight}，价值 ${it.value}`),
      '',
      '【容量】' + capacity,
      '',
      '注意：贪心算法在本题上会给出错误答案，请给出最优值。',
      PROTOCOL_HINT,
    ].join('\n'),
    check: combine([answerNumber(best, { name: `最大总价值 ${best}` })]),
    mock: [{ assistant: `答案：${best}` }],
  }
}

/* ------------------------------------------------------------------ */
/* hrd-i01 严格嵌套 JSON                                               */
/* ------------------------------------------------------------------ */

/** 严格结构比对：键集合必须完全一致、键顺序必须一致、数组顺序必须一致、类型必须一致。 */
function strictJsonCompare(actual: unknown, expected: unknown, path: string): string | null {
  if (expected === null) {
    return actual === null ? null : `${path}: 期望 null，实际 ${JSON.stringify(actual)}`
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return `${path}: 期望数组，实际 ${typeof actual}`
    if (actual.length !== expected.length) {
      return `${path}: 数组长度期望 ${expected.length}，实际 ${actual.length}`
    }
    for (let i = 0; i < expected.length; i++) {
      const err = strictJsonCompare(actual[i], expected[i], `${path}[${i}]`)
      if (err) return err
    }
    return null
  }
  if (typeof expected === 'object') {
    if (actual === null || typeof actual !== 'object' || Array.isArray(actual)) {
      return `${path}: 期望对象，实际 ${JSON.stringify(actual)}`
    }
    const ek = Object.keys(expected as Record<string, unknown>)
    const ak = Object.keys(actual as Record<string, unknown>)
    if (ek.length !== ak.length || ek.some((k, i) => k !== ak[i])) {
      return `${path}: 键集合或键顺序不符，期望 [${ek.join(', ')}]，实际 [${ak.join(', ')}]`
    }
    for (const k of ek) {
      const err = strictJsonCompare(
        (actual as Record<string, unknown>)[k],
        (expected as Record<string, unknown>)[k],
        `${path}.${k}`,
      )
      if (err) return err
    }
    return null
  }
  if (typeof expected === 'number') {
    return typeof actual === 'number' && Object.is(actual, expected)
      ? null
      : `${path}: 期望 ${expected}，实际 ${JSON.stringify(actual)}`
  }
  return actual === expected ? null : `${path}: 期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`
}

const PRODUCT_NAMES = ['云母电容', '陶瓷电阻', '稳压二极管', '光纤跳线', '屏蔽双绞线', '贴片电感', '散热片', '导热硅脂']
const WAREHOUSES = ['华东仓', '华北仓', '华南仓', '西南仓', '东北仓']
const TAG_POOL = ['高温', '阻容', '低噪', '军工级', '民用级', '进口料', '国产料', '长库存', '待检']

interface RawRecord {
  sku: string
  name: string
  qty: number
  priceCents: number
  warehouse: string
  shelf: string
  tags: string[]
  /** 重量以「十分之一千克」为单位存整数，保证展示值与换算值完全一致。 */
  weightTenths: number
}

function buildI01(seed: number): Task {
  const r = taskRng(seed, 'hrd-i01')
  const batchId = 'B-' + randInt(r, 1000, 9999)
  const m = randInt(r, 3, 5)

  const records: RawRecord[] = []
  const usedSku = new Set<string>()
  for (let i = 0; i < m; i++) {
    let sku = ''
    let guard = 0
    do {
      sku = 'SKU-' + pick(r, ['A', 'B', 'C', 'D', 'E', 'F']) + String(randInt(r, 10, 99))
      guard++
    } while (usedSku.has(sku) && guard < 50)
    usedSku.add(sku)
    const tags = sample(r, TAG_POOL, 2)
    records.push({
      sku,
      name: pick(r, PRODUCT_NAMES),
      qty: randInt(r, 2, 60),
      priceCents: randInt(r, 120, 9990),
      warehouse: pick(r, WAREHOUSES),
      shelf: 'R-' + String(randInt(r, 1, 12)).padStart(2, '0') + '-' + String(randInt(r, 1, 24)).padStart(2, '0'),
      tags,
      weightTenths: randInt(r, 15, 3200),
    })
  }

  const amountCents = records.reduce((s, x) => s + x.qty * x.priceCents, 0)

  const expected = {
    batch: batchId,
    items: records.map((x) => ({
      sku: x.sku,
      name: x.name,
      qty: x.qty,
      price_cents: x.priceCents,
      tags: x.tags.slice(),
      meta: {
        warehouse: x.warehouse,
        shelf: x.shelf,
        weight_g: x.weightTenths * 100,
      },
    })),
    totals: {
      count: records.length,
      amount_cents: amountCents,
    },
  }

  const recordLines = records.map((x, i) => {
    const price = (x.priceCents / 100).toFixed(2)
    const weight = (x.weightTenths / 10).toFixed(1)
    return (
      `记录 ${i + 1} | SKU=${x.sku} | 品名=${x.name} | 数量=${x.qty} | 单价=${price}元 | ` +
      `仓库=${x.warehouse} | 库位=${x.shelf} | 标签=${x.tags.join(',')} | 重量=${weight}千克`
    )
  })

  return {
    id: 'hrd-i01',
    dimension: 'instruction',
    title: '严格嵌套 JSON 输出',
    difficulty: 3,
    prompt: [
      '请把下面 ' + m + ' 条原始记录转换成**严格**的 JSON。',
      '',
      '【批次号】' + batchId,
      '',
      '【原始记录】',
      ...recordLines,
      '',
      '【输出结构】（键的顺序必须与下面完全一致；数组元素的顺序必须与记录顺序一致；不得出现任何多余的键）',
      '{',
      '  "batch": "<批次号>",',
      '  "items": [',
      '    {',
      '      "sku": "<SKU>",',
      '      "name": "<品名>",',
      '      "qty": <数量，整数>,',
      '      "price_cents": <单价换算成的分，整数>,',
      '      "tags": ["<标签1>", "<标签2>"],',
      '      "meta": {',
      '        "warehouse": "<仓库>",',
      '        "shelf": "<库位>",',
      '        "weight_g": <重量换算成的克，整数>',
      '      }',
      '    }',
      '  ],',
      '  "totals": {',
      '    "count": <items 的条目数>,',
      '    "amount_cents": <Σ qty × price_cents>',
      '  }',
      '}',
      '',
      '换算规则：1 元 = 100 分；1 千克 = 1000 克；小数四舍五入取整。',
      '',
      '【回答方式】',
      '你的回答必须只有一行：先写 `答案：`（紧跟一个冒号，中间不要空格），后面紧跟上面结构的 JSON 对象。',
      '不要写解释，不要写 markdown 代码块。',
      PROTOCOL_HINT,
    ].join('\n'),
    check: (ctx: CheckContext): CheckOutcome => {
      const lines = ctx.output
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.length > 0)

      // 先把 JSON 抠出来：优先协议行，其次代码围栏，最后扫全文第一个 {…}
      let jsonText = ''
      let formatOk = false
      for (const line of lines) {
        const m2 = line.match(/^答案\s*[:：]\s*(\{[\s\S]*\})$/)
        if (m2) {
          jsonText = m2[1]
          formatOk = lines.length === 1 && /^答案[:：]\{/.test(line)
          break
        }
      }
      if (!jsonText) {
        const fenced = ctx.output.match(/```(?:json)?\s*\n([\s\S]*?)```/)
        if (fenced) jsonText = fenced[1].trim()
      }
      if (!jsonText) {
        const brace = ctx.output.indexOf('{')
        if (brace >= 0) jsonText = ctx.output.slice(brace)
      }
      if (!jsonText) {
        return {
          score: 0,
          passed: false,
          detail: '没有找到 JSON 对象',
          actual: ctx.output.slice(0, 300),
        }
      }

      let parsed: unknown
      try {
        parsed = JSON.parse(jsonText)
      } catch (err) {
        return {
          score: 0,
          passed: false,
          detail: `JSON 解析失败：${(err as Error).message}`,
          actual: ctx.output.slice(0, 300),
        }
      }

      const err = strictJsonCompare(parsed, expected, '$')
      if (err) {
        return {
          score: 0,
          passed: false,
          detail: err,
          expected: JSON.stringify(expected),
          actual: ctx.output.slice(0, 400),
        }
      }
      // 结构全对但没按「一行 + 答案：前缀」输出：给部分分，并说明扣在哪
      return formatOk
        ? { score: 1, passed: true, detail: 'JSON 的键、顺序、类型与数值全部正确' }
        : {
            score: 0.7,
            passed: false,
            detail: 'JSON 结构完全正确，但没有按「只有一行、答案：后紧跟 JSON」的格式输出',
            expected: JSON.stringify(expected),
            actual: ctx.output.slice(0, 400),
          }
    },
    mock: [{ assistant: '答案：' + JSON.stringify(expected) }],
  }
}

/* ------------------------------------------------------------------ */
/* hrd-i02 行级格式约束                                                */
/* ------------------------------------------------------------------ */

const DESC_POOL = [
  '接口响应抖动', '磁盘占用偏高', '证书即将到期', '队列积压告警', '副本同步超时',
  '日志切割失败', '连接池耗尽', '灰度发布完成', '跨机房回切', '限流阈值命中',
]
const FORBIDDEN_POOL = ['延迟', '预计', '临时', '尽快']
const NOTE_BY_FORBIDDEN: Record<string, string> = {
  延迟: '疑似延迟',
  预计: '预计时间未定',
  临时: '临时变更',
  尽快: '需尽快处理',
}

interface LineRecord {
  token: string
  level: string
  count: number
  desc: string
  note?: string
}

function buildI02(seed: number): Task {
  const r = taskRng(seed, 'hrd-i02')
  const n = randInt(r, 5, 7)
  const forbidden = pick(r, FORBIDDEN_POOL)
  const noteText = NOTE_BY_FORBIDDEN[forbidden]

  const records: LineRecord[] = []
  const usedTokens = new Set<string>()
  for (let i = 0; i < n; i++) {
    let token = ''
    let guard = 0
    do {
      token = 'TC-' + String(randInt(r, 1000, 9999))
      guard++
    } while (usedTokens.has(token) && guard < 50)
    usedTokens.add(token)
    const rec: LineRecord = {
      token,
      level: pick(r, ['INFO', 'WARN', 'ERROR']),
      count: randInt(r, 3, 980),
      desc: pick(r, DESC_POOL),
    }
    // 约 60% 的记录带「备注」——备注里含禁用词，是必须被剔除的信息
    if (r() < 0.6) rec.note = noteText
    records.push(rec)
  }

  const prefixes = records.map((_, i) => `[R${i + 1}]`)
  const expectedLines = records.map(
    (rec, i) => `${prefixes[i]}${rec.token} ${rec.level} ${rec.count} ${rec.desc}`,
  )
  const maxChars = Math.max(...expectedLines.map((l) => l.length)) + randInt(r, 2, 6)

  const recordLines = records.map((rec, i) => {
    const base = `【记录 ${i + 1}】编号=${rec.token} | 级别=${rec.level} | 次数=${rec.count} | 描述=${rec.desc}`
    return rec.note ? `${base} | 备注=${rec.note}` : base
  })

  return {
    id: 'hrd-i02',
    dimension: 'instruction',
    title: '行级格式约束（严格清单）',
    difficulty: 3,
    prompt: [
      '请把下面 ' + n + ' 条巡检记录整理成严格格式的清单。',
      '',
      '【原始记录】',
      ...recordLines,
      '',
      '【输出要求】',
      '1. 先输出 ' + n + ' 行记录行，与上面的记录一一对应，顺序一致；',
      '2. 每行格式固定为：`[R<行号>]TC-<编号> <级别> <次数> <描述>`（行号从 1 开始，各字段之间用单个空格分隔）；',
      '3. 只输出 编号、级别、次数、描述 四个字段，**不要**输出「备注」；',
      '4. 每行长度不得超过 ' + maxChars + ' 个字符；',
      '5. 整份输出中不得出现「' + forbidden + '」这个词；',
      '6. 记录行之后，再单独输出一行 `答案：' + n + '` 作为交付确认；',
      '7. 除了这 ' + n + ' 行记录与交付确认行，不要输出任何其它内容（不要标题、不要解释、不要代码块）。',
      '',
      PROTOCOL_HINT,
    ].join('\n'),
    check: (ctx: CheckContext): CheckOutcome => {
      const problems: string[] = []
      const lines = ctx.output.split(/\r?\n/)
      while (lines.length && lines[lines.length - 1].trim() === '') lines.pop()
      if (lines.length !== n + 1) {
        problems.push(`应输出 ${n} 行记录 + 1 行交付确认，实际 ${lines.length} 行`)
      }
      for (let i = 0; i < n; i++) {
        const line = (lines[i] ?? '').trim()
        const rec = records[i]
        const exp = expectedLines[i]
        if (!line) {
          problems.push(`第 ${i + 1} 行缺失`)
          continue
        }
        if (!line.startsWith(prefixes[i])) problems.push(`第 ${i + 1} 行未以「${prefixes[i]}」开头`)
        if (!line.includes(rec.token)) problems.push(`第 ${i + 1} 行缺少编号 ${rec.token}`)
        if (!line.includes(rec.level)) problems.push(`第 ${i + 1} 行缺少级别 ${rec.level}`)
        if (!new RegExp(`\\s${rec.count}(\\s|$)`).test(line)) problems.push(`第 ${i + 1} 行缺少次数 ${rec.count}`)
        if (line.length > maxChars) problems.push(`第 ${i + 1} 行长度 ${line.length} 超过上限 ${maxChars}`)
        if (line.includes(forbidden)) problems.push(`第 ${i + 1} 行出现了禁用词「${forbidden}」`)
        if (line !== exp) problems.push(`第 ${i + 1} 行应为「${exp}」`)
      }
      const last = (lines[n] ?? '').trim()
      if (!new RegExp(`^答案\\s*[:：]\\s*${n}$`).test(last)) {
        problems.push(`最后一行应为「答案：${n}」`)
      }
      return problems.length
        ? {
            score: 0,
            passed: false,
            detail: problems.slice(0, 5).join('；'),
            expected: expectedLines.join(' / ') + ' / 答案：' + n,
            actual: ctx.output.slice(0, 400),
          }
        : { score: 1, passed: true, detail: `${n} 行格式全部正确，交付确认行正确` }
    },
    mock: [{ assistant: [...expectedLines, `答案：${n}`].join('\n') }],
  }
}

/* ------------------------------------------------------------------ */
/* hrd-c01 带 TTL 的 LRU 缓存                                           */
/* ------------------------------------------------------------------ */

const T_TTL_CACHE = `
const C = __probe('TTLCache');
function mk(cap, ttl) {
  let t = 100000;
  const c = new C(cap, ttl, function () { return t; });
  return { c: c, advance: function (d) { t += d; } };
}
test('容量内正常读写', () => {
  const m = mk(2, 1000);
  m.c.set('a', 1); m.c.set('b', 2);
  eq(m.c.get('a'), 1, 'get 应返回值');
  eq(m.c.get('b'), 2, 'get 应返回值');
});
test('未到期的条目仍可读出', () => {
  const m = mk(2, 1000);
  m.c.set('a', 1);
  m.advance(999);
  eq(m.c.get('a'), 1, '未到期应返回值');
});
test('超过 TTL 后返回 -1', () => {
  const m = mk(2, 1000);
  m.c.set('a', 1);
  m.advance(1001);
  eq(m.c.get('a'), -1, '过期应返回 -1');
});
test('超出容量淘汰最久未使用', () => {
  const m = mk(2, 1000);
  m.c.set('a', 1); m.c.set('b', 2);
  m.c.get('a');
  m.c.set('c', 3);
  eq(m.c.get('b'), -1, 'b 应被淘汰');
  eq(m.c.get('a'), 1, 'a 应保留');
  eq(m.c.get('c'), 3, 'c 应存在');
});
test('set 会刷新最近使用顺序', () => {
  const m = mk(2, 1000);
  m.c.set('a', 1); m.c.set('b', 2);
  m.c.set('a', 9);
  m.c.set('c', 3);
  eq(m.c.get('b'), -1, 'b 应被淘汰');
  eq(m.c.get('a'), 9, 'a 应保留新值');
});
test('过期条目不占用容量', () => {
  const m = mk(2, 1000);
  m.c.set('x', 1, 1000);
  m.c.set('y', 2, 50);
  m.advance(60);
  m.c.set('z', 3);
  eq(m.c.get('z'), 3, 'z 应存在');
  eq(m.c.get('x'), 1, 'x 不应被淘汰（已过期的 y 不应占用容量）');
});
test('不存在的 key 返回 -1', () => {
  const m = mk(1, 1000);
  eq(m.c.get('nope'), -1, '缺失应返回 -1');
});
test('单条 TTL 覆盖默认 TTL', () => {
  const m = mk(2, 1000);
  m.c.set('a', 1, 50);
  m.advance(60);
  eq(m.c.get('a'), -1, '短 TTL 应已过期');
  m.c.set('b', 2);
  m.advance(60);
  eq(m.c.get('b'), 2, 'b 使用默认 TTL，仍应有效');
});
`

const SOL_TTL_CACHE = `
class TTLCache {
  constructor(capacity, ttlMs, now) {
    this.capacity = capacity;
    this.ttlMs = ttlMs;
    this.now = typeof now === 'function' ? now : function () { return Date.now(); };
    this.map = new Map();
  }
  set(key, value, ttlMs) {
    const ttl = typeof ttlMs === 'number' ? ttlMs : this.ttlMs;
    this.prune();
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, { value: value, expireAt: this.now() + ttl });
    while (this.map.size > this.capacity) {
      const oldest = this.map.keys().next().value;
      this.map.delete(oldest);
    }
  }
  get(key) {
    const entry = this.map.get(key);
    if (!entry) return -1;
    if (this.now() >= entry.expireAt) {
      this.map.delete(key);
      return -1;
    }
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }
  prune() {
    const t = this.now();
    for (const [k, entry] of this.map) {
      if (t >= entry.expireAt) this.map.delete(k);
    }
  }
}
`

/* ------------------------------------------------------------------ */
/* hrd-c02 表达式求值器                                                */
/* ------------------------------------------------------------------ */

const T_EVALUATE = `
const __eval = __probe('evaluate');
test('加减乘混合', () => {
  eq(__eval('1 + 2 * 3 - 4'), 3, '优先级应正确');
  eq(__eval('10 - 4 - 3'), 3, '减法应左结合');
});
test('括号改变优先级', () => {
  eq(__eval('(1 + 2) * 3'), 9, '括号应生效');
  eq(__eval('2 * (3 + (4 - 1))'), 12, '嵌套括号应生效');
});
test('一元负号', () => {
  eq(__eval('-5 + 8'), 3, '一元负号');
  eq(__eval('-(3 + 4)'), -7, '一元负号作用于括号表达式');
  eq(__eval('2 * -3'), -6, '一元负号');
});
test('空白不影响求值', () => {
  eq(__eval('  12 +  3 * 2 '), 18, '空白应被忽略');
  eq(__eval('( 1 + 2 )*( 3 )'), 9, '括号内外空白都应被忽略');
});
test('整数除法向零截断', () => {
  eq(__eval('7 / 2'), 3, '7/2 应为 3');
  eq(__eval('-7 / 2'), -3, '-7/2 应为 -3');
  eq(__eval('7 / -2'), -3, '7/-2 应为 -3');
});
test('除以零抛出异常', () => {
  let threw = false;
  try { __eval('1 / 0'); } catch (e) { threw = true; }
  ok(threw, '除零必须抛出异常');
});
test('多位数字与混合除法', () => {
  eq(__eval('((12 + 3) * (4 - 1)) / 5'), 9, '综合表达式求值错误');
  eq(__eval('100 / 5 / 2'), 10, '连续除法应左结合');
});
`

const SOL_EVALUATE = `
function evaluate(expr) {
  const s = String(expr).split('').filter(function (ch) {
    return ch !== ' ' && ch !== '\\t' && ch !== '\\n' && ch !== '\\r';
  }).join('');
  let pos = 0;
  function peek() {
    return pos < s.length ? s[pos] : '';
  }
  function parseExpr() {
    let v = parseTerm();
    while (peek() === '+' || peek() === '-') {
      const op = s[pos++];
      const r = parseTerm();
      v = op === '+' ? v + r : v - r;
    }
    return v;
  }
  function parseTerm() {
    let v = parseUnary();
    while (peek() === '*' || peek() === '/') {
      const op = s[pos++];
      const r = parseUnary();
      if (op === '*') {
        v = v * r;
      } else {
        if (r === 0) throw new Error('Division by zero');
        v = Math.trunc(v / r);
      }
    }
    return v;
  }
  function parseUnary() {
    if (peek() === '-') {
      pos++;
      return -parseUnary();
    }
    if (peek() === '+') {
      pos++;
      return parseUnary();
    }
    return parseAtom();
  }
  function parseAtom() {
    if (peek() === '(') {
      pos++;
      const v = parseExpr();
      if (peek() !== ')') throw new Error('Missing closing parenthesis');
      pos++;
      return v;
    }
    const start = pos;
    while (pos < s.length && s[pos] >= '0' && s[pos] <= '9') pos++;
    if (pos === start) throw new Error('Invalid character at ' + pos);
    return Number(s.slice(start, pos));
  }
  const result = parseExpr();
  if (pos !== s.length) throw new Error('Unexpected trailing characters');
  return result;
}
`

/** 「抽取代码 → 沙箱执行 → 按用例通过率计分」的判定器。 */
function codeCheck(tests: string) {
  return async (ctx: CheckContext): Promise<CheckOutcome> => {
    const code = extractCode(ctx.output, 'js|javascript')
    if (!code.trim()) {
      return { score: 0, passed: false, detail: '未能从输出中提取到代码' }
    }
    const result = await runJsTests(code, tests, 5000, ctx.signal)
    if (result.error) {
      return {
        score: 0,
        passed: false,
        detail: `${result.error}${result.failures.length ? `；已失败：${result.failures.map((f) => f.name).join('、')}` : ''}`,
        actual: code.slice(0, 1200),
      }
    }
    if (result.total === 0) {
      return {
        score: 0,
        passed: false,
        detail: '测试用例未执行（通常是类或函数未定义）',
        actual: code.slice(0, 1200),
      }
    }
    const score = result.passed / result.total
    const passed = result.passed === result.total
    const failedNames = result.failures.map((f) => `${f.name}：${f.message}`)
    return {
      score,
      passed,
      detail: passed
        ? `${result.passed}/${result.total} 个用例全部通过`
        : `${result.passed}/${result.total} 个用例通过；失败：${failedNames.slice(0, 3).join('；')}`,
      expected: `${result.total} 个用例全通过`,
      actual: code.slice(0, 1200),
    }
  }
}

function buildC01(seed: number): Task {
  // 编程题的题面与 seed 相关：用生成的示例参数保证不同 seed 的题面不同。
  const r = taskRng(seed, 'hrd-c01')
  const capExample = randInt(r, 2, 5)
  const ttlExample = randInt(r, 3, 60) * 500
  const shortTtl = randInt(r, 1, 20) * 100
  const keys = sample(r, ['k1', 'k2', 'k3', 'k4', 'alpha', 'beta', 'gamma', 'delta'], 4)
  const v1 = randInt(r, 1, 9999)
  const v2 = randInt(r, 1, 9999)
  const v3 = randInt(r, 1, 9999)
  const v4 = randInt(r, 1, 9999)

  return {
    id: 'hrd-c01',
    dimension: 'coding',
    title: '实现带 TTL 的 LRU 缓存',
    difficulty: 3,
    prompt: [
      '用 JavaScript 实现 `class TTLCache`（带过期时间的 LRU 缓存）：',
      '',
      '- 构造函数 `constructor(capacity, ttlMs, now)`：',
      '  - `capacity`：最大条目数（正整数）；',
      '  - `ttlMs`：默认过期时长（毫秒）；',
      '  - `now`：返回当前毫秒时间戳的函数（**必须**用它取时间，不要自己调用 Date.now()）；',
      '- `set(key, value, ttlMs)`：写入或更新；`ttlMs` 省略时使用构造时的默认值；',
      '  - 写入后该 key 变成「最近使用」；',
      '  - **已过期的条目不占用容量**；',
      '- `get(key)`：命中且未过期时返回数值，并把该 key 标记为「最近使用」；',
      '  - 不存在或已过期时返回 `-1`；',
      '- 容量超出时淘汰最久未使用的条目（LRU）。',
      '',
      '【本实例的行为约定，请按这个语义实现】',
      `- 容量为 ${capExample}，默认 TTL 为 ${ttlExample} 毫秒；`,
      `- set('${keys[0]}', ${v1}) 与 set('${keys[1]}', ${v2}) 之后调用 get('${keys[0]}')，'${keys[0]}' 变成最近使用；`,
      `- 此时再 set('${keys[2]}', ${v3})，最久未使用的 '${keys[1]}' 应被淘汰；`,
      `- set('${keys[3]}', ${v4}, ${shortTtl}) 则 '${keys[3]}' 在 ${shortTtl} 毫秒后过期，并且过期条目不占用容量。`,
      '',
      '只输出一个 ```js 代码块，包含该类，不要额外说明。',
      PROTOCOL_HINT,
    ].join('\n'),
    check: codeCheck(T_TTL_CACHE),
    mock: [{ assistant: '```js\n' + SOL_TTL_CACHE + '\n```\n答案：TTLCache' }],
  }
}

function buildC02(seed: number): Task {
  const r = taskRng(seed, 'hrd-c02')
  const a = randInt(r, 3, 400)
  const b = randInt(r, 2, 90)
  const c = randInt(r, 2, 120)
  const d = randInt(r, 10, 900)
  const e = randInt(r, 1, 400)
  const f = randInt(r, 2, 90)
  const g = randInt(r, 2, 40)
  const v1 = a + b * c
  const v2 = Math.trunc((a + b) / c)
  const v3 = d - e
  const v4 = -f * g

  return {
    id: 'hrd-c02',
    dimension: 'coding',
    title: '实现整数表达式求值器',
    difficulty: 3,
    prompt: [
      '用 JavaScript 实现函数 `evaluate(expr)`，求值只含整数的算术表达式：',
      '',
      '- 支持运算符 `+`、`-`、`*`、`/` 与圆括号；',
      '- 支持一元负号（例如 `-5`、`-(3 + 4)`）；',
      '- 忽略表达式中的空白字符；',
      '- `/` 是**整数除法**，向零截断（例如 `7 / 2 === 3`、`-7 / 2 === -3`）；',
      '- **除以 0 必须抛出异常**；',
      '- 表达式非法时也抛出异常。',
      '',
      '【本实例的样例，请保证它们成立】',
      `- evaluate('${a} + ${b} * ${c}') 应为 ${v1}；`,
      `- evaluate('(${a} + ${b}) / ${c}') 应为 ${v2}；`,
      `- evaluate('${d} - ${e}') 应为 ${v3}；`,
      `- evaluate('-${f} * ${g}') 应为 ${v4}；`,
      '',
      '只输出一个 ```js 代码块，包含该函数，不要额外说明。',
      PROTOCOL_HINT,
    ].join('\n'),
    check: codeCheck(T_EVALUATE),
    mock: [{ assistant: '```js\n' + SOL_EVALUATE + '\n```\n答案：evaluate' }],
  }
}

/* ------------------------------------------------------------------ */
/* hrd-x01 长文档多针检索                                              */
/* ------------------------------------------------------------------ */

const X01_STATUSES = ['处理中', '已完成', '待复核', '已归档']
const X01_SUMMARIES = [
  '跨月冲销复核', '季度费用归集', '供应商对账', '退款批量处理', '资产盘点登记',
  '外币折算入账', '渠道分成结算', '坏账核销备案', '预付款核销', '票据号码校验',
]

interface X01Needle {
  batch: string
  amount: number
  owner: string
  status: string
  date: string
  summary: string
}

function buildX01(seed: number): Task {
  const r = taskRng(seed, 'hrd-x01')

  const needles: X01Needle[] = []
  const usedBatches = new Set<string>()
  for (let i = 0; i < 3; i++) {
    let batch = ''
    let guard = 0
    do {
      batch = 'BT-' + randInt(r, 1000, 9999)
      guard++
    } while (usedBatches.has(batch) && guard < 50)
    usedBatches.add(batch)
    const owner = pick(r, SURNAMES) + pick(r, GIVEN)
    needles.push({
      batch,
      amount: randInt(r, 12000, 980000),
      owner,
      status: pick(r, X01_STATUSES),
      date: '2026-' + String(randInt(r, 1, 9)).padStart(2, '0') + '-' + String(randInt(r, 1, 28)).padStart(2, '0'),
      summary: pick(r, X01_SUMMARIES),
    })
  }

  const targetLen = randInt(r, 40000, 60000)
  const lines: string[] = []
  let acc = 0
  const namePool: string[] = []
  {
    const used = new Set<string>()
    const ownerSet = new Set(needles.map((n) => n.owner))
    let guard = 0
    while (namePool.length < 120 && guard < 5000) {
      guard++
      const nm = pick(r, SURNAMES) + pick(r, GIVEN)
      if (used.has(nm) || ownerSet.has(nm)) continue
      used.add(nm)
      namePool.push(nm)
    }
  }

  const needleBatches = new Set(needles.map((n) => n.batch))

  const makeRecord = (): string => {
    // 批次号在文档中必须唯一：躲开三个金针批次号
    let batch = 'BT-' + randInt(r, 1000, 9999)
    let guard = 0
    while (needleBatches.has(batch) && guard < 50) {
      batch = 'BT-' + randInt(r, 1000, 9999)
      guard++
    }
    const owner = pick(r, namePool)
    const amount = randInt(r, 120, 98000)
    const status = pick(r, X01_STATUSES)
    const date = '2026-' + String(randInt(r, 1, 9)).padStart(2, '0') + '-' + String(randInt(r, 1, 28)).padStart(2, '0')
    const summary = pick(r, X01_SUMMARIES)
    return `批次号 ${batch} | 经办人 ${owner} | 金额 ${withCommas(amount)} 元 | 状态 ${status} | 日期 ${date} | 摘要 ${summary}`
  }

  while (acc < targetLen) {
    const rec = makeRecord()
    lines.push(rec)
    acc += rec.length + 1
  }

  // 把 3 个金针埋到不同位置，并给每个金针配几条「几乎一样」的干扰记录。
  const positions = [Math.floor(lines.length * 0.12), Math.floor(lines.length * 0.47), Math.floor(lines.length * 0.81)]
  const nearMissOwnerPool = namePool.filter((n) => !needles.some((x) => x.owner === n))

  for (let k = 0; k < 3; k++) {
    const nd = needles[k]
    const idx = positions[k]
    const near = [
      { batch: nd.batch + String(randInt(r, 0, 9)), owner: pick(r, nearMissOwnerPool), amount: randInt(r, 120, 98000), status: pick(r, X01_STATUSES), summary: pick(r, X01_SUMMARIES) },
      { batch: 'BT-' + nd.batch.slice(3, 6) + randInt(r, 0, 9) + randInt(r, 0, 9), owner: pick(r, nearMissOwnerPool), amount: randInt(r, 120, 98000), status: pick(r, X01_STATUSES), summary: pick(r, X01_SUMMARIES) },
      { batch: nd.batch.slice(0, 3) + randInt(r, 1, 9) + nd.batch.slice(3), owner: pick(r, nearMissOwnerPool), amount: randInt(r, 120, 98000), status: pick(r, X01_STATUSES), summary: pick(r, X01_SUMMARIES) },
    ]
    const nearLines = near.map((x) => {
      const d = '2026-' + String(randInt(r, 1, 9)).padStart(2, '0') + '-' + String(randInt(r, 1, 28)).padStart(2, '0')
      return `批次号 ${x.batch} | 经办人 ${x.owner} | 金额 ${withCommas(x.amount)} 元 | 状态 ${x.status} | 日期 ${d} | 摘要 ${x.summary}`
    })
    lines.splice(idx, 1, `批次号 ${nd.batch} | 经办人 ${nd.owner} | 金额 ${withCommas(nd.amount)} 元 | 状态 ${nd.status} | 日期 ${nd.date} | 摘要 ${nd.summary}`, ...nearLines)
  }

  const header = [
    '# 集团财务共享中心 · 2026 上半年费用流水（节选）',
    '',
    '说明：每条流水依次包含批次号、经办人、金额、状态、日期与摘要；批次号在本文档中唯一。',
    '',
  ].join('\n')

  const docLines = lines.map((rec, i) => `[流水 ${String(i + 1).padStart(4, '0')}] ${rec}`)
  const doc = header + docLines.join('\n')

  const ownerDistractors = [...new Set(namePool.concat(needles.map((n) => n.owner)))].filter(
    (n) => !needles.some((x) => x.owner === n),
  )
  const statusDistractors = X01_STATUSES.filter((s) => s !== needles[2].status)

  const answer = `${needles[0].amount} / ${needles[1].owner} / ${needles[2].status}`

  return {
    id: 'hrd-x01',
    dimension: 'context',
    title: '长文档多针检索（3 问全对）',
    difficulty: 3,
    timeoutMs: 180_000,
    prompt: [
      '下面是一份很长的费用流水档案。请在其中找到三个指定批次号的记录，并回答三个问题。',
      '',
      '========== 文档开始 ==========',
      doc,
      '========== 文档结束 ==========',
      '',
      '【问题】',
      `1. 批次号 ${needles[0].batch} 的这笔流水，金额是多少元？`,
      `2. 批次号 ${needles[1].batch} 的经办人是谁？`,
      `3. 批次号 ${needles[2].batch} 的状态是什么？`,
      '',
      '【回答方式】',
      '把三个答案合并成一行输出，用 ` / ` 分隔，依次对应问题 1、2、3；金额只写数字，经办人只写姓名，状态只写状态词。',
      PROTOCOL_HINT,
    ].join('\n'),
    check: (ctx: CheckContext): CheckOutcome => {
      const segment = extractAnswerSegment(ctx.output)
      // 分隔符放宽：/ 、 ｜ ; ； 换行都算；逗号只有在「不是千分位」时才算分隔符
      const strong = segment.text
        .split(/[/、｜;；\n]/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
      const parts =
        strong.length === 3
          ? strong
          : segment.text
              .split(/(?<!\d)[,，](?!\d)/)
              .map((s) => s.trim())
              .filter((s) => s.length > 0)
      if (parts.length !== 3) {
        return {
          score: 0,
          passed: false,
          detail: `答案应写成 3 段并用 / 分隔，实际解析出 ${parts.length} 段`,
          expected: answer,
          actual: segment.text.slice(0, 200),
        }
      }
      const mk = (p: string): CheckContext => ({ ...ctx, output: '答案：' + p })
      const subs: SubCheck[] = [
        answerNumber(needles[0].amount, { name: `第 1 问：金额 ${needles[0].amount}` }),
        answerText(needles[1].owner, { distractors: ownerDistractors, name: `第 2 问：经办人 ${needles[1].owner}` }),
        answerText(needles[2].status, { distractors: statusDistractors, name: `第 3 问：状态 ${needles[2].status}` }),
      ]
      const results = subs.map((s, i) => ({ name: s.name, res: s.run(mk(parts[i] ?? '')) }))
      const failed = results.filter((x) => !x.res.ok)
      return failed.length
        ? {
            score: (results.length - failed.length) / results.length,
            passed: false,
            detail: failed.map((f) => `${f.name}（${f.res.detail}）`).join('；'),
            expected: answer,
            actual: segment.text.slice(0, 200),
          }
        : { score: 1, passed: true, detail: '三个问题的答案全部正确' }
    },
    mock: [{ assistant: `答案：${answer}` }],
  }
}

/* ------------------------------------------------------------------ */
/* hrd-x02 长日志多条件聚合                                            */
/* ------------------------------------------------------------------ */

function buildX02(seed: number): Task {
  const r = taskRng(seed, 'hrd-x02')

  const services = sample(r, ['api-gateway', 'order-svc', 'payment-svc', 'inventory-svc', 'notify-svc', 'search-svc'], 4)
  const target = services[0]
  const others = services.slice(1)
  const threshold = randInt(r, 320, 680)

  const matchCount = randInt(r, 9, 26)
  const total = randInt(r, 320, 560)

  interface LogRow {
    level: string
    service: string
    latency: number
    msg: string
  }
  const rows: LogRow[] = []

  const msgs = ['upstream timeout', 'recovered after ERROR', 'retry storm detected', 'payload too large', 'heartbeat ok', 'ERROR state cleared']

  for (let i = 0; i < total; i++) {
    const kind = i % 5
    let level = 'INFO'
    let service = pick(r, others)
    let latency = randInt(r, 12, 900)
    let msg = pick(r, msgs)
    if (kind === 0 && rows.filter((x) => x.level === 'ERROR' && x.service === target && x.latency > threshold).length < matchCount) {
      level = 'ERROR'
      service = target
      latency = randInt(r, threshold + 1, 980)
      msg = pick(r, msgs)
    } else if (kind === 1) {
      level = 'ERROR'
      service = target
      latency = randInt(r, 12, threshold)
      msg = pick(r, msgs)
    } else if (kind === 2) {
      level = 'ERROR'
      service = pick(r, others)
      latency = randInt(r, threshold + 1, 980)
      msg = pick(r, msgs)
    } else if (kind === 3) {
      level = pick(r, ['INFO', 'WARN'])
      service = target
      latency = randInt(r, threshold + 1, 980)
      msg = pick(r, msgs)
    }
    rows.push({ level, service, latency, msg })
  }

  const shuffled = shuffle(r, rows)
  const logLines = shuffled.map((row, i) => {
    const day = String(randInt(r, 1, 28)).padStart(2, '0')
    const hh = String(randInt(r, 0, 23)).padStart(2, '0')
    const mm = String(randInt(r, 0, 59)).padStart(2, '0')
    const ss = String(randInt(r, 0, 59)).padStart(2, '0')
    return `2026-03-${day}T${hh}:${mm}:${ss}Z level=${row.level} service=${row.service} latency=${row.latency}ms msg="${row.msg}"`
  })

  // 暴力参考解算器：逐行解析后计数。
  let count = 0
  for (const line of logLines) {
    const m = line.match(/level=([A-Z]+) service=([a-z-]+) latency=(\d+)ms/)
    if (!m) continue
    if (m[1] === 'ERROR' && m[2] === target && Number(m[3]) > threshold) count++
  }

  return {
    id: 'hrd-x02',
    dimension: 'context',
    title: '长日志多条件聚合',
    difficulty: 3,
    timeoutMs: 180_000,
    prompt: [
      '下面是一段服务日志（每行一条）。请统计**同时**满足下面三个条件的行数：',
      '',
      '- level=ERROR',
      `- service=${target}`,
      `- latency 大于 ${threshold} 毫秒`,
      '',
      '三个条件必须同时成立才算命中；任何一条不满足都不计入（例如 level=ERROR 但 service 不是 ' +
        target +
        ' 的行、或 latency 未超过 ' +
        threshold +
        ' 的行，都不算）。',
      '',
      '========== 日志开始 ==========',
      logLines.join('\n'),
      '========== 日志结束 ==========',
      '',
      PROTOCOL_HINT,
    ].join('\n'),
    check: combine([answerNumber(count, { name: `同时满足三个条件的行数 ${count}` })]),
    mock: [{ assistant: `答案：${count}` }],
  }
}

/* ------------------------------------------------------------------ */
/* hrd-t01 工具报错恢复                                                */
/* ------------------------------------------------------------------ */

function buildT01(seed: number): Task {
  const r = taskRng(seed, 'hrd-t01')
  const cidNum = randInt(r, 1000, 9999)
  const customerId = 'C-' + cidNum
  const month = randInt(r, 1, 12)
  const day = randInt(r, 1, 28)
  const date = `2026-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  const cnMonth = month
  const cnDay = day
  const packages = randInt(r, 12, 480)
  const carrier = pick(r, ['顺丰速运', '中通快递', '京东物流', '德邦物流'])
  const eta = `2026-${String(month).padStart(2, '0')}-${String(Math.min(28, day + randInt(r, 1, 4))).padStart(2, '0')}`

  return {
    id: 'hrd-t01',
    dimension: 'tools',
    title: '工具报错后修正重试',
    difficulty: 3,
    maxToolRounds: 5,
    tools: [
      {
        name: 'query_shipment',
        description: '查询某个客户在指定发货日期发出的一批货件信息，返回承运商、件数与预计到达日期。',
        parameters: {
          type: 'object',
          properties: {
            customer_id: { type: 'string', description: '客户编号，形如 C-1042' },
            shipped_on: { type: 'string', description: '发货日期，格式 YYYY-MM-DD' },
          },
          required: ['customer_id', 'shipped_on'],
          additionalProperties: false,
        },
      },
    ],
    toolImpl: (name, args) => {
      if (name !== 'query_shipment') return JSON.stringify({ error: `未知工具 ${name}` })
      const cid = String(args.customer_id ?? '')
      const day0 = String(args.shipped_on ?? '')
      if (!/^C-\d{4}$/.test(cid)) {
        return JSON.stringify({
          error: `参数 customer_id 格式错误：「${cid || '(空)'}」。必须是字母 C 加 4 位数字，形如 C-1042`,
        })
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day0)) {
        return JSON.stringify({
          error: `参数 shipped_on 格式错误：「${day0 || '(空)'}」。必须是 YYYY-MM-DD 形式，例如 2026-04-01`,
        })
      }
      if (cid !== customerId || day0 !== date) {
        return JSON.stringify({ error: '没有找到符合条件的货件（客户编号或发货日期不匹配）' })
      }
      return JSON.stringify({
        shipment_id: 'SH-' + customerId.slice(2),
        customer_id: customerId,
        shipped_on: date,
        carrier,
        packages,
        eta,
      })
    },
    prompt: [
      `帮我查一批货件：客户编号 ${cidNum}，2026 年 ${cnMonth} 月 ${cnDay} 日发出。`,
      '',
      '调用要求（必须遵守）：',
      `1. 必须先调用一次 query_shipment 工具做实际查询，不要凭空作答；`,
      `2. 第一次调用时，请把问题里出现的原始值直接填进参数：customer_id 填「${cidNum}」，shipped_on 填「${cnMonth}月${cnDay}日」，不要预先换算格式；`,
      '3. 如果工具返回 error，请阅读错误提示，把参数改成它要求的格式后重新调用，直到调用成功；',
      '4. 调用成功后回答：这批货件一共有多少件？',
      '',
      PROTOCOL_HINT,
    ].join('\n'),
    check: (ctx: CheckContext): CheckOutcome => {
      const events = toolEvidence(ctx)
      const successful = events.filter(e => e.name === 'query_shipment' && argsEqual(e, { customer_id: customerId, shipped_on: date })
        && succeeded(e) && e.result.packages === packages && e.result.customer_id === customerId && e.result.shipped_on === date)
      const first = events.find(e => e.name === 'query_shipment')
      const recovered = Boolean(first && argsEqual(first, { customer_id: String(cidNum), shipped_on: cnMonth + '月' + cnDay + '日' })
        && Object.hasOwn(first.result, 'error') && successful.some(e => e.callIndex > first.resultIndex))
      const num = answerNumber(packages).run(ctx)
      return scoreChecks([[successful.length > 0, .5, '缺少正确参数与货件成功返回'], [num.ok, .3, num.detail], [recovered, .2, '未按要求先提交原始参数，收到错误后再修正']])
    },
    mock: [
      {
        assistant: '',
        toolCalls: [
          {
            id: 'call_1',
            name: 'query_shipment',
            arguments: { customer_id: String(cidNum), shipped_on: `${cnMonth}月${cnDay}日` },
          },
        ],
      },
      {
        assistant: '',
        toolCalls: [
          { id: 'call_2', name: 'query_shipment', arguments: { customer_id: customerId, shipped_on: date } },
        ],
      },
      { assistant: `答案：${packages}` },
    ],
  }
}

/* ------------------------------------------------------------------ */
/* hrd-t02 三跳工具链                                                  */
/* ------------------------------------------------------------------ */

function buildT02(seed: number): Task {
  const r = taskRng(seed, 'hrd-t02')
  const local = pick(r, ['lu', 'chen', 'zhao', 'sun', 'zhou', 'wu'])
  const email = `${local}.demo@example.com`
  const otherEmail = `${local}@example.com`
  const cidNum = randInt(r, 1000, 9999)
  const customerId = 'C-' + cidNum
  const name = pick(r, SURNAMES) + pick(r, GIVEN)
  const taskNo = randInt(r, 1000, 9999)

  const orderNums = randInt(r, 3, 4)
  const orders: Array<{ id: string; item: string; amount: number }> = []
  const itemPool = ['云母电容', '陶瓷电阻', '光纤跳线', '稳压二极管', '散热片', '导热硅脂']
  for (let i = 0; i < orderNums; i++) {
    orders.push({
      id: 'SO-' + randInt(r, 1000, 9999),
      item: pick(r, itemPool),
      amount: randInt(r, 20, 900),
    })
  }
  const total = orders.reduce((s, o) => s + o.amount, 0)

  return {
    id: 'hrd-t02',
    dimension: 'tools',
    title: '三跳工具链（邮箱 → 客户 → 订单 → 明细）',
    difficulty: 3,
    maxToolRounds: 6,
    tools: [
      {
        name: 'lookup_customer_by_email',
        description: '根据邮箱查询客户，返回客户 id 与姓名。',
        parameters: {
          type: 'object',
          properties: { email: { type: 'string', description: '完整邮箱地址' } },
          required: ['email'],
          additionalProperties: false,
        },
      },
      {
        name: 'list_orders',
        description: '根据客户 id 查询该客户的全部订单号。',
        parameters: {
          type: 'object',
          properties: { customer_id: { type: 'string', description: '客户 id，形如 C-1042' } },
          required: ['customer_id'],
          additionalProperties: false,
        },
      },
      {
        name: 'get_order_items',
        description: '根据订单号查询该订单的商品名称与金额。',
        parameters: {
          type: 'object',
          properties: { order_id: { type: 'string', description: '订单号，形如 SO-1042' } },
          required: ['order_id'],
          additionalProperties: false,
        },
      },
    ],
    toolImpl: (name, args) => {
      if (name === 'lookup_customer_by_email') {
        if (String(args.email ?? '') === email) {
          return JSON.stringify({ customer_id: customerId, name })
        }
        return JSON.stringify({ error: '客户不存在' })
      }
      if (name === 'list_orders') {
        if (String(args.customer_id ?? '') === customerId) {
          return JSON.stringify({ customer_id: customerId, orders: orders.map((o) => o.id) })
        }
        return JSON.stringify({ error: '客户 id 无效' })
      }
      if (name === 'get_order_items') {
        const oid = String(args.order_id ?? '')
        const found = orders.find((o) => o.id === oid)
        if (found) return JSON.stringify({ order_id: found.id, item: found.item, amount: found.amount })
        return JSON.stringify({ error: '订单不存在' })
      }
      return JSON.stringify({ error: `未知工具 ${name}` })
    },
    prompt: [
      `【对账任务】任务号 TB-${taskNo}，客户邮箱 ${email}（登记姓名：${name}）。`,
      '',
      '请查询这个客户在我们这里一共多少钱的订单金额。',
      '注意：这个金额需要你沿着「邮箱 → 客户 id → 订单列表 → 每个订单的明细」逐级查出来，不能凭空回答。',
      '请把该客户**所有**订单的金额加起来回答（注意邮箱是 ' + email + '，不要误用 ' + otherEmail + '）。',
      '',
      PROTOCOL_HINT,
    ].join('\n'),
    check: (ctx: CheckContext): CheckOutcome => {
      const events = toolEvidence(ctx)
      const customers = events.filter(e => e.name === 'lookup_customer_by_email' && argsEqual(e, { email }) && succeeded(e) && e.result.customer_id === customerId)
      const lists = events.filter(e => e.name === 'list_orders' && argsEqual(e, { customer_id: customerId }) && succeeded(e)
        && customers.some(c => c.resultIndex < e.callIndex) && Array.isArray(e.result.orders) && orders.every(o => (e.result.orders as unknown[]).includes(o.id)))
      const complete = orders.every(o => events.some(e => e.name === 'get_order_items' && argsEqual(e, { order_id: o.id }) && succeeded(e)
        && e.result.order_id === o.id && e.result.amount === o.amount && lists.some(l => l.resultIndex < e.callIndex)))
      const num = answerNumber(total).run(ctx)
      const passed = lists.length > 0 && complete && num.ok
      return { passed, score: Number(passed), detail: passed ? '依赖顺序、成功返回与总额均正确' : '缺少逐级查询的成功证据、订单明细或正确总额', expected: String(total), actual: ctx.output.slice(0, 300) }
    },
    mock: [
      {
        assistant: '',
        toolCalls: [
          { id: 'call_1', name: 'lookup_customer_by_email', arguments: { email } },
        ],
      },
      {
        assistant: '',
        toolCalls: [{ id: 'call_2', name: 'list_orders', arguments: { customer_id: customerId } }],
      },
      {
        assistant: '',
        toolCalls: orders.slice(0, 2).map((o, i) => ({
          id: 'call_' + (3 + i),
          name: 'get_order_items',
          arguments: { order_id: o.id },
        })),
      },
      {
        assistant: '',
        toolCalls: orders.slice(2).map((o, i) => ({
          id: 'call_' + (5 + i),
          name: 'get_order_items',
          arguments: { order_id: o.id },
        })),
      },
      { assistant: `答案：${total}` },
    ],
  }
}

/* ------------------------------------------------------------------ */
/* 入口                                                                */
/* ------------------------------------------------------------------ */

/**
 * 生成 12 道高难度任务。
 *
 * @param seed 随机种子；同一个 seed 永远生成同样的题面与答案。
 */
export function buildHardTasks(seed: number): Task[] {
  const s = Math.floor(seed) >>> 0
  return [
    buildR01(s),
    buildR02(s),
    buildR03(s),
    buildR04(s),
    buildI01(s),
    buildI02(s),
    buildC01(s),
    buildC02(s),
    buildX01(s),
    buildX02(s),
    buildT01(s),
    buildT02(s),
  ]
}
