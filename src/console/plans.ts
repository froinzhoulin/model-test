import { validateBudget } from '../budget.ts'
import type { RunConfig, RunConfigSnapshot, Dimension } from '../types.ts'
import { DIMENSIONS } from '../types.ts'
import { selectTasks } from '../tasks/index.ts'
import { isKnownProfile, selectTasksForProfile, type StoredTaskSet } from '../taskSets.ts'

/** 只含模型引用与运行参数；不复制密钥、端点或供应商私有参数。 */
export interface TestPlan extends Omit<RunConfig, 'models' | 'outputDir'> {
  modelIds: string[]
}

export interface TestPreset {
  id: string
  name: string
  plan: TestPlan
  createdAt: string
  updatedAt: string
}

function stringList(value: unknown, label: string, limit: number): string[] {
  if (!Array.isArray(value) || !value.length || value.length > limit ||
      value.some(v => typeof v !== 'string' || !v.trim() || v.length > 200)) throw Error(`${label}不能为空，且最多包含 ${limit} 项`)
  return [...new Set(value)]
}

/** 模板、预检与启动共用校验，按白名单构造可持久化的计划。 */
export function normalizePlan(input: Record<string, unknown>, defaults: Omit<RunConfig, 'models'> = {}, customTaskSets: StoredTaskSet[] = []): TestPlan {
  const number = (key: keyof TestPlan, fallback?: number): number | undefined => {
    const value = input[key] === undefined ? defaults[key as keyof typeof defaults] ?? fallback : input[key]
    if (value === undefined) return undefined
    if ((typeof value !== 'number' && typeof value !== 'string') || String(value).trim() === '' || !Number.isFinite(Number(value))) {
      throw Error(`${key} 必须为有效数字`)
    }
    return Number(value)
  }
  const plan: TestPlan = {
    modelIds: stringList(input.modelIds, '参与测试的模型', 200),
    profile: String(input.profile ?? defaults.profile ?? 'full') as TestPlan['profile'],
    seed: number('seed', 20260101),
    repeat: number('repeat', 1),
    concurrency: number('concurrency', 3),
    temperature: number('temperature'),
    maxTokens: number('maxTokens'),
    requestTimeoutMs: number('requestTimeoutMs'),
    taskTimeoutMs: number('taskTimeoutMs'),
    maxRetries: number('maxRetries'),
    providerConcurrency: number('providerConcurrency'),
    maxCost: number('maxCost'),
  }
  if (!isKnownProfile(plan.profile, customTaskSets)) throw Error('未知评测方案或题集不存在')
  if (!Number.isSafeInteger(plan.seed)) throw Error('种子必须是整数')
  if (plan.temperature !== undefined && (plan.temperature < 0 || plan.temperature > 2)) throw Error('温度必须为 0–2 的数字')
  // 控制台的测试范围以页面为准，不能悄悄继承 CLI 配置里的题目或多种子筛选。
  const dims = input.dimensions
  if (dims !== undefined) {
    plan.dimensions = stringList(dims, '能力维度', DIMENSIONS.length) as Dimension[]
    if (plan.dimensions.some(d => !DIMENSIONS.includes(d))) throw Error('包含未知评测维度')
  }
  const seeds = input.seeds
  if (seeds !== undefined) {
    if (!Array.isArray(seeds) || seeds.some(v => typeof v !== 'number')) throw Error('种子列表须包含 1–10 个不重复整数')
    plan.seeds = [...seeds]
  }
  const taskIds = input.taskIds
  if (taskIds !== undefined) plan.taskIds = stringList(taskIds, '指定题目', 1000)
  validateBudget({ ...plan, models: [] })
  const tasks = selectTasksForProfile(plan, customTaskSets)
  if (!tasks.length) throw Error('筛选后没有题目')
  if (plan.taskIds) {
    const scoped = plan.profile === 'quick' ? selectTasks({ ...plan, profile: 'full' }) : tasks
    if (plan.taskIds.some(id => !scoped.some(t => (t.familyId ?? t.id) === id))) throw Error('指定题目在当前方案或维度中不存在，请重新选择测试范围')
  }
  return plan
}

export function presetName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 60) throw Error('模板名称须为 1–60 个字符')
  return value.trim()
}

export function planFromSnapshot(config: RunConfigSnapshot, customTaskSets: StoredTaskSet[] = []): TestPlan {
  return normalizePlan({
    modelIds: config.models.map(m => m.id),
    profile: config.profile,
    dimensions: config.dimensions,
    taskIds: config.taskIds,
    concurrency: config.concurrency,
    repeat: config.repeat,
    seed: config.seed,
    seeds: config.seeds,
    temperature: config.temperature,
    maxTokens: config.maxTokens,
    requestTimeoutMs: config.requestTimeoutMs,
    taskTimeoutMs: config.taskTimeoutMs,
    maxRetries: config.maxRetries,
    providerConcurrency: config.providerConcurrency,
    maxCost: config.maxCost,
  }, {}, customTaskSets)
}
