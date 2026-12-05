import type { Task } from '../tasks/types.ts'
import type { ChatClient, ChatRequest, ChatResponse } from './types.ts'

/** 弱模型模式的固定回答：模拟「答了但没答到点上」。 */
const CANNED = '抱歉，这个问题我需要更多上下文才能给出准确答案。能否再说明一下具体要求？'

function hash(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0) % 1000
}

/**
 * Mock 客户端：按任务内置的脚本回放回复。
 * 用途：
 *  1. 断网环境下验证整条评测流水线；
 *  2. 用参考实现校验题目判定逻辑（passRate = 1 时应当全绿）；
 *  3. 设 passRate < 1 可模拟一个「弱模型」，用于演示报告排版；
 *  4. 设 params.flaky = true 可模拟「不稳定模型」：同一题不同次采样结果不同，
 *     用来验证 pass@1 / pass@n 的统计。
 */

/** 每个 (模型 × 题目) 已经采样了几次。 */
const attemptCounters = new Map<string, number>()

export class MockClient implements ChatClient {
  readonly kind = 'mock' as const
  readonly modelId: string
  private script: Array<{
    assistant: string
    toolCalls?: Array<{ id: string; name: string; arguments: Record<string, unknown> }>
  }> = []
  private cursor = 0
  private passRate: number
  private failMode = false
  private flaky = false
  private taskKey = ''
  private attemptIndex = 0

  constructor(modelId = 'mock', passRate = 1, flaky = false) {
    this.modelId = modelId
    this.passRate = Math.max(0, Math.min(1, passRate))
    this.flaky = flaky
  }

  prepare(task: Task): void {
    this.script = task.mock ?? []
    this.cursor = 0
    this.taskKey = `${this.modelId}:${task.id}`
    this.attemptIndex = attemptCounters.get(this.taskKey) ?? 0
    attemptCounters.set(this.taskKey, this.attemptIndex + 1)
  }

  async chat(_req: ChatRequest): Promise<ChatResponse> {
    if (this.passRate < 1) {
      // 确定性「是否答对」：同一题在同一 passRate 下结果稳定；
      // flaky 模式下按采样序号取不同结果，用来模拟不稳定模型。
      const roll = this.flaky ? hash(`${this.taskKey}#${this.attemptIndex}`) : hash(this.taskKey)
      this.failMode = roll >= this.passRate * 1000
    }
    if (this.failMode) {
      return { content: CANNED, toolCalls: [], usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 } }
    }
    const step = this.script[this.cursor]
    this.cursor += 1
    if (!step) {
      return { content: '', toolCalls: [], usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 } }
    }
    return {
      content: step.assistant,
      toolCalls: (step.toolCalls ?? []).map((tc, i) => ({
        id: tc.id ?? `call_${i}`,
        name: tc.name,
        arguments: tc.arguments,
      })),
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    }
  }
}
