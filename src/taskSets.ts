import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { DIMENSIONS, DIMENSION_LABELS, type Dimension, type RunProfile } from './types.ts'
import { DEFAULT_SEED, selectTasks, tasksByDimension, type SelectOptions } from './tasks/index.ts'
import type { CheckContext, CheckOutcome, Task } from './tasks/types.ts'
import { BENCHMARK_VERSION } from './provenance.ts'

export class TaskSetError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export type TaskGrader =
  | { type: 'exact'; expected: string; ignoreCase?: boolean; ignoreWhitespace?: boolean; fromAnswerLine?: boolean }
  | { type: 'oneOf'; expected: string[]; ignoreCase?: boolean; ignoreWhitespace?: boolean; fromAnswerLine?: boolean }
  | { type: 'contains'; expected: string | string[]; ignoreCase?: boolean; fromAnswerLine?: boolean }
  | { type: 'regex'; pattern: string; flags?: string }
  | { type: 'json'; expected: unknown }
  | { type: 'number'; expected: number; tolerance?: number; fromAnswerLine?: boolean }

export interface ImportedTaskSpec {
  id: string
  dimension: Dimension
  title: string
  difficulty: 1 | 2 | 3
  prompt: string
  system?: string
  subAbility?: string
  difficultyBasis?: string
  version?: string
  timeoutMs?: number
  sampleAnswer?: string
  grading: TaskGrader
}

export interface StoredTaskSet {
  id: string
  name: string
  description?: string
  version?: string
  createdAt: string
  updatedAt: string
  tasks: ImportedTaskSpec[]
}

export interface TaskSetSummary {
  id: string
  profile: RunProfile
  name: string
  description: string
  builtin: boolean
  version: string
  seed: number
  taskCount: number
  byDimension: Record<string, number>
  createdAt: string | null
  updatedAt: string | null
}

export interface TaskSetDetail extends TaskSetSummary {
  tasks: Array<{
    id: string
    dimension: Dimension
    dimensionLabel: string
    title: string
    difficulty: number
    prompt: string
    system: string
    messages: unknown[] | null
    tools: Array<{ name: string; description?: string; parameters?: unknown }> | null
    maxToolRounds: number | null
    seeded: boolean
    familyId: string | null
    subAbility: string | null
    difficultyBasis: string | null
    version: string | null
    executionRuntime: string | null
    timeoutMs: number | null
    grading: TaskGrader | { type: 'builtin' }
    /** 用户显式填写的示例答案；为空时由判定规则自动生成。 */
    sampleAnswer: string | null
    /** 实际用于 Mock 的参考输出（显式示例或自动生成）。 */
    mockSample: string | null
  }>
}

export const BUILTIN_TASK_SETS: Array<{
  id: string
  profile: RunProfile
  name: string
  description: string
}> = [
  { id: 'full', profile: 'full', name: '日常测试', description: '五类日常题目全部测试，覆盖推理与数学、指令遵循、编码能力、长上下文和工具调用。' },
  { id: 'quick', profile: 'quick', name: '快速检查', description: '每个类别取前 2 道题，适合先快速确认模型是否可用。' },
  { id: 'challenge', profile: 'challenge', name: '难题挑战', description: '难度为 3 的难题与应用题，重点考察多约束和复杂问题处理。' },
  { id: 'holdout', profile: 'holdout', name: '换一组题', description: '独立于日常测试的五类留出场景，不会混入日常测试。' },
  { id: 'project', profile: 'project', name: '修复程序', description: '小型多文件仓库修复题，模型需要返回修复后的完整文件补丁。' },
  { id: 'business', profile: 'business', name: '业务测试', description: '合同、账单、审批和付款等模拟业务场景。' },
]

const BUILTIN_PROFILES = BUILTIN_TASK_SETS.map(set => set.profile)
const MAX_IMPORTED_SETS = 50
const MAX_IMPORTED_TASKS = 300
const TASK_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/
const GRADER_TYPES = ['exact', 'oneOf', 'contains', 'regex', 'json', 'number']

