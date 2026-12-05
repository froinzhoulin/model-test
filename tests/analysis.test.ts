import assert from 'node:assert/strict'
import { test } from 'node:test'
import { analyzeReport, bootstrapMean, percentile, wilsonInterval, boundedMeanInterval } from '../src/analysis.ts'
import { aggregate } from '../src/runner.ts'
import { renderReport } from '../src/report/html.ts'
import type { RunReport, TaskResult } from '../src/types.ts'
import { subAbilityFor, TAXONOMY_VERSION } from '../src/taskTaxonomy.ts'

function row(taskId: string, score: number, modelId = 'a', extra: Partial<TaskResult> = {}): TaskResult {
  return { taskId, modelId, dimension: 'reasoning', title: taskId, difficulty: 1,
    passed: score === 1, score, detail: '', latencyMs: 100, ...extra }
}
function report(results: TaskResult[], plannedTaskIds?: string[]): RunReport {
  const models = ['a', 'b'].filter((id) => results.some((r) => r.modelId === id))
    .map((id) => ({ id, label: id, provider: 'openai' as const, model: id }))
  const tasks = [...new Map(results.map((r) => [r.taskId, {
    id: r.taskId, dimension: r.dimension, title: r.title, difficulty: r.difficulty, prompt: '',
  }])).values()]
  return { runId: 'test', startedAt: new Date(0).toISOString(), finishedAt: new Date(0).toISOString(),
    durationMs: 1, toolVersion: 'test', config: { models, seed: 123, concurrency: 1, plannedTaskIds },
    models: aggregate({ models }, results), tasks, results }
}

test('子能力画像显示题族样本量、通过率和非退化区间', () => {
  const data = analyzeReport(report([row('rsn-001', 1), row('rsn-005', 0)]))
  const math = data.models[0].subAbilities.find(a => a.id === 'math')!
  assert.equal(math.tasks, 2)
  assert.equal(math.families, 2)
  assert.equal(math.passRate, 0.5)
  assert.ok(math.interval && math.interval.low < 0.5 && math.interval.high > 0.5)
  assert.ok(wilsonInterval(1, 1)!.low < 1)
})

test('子能力使用全部重复采样，交换采样顺序不改变结论', () => {
  const attempts = [
    { passed: true, score: 1, detail: '', latencyMs: 1 },
    { passed: false, score: 0, detail: '', latencyMs: 1 },
  ]
  const input = report([row('rsn-001', 0.5, 'a', { attempts }), row('rsn-005', 0.5, 'a', { attempts: structuredClone(attempts) })])
  const before = analyzeReport(input).models[0].subAbilities.find(ability => ability.id === 'math')!
  assert.equal(before.passRate, 0.5)
  input.results.forEach(result => result.attempts!.reverse())
  const after = analyzeReport(input).models[0].subAbilities.find(ability => ability.id === 'math')!
  assert.equal(after.passRate, before.passRate)
  assert.deepEqual(after.interval, before.interval)
})

test('显式题族参与统计，重复同族不会虚增独立样本量', () => {
  const input = report([row('rsn-001', 1), row('rsn-004', 0)])
  input.tasks.forEach(task => { task.familyId = 'same-family' })
  const model = analyzeReport(input).models[0]
  assert.equal(model.interval, null)
  const math = model.subAbilities.find(ability => ability.id === 'math')!
  assert.equal(math.families, 1)
  assert.deepEqual(math.interval, { low: 0, high: 1 })
})

test('题型标签按实际能力归类并纠正旧报告标签', () => {
  assert.equal(subAbilityFor({ id: 'rsn-003', dimension: 'reasoning' }), 'logic')
  assert.equal(subAbilityFor({ id: 'hrd-r01', dimension: 'reasoning' }), 'logic')
  assert.equal(subAbilityFor({ id: 'tool-006', dimension: 'tools' }), 'recovery')
  assert.equal(subAbilityFor({ id: 'tool-007', dimension: 'tools' }), 'tool_dependency')
  const input = report([row('rsn-003', 1)])
  input.tasks[0].subAbility = 'math'
  const analysis = analyzeReport(input)
  assert.equal(analysis.taxonomyVersion, TAXONOMY_VERSION)
  assert.equal(analysis.models[0].subAbilities.find(ability => ability.id === 'logic')?.tasks, 1)
})

test('区间不把分数比例当作二项计数，保守界保留小样本不确定性', () => {
  assert.equal(wilsonInterval(0.5, 2), null)
  assert.equal(wilsonInterval(3, 2), null)
  assert.equal(boundedMeanInterval([]), null)
  assert.equal(boundedMeanInterval([NaN]), null)
  const few = boundedMeanInterval([1, 1])!
  const many = boundedMeanInterval(Array(50).fill(1))!
  assert.ok(few.low < many.low && many.low < 1)
  assert.equal(few.high, 1)
})

test('分析：均衡分对维度等权，不受某一维度题量支配', () => {
  const data = analyzeReport(report([row('r1', 1), row('r2', 1), row('c1', 0, 'a', { dimension: 'coding' })]))
  assert.equal(data.models[0].score, 2 / 3)
  assert.equal(data.models[0].balancedScore, 0.5)
  assert.equal(data.models[0].dimensions.find((d) => d.dimension === 'context')?.score, null)
})

