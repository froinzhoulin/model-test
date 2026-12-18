import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildHardTasks } from '../src/tasks/hard.ts'
import { buildTasks, selectTasks } from '../src/tasks/index.ts'
import { replayMock } from '../scripts/replay-mock.ts'

const SEEDS = [1, 20260101, 999983]

test('难题自检命令回放工具证据并通过全部种子', () => {
  const script = fileURLToPath(new URL('../scripts/verify-hard.ts', import.meta.url))
  const result = spawnSync(process.execPath, [script], { encoding: 'utf8', windowsHide: true, timeout: 30_000 })
  assert.ifError(result.error)
  assert.equal(result.status, 0, result.stderr + result.stdout)
  assert.match(result.stdout, /全部通过/)
})

test('参数化难题：每个种子的参考实现都必须满分', async () => {
  const problems: string[] = []

  for (const seed of SEEDS) {
    for (const task of buildHardTasks(seed)) {
      const outcome = await task.check(replayMock(task))
      if (!outcome.passed || outcome.score < 1) {
        problems.push(`seed=${seed} ${task.id} 参考实现未通过：${outcome.detail}`)
      }
    }
  }

  assert.deepEqual(problems, [], `参考实现有失败：\n${problems.join('\n')}`)
})

test('参数化难题：换个种子题面必须变（抗记忆）', () => {
  const bySeed = SEEDS.map((seed) =>
    new Map(buildHardTasks(seed).map((t) => [t.id, t.prompt])),
  )

  for (const [id] of bySeed[0]) {
    const prompts = bySeed.map((m) => m.get(id))
    assert.ok(prompts.every(Boolean), `${id} 在某个种子下缺失`)
    assert.equal(new Set(prompts).size, prompts.length, `${id} 在不同种子下题面完全相同`)
  }
})

test('参数化难题：题面要求答案协议，且都带 mock', () => {
  for (const task of buildHardTasks(20260101)) {
    assert.ok(task.mock?.length, `${task.id} 缺少 mock`)
    if (task.dimension === 'coding') continue
    assert.ok(
      /答案[：:]\s*X/.test(task.prompt),
      `${task.id} 题面缺少答案协议（最后一行输出「答案：X」）`,
    )
  }
})

test('题集：换种子会换掉难题的实例，但题目 id 不变', () => {
  const a = selectTasks({ taskIds: ['hrd-r01'], seed: 11 })
  const b = selectTasks({ taskIds: ['hrd-r01'], seed: 12 })
  assert.equal(a.length, 1)
  assert.equal(b.length, 1)
  assert.equal(a[0].id, b[0].id)
  assert.notEqual(a[0].prompt, b[0].prompt)
})

test('题集：默认种子下固定题与难题都在', () => {
  const tasks = buildTasks()
  assert.ok(tasks.some((t) => t.id === 'rsn-001'))
  assert.ok(tasks.some((t) => t.id === 'hrd-r01'))
  assert.equal(tasks.filter((t) => t.dimension === 'reasoning').length >= 12, true)
})