function text(value: unknown, label: string, min: number, max: number): string {
  if (typeof value !== 'string') throw new TaskSetError(400, `${label}必须是字符串`)
  const trimmed = value.trim()
  if (trimmed.length < min || trimmed.length > max) {
    throw new TaskSetError(400, `${label}长度须为 ${min}–${max} 个字符`)
  }
  return trimmed
}

function optionalText(value: unknown, label: string, max: number): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new TaskSetError(400, `${label}必须是字符串`)
  const trimmed = value.trim()
  if (!trimmed) return undefined
  if (trimmed.length > max) throw new TaskSetError(400, `${label}不能超过 ${max} 个字符`)
  return trimmed
}

function optionalBool(value: unknown, label: string): boolean | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'boolean') throw new TaskSetError(400, `${label}必须是 true 或 false`)
  return value
}

function parseGrader(value: unknown, label: string): TaskGrader {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TaskSetError(400, `${label}必须是对象，例如 {"type":"exact","expected":"1910"}`)
  }
  const raw = value as Record<string, unknown>
  const type = raw.type
  if (typeof type !== 'string' || !GRADER_TYPES.includes(type)) {
    throw new TaskSetError(400, `${label}.type 可选：${GRADER_TYPES.join(' / ')}`)
  }
  if (type === 'exact') {
    const grader: TaskGrader = { type, expected: text(raw.expected, `${label}.expected`, 1, 20_000) }
    const ignoreCase = optionalBool(raw.ignoreCase, `${label}.ignoreCase`)
    const ignoreWhitespace = optionalBool(raw.ignoreWhitespace, `${label}.ignoreWhitespace`)
    const fromAnswerLine = optionalBool(raw.fromAnswerLine, `${label}.fromAnswerLine`)
    if (ignoreCase !== undefined) grader.ignoreCase = ignoreCase
    if (ignoreWhitespace !== undefined) grader.ignoreWhitespace = ignoreWhitespace
    if (fromAnswerLine !== undefined) grader.fromAnswerLine = fromAnswerLine
    return grader
  }
  if (type === 'oneOf') {
    if (!Array.isArray(raw.expected) || !raw.expected.length || raw.expected.length > 100) {
      throw new TaskSetError(400, `${label}.expected 必须是包含 1–100 个候选答案的数组`)
    }
    const grader: TaskGrader = {
      type,
      expected: raw.expected.map((item, index) => text(item, `${label}.expected[${index}]`, 1, 5_000)),
    }
    const ignoreCase = optionalBool(raw.ignoreCase, `${label}.ignoreCase`)
    const ignoreWhitespace = optionalBool(raw.ignoreWhitespace, `${label}.ignoreWhitespace`)
    const fromAnswerLine = optionalBool(raw.fromAnswerLine, `${label}.fromAnswerLine`)
    if (ignoreCase !== undefined) grader.ignoreCase = ignoreCase
    if (ignoreWhitespace !== undefined) grader.ignoreWhitespace = ignoreWhitespace
    if (fromAnswerLine !== undefined) grader.fromAnswerLine = fromAnswerLine
    return grader
  }
  if (type === 'contains') {
    const expected = typeof raw.expected === 'string'
      ? text(raw.expected, `${label}.expected`, 1, 5_000)
      : Array.isArray(raw.expected) && raw.expected.length >= 1 && raw.expected.length <= 50
        ? raw.expected.map((item, index) => text(item, `${label}.expected[${index}]`, 1, 5_000))
        : null
    if (expected === null) throw new TaskSetError(400, `${label}.expected 必须是关键词字符串，或包含 1–50 个关键词的数组`)
    const grader: TaskGrader = { type, expected }
    const ignoreCase = optionalBool(raw.ignoreCase, `${label}.ignoreCase`)
    const fromAnswerLine = optionalBool(raw.fromAnswerLine, `${label}.fromAnswerLine`)
    if (ignoreCase !== undefined) grader.ignoreCase = ignoreCase
    if (fromAnswerLine !== undefined) grader.fromAnswerLine = fromAnswerLine
    return grader
  }
  if (type === 'regex') {
    const pattern = text(raw.pattern, `${label}.pattern`, 1, 500)
    const flags = optionalText(raw.flags, `${label}.flags`, 8) ?? ''
    if (!/^[imsu]*$/.test(flags) || new Set(flags).size !== flags.length) {
      throw new TaskSetError(400, `${label}.flags 只支持不重复的 i、m、s、u`)
    }
    try { new RegExp(pattern, flags) }
    catch (error) { throw new TaskSetError(400, `${label}.pattern 不是有效的正则表达式：${(error as Error).message}`) }
    return flags ? { type, pattern, flags } : { type, pattern }
  }
  if (type === 'json') {
    if (!Object.hasOwn(raw, 'expected')) throw new TaskSetError(400, `${label}.expected 不能为空`)
    if (JSON.stringify(raw.expected).length > 100_000) throw new TaskSetError(400, `${label}.expected 过大`)
    return { type, expected: raw.expected }
  }
  if (typeof raw.expected !== 'number' || !Number.isFinite(raw.expected)) {
    throw new TaskSetError(400, `${label}.expected 必须是有效数字`)
  }
  const grader: TaskGrader = { type: 'number', expected: raw.expected }
  if (raw.tolerance !== undefined && raw.tolerance !== null) {
    if (typeof raw.tolerance !== 'number' || !Number.isFinite(raw.tolerance) || raw.tolerance < 0 || raw.tolerance > 1e9) {
      throw new TaskSetError(400, `${label}.tolerance 必须是 0–1000000000 的数字`)
    }
    grader.tolerance = raw.tolerance
  }
  const fromAnswerLine = optionalBool(raw.fromAnswerLine, `${label}.fromAnswerLine`)
  if (fromAnswerLine !== undefined) grader.fromAnswerLine = fromAnswerLine
  return grader
}

