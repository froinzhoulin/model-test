/**
 * 校验参数化难题：多个种子下参考实现必须全过，且不同种子的题面必须不同。
 * 运行：node scripts/verify-hard.ts
 */
import { buildHardTasks } from '../src/tasks/hard.ts'
import type { CheckContext, Task } from '../src/tasks/types.ts'

function ctxFor(task: Task): CheckContext {
  const mock = task.mock ?? []
  const toolCalls = mock.flatMap((m) =>
    (m.toolCalls ?? []).map((c, i) => ({ id: c.id ?? `call_${i}`, name: c.name, arguments: c.arguments ?? {} })),
  )
  const assistants = mock.filter((m) => !m.toolCalls?.length)
  const output = assistants.length ? assistants[assistants.length - 1].assistant : ''
  return {
    task,
    output,
    messages: [],
    toolCalls,
    toolResults: [],
    transcript: [],
  }
}

const seeds = [1, 20260101, 999983]
const problems: string[] = []
const promptBySeed = new Map<string, Map<number, string>>()

for (const seed of seeds) {
  const tasks = buildHardTasks(seed)
  for (const task of tasks) {
    const ctx = ctxFor(task)
    let outcome
    try {
      outcome = await task.check(ctx)
    } catch (err) {
      problems.push(`seed=${seed} ${task.id} 判定器抛错：${(err as Error).message}`)
      continue
    }
    if (!outcome.passed || outcome.score < 1) {
      problems.push(`seed=${seed} ${task.id} 参考实现未通过：${outcome.detail}`)
    }
    if (!task.mock?.length) problems.push(`seed=${seed} ${task.id} 缺少 mock`)
    if (!/答案[：:]\s*X/.test(task.prompt) && task.dimension !== 'coding') {
      problems.push(`seed=${seed} ${task.id} 题面缺少答案协议`)
    }
    const map = promptBySeed.get(task.id) ?? new Map<number, string>()
    map.set(seed, task.prompt)
    promptBySeed.set(task.id, map)
  }
}

for (const [id, map] of promptBySeed) {
  const texts = [...map.values()]
  if (new Set(texts).size !== texts.length) {
    problems.push(`${id} 在不同种子下题面完全相同（参数化失效）`)
  }
}

console.log(`种子：${seeds.join(', ')}`)
console.log(`每套题数：${buildHardTasks(seeds[0]).length}`)
console.log(`题号：${buildHardTasks(seeds[0]).map((t) => t.id).join(' ')}`)
console.log('')
if (problems.length) {
  console.log(`发现 ${problems.length} 个问题：`)
  for (const p of problems) console.log(`  - ${p}`)
  process.exitCode = 1
} else {
  console.log('全部通过：参考实现全对、题面随种子变化、答案协议齐备。')
}
