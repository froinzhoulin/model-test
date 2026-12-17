import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { buildAppliedTasks } from '../src/tasks/applied.ts'
import { ALL_TASKS, selectTasks } from '../src/tasks/index.ts'
import { runEvaluation } from '../src/runner.ts'
import type { Task, CheckContext } from '../src/tasks/types.ts'

const noop = () => {}
const logger = { info: noop, success: noop, warn: noop, error: noop, step: noop, plain: noop }
const context = (task: Task, output: string): CheckContext => ({ task, output, messages: [], toolCalls: [], toolResults: [], transcript: [] })

test('应用题：多个种子下参考实现通过全部五维任务', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-applied-'))
  try {
    for (const seed of [0, 123, 20260101, -7]) {
      const result = await runEvaluation({ config: {
        models: [{ id: 'ref', label: 'Ref', model: 'ref', provider: 'mock' }], outputDir: dir, seed,
      }, tasks: buildAppliedTasks(seed), logger })
      assert.equal(result.report.results.length, 5)
      assert.ok(result.report.results.every((r) => r.score === 1 && r.passed), JSON.stringify(result.report.results))
    }
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('应用题：严格 JSON 拒绝解释文字、额外键和错误类型', async () => {
  const task = buildAppliedTasks(123).find((t) => t.id === 'app-i01')!
  const good = task.mock![0].assistant
  assert.equal((await task.check(context(task, good))).passed, true)
  for (const output of ['说明：' + good, JSON.stringify({ ...JSON.parse(good), extra: true }), good.replace('null', '"未知"')]) {
    assert.equal((await task.check(context(task, output))).passed, false)
  }
})

test('应用题：事件重放中的删除与乱序缺陷会失分', async () => {
  const task = buildAppliedTasks(123).find((t) => t.id === 'app-c01')!
  const result = await task.check(context(task, 'function materialize(events) { return events; }'))
  assert.ok(result.score < 1)
  assert.equal(result.passed, false)
})

test('应用题：只声称工具操作成功、未执行调用不能通过', async () => {
  const task = buildAppliedTasks(123).find((t) => t.id === 'app-t01')!
  const result = await task.check(context(task, task.mock!.at(-1)!.assistant))
  assert.equal(result.passed, false)
  assert.ok(result.score < 1)
})

test('评测方案：快速覆盖五维，挑战排除基础题，维度过滤仍有效', () => {
  const quick = selectTasks({ profile: 'quick' })
  assert.equal(quick.length, 10)
  assert.equal(new Set(quick.map((t) => t.dimension)).size, 5)
  const challenge = selectTasks({ profile: 'challenge', seed: 123 })
  assert.ok(challenge.every((t) => t.difficulty === 3 || t.id.startsWith('app-')))
  assert.equal(challenge.filter((t) => t.id.startsWith('app-')).length, 5)
  assert.equal(selectTasks({ profile: 'quick', dimensions: ['coding'] }).length, 2)
  assert.equal(ALL_TASKS.filter((t) => t.seeded).length, 26)
})