function parseTaskSpec(value: unknown, label: string, seen: Set<string>): ImportedTaskSpec {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TaskSetError(400, `${label}必须是对象`)
  const raw = value as Record<string, unknown>
  const id = text(raw.id, `${label}.id`, 1, 64)
  if (!TASK_ID_PATTERN.test(id)) throw new TaskSetError(400, `${label}.id 只能包含字母、数字、下划线、点和连字符，且以字母或数字开头`)
  if (seen.has(id)) throw new TaskSetError(400, `题目 id 重复：${id}`)
  seen.add(id)
  if (typeof raw.dimension !== 'string' || !DIMENSIONS.includes(raw.dimension as Dimension)) {
    throw new TaskSetError(400, `${label}.dimension 可选：${DIMENSIONS.join(' / ')}`)
  }
  const title = text(raw.title, `${label}.title`, 1, 120)
  let difficulty: 1 | 2 | 3 = 2
  if (raw.difficulty !== undefined && raw.difficulty !== null) {
    if (raw.difficulty !== 1 && raw.difficulty !== 2 && raw.difficulty !== 3) {
      throw new TaskSetError(400, `${label}.difficulty 只能是 1、2 或 3`)
    }
    difficulty = raw.difficulty
  }
  const prompt = text(raw.prompt, `${label}.prompt`, 1, 20_000)
  const system = optionalText(raw.system, `${label}.system`, 20_000)
  const subAbility = optionalText(raw.subAbility, `${label}.subAbility`, 60)
  const difficultyBasis = optionalText(raw.difficultyBasis, `${label}.difficultyBasis`, 200)
  const version = optionalText(raw.version, `${label}.version`, 60)
  const sampleAnswer = optionalText(raw.sampleAnswer, `${label}.sampleAnswer`, 20_000)
  let timeoutMs: number | undefined
  if (raw.timeoutMs !== undefined && raw.timeoutMs !== null) {
    if (typeof raw.timeoutMs !== 'number' || !Number.isSafeInteger(raw.timeoutMs) || raw.timeoutMs < 1000 || raw.timeoutMs > 3_600_000) {
      throw new TaskSetError(400, `${label}.timeoutMs 须为 1000–3600000 的整数毫秒`)
    }
    timeoutMs = raw.timeoutMs
  }
  if (raw.grading === undefined) throw new TaskSetError(400, `${label}.grading 不能为空`)
  const grading = parseGrader(raw.grading, `${label}.grading`)
  return {
    id, dimension: raw.dimension as Dimension, title, difficulty, prompt,
    ...(system ? { system } : {}),
    ...(subAbility ? { subAbility } : {}),
    ...(difficultyBasis ? { difficultyBasis } : {}),
    ...(version ? { version } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(sampleAnswer ? { sampleAnswer } : {}),
    grading,
  }
}

export interface TaskSetDocument {
  name: string
  description?: string
  version?: string
  tasks: ImportedTaskSpec[]
}

/** 校验导入文件；只接受声明式判定器，不执行导入内容里的代码。 */
export function parseTaskSetDocument(value: unknown): TaskSetDocument {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TaskSetError(400, '题集文件必须是 JSON 对象，例如 {"name":"我的题集","tasks":[...]}')
  }
  const raw = value as Record<string, unknown>
  const name = text(raw.name, 'name', 1, 60)
  const description = optionalText(raw.description, 'description', 500)
  const version = optionalText(raw.version, 'version', 40)
  if (!Array.isArray(raw.tasks)) throw new TaskSetError(400, 'tasks 必须是数组（可以创建空题集后再添加题目）')
  if (raw.tasks.length > MAX_IMPORTED_TASKS) throw new TaskSetError(400, `每个题集最多导入 ${MAX_IMPORTED_TASKS} 道题`)
  const seen = new Set<string>()
  const tasks = raw.tasks.map((task, index) => parseTaskSpec(task, `tasks[${index}]`, seen))
  if (JSON.stringify(tasks).length > 4_000_000) throw new TaskSetError(400, '题集内容过大，请拆分为多个题集')
  return {
    name, tasks,
    ...(description ? { description } : {}),
    ...(version ? { version } : {}),
  }
}

