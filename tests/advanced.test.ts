import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildAdvancedTasks } from '../src/tasks/advanced.ts'
import type { CheckContext, Task } from '../src/tasks/types.ts'

function replay(task: Task, script = task.mock!): CheckContext {
  const ctx: CheckContext = { task, output: '', messages: [], toolCalls: [], toolResults: [], transcript: [] }
  const impl = task.createToolImpl?.() ?? task.toolImpl
  for (const turn of script) {
    ctx.transcript.push({ role: 'assistant', content: turn.assistant, toolCalls: turn.toolCalls })
    if (!turn.toolCalls?.length) ctx.output = turn.assistant
    for (const call of turn.toolCalls ?? []) {
      ctx.toolCalls.push(call)
      const content = impl!(call.name, call.arguments)
      ctx.toolResults.push({ name: call.name, content })
      ctx.transcript.push({ role: 'tool', toolName: call.name, content })
    }
  }
  return ctx
}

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
