import type { TaskResult } from './types.ts'

export const MAX_RUN_SAMPLES = 10_000
export const MAX_CONVERSATION_BYTES = 4 * 1024 * 1024
export const MAX_RUN_EVIDENCE_BYTES = 32 * 1024 * 1024
export class ResourceLimitError extends Error {}

export function validateWorkload(models: number, tasks: number, repeat: number) {
  if (models > 200 || models * tasks * repeat > MAX_RUN_SAMPLES) {
    throw new ResourceLimitError(`单次评测最多 200 个模型、${MAX_RUN_SAMPLES} 次采样，请拆分测试计划`)
  }
}

/** Account before retaining attempts, including repeated sampling inside a single task. */
export function createEvidenceBudget(limit = MAX_RUN_EVIDENCE_BYTES) {
  const controller = new AbortController()
  let bytes = 0
  return {
    controller,
    retain(result: TaskResult): TaskResult {
      const size = Buffer.byteLength(JSON.stringify(result))
      // Reserve space for the representative attempt and aggregate trace in repeated results.
      if (bytes + size * 2 <= limit) { bytes += size * 2; return result }
      const message = `资源保护：运行记录达到 ${Math.round(limit / 1024 / 1024)} MiB 上限，已停止评测；超限输出未保留，请减少模型或重复次数`
      controller.abort(new ResourceLimitError(message))
      return { taskId: result.taskId, title: result.title, dimension: result.dimension, difficulty: result.difficulty,
        modelId: result.modelId, latencyMs: result.latencyMs, tokens: result.tokens,
        passed: false, score: 0, failureKind: 'resource_limit', error: message, detail: message }
    },
  }
}