/** 校验单道题目；用于在自定义题集中添加或修改题目。 */
export function parseSingleTask(value: unknown, existingIds: string[] = [], replacingId?: string): ImportedTaskSpec {
  const seen = new Set(existingIds.filter(id => id !== replacingId))
  return parseTaskSpec(value, '题目', seen)
}

function answerLine(output: string): string | undefined {
  const matches = [...output.matchAll(/答案\s*[：:]\s*([^\r\n]*)/g)]
  return matches.length ? matches[matches.length - 1][1] : undefined
}

function normalizeText(value: string, ignoreCase: boolean | undefined, ignoreWhitespace: boolean | undefined): string {
  let out = value.trim()
  if (ignoreWhitespace !== false) out = out.replace(/\s+/g, ' ')
  if (ignoreCase) out = out.toLowerCase()
  return out
}

function failure(detail: string, expected: string | undefined, ctx: CheckContext): CheckOutcome {
  return { passed: false, score: 0, detail, ...(expected !== undefined ? { expected } : {}), actual: ctx.output }
}

function success(detail: string, expected: string | undefined, ctx: CheckContext): CheckOutcome {
  return { passed: true, score: 1, detail, ...(expected !== undefined ? { expected } : {}), actual: ctx.output }
}

function stripJsonFence(output: string): string {
  const trimmed = output.trim()
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)
  return match ? match[1].trim() : trimmed
}

