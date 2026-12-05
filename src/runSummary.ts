import { stat, writeFile, rename, unlink, lstat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type { RunReport } from './types.ts'
import { safeFile, readBoundedFile } from './util/runFiles.ts'

export interface RunSummary {
  runId: string; startedAt: string; tasks: number; profile: string; repeat: number; seeds?: number[]; seed: number; mock: boolean
  models: Array<{ id: string; label: string; score: number }>
}
export const reportStamp = (info: { mtimeMs: number; ctimeMs: number; size: number }) => `${info.mtimeMs}:${info.ctimeMs}:${info.size}`
export function summarizeRun(report: RunReport): RunSummary {
  if (!Number.isFinite(Date.parse(report.startedAt))) throw Error('无效的报告时间')
  return { runId: report.runId, startedAt: report.startedAt, tasks: report.tasks.length,
    profile: report.config.profile ?? 'full', repeat: report.config.repeat ?? 1, seeds: report.config.seeds,
    seed: report.config.seed, mock: report.models.some(model => model.provider === 'mock'),
    models: report.models.map(model => ({ id: model.modelId, label: model.label, score: model.score })) }
}

export async function readRunSummary(file: string, runId: string, stamp: string): Promise<RunSummary | undefined> {
  try {
    const saved = JSON.parse(await readBoundedFile(await safeFile(path.dirname(file), 'summary.json'), 256 * 1024))
    const summary = saved.summary
    if (saved.schemaVersion !== 1 || saved.resultsStamp !== stamp || summary?.runId !== runId ||
        !Number.isFinite(Date.parse(summary.startedAt)) || !Number.isSafeInteger(summary.tasks) || !Array.isArray(summary.models) ||
        summary.models.length > 200 || !summary.models.every((m: { id?: unknown; label?: unknown; score?: unknown }) =>
          typeof m.id === 'string' && typeof m.label === 'string' && Number.isFinite(m.score))) return undefined
    return summary
  } catch { return undefined }
}

/** A disposable, versioned index avoids loading full evidence just to list history. */
export async function writeRunSummary(report: RunReport, file: string, expectedStamp?: string): Promise<void> {
  const stamp = reportStamp(await stat(file))
  if (expectedStamp && stamp !== expectedStamp) return
  const target = path.join(path.dirname(file), 'summary.json')
  const existing = await lstat(target).catch(error => { if (error.code !== 'ENOENT') throw error; return null })
  if (existing && (!existing.isFile() || existing.isSymbolicLink())) return
  const temporary = target + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temporary, JSON.stringify({ schemaVersion: 1, resultsStamp: stamp, summary: summarizeRun(report) }), { flag: 'wx', mode: 0o600 })
    await rename(temporary, target)
  } finally { await unlink(temporary).catch(() => {}) }
}
