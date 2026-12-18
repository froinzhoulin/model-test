import type { CheckContext, Task } from '../src/tasks/types.ts'

/** 逐轮回放内置答题脚本，每次回放使用独立的工具状态。 */
export function replayMock(task: Task, script = task.mock ?? []): CheckContext {
  const initialMessages = task.messages ?? [
    ...(task.system ? [{ role: 'system' as const, content: task.system }] : []),
    { role: 'user' as const, content: task.prompt },
  ]
  const ctx: CheckContext = { task, output: '', messages: [...initialMessages], toolCalls: [], toolResults: [], transcript: [] }
  const toolImpl = task.createToolImpl?.() ?? task.toolImpl
  for (const [index, turn] of script.entries()) {
    const round = index + 1
    const assistant = { role: 'assistant' as const, content: turn.assistant, toolCalls: turn.toolCalls }
    ctx.messages.push(assistant)
    ctx.transcript.push({ ...assistant, round })
    if (!turn.toolCalls?.length) ctx.output = turn.assistant
    for (const call of turn.toolCalls ?? []) {
      if (!toolImpl) throw new Error(`工具 ${call.name} 未实现`)
      const content = toolImpl(call.name, call.arguments)
      ctx.toolCalls.push(call)
      ctx.toolResults.push({ name: call.name, content })
      const result = { role: 'tool' as const, toolName: call.name, toolCallId: call.id, content }
      ctx.messages.push(result)
      ctx.transcript.push({ ...result, round })
    }
  }
  return ctx
}