function compileGrader(grader: TaskGrader): Task['check'] {
  if (grader.type === 'exact') {
    const expected = normalizeText(grader.expected, grader.ignoreCase, grader.ignoreWhitespace)
    return (ctx) => {
      let source = ctx.output
      if (grader.fromAnswerLine) {
        const answer = answerLine(ctx.output)
        if (answer === undefined) return failure('没有找到「答案：」答案行', grader.expected, ctx)
        source = answer
      }
      const actual = normalizeText(source, grader.ignoreCase, grader.ignoreWhitespace)
      return actual === expected
        ? success('答案与预期完全一致', grader.expected, ctx)
        : failure('答案与预期不一致', grader.expected, ctx)
    }
  }
  if (grader.type === 'oneOf') {
    const candidates = grader.expected.map(item => normalizeText(item, grader.ignoreCase, grader.ignoreWhitespace))
    return (ctx) => {
      let source = ctx.output
      if (grader.fromAnswerLine) {
        const answer = answerLine(ctx.output)
        if (answer === undefined) return failure('没有找到「答案：」答案行', grader.expected.join(' | '), ctx)
        source = answer
      }
      const actual = normalizeText(source, grader.ignoreCase, grader.ignoreWhitespace)
      return candidates.includes(actual)
        ? success('答案命中可接受选项', grader.expected.join(' | '), ctx)
        : failure('答案不在可接受选项内', grader.expected.join(' | '), ctx)
    }
  }
  if (grader.type === 'contains') {
    const needles = Array.isArray(grader.expected) ? grader.expected : [grader.expected]
    return (ctx) => {
      let source = ctx.output
      if (grader.fromAnswerLine) {
        const answer = answerLine(ctx.output)
        if (answer === undefined) return failure('没有找到「答案：」答案行', needles.join('、'), ctx)
        source = answer
      }
      const haystack = grader.ignoreCase ? source.toLowerCase() : source
      const missing = needles.filter(needle => !haystack.includes(grader.ignoreCase ? needle.toLowerCase() : needle))
      return missing.length
        ? failure(`缺少关键词：${missing.join('、')}`, needles.join('、'), ctx)
        : success('包含全部要求的关键词', needles.join('、'), ctx)
    }
  }
  if (grader.type === 'regex') {
    const re = new RegExp(grader.pattern, grader.flags ?? '')
    return (ctx) => re.test(ctx.output)
      ? success('输出匹配正则表达式', `/${grader.pattern}/${grader.flags ?? ''}`, ctx)
      : failure('输出未匹配正则表达式', `/${grader.pattern}/${grader.flags ?? ''}`, ctx)
  }
  if (grader.type === 'json') {
    const expected = JSON.stringify(grader.expected)
    return (ctx) => {
      let parsed: unknown
      try { parsed = JSON.parse(stripJsonFence(ctx.output)) }
      catch { return failure('输出不是有效的 JSON', expected, ctx) }
      return isDeepStrictEqual(parsed, grader.expected)
        ? success('JSON 结果与预期一致', expected, ctx)
        : failure('JSON 结构与预期不一致', expected, ctx)
    }
  }
  const tolerance = grader.tolerance ?? 1e-6
  return (ctx) => {
    let source = ctx.output
    if (grader.fromAnswerLine) {
      const answer = answerLine(ctx.output)
      if (answer === undefined) return failure('没有找到「答案：」答案行', String(grader.expected), ctx)
      source = answer
    }
    const numbers = source.match(/-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi)
    if (!numbers?.length) return failure('输出中没有找到数字答案', String(grader.expected), ctx)
    const actual = Number(numbers[numbers.length - 1])
    if (!Number.isFinite(actual)) return failure('数字答案无法解析', String(grader.expected), ctx)
    const diff = Math.abs(actual - grader.expected)
    return diff <= tolerance
      ? success(`数字答案在容差范围内（相差 ${diff}）`, String(grader.expected), ctx)
      : failure(`数字答案与预期相差 ${diff}，超过容差 ${tolerance}`, String(grader.expected), ctx)
  }
}

function sampleForGrader(grader: TaskGrader): string | undefined {
  const prefix = 'fromAnswerLine' in grader && grader.fromAnswerLine ? '答案：' : ''
  if (grader.type === 'exact') return prefix + grader.expected
  if (grader.type === 'oneOf') return (grader.type === 'oneOf' && grader.fromAnswerLine ? '答案：' : '') + grader.expected[0]
  if (grader.type === 'contains') return Array.isArray(grader.expected) ? grader.expected.join(' ') : grader.expected
  if (grader.type === 'json') return JSON.stringify(grader.expected)
  if (grader.type === 'number') return prefix + String(grader.expected)
  return undefined
}

