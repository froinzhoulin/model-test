import { projectTasks } from './projects.ts'
import { extraProjectTasks } from './projectExtra.ts'
import { buildHoldoutTasks } from './holdout.ts'
import { buildBusinessTasks } from './business.ts'
import type { Dimension, RunProfile } from '../types.ts'
import { DIMENSIONS, DIMENSION_LABELS } from '../types.ts'
import { codingTasks } from './coding.ts'
import { buildAppliedTasks } from './applied.ts'
import { buildAdvancedTasks } from './advanced.ts'
import { contextTasks } from './context.ts'
import { buildHardTasks } from './hard.ts'
import { instructionTasks } from './instruction.ts'
import { reasoningTasks } from './reasoning.ts'
import type { Task } from './types.ts'
import { toolsTasks } from './tools.ts'

export type { Task } from './types.ts'
export type { CheckContext, CheckOutcome } from './types.ts'

/** 默认种子：与配置文件里的 `run.seed` 默认值一致。 */
export const DEFAULT_SEED = 20260101

/**
 * 构建完整题集。
 *
 * 固定题（推理 / 指令 / 编码 / 上下文 / 工具）始终一致；
 * 参数化难题按 `seed` 生成 —— 换个种子，数字、人名、规模都会变，避免模型靠记忆答题。
 */
export function buildTasks(seed: number = DEFAULT_SEED): Task[] {
  return [
    ...reasoningTasks,
    ...instructionTasks,
    ...codingTasks,
    ...contextTasks,
    ...toolsTasks,
    ...buildHardTasks(seed).map((t) => ({ ...t, seeded: true })),
    ...buildAppliedTasks(seed),
    ...buildAdvancedTasks(seed),
  ]
}

export const ALL_TASKS: Task[] = buildTasks(DEFAULT_SEED)

export interface SelectOptions {
  profile?: RunProfile
  dimensions?: Dimension[]
  taskIds?: string[]
  /** 换种子即换一套参数化难题。 */
  seeds?: number[]
  seed?: number
}

/** 按维度与任务 id 过滤任务。 */
export function selectTasks(options: SelectOptions = {}): Task[] {
  if(options.seeds !== undefined){
    if(!Array.isArray(options.seeds)||!options.seeds.length||options.seeds.length>10||options.seeds.some(s=>!Number.isSafeInteger(s))||new Set(options.seeds).size!==options.seeds.length)throw new Error('种子列表须包含 1–10 个不重复整数')
    return options.seeds.flatMap((seed,index)=>selectTasks({...options,seeds:undefined,seed}).filter(t=>index===0||t.seeded).map(t=>t.seeded?{...t,id:t.id+'@'+seed,familyId:t.id,variantSeed:seed}:t))
  }
  let tasks = options.profile === 'project'
    ? [...projectTasks, ...extraProjectTasks]
    : options.profile === 'holdout'
      ? buildHoldoutTasks(options.seed ?? DEFAULT_SEED)
      : options.profile === 'business'
        ? buildBusinessTasks(options.seed ?? DEFAULT_SEED)
        : options.seed !== undefined && options.seed !== DEFAULT_SEED
          ? buildTasks(options.seed)
          : ALL_TASKS
  if (options.dimensions?.length) {
    const wanted = new Set(options.dimensions)
    tasks = tasks.filter((t) => wanted.has(t.dimension))
  }
  if (options.taskIds?.length) {
    const wanted = new Set(options.taskIds)
    tasks = tasks.filter((t) => wanted.has(t.id))
  }
  if (options.profile === 'challenge') tasks = tasks.filter((t) => t.difficulty === 3 || t.id.startsWith('app-'))
  if (options.profile === 'quick') tasks = DIMENSIONS.flatMap((d) => tasks.filter((t) => t.dimension === d).slice(0, 2))
  return tasks
}

/** 当前公开入口能直接选择的全部题目，用于 CLI 校验显式 --tasks。 */
export function allProfileTasks(seed: number = DEFAULT_SEED): Task[] {
  return [
    ...ALL_TASKS,
    ...projectTasks,
    ...extraProjectTasks,
    ...buildHoldoutTasks(seed),
    ...buildBusinessTasks(seed),
  ]
}

/** 校验题集自身的一致性。 */
export function validateTaskSet(tasks: Task[] = ALL_TASKS): string[] {
  const errors: string[] = []
  const ids = new Set<string>()

  for (const t of tasks) {
    if (ids.has(t.id)) errors.push(`任务 id 重复: ${t.id}`)
    ids.add(t.id)
    if (!DIMENSIONS.includes(t.dimension)) {
      errors.push(`${t.id} 的维度非法: ${t.dimension}`)
    }
    if (!t.title) errors.push(`${t.id} 缺少 title`)
    if (!t.prompt && !t.messages) errors.push(`${t.id} 缺少 prompt 与 messages`)
    if (typeof t.check !== 'function') errors.push(`${t.id} 缺少 check`)
    if (t.difficulty < 1 || t.difficulty > 3) errors.push(`${t.id} 的 difficulty 非法: ${t.difficulty}`)
    if (!t.mock?.length && t.source !== 'imported') errors.push(`${t.id} 缺少 mock 脚本（离线自测需要）`)
  }

  return errors
}

/** 维度统计。 */
export function tasksByDimension(tasks: Task[] = ALL_TASKS): Record<string, number> {
  const out: Record<string, number> = {}
  for (const dim of DIMENSIONS) {
    out[DIMENSION_LABELS[dim]] = tasks.filter((t) => t.dimension === dim).length
  }
  return out
}
