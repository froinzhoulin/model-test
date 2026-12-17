import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm, writeFile, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { runEvaluation } from '../src/runner.ts'
import { selectTasks } from '../src/tasks/index.ts'
import { applyRejudge, rejudgeRun } from '../src/rejudge.ts'
import { renderReport, suggestDifficulty } from '../src/report/html.ts'
import type { ModelConfig, RunConfig } from '../src/types.ts'
import { GRADER_VERSION } from '../src/provenance.ts'

const silent = () => {}
const logger = { info: silent, success: silent, warn: silent, error: silent, step: silent, plain: silent }

function mockModel(overrides: Partial<ModelConfig> = {}): ModelConfig {
  return {
    id: 'm',
    label: 'M',
    provider: 'mock',
    model: 'm',
    params: { passRate: 1 },
    ...overrides,
  }
}

test('重复采样：结果里带 passRate / passAtK，分数是各次平均', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-repeat-'))
  const config: RunConfig = {
    models: [mockModel()],
    concurrency: 2,
    temperature: 0,
    outputDir: dir,
    seed: 1,
    repeat: 3,
  }
  const tasks = selectTasks({ taskIds: ['rsn-001', 'rsn-005'] })
  const outcome = await runEvaluation({ config, tasks, logger })

  assert.equal(outcome.report.results.length, 2, '每个任务应汇总成一条结果')
  for (const r of outcome.report.results) {
    assert.equal(r.attempts?.length, 3, '应记录 3 次采样')
    assert.equal(r.passRate, 1)
    assert.equal(r.passAtK, true)
    assert.equal(r.passed, true)
    assert.equal(r.score, 1)
  }
  assert.equal(outcome.report.config.repeat, 3)

  await rm(dir, { recursive: true, force: true })
})

test('重复采样：不稳定模型会被区分成「不稳定」而不是「不会」', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-flaky-'))
  const config: RunConfig = {
    models: [mockModel({ id: 'flaky', params: { passRate: 0.5, flaky: true } })],
    concurrency: 1,
    temperature: 0,
    outputDir: dir,
    seed: 1,
    repeat: 6,
  }
  const tasks = selectTasks({ taskIds: ['rsn-001'] })
  const outcome = await runEvaluation({ config, tasks, logger })

  const r = outcome.report.results[0]
  assert.ok(r, '应产生结果')
  assert.equal(r.attempts?.length, 6)
  assert.ok(r.passRate !== undefined)
  assert.equal(r.passAtK, r.passRate > 0)
  // 分数应当落在 0~1 之间
  assert.ok(r.score >= 0 && r.score <= 1)

  await rm(dir, { recursive: true, force: true })
})

test('重判：同一批输出在新判定器下重算，能产出新旧对比', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-rejudge-'))
  const config: RunConfig = {
    models: [mockModel()],
    concurrency: 2,
    temperature: 0,
    outputDir: dir,
    seed: 1,
  }
  const tasks = selectTasks({ taskIds: ['rsn-001', 'rsn-005'] })
  const outcome = await runEvaluation({ config, tasks, logger })

  const rejudged = await rejudgeRun(outcome.outputDir)
  assert.equal(rejudged.rows.length, 2)
  assert.equal(rejudged.changedCount, 0, '判定器没改时分数不应变化')
  for (const row of rejudged.rows) {
    assert.equal(row.newScore, row.oldScore)
  }

  await rm(dir, { recursive: true, force: true })
})