export function buildImportedTask(spec: ImportedTaskSpec): Task {
  const sample = spec.sampleAnswer ?? sampleForGrader(spec.grading)
  return {
    id: spec.id,
    dimension: spec.dimension,
    title: spec.title,
    difficulty: spec.difficulty,
    prompt: spec.prompt,
    ...(spec.system ? { system: spec.system } : {}),
    ...(spec.subAbility ? { subAbility: spec.subAbility } : {}),
    ...(spec.difficultyBasis ? { difficultyBasis: spec.difficultyBasis } : {}),
    ...(spec.version ? { version: spec.version } : {}),
    ...(spec.timeoutMs !== undefined ? { timeoutMs: spec.timeoutMs } : {}),
    source: 'imported',
    check: compileGrader(spec.grading),
    ...(sample !== undefined && sample !== '' ? { mock: [{ assistant: sample }] } : {}),
  }
}

export function tasksFromStoredSet(set: StoredTaskSet): Task[] {
  return set.tasks.map(buildImportedTask)
}

function dimensionCounts(tasks: Task[]): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const dimension of DIMENSIONS) counts[dimension] = tasks.filter(task => task.dimension === dimension).length
  return counts
}

export function createStoredTaskSet(input: unknown, existing: StoredTaskSet[]): StoredTaskSet {
  const doc = parseTaskSetDocument(input)
  if (existing.some(set => set.name.toLowerCase() === doc.name.toLowerCase())) {
    throw new TaskSetError(409, `已存在同名题集「${doc.name}」，请更换名称或先删除原题集`)
  }
  if (existing.length >= MAX_IMPORTED_SETS) throw new TaskSetError(400, `最多保存 ${MAX_IMPORTED_SETS} 个导入题集，请先删除不用的题集`)
  let id = ''
  do { id = 'custom-' + randomUUID().slice(0, 8) } while (existing.some(set => set.id === id))
  const now = new Date().toISOString()
  return {
    id,
    ...doc,
    version: doc.version ?? '1.0',
    createdAt: now,
    updatedAt: now,
  }
}

function storedSummary(set: StoredTaskSet): TaskSetSummary {
  const tasks = tasksFromStoredSet(set)
  return {
    id: set.id,
    profile: `custom:${set.id}`,
    name: set.name,
    description: set.description ?? '',
    builtin: false,
    version: set.version ?? '1.0',
    seed: DEFAULT_SEED,
    taskCount: tasks.length,
    byDimension: dimensionCounts(tasks),
    createdAt: set.createdAt,
    updatedAt: set.updatedAt,
  }
}

function builtinSummary(id: string, seed: number): { summary: TaskSetSummary; tasks: Task[] } {
  const meta = BUILTIN_TASK_SETS.find(set => set.id === id)
  if (!meta) throw new TaskSetError(404, '题集不存在')
  const tasks = selectTasks({ profile: meta.profile, seed })
  return {
    tasks,
    summary: {
      id: meta.id,
      profile: meta.profile,
      name: meta.name,
      description: meta.description,
      builtin: true,
      version: BENCHMARK_VERSION,
      seed,
      taskCount: tasks.length,
      byDimension: dimensionCounts(tasks),
      createdAt: null,
      updatedAt: null,
    },
  }
}

export function taskSetSummaries(customSets: StoredTaskSet[] = [], seed: number = DEFAULT_SEED): TaskSetSummary[] {
  return [
    ...BUILTIN_TASK_SETS.map(set => builtinSummary(set.id, seed).summary),
    ...customSets.map(storedSummary),
  ]
}

