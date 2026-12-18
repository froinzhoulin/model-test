import { costSummary } from './cost.ts'
import { completedAttempts as attemptsOf, failureOf, FAILURE_LABELS } from './failures.ts'
import { DIMENSIONS, DIMENSION_LABELS } from './types.ts'
import type { RunReport, TaskResult } from './types.ts'
import { SUB_ABILITIES, subAbilityFor, TAXONOMY_VERSION } from './taskTaxonomy.ts'

export const ANALYSIS_VERSION = '1.3'
export type Interval = { low: number; high: number }
export function wilsonInterval(successes: number, total: number): Interval | null {
  if (!Number.isSafeInteger(total) || total < 1 || !Number.isSafeInteger(successes) || successes < 0 || successes > total) return null
  const z = 1.96, p = successes / total, z2 = z * z
  const center = (p + z2 / (2 * total)) / (1 + z2 / total)
  const margin = z * Math.sqrt(p * (1 - p) / total + z2 / (4 * total * total)) / (1 + z2 / total)
  return { low: Math.max(0, center - margin), high: Math.min(1, center + margin) }
}

/** Independent family means are bounded in [0,1]; repeated attempts stay inside their family. */
export function boundedMeanInterval(values: number[], confidence = 0.95): Interval | null {
  if (!values.length || confidence <= 0 || confidence >= 1 || !Number.isFinite(confidence) ||
      values.some(value => !Number.isFinite(value) || value < 0 || value > 1)) return null
  const center = values.reduce((sum, value) => sum + value, 0) / values.length
  const radius = Math.sqrt(Math.log(2 / (1 - confidence)) / (2 * values.length))
  return { low: Math.max(0, center - radius), high: Math.min(1, center + radius) }
}
const mean = (xs: number[]) => xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null
const clamp = (x: number) => Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : 0

export { attemptsOf }

export function percentile(values: number[], q: number): number | null {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const index = (sorted.length - 1) * q
  const lo = Math.floor(index)
  return sorted[lo] + (sorted[Math.ceil(index)] - sorted[lo]) * (index - lo)
}

/** 固定随机流的按题 bootstrap。区间只描述当前题集，不能推断通用智能。 */
export function bootstrapMean(values: number[], seed = 20260101): Interval | null {
  if (values.length < 2) return null
  let state = seed >>> 0
  const samples: number[] = []
  for (let b = 0; b < 1200; b++) {
    let sum = 0
    for (let i = 0; i < values.length; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      sum += values[Math.floor((state / 4294967296) * values.length)]
    }
    samples.push(sum / values.length)
  }
  return { low: percentile(samples, 0.025)!, high: percentile(samples, 0.975)! }
}

/** 按题族整簇抽样，保留各簇大小，使区间对应逐变体均分。 */
export function bootstrapClusters(rows:Array<{family:string;score:number}>):Interval|null {
 const groups=[...new Set(rows.map(r=>r.family))].map(f=>rows.filter(r=>r.family===f).map(r=>r.score))
 if(groups.length<2)return null
 let state=20260101;const samples:number[]=[]
 for(let b=0;b<1200;b++){let sum=0,count=0;for(let i=0;i<groups.length;i++){state=(Math.imul(state,1664525)+1013904223)>>>0;const group=groups[Math.floor(state/4294967296*groups.length)];sum+=group.reduce((a,b)=>a+b,0);count+=group.length}samples.push(sum/count)}
 return {low:percentile(samples,0.025)!,high:percentile(samples,0.975)!}
}
function summarize(rows: TaskResult[], familyOf: (row: TaskResult) => string = row => row.taskId.split('@')[0]) {
  const attempts = rows.flatMap(attemptsOf)
  const scores = rows.map((r) => mean(attemptsOf(r).map((a) => a.error ? 0 : clamp(a.score)))!)
  const errors = attempts.filter((a) => a.error).length
  const passAt1 = mean(rows.map((r) => attemptsOf(r).filter((a) => !a.error && a.passed).length / attemptsOf(r).length))
  const repeated = rows.filter((r) => attemptsOf(r).length > 1)
  const unstable = repeated.filter((r) => {
    const samples = attemptsOf(r)
    return samples.some((a) => a.passed !== samples[0].passed || a.score !== samples[0].score || Boolean(a.error) !== Boolean(samples[0].error))
  }).length
  return {
    tasks: rows.length,
    effectiveTasks: rows.filter(r => attemptsOf(r).some(a => !a.error)).length,
    failures: Object.entries(FAILURE_LABELS).map(([kind,label]) => ({kind,label,count:attempts.filter(a=>failureOf(a)===kind).length})).filter(x=>x.count),
    inferredFailures: attempts.filter(a=>a.error && !a.failureKind).length,
    score: mean(scores),
    interval: bootstrapClusters(rows.map((r,i)=>({family:familyOf(r),score:scores[i]}))),
    passAt1,
    anyPass: mean(rows.map((r) => Number(attemptsOf(r).some((a) => !a.error && a.passed)))),
    stablePass: mean(rows.map((row) => {
      const samples = attemptsOf(row)
      const complete = row.plannedSamples === undefined || samples.length === row.plannedSamples
      return Number(complete && samples.every(sample => !sample.error && sample.passed))
    })),
    repeatedTasks: repeated.length,
    unstableTasks: unstable,
    instability: repeated.length ? unstable / repeated.length : null,
    attempts: attempts.length,
    errors,
    errorRate: attempts.length ? errors / attempts.length : null,
    // 有效响应得分仍以题为单位加权，缺失响应不会补成零分。
    responseScore: mean(rows.map((r) => mean(attemptsOf(r).filter((a) => !a.error).map((a) => clamp(a.score))))
      .filter((v): v is number => v !== null)),
    latencyMedianMs: percentile(attempts.map((a) => a.latencyMs), 0.5),
    latencyP95Ms: percentile(attempts.map((a) => a.latencyMs), 0.95),
    sampleCounts: [...new Set(rows.map((r) => attemptsOf(r).length))].sort((a, b) => a - b),
  }
}

