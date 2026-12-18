import type { Dimension, TranscriptEntry } from '../types.ts'
import type { ChatMessage, ToolCall, ToolSpec } from '../providers/types.ts'

/** 判定结果。 */
export interface CheckOutcome {
  /** Infrastructure failure: exclude from effective-response capability scores. */
  error?: string
  /** 0 ~ 1 */
  score: number
  passed: boolean
  /** 人类可读说明，会直接进报告。 */
  detail: string
  expected?: string
  actual?: string
}

/** 判定上下文。 */
export interface CheckContext {
  signal?: AbortSignal
  task: Task
  /** 模型最终输出文本。 */
  output: string
  /** 完整对话消息（含工具往返）。 */
  messages: ChatMessage[]
  /** 模型发出的全部工具调用。 */
  toolCalls: ToolCall[]
  /** 工具执行结果。 */
  toolResults: Array<{ name: string; content: string }>
  transcript: TranscriptEntry[]
}

/** 一个评测任务。 */
export interface Task {
  subAbility?: string
  difficultyBasis?: string
  version?: string
  familyId?: string
  variantSeed?: number
  executionRuntime?: 'python'
  id: string
  dimension: Dimension
  title: string
  /** 1 简单 / 2 中等 / 3 困难 */
  difficulty: 1 | 2 | 3
  /** 主提示词。 */
  prompt: string
  /** 可选系统提示词。 */
  system?: string
  /** 完整多轮消息；给出时优先于 prompt。 */
  messages?: ChatMessage[]
  /** 暴露给模型的工具定义。 */
  tools?: ToolSpec[]
  /** 模拟工具实现：被模型调用时执行并返回字符串结果。 */
  createToolImpl?: () => NonNullable<Task['toolImpl']>
  toolImpl?: (name: string, args: Record<string, unknown>) => string
  /** 工具循环最大轮数，默认 4。 */
  maxToolRounds?: number
  /** 单题超时（毫秒）。 */
  timeoutMs?: number
  /** 是否为「按运行种子参数化生成」的题目（换个种子数字和人名就变，抗记忆）。 */
  seeded?: boolean
  /** 判定函数。 */
  check: (ctx: CheckContext) => CheckOutcome | Promise<CheckOutcome>
  /** 题目来源：内置题集或控制台导入的自定义题集。 */
  source?: 'builtin' | 'imported'
  /** mock provider 的脚本化回复，用于离线自测。 */
  mock?: Array<{ assistant: string; toolCalls?: ToolCall[] }>
}