export function taskSetDetail(id: string, customSets: StoredTaskSet[] = [], seed: number = DEFAULT_SEED): TaskSetDetail {
  const builtin = BUILTIN_TASK_SETS.find(set => set.id === id)
  if (builtin) {
    const { summary, tasks } = builtinSummary(id, seed)
    return {
      ...summary,
      tasks: tasks.map(task => ({
        id: task.id,
        dimension: task.dimension,
        dimensionLabel: DIMENSION_LABELS[task.dimension],
        title: task.title,
        difficulty: task.difficulty,
        prompt: task.prompt ?? '',
        system: task.system ?? '',
        messages: task.messages ?? null,
        tools: task.tools?.map(tool => ({ name: tool.name, description: tool.description, parameters: tool.parameters })) ?? null,
        maxToolRounds: task.maxToolRounds ?? null,
        seeded: Boolean(task.seeded),
        familyId: task.familyId ?? null,
        subAbility: task.subAbility ?? null,
        difficultyBasis: task.difficultyBasis ?? null,
        version: task.version ?? null,
        executionRuntime: task.executionRuntime ?? null,
        timeoutMs: task.timeoutMs ?? null,
        grading: { type: 'builtin' },
        sampleAnswer: null,
        mockSample: null,
      })),
    }
  }
  const stored = customSets.find(set => set.id === id)
  if (!stored) throw new TaskSetError(404, '题集不存在')
  const tasks = tasksFromStoredSet(stored)
  return {
    ...storedSummary(stored),
    tasks: stored.tasks.map((spec, index) => ({
      id: spec.id,
      dimension: spec.dimension,
      dimensionLabel: DIMENSION_LABELS[spec.dimension],
      title: spec.title,
      difficulty: spec.difficulty,
      prompt: spec.prompt,
      system: spec.system ?? '',
      messages: null,
      tools: null,
      maxToolRounds: null,
      seeded: false,
      familyId: null,
      subAbility: spec.subAbility ?? null,
      difficultyBasis: spec.difficultyBasis ?? null,
      version: spec.version ?? null,
      executionRuntime: null,
      timeoutMs: spec.timeoutMs ?? null,
      grading: spec.grading,
      sampleAnswer: spec.sampleAnswer ?? null,
      mockSample: spec.sampleAnswer ?? sampleForGrader(spec.grading) ?? null,
    })),
  }
}

export function isKnownProfile(profile: string | undefined, customSets: StoredTaskSet[] = []): boolean {
  if (!profile) return false
  if (BUILTIN_PROFILES.includes(profile as RunProfile)) return true
  return profile.startsWith('custom:') && customSets.some(set => `custom:${set.id}` === profile)
}

export function profileDisplayName(profile: string | undefined, customSets: StoredTaskSet[] = []): string {
  const builtin = BUILTIN_TASK_SETS.find(set => set.profile === profile)
  if (builtin) return builtin.name
  if (profile?.startsWith('custom:')) return customSets.find(set => `custom:${set.id}` === profile)?.name ?? '自定义题集'
  return '自定义题集'
}

/** 按 profile 选择题集；内置方案走原逻辑，自定义题集按导入内容构建任务。 */
export function selectTasksForProfile(options: SelectOptions = {}, customSets: StoredTaskSet[] = []): Task[] {
  const profile = options.profile
  if (!profile || !profile.startsWith('custom:')) return selectTasks(options)
  const id = profile.slice('custom:'.length)
  const set = customSets.find(item => item.id === id)
  if (!set) throw new TaskSetError(404, '所选自定义题集不存在或已删除，请重新选择题集')
  if (options.seeds !== undefined) {
    if (!Array.isArray(options.seeds) || !options.seeds.length || options.seeds.length > 10 ||
        options.seeds.some(seed => !Number.isSafeInteger(seed)) || new Set(options.seeds).size !== options.seeds.length) {
      throw new Error('种子列表须包含 1–10 个不重复整数')
    }
  }
  let tasks = tasksFromStoredSet(set)
  if (options.dimensions?.length) {
    const wanted = new Set(options.dimensions)
    tasks = tasks.filter(task => wanted.has(task.dimension))
  }
  if (options.taskIds?.length) {
    const wanted = new Set(options.taskIds)
    tasks = tasks.filter(task => wanted.has(task.id))
  }
  return tasks
}

export function customProfileSummary(set: StoredTaskSet): TaskSetSummary {
  return storedSummary(set)
}

export function customSetTasksByDimension(set: StoredTaskSet): Record<string, number> {
  return tasksByDimension(tasksFromStoredSet(set))
}
