import { lstat, readFile, readdir, realpath, rm, stat } from 'node:fs/promises'
import path from 'node:path'

const RUN_ID = /^\d{8}-\d{6}(?:-\d+)?$/
const DAY_MS = 24 * 60 * 60 * 1000

export interface CleanupOptions {
  root: string
  now?: Date
  retentionDays?: number
  keepLatest?: number
  apply?: boolean
}

export interface CleanupResult {
  root: string
  candidates: Array<{ runId: string; bytes: number }>
  removed: string[]
  skipped: Array<{ runId: string; reason: string }>
}

async function directoryBytes(dir: string): Promise<number> {
  let total = 0
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name)
    if (entry.isFile()) total += (await stat(file)).size
    else if (entry.isDirectory()) total += await directoryBytes(file)
  }
  return total
}

/** Only dated run directories with an internal marker are eligible. Never follow links. */
export async function cleanupRuns(options: CleanupOptions): Promise<CleanupResult> {
  const retentionDays = options.retentionDays ?? 30
  const keepLatest = options.keepLatest ?? 10
  if (!Number.isSafeInteger(retentionDays) || retentionDays < 1 || retentionDays > 3650) throw Error('retentionDays must be 1–3650')
  if (!Number.isSafeInteger(keepLatest) || keepLatest < 1 || keepLatest > 10000) throw Error('keepLatest must be 1–10000')
  const root = path.resolve(options.root)
  const result: CleanupResult = { root, candidates: [], removed: [], skipped: [] }
  let rootReal: string
  try { rootReal = await realpath(root) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return result
    throw error
  }
  const entries = (await readdir(root, { withFileTypes: true }))
    .filter(entry => RUN_ID.test(entry.name)).sort((a, b) => b.name.localeCompare(a.name))
  const cutoff = (options.now ?? new Date()).getTime() - retentionDays * DAY_MS
  for (const [index, entry] of entries.entries()) {
    const runId = entry.name
    if (index < keepLatest) continue
    if (!entry.isDirectory() || entry.isSymbolicLink()) { result.skipped.push({ runId, reason: 'not a regular directory' }); continue }
    const dir = path.join(root, runId)
    const dirReal = await realpath(dir)
    if (path.dirname(dirReal) !== rootReal) { result.skipped.push({ runId, reason: 'path leaves output root' }); continue }
    const folder = await lstat(dir)
    if (folder.mtimeMs >= cutoff) continue
    let marker = false
    for (const name of ['results.json', 'evaluation-source.json']) {
      try { marker ||= (await lstat(path.join(dir, name))).isFile() }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    }
    if (!marker) { result.skipped.push({ runId, reason: 'no run marker' }); continue }
    if ((await readdir(dir)).includes('human-reviews.json')) {
      result.skipped.push({ runId, reason: 'contains human reviews' }); continue
    }
    const bytes = await directoryBytes(dir)
    result.candidates.push({ runId, bytes })
    if (options.apply) {
      // Recheck the directory immediately before removal.
      const current = await lstat(dir)
      if (!current.isDirectory() || current.isSymbolicLink() || (await realpath(dir)) !== dirReal) throw Error(`run directory changed: ${runId}`)
      await rm(dir, { recursive: true })
      result.removed.push(runId)
    }
  }
  return result
}

export async function configuredOutputRoot(projectRoot: string, configPath: string): Promise<string> {
  try {
    const raw = JSON.parse((await readFile(configPath, 'utf8')).replace(/^\uFEFF/, '')) as { run?: { outputDir?: string } }
    return path.resolve(projectRoot, raw.run?.outputDir ?? 'reports')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return path.join(projectRoot, 'reports')
    throw error
  }
}
