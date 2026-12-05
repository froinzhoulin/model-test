import type { TaskResult } from '../types.ts'

/** The web session owns summaries only; detailed evidence lives in the run report. */
export function createProgress() {
  const recent: Array<{ modelId: string; taskId: string; passed: boolean; score: number; latencyMs: number; detail: string; error: boolean }> = []
  const models = new Map<string, { modelId: string; total: number; passed: number; score: number }>()
  return {
    record(result: TaskResult) {
      const model = models.get(result.modelId) ?? { modelId: result.modelId, total: 0, passed: 0, score: 0 }
      model.total++; model.passed += Number(result.passed); model.score += result.score
      models.set(result.modelId, model)
      recent.push({ modelId: result.modelId, taskId: result.taskId, passed: result.passed, score: result.score,
        latencyMs: result.latencyMs, detail: (result.error ?? result.detail).slice(0, 1000),
        error: Boolean(result.error || result.attempts?.some(attempt => attempt.error)) })
      if (recent.length > 12) recent.shift()
    },
    payload() { return { recent: [...recent], summary: [...models.values()].map(model => ({ ...model, score: model.score / model.total })) } },
  }
}
