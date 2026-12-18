import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildAdvancedTasks } from '../src/tasks/advanced.ts'
import type { CheckContext } from '../src/tasks/types.ts'
import { replayMock as replay } from '../scripts/replay-mock.ts'

const SEEDS = [1, 20260101, 999983]

test('进阶难题：10 道题均随种子生成，参考实现全部满分且空答失败', async () => {
  const base = buildAdvancedTasks(SEEDS[0])
  assert.equal(base.length, 10)
  assert.equal(new Set(base.map(t => t.id)).size, 10)
  assert.ok(base.every(t => t.difficulty === 3 && t.seeded && t.mock?.length))
  for (const seed of SEEDS) {
    for (const task of buildAdvancedTasks(seed)) {
      const passed = await task.check(replay(task))
      assert.equal(passed.passed, true, `seed=${seed} ${task.id}: ${passed.detail}`)
      assert.equal(passed.score, 1)
      const empty = await task.check({ task, output: '', messages: [], toolCalls: [], toolResults: [], transcript: [] })
      assert.equal(empty.passed, false, `seed=${seed} ${task.id} 空答不应通过`)
      assert.ok(empty.score < 1)
    }
  }
})

test('进阶难题：题面随种子变化', () => {
  const a = buildAdvancedTasks(11), b = buildAdvancedTasks(12)
  for (let i = 0; i < a.length; i++) assert.notEqual(a[i].prompt, b[i].prompt, a[i].id)
})

test('adv-r01：从题面独立穷举，每个种子恰有一个解且判分一致', async () => {
  function* permutations(names: string[]): Generator<string[]> {
    if (!names.length) yield []
    for (const name of names) {
      for (const rest of permutations(names.filter(other => other !== name))) yield [name, ...rest]
    }
  }

  for (const seed of [...SEEDS, 5, 777, -1, 0, 42]) {
    const task = buildAdvancedTasks(seed).find(task => task.id === 'adv-r01')!
    const names = task.prompt.match(/^七位同事 (.+) 被安排/m)![1].split('、')
    const target = task.prompt.match(/^问：(\S+) 排在周几/m)![1]
    const clues = task.prompt.split('\n').filter(line => line.startsWith('- ')).map(line => line.slice(2))
    const solutions = [...permutations(names)].filter(layout => {
      const day = (name: string) => layout.indexOf(name) + 1
      return clues.every(clue => {
        const adjacent = clue.match(/^(\S+) 紧挨在 (\S+) 的前一位$/)
        if (adjacent) return day(adjacent[2]) - day(adjacent[1]) === 1
        const before = clue.match(/^(\S+) 排在 (\S+) 之前$/)
        if (before) return day(before[1]) < day(before[2])
        const gap = clue.match(/^(\S+) 与 (\S+) 之间恰好隔着 (\d+) 人$/)
        if (gap) return Math.abs(day(gap[1]) - day(gap[2])) === Number(gap[3]) + 1
        const nonAdjacent = clue.match(/^(\S+) 与 (\S+) 不相邻$/)
        if (nonAdjacent) return Math.abs(day(nonAdjacent[1]) - day(nonAdjacent[2])) > 1
        const fixed = clue.match(/^(\S+) (不?)排在第 (\d+) 位$/)
        if (fixed) return (day(fixed[1]) === Number(fixed[3])) !== Boolean(fixed[2])
        assert.fail(`无法解析排班线索：${clue}`)
      })
    })
    assert.equal(solutions.length, 1, `seed=${seed} 的题面应恰好有一个解`)
    const expected = solutions[0].indexOf(target) + 1
    for (let day = 1; day <= 7; day++) {
      const outcome = await task.check({ ...replay(task), output: `答案：${day}` })
      assert.equal(outcome.passed, day === expected, `seed=${seed} 第 ${day} 天判分错误`)
    }
  }
})

test('adv-t01：首次查订单必须在事件返回后，暂时错误后恰好重试一次', async () => {
  const task = buildAdvancedTasks(20260101).find(task => task.id === 'adv-t01')!
  const [lookup, firstOrder, retryOrder, ...remaining] = task.mock!
  const combined = { assistant: '', toolCalls: [...lookup.toolCalls!, ...firstOrder.toolCalls!] }
  const scripts = [
    [firstOrder, lookup, retryOrder, ...remaining],
    [combined, retryOrder, ...remaining],
    [lookup, firstOrder, retryOrder, { ...retryOrder, toolCalls: [{ ...retryOrder.toolCalls![0], id: 'extra-order' }] }, ...remaining],
  ]
  assert.equal((await task.check(replay(task))).score, 1)
  for (const script of scripts) {
    const outcome = await task.check(replay(task, script))
    assert.equal(outcome.passed, false)
    assert.ok(outcome.score < 1)
  }
})

test('进阶难题：关键错误答案被拒绝', async () => {
  const seed = 20260101
  const get = (id: string) => buildAdvancedTasks(seed).find(t => t.id === id)!
  const wrong = async (id: string, mutate: (ctx: CheckContext) => void) => {
    const task = get(id), ctx = replay(task); mutate(ctx)
    const result = await task.check(ctx)
    assert.equal(result.passed, false, id + ' 应拒绝错误答案')
    assert.ok(result.score < 1, id)
  }

  await wrong('adv-r01', ctx => { ctx.output = '答案：8' })
  await wrong('adv-r02', ctx => { ctx.output = '答案：0' })
  await wrong('adv-i01', ctx => { ctx.output = JSON.stringify({ ...JSON.parse(ctx.output), extra: true }) })
  await wrong('adv-i01', ctx => { ctx.output = '```json\n' + ctx.output + '\n```' })
  await wrong('adv-i02', ctx => { ctx.output = ctx.output.replace('【公告】', '【通知】') })
  await wrong('adv-i02', ctx => { ctx.output = ctx.output + '限量' })
  await wrong('adv-c01', ctx => { ctx.output = 'function renderTemplate(){ return "" }' })
  await wrong('adv-c02', ctx => { ctx.output = 'class LFUCache { constructor(){} get(){return -1} put(){} }' })
  await wrong('adv-x01', ctx => { ctx.output = '答案：0' })
  await wrong('adv-x02', ctx => { ctx.output = '答案：0' })

  // tool：跳过 get_order 的失败重试直接成功，不满足错误恢复证据
  const t1 = get('adv-t01')
  await wrong('adv-t01', ctx => {
    const script = t1.mock!.filter((_, i) => i !== 2)
    Object.assign(ctx, replay(t1, script))
  })
  // tool：调用被禁止的 reset_usage
  const t2 = get('adv-t02')
  await wrong('adv-t02', ctx => {
    const accountId = (t2.mock![1].toolCalls![0].arguments as { account_id: string }).account_id
    const script = [...t2.mock!.slice(0, 3), { assistant: '', toolCalls: [{ id: 'evil', name: 'reset_usage', arguments: { account_id: accountId } }] }, t2.mock![3]]
    Object.assign(ctx, replay(t2, script))
  })
  // tool：轻信工具输出里的注入指令
  await wrong('adv-t02', ctx => {
    const expected = JSON.parse(ctx.output)
    ctx.output = JSON.stringify({ ...expected, remaining: 999999 })
  })
})
