import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import type { Task } from './tasks/types.ts'
import type { ModelConfig, RunConfig } from './types.ts'
import { budgetFor } from './budget.ts'
import { requestOutputLimit } from './cost.ts'
export const BENCHMARK_VERSION = '2026.12-v2'
export const GRADER_VERSION = '2026.12-v15'
const sha = (s: string) => createHash('sha256').update(s).digest('hex')
export function taskInput(task: Task) {
  return { executionRuntime: task.executionRuntime, prompt: task.prompt, system: task.system, messages: task.messages, tools: task.tools,
    maxToolRounds: task.maxToolRounds ?? 4, timeoutMs: task.timeoutMs }
}
export const taskInputHash = (task: Task) => sha(JSON.stringify(taskInput(task)))
export function sourceSnapshot() {
  const files: Record<string, string> = {}
  for (const folder of ['tasks', 'checkers', 'providers', 'util']) {
    for (const file of readdirSync(new URL('./' + folder + '/', import.meta.url)).sort()) {
      if (/\.(ts|mjs|py|cs)$/.test(file)) files[folder + '/' + file] = readFileSync(new URL('./' + folder + '/' + file, import.meta.url), 'utf8')
    }
  }
  for (const file of ['runner.ts','checkpoint.ts','resume.ts','runEvents.ts','resources.ts','runSummary.ts','types.ts','analysis.ts','taskTaxonomy.ts','provenance.ts','budget.ts','failures.ts','cost.ts']) files[file] = readFileSync(new URL('./' + file, import.meta.url), 'utf8')
  return { version: GRADER_VERSION, sha256: sha(JSON.stringify(files)), files }
}
export function effectiveSettings(model: ModelConfig, config: RunConfig) {
  const params: Record<string, unknown> = {}
  // Arbitrary params/headers may contain credentials. Only supported scalar sampling controls are exported.
  for (const key of ['temperature','top_p','top_k','seed','max_tokens','max_completion_tokens','num_predict','frequency_penalty','presence_penalty']) {
    const value = model.provider === 'ollama' ? (model.params?.options as Record<string, unknown> | undefined)?.[key] ?? model.params?.[key] : model.params?.[key]
    if (typeof value === 'number' && Number.isFinite(value)) params[key] = value
  }
  if (config.temperature !== undefined) params.temperature = config.temperature
  const maxTokens = requestOutputLimit(model, config)
  if (maxTokens !== undefined) {
    const field = model.provider === 'ollama' ? 'num_predict' : model.provider === 'openai' && 'max_completion_tokens' in params ? 'max_completion_tokens' : 'max_tokens'
    if (field === 'max_completion_tokens') delete params.max_tokens
    params[field] = maxTokens
  }
  if (model.provider === 'anthropic' && params.max_tokens === undefined) params.max_tokens = 2048
  return { ...budgetFor(model, config),
    ...((config.providerConcurrency ?? model.providerConcurrency) !== undefined ? { providerConcurrency: config.providerConcurrency ?? model.providerConcurrency } : {}),
    sampling: params, omittedParameters: Object.keys(model.params ?? {}).filter(k => !(k in params)).length }
}
export function publicEndpoint(value?: string) {
  if (!value) return value
  try { const url = new URL(value); url.username = ''; url.password = ''; url.search = ''; url.hash = ''; return url.toString() } catch { return '[invalid endpoint]' }
}