test('分析：重复题按题聚合，失败率、稳定性与有效响应分数分开计算', () => {
  const a = row('r1', 0.5)
  a.attempts = [
    { passed: true, score: 1, detail: '', latencyMs: 100 },
    { passed: false, score: 0, detail: 'timeout', error: 'timeout', latencyMs: 300 },
  ]
  const data = analyzeReport(report([a, row('r2', 1)]))
  const actual = data.models[0]
  assert.equal(actual.score, 0.75)
  assert.equal(actual.passAt1, 0.75)
  assert.equal(actual.anyPass, 1)
  assert.equal(actual.stablePass, 0.5)
  assert.equal(actual.errorRate, 1 / 3)
  assert.equal(actual.responseScore, 1)
  assert.equal(actual.instability, 1)
  assert.equal(actual.latencyMedianMs, 100)
  assert.ok(Math.abs(actual.latencyP95Ms! - 280) < 1e-9)
  assert.deepEqual(actual.interval, bootstrapMean([0.5, 1]))
})

test('分析：缺失结果不填零，同题配对只用共同完成题', () => {
  const data = analyzeReport(report([row('r1', 1), row('r2', 0), row('r1', 0.5, 'b')], ['r1', 'r2']))
  assert.equal(data.models[1].score, 0.5)
  assert.equal(data.models[1].coverage, 0.5)
  assert.equal(data.comparisons[0].commonTasks, 1)
  assert.equal(data.comparisons[0].delta, 0.5)
  assert.equal(data.comparisons[0].interval, null)
  assert.equal(data.taskQuality.find((q) => q.taskId === 'r2')?.kind, 'insufficient')
  assert.ok(data.warnings.some((w) => w.includes('未完成')))
})

test('分析：采样次数不一致会提示通过率的比较限制', () => {
  const repeated = row('r1', 1, 'b', { attempts: [
    { passed: true, score: 1, detail: '', latencyMs: 1 },
    { passed: true, score: 1, detail: '', latencyMs: 1 },
  ] })
  assert.ok(analyzeReport(report([row('r1', 1), repeated])).warnings.some((w) => w.includes('采样次数不一致')))
})

test('分析：相同部分分没有区分度，调用失败不参与区分度', () => {
  const data = analyzeReport(report([
    row('flat', 0.5), row('flat', 0.5, 'b'), row('failed', 1), row('failed', 0, 'b', { error: '401' }),
  ]))
  assert.equal(data.taskQuality.find((q) => q.taskId === 'flat')?.kind, 'flat')
  assert.equal(data.taskQuality.find((q) => q.taskId === 'failed')?.kind, 'insufficient')
})

test('分析：重复日志只计一次，空数据不产生伪造分数', () => {
  const data = analyzeReport(report([row('r1', 0), row('r1', 1)]))
  assert.equal(data.models[0].tasks, 1)
  assert.equal(data.models[0].score, 1)
  const empty = analyzeReport(report([]))
  assert.deepEqual(empty.models, [])
  assert.deepEqual(empty.comparisons, [])
  assert.equal(percentile([], 0.5), null)
  assert.equal(bootstrapMean([1]), null)
})

test('分析：区间可复现，常数题集不制造差异', () => {
  const values = [0, 0.3, 0.5, 1, 0.8]
  assert.deepEqual(bootstrapMean(values), bootstrapMean(values))
  assert.deepEqual(bootstrapMean([1, 1, 1]), { low: 1, high: 1 })
  const data = analyzeReport(report([row('r1', 1), row('r2', 0), row('r1', 1, 'b'), row('r2', 0, 'b')]))
  assert.deepEqual(data.comparisons[0].interval, { low: 0, high: 0 })
})

test('报告：包含分析、模拟数据限制、导出与未测状态', () => {
  const input = report([row('r1', 1), row('r2', 0), row('r1', 1, 'b')])
  input.models[0].provider = 'mock'
  input.models[0].label = '<img src=x onerror=alert(1)>'
  const html = renderReport(input)
  assert.ok(html.includes('维度均衡分'))
  assert.ok(html.includes('不能用于真实能力排名'))
  assert.ok(html.includes('导出分析 CSV'))
  assert.ok(html.includes('unmeasured'))
  assert.ok(!html.includes('<img src=x onerror=alert(1)>'))
})

test('报告：维度列连续分组，无有效响应时不推断题目难度', () => {
  const input = report([
    row('r1', 1), row('c1', 1, 'a', { dimension: 'coding' }), row('r2', 1),
    row('failed', 0, 'a', { error: 'timeout' }), row('failed', 0, 'b', { error: 'timeout' }),
  ])
  const html = renderReport(input)
  const matrix = html.slice(html.indexOf('<section id="matrix">'), html.indexOf('<section id="discrimination">'))
  const reasoningColumn = matrix.indexOf('title="r2 · r2"')
  const codingColumn = matrix.indexOf('title="c1 · c1"')
  assert.ok(reasoningColumn >= 0 && codingColumn > reasoningColumn)
  const failed = html.match(/<tr class="disc-row"[^>]*data-task="failed"[\s\S]*?<\/tr>/)?.[0]
  assert.ok(failed?.includes('证据不足'))
  assert.ok(!failed?.includes('disc-diff'))
})