export type ModelAnalysis = ReturnType<typeof analyzeReport>['models'][number]

export function analyzeReport(report: RunReport) {
  const planned = report.config.plannedTaskIds?.length ?? report.tasks.length
  // 只使用报告中存在的题目；重复结果取最后一条，避免损坏日志重复计数。
  const taskIds = new Set(report.tasks.map((t) => t.id))
  const modelIds = new Set(report.models.map((m) => m.modelId))
  const unique = new Map<string, TaskResult>()
  for (const row of report.results) {
    if (taskIds.has(row.taskId) && modelIds.has(row.modelId) && attemptsOf(row).length) {
      unique.set(`${row.modelId}\0${row.taskId}`, row)
    }
  }
  const results = [...unique.values()]
  const taskById = new Map(report.tasks.map(t => [t.id, t]))
  const familyOf = (row: TaskResult) => taskById.get(row.taskId)?.familyId ?? row.taskId.split('@')[0]
  const models = report.models.map((model) => {
    const rows = results.filter((r) => r.modelId === model.modelId)
    const dimensions = DIMENSIONS.map((dimension) => ({
      dimension, label: DIMENSION_LABELS[dimension],
      ...summarize(rows.filter((r) => r.dimension === dimension), familyOf),
    }))
    const observed = dimensions.filter((d) => d.tasks)
    const difficulty = [1, 2, 3].map((level) => ({ level, ...summarize(rows.filter((r) => r.difficulty === level), familyOf) }))
    const subAbilities = SUB_ABILITIES.map(ability => {
      const subset = rows.filter(r => {
        const task = taskById.get(r.taskId)
        return subAbilityFor({ id: r.taskId, dimension: r.dimension,
          subAbility: report.config.taxonomyVersion === TAXONOMY_VERSION ? task?.subAbility : undefined }) === ability.id
      })
      const families = [...new Set(subset.map(familyOf))]
      const familyPass = families.map(family => {
        const members = subset.filter(r => familyOf(r) === family)
        return mean(members.map(r => mean(attemptsOf(r).map(a => Number(a.passed && !a.error)))!)) ?? 0
      })
      const passRate = mean(familyPass)
      return { ...ability, tasks: subset.length, families: families.length,
        attempts: subset.flatMap(attemptsOf).length, errors: subset.flatMap(attemptsOf).filter(a => a.error).length, passRate,
        interval: boundedMeanInterval(familyPass), intervalMethod: 'hoeffding' as const }
    })
    return {
      modelId: model.modelId, label: model.label, provider: model.provider,
      ...summarize(rows, familyOf),
      effectiveCoverage: planned ? rows.filter(r=>attemptsOf(r).some(a=>!a.error)).length / planned : null,
      cost: costSummary(report,model.modelId),
      coverage: planned ? rows.length / planned : null,
      balancedScore: mean(observed.map((d) => d.score!)),
      dimensions, difficulty, subAbilities,
      seedResults: (report.config.seeds ?? []).map(seed=>({seed,...summarize(rows.filter(r=>taskById.get(r.taskId)?.variantSeed===seed), familyOf)})),
    }
  })
  const taskQuality = report.tasks.map((task) => {
    // 请求失败不应让一道题看起来更有能力区分度。
    const scores = results.filter((r) => r.taskId === task.id).map((r) => ({
      modelId: r.modelId,
      score: mean(attemptsOf(r).filter((a) => !a.error).map((a) => clamp(a.score))),
    })).filter((r): r is { modelId: string; score: number } => r.score !== null)
    const spread = scores.length ? Math.max(...scores.map((s) => s.score)) - Math.min(...scores.map((s) => s.score)) : null
    const average = mean(scores.map((s) => s.score))
    const kind = scores.length < 2 ? 'insufficient' : spread! < 1e-9
      ? (average === 1 ? 'ceiling' : average === 0 ? 'floor' : 'flat') : 'mixed'
    return { taskId: task.id, dimension: task.dimension, familyId: task.familyId ?? task.id.split('@')[0],
      difficulty: task.difficulty, difficultyBasis: task.difficultyBasis ?? null,
      version: task.version ?? report.config.benchmarkVersion ?? null,
      mean: average, spread, kind, scores }
  })
  const comparisons: Array<{
    left: string; right: string; commonTasks: number; delta: number | null;
    interval: Interval | null; wins: number; ties: number; losses: number;
  }> = []
  for (let i = 0; i < models.length; i++) {
    for (let j = i + 1; j < models.length; j++) {
      const left = models[i].modelId, right = models[j].modelId
      const deltas: number[] = []
      const clustered: Array<{family:string;score:number}> = []
      for (const taskId of taskIds) {
        const a = unique.get(`${left}\0${taskId}`), b = unique.get(`${right}\0${taskId}`)
        if (!a || !b) continue
        const score = (r: TaskResult) => mean(attemptsOf(r).map((s) => s.error ? 0 : clamp(s.score)))!
        deltas.push(score(a) - score(b))
        clustered.push({family:familyOf(a),score:score(a)-score(b)})
      }
      comparisons.push({ left, right, commonTasks: deltas.length, delta: mean(deltas), interval: bootstrapClusters(clustered),
        wins: deltas.filter((d) => d > 1e-9).length, ties: deltas.filter((d) => Math.abs(d) <= 1e-9).length,
        losses: deltas.filter((d) => d < -1e-9).length })
    }
  }
  const warnings: string[] = []
  if (results.some(row => row.plannedSamples !== undefined && attemptsOf(row).length < row.plannedSamples)) {
    warnings.push('部分题目的计划采样尚未完成，统计仅包含已保存的样本。')
  }
  if (report.tasks.some(task => task.subAbility) && report.config.taxonomyVersion !== TAXONOMY_VERSION) {
    warnings.push('历史报告的子能力标签已按当前题型映射重算；原始答案与得分未改变。')
  }
  if (results.some(r => attemptsOf(r).some(a => a.error?.includes('安全执行不可用')))) warnings.push('部分编码题因本机隔离环境不可用而未评测；这是评测环境错误，不能据此判定模型能力不足。总分包含失败，请同时查看覆盖和有效响应分数。')
  if (models.some((m) => m.provider === 'mock')) warnings.push('包含 Mock 模拟数据，仅用于验证流程与演示，不能代表真实模型能力。')
  if (models.some((m) => m.coverage !== null && m.coverage < 1)) warnings.push('存在未完成的题目。缺失结果没有计为零分，排名应以共同完成题目为依据。')
  const present = DIMENSIONS.filter((d) => results.some((r) => r.dimension === d))
  if (present.length < DIMENSIONS.length) warnings.push(`仅覆盖 ${present.length}/5 个维度，结论限于已测维度。`)
  if (models.some((m) => m.tasks < 20 || m.dimensions.some((d) => d.tasks > 0 && d.tasks < 5))) warnings.push('部分模型或维度的题目较少，建议补充不同题型与种子后再下结论。')
  if (models.some((m) => m.repeatedTasks < m.tasks)) warnings.push('部分题目只有一次采样，尚不能观察这些题目的回答稳定性。')
  if (new Set(models.flatMap((m) => m.sampleCounts)).size > 1) warnings.push('采样次数不一致。至少一次通过率随采样次数增加而升高，不宜直接据此比较模型。')
  if (models.some((m) => m.errors)) warnings.push('存在执行或调用失败。总分包含这些失败，请结合有效响应得分与失败率区分能力和可用性。')
  const comparable = taskQuality.filter((t) => t.kind !== 'insufficient')
  if (comparable.length && comparable.filter((t) => t.kind === 'ceiling').length / comparable.length > 0.5) warnings.push('超过一半可比较题目被所有模型满分通过，建议增加应用挑战题与难题。')
  return { version: ANALYSIS_VERSION, taxonomyVersion: TAXONOMY_VERSION, plannedTasks: planned, models, comparisons, taskQuality, warnings,
    methodology: '逐题平均分包含调用失败；维度均衡分对已测维度等权。95% 自助区间以题目为重采样单位（1200 次，多种子题按题族聚合），仅反映当前题集的分数变化；不覆盖题集偏差、种子变化或通用能力。至少一次通过率受采样次数影响，不同采样次数不宜直接比较。' }
}
