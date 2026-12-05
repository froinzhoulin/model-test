import { isDeepStrictEqual } from 'node:util'
import type { CheckContext } from '../tasks/types.ts'

export interface ToolEvidence {
  name: string
  args: unknown
  callIndex: number
  resultIndex: number
  result: Record<string, unknown>
}

/** Pair each tool response with its pending call in the recorded assistant round.
 * The runner executes the batch in order. A dependent call must follow the
 * preceding RESULT, not just appear later in the flattened list of calls.
 */
export function toolEvidence(ctx: CheckContext): ToolEvidence[] {
  const found: ToolEvidence[] = []
  let pending: Array<{ name: string; args: unknown; callIndex: number }> = []
  ctx.transcript.forEach((entry, index) => {
    if (entry.role === 'assistant') {
      pending = (entry.toolCalls ?? []).map(c => ({ name: c.name, args: c.arguments, callIndex: index }))
    } else if (entry.role === 'tool') {
      const next = pending[0]
      if (!next || next.name !== entry.toolName) { pending = []; return }
      pending.shift()
      try {
        const result = JSON.parse(entry.content)
        if (result && typeof result === 'object' && !Array.isArray(result)) found.push({ ...next, resultIndex: index, result })
      } catch { /* Invalid tool payload cannot establish successful execution. */ }
    }
  })
  return found
}

export const argsEqual = (event: ToolEvidence, args: Record<string, unknown>) => isDeepStrictEqual(event.args, args)
export const succeeded = (event: ToolEvidence) => !Object.hasOwn(event.result, 'error') && event.result.ok !== false
export function scoreChecks(checks: Array<[boolean, number, string]>) {
  const passed = checks.every(([ok]) => ok)
  return { passed, score: passed ? 1 : checks.reduce((n, [ok, weight]) => n + (ok ? weight : 0), 0),
    detail: passed ? '调用、返回证据与最终回答均通过' : checks.filter(([ok]) => !ok).map(([, , detail]) => detail).join('；') }
}