test('重判：还原非默认种子，重复采样的推理与工具题保持满分', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-seeded-rejudge-'))
  try {
    const seed = 123
    const outcome = await runEvaluation({
      config: { models: [mockModel()], outputDir: dir, seed, repeat: 3 },
      tasks: selectTasks({ seed, dimensions: ['reasoning', 'tools'] }), logger,
    })
    assert.ok(outcome.report.results.every((r) => r.score === 1))
    const rejudged = await rejudgeRun(outcome.outputDir)
    assert.equal(rejudged.changedCount, 0)
    assert.equal(rejudged.rows.length, outcome.report.results.length)
    const updated = applyRejudge(outcome.report, rejudged)
    assert.equal(updated.config.graderVersion, GRADER_VERSION)
    for (const result of updated.results) {
      assert.equal(result.score, 1)
      assert.equal(result.passRate, 1)
      assert.equal(result.passAtK, true)
      assert.ok(result.attempts?.every((a) => a.passed))
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('重判：同步混合采样的分数、通过率和明细，保留调用失败', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-mixed-rejudge-'))
  try {
    const outcome = await runEvaluation({
      config: { models: [mockModel()], outputDir: dir, repeat: 3 },
      tasks: selectTasks({ taskIds: ['rsn-005'] }), logger,
    })
    const result = outcome.report.results[0]
    assert.ok(result.attempts)
    // 模拟旧判定器把 0.4% 判对，以及一次供应商调用失败。
    result.attempts[1].transcript = [{ role: 'assistant', content: '答案：0.4%' }]
    Object.assign(result.attempts[2], { error: '调用失败', detail: '调用失败', score: 0, passed: false, transcript: undefined })
    Object.assign(result, { score: 2 / 3, passed: false, passRate: 2 / 3, passAtK: true })
    await writeFile(path.join(outcome.outputDir, 'raw.jsonl'), JSON.stringify(result) + '\n')
    const rejudged = await rejudgeRun(outcome.outputDir)
    assert.equal(rejudged.changedCount, 1)
    const updated = applyRejudge(outcome.report, rejudged)
    const actual = updated.results[0]
    assert.equal(actual.score, 1 / 3)
    assert.equal(actual.passRate, 1 / 3)
    assert.equal(actual.passAtK, true)
    assert.equal(actual.passed, false)
    assert.deepEqual(actual.attempts?.map((a) => a.passed), [true, false, false])
    assert.equal(actual.attempts?.[2].error, '调用失败')
    assert.equal(updated.models[0].score, 1 / 3)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('重判：仅保留 raw.jsonl 的旧运行使用默认种子', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-legacy-rejudge-'))
  try {
    const outcome = await runEvaluation({
      config: { models: [mockModel()], outputDir: dir },
      tasks: selectTasks({ taskIds: ['hrd-r03'] }), logger,
    })
    assert.equal(outcome.report.config.seed, 20260101)
    await unlink(outcome.resultsPath)
    const rejudged = await rejudgeRun(outcome.outputDir)
    assert.equal(rejudged.rows[0].newScore, 1)
    assert.equal(rejudged.changedCount, 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('区分度视图：报告里标出「所有模型都满分」的题', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-disc-'))
  const config: RunConfig = {
    models: [mockModel({ id: 'a' }), mockModel({ id: 'b' })],
    concurrency: 4,
    temperature: 0,
    outputDir: dir,
    seed: 1,
  }
  const tasks = selectTasks({ taskIds: ['rsn-001', 'rsn-005'] })
  const outcome = await runEvaluation({ config, tasks, logger })

  const html = renderReport(outcome.report)
  assert.ok(html.includes('id="discrimination"'), '应有区分度区块')
  assert.equal((html.match(/class="disc-row"/g) ?? []).length, 2, '每题一行')
  assert.ok(html.includes('无区分度'), '全员满分应标为无区分度')

  await rm(dir, { recursive: true, force: true })
})

test('难度建议：按实测平均分给出 d1/d2/d3', () => {
  assert.equal(suggestDifficulty(1), 1)
  assert.equal(suggestDifficulty(0.5), 2)
  assert.equal(suggestDifficulty(0.1), 3)
})

test('区分度视图：模型分数不同时应算「有区分度」', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-disc2-'))
  const config: RunConfig = {
    // 中等模型按 passRate 固定过不了 rsn-001，参考模型全对 → 两边分数不同
    models: [
      mockModel({ id: 'ref' }),
      mockModel({ id: 'mid', params: { passRate: 0 } }),
    ],
    concurrency: 4,
    temperature: 0,
    outputDir: dir,
    seed: 1,
  }
  const tasks = selectTasks({ taskIds: ['rsn-001'] })
  const outcome = await runEvaluation({ config, tasks, logger })

  const html = renderReport(outcome.report)
  assert.ok(html.includes('有区分度'), '分数不同的题应标为有区分度')
  assert.ok(!html.includes('disc-tag tag-none'), '分数不同的题不应标为无区分度')

  await rm(dir, { recursive: true, force: true })
})
