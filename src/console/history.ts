import { readdir, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { RunReport } from '../types.ts'
import { runFile, readBoundedFile } from '../util/runFiles.ts'
import { summarizeRun, readRunSummary, writeRunSummary, reportStamp, type RunSummary } from '../runSummary.ts'

export function historyQuery(params: URLSearchParams) {
  const integer = (key: string, fallback: number, max: number) => {
    const value = Number(params.get(key) ?? fallback)
    if (!Number.isSafeInteger(value) || value < 1 || value > max) throw Error(`${key} 必须为 1–${max} 的整数`)
    return value
  }
  const date = (key: string) => {
    const value = params.get(key) || ''
    if (value && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value)) throw Error('日期格式必须为 YYYY-MM-DD')
    return value
  }
  const from = date('from'), to = date('to')
  if (from && to && from > to) throw Error('开始日期不能晚于结束日期')
  const source = params.get('source') || ''
  if (!['', 'real', 'mock'].includes(source)) throw Error('未知的数据类型')
  const selected = (params.get('selected') || '').split(',').filter(Boolean)
  if (selected.length > 2 || selected.some(id => !/^\d{8}-\d{6}(?:-\d+)?$/.test(id))) throw Error('无效的已选运行编号')
  return { selected, reportsOnly: params.get('reportsOnly') === '1',
    page: integer('page', 1, 1_000_000), pageSize: integer('pageSize', 12, 100),
    q: (params.get('q') || '').trim().toLowerCase().slice(0, 200), model: params.get('model') || '', source, from, to }
}

/** 只缓存轻量索引；报告发生变化后重读，翻页不重复解析逐题日志。 */
export function createRunHistory() {
  const cache = new Map<string, { stamp: string; summary: RunSummary }>()
  const pending = new Map<string, Promise<RunSummary>>()
  return async (root: string, query: ReturnType<typeof historyQuery>) => {
    let entries
    try { entries = await readdir(root, { withFileTypes: true }) }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; entries = [] }
    const ids = entries.filter(e => e.isDirectory() && /^\d{8}-\d{6}(?:-\d+)?$/.test(e.name)).map(e => e.name)
    const files = new Set(ids.map(id => path.join(root, id, 'results.json')))
    for (const file of cache.keys()) if (!files.has(file)) cache.delete(file)
    const summaries: RunSummary[] = []
    let next = 0
    await Promise.all(Array.from({ length: Math.min(2, ids.length) }, async () => {
      while (next < ids.length) {
        const id = ids[next++], file = path.join(root, id, 'results.json')
        try {
          const safe = await runFile(root, id, 'results.json')
          const stamp = reportStamp(await stat(safe))
          let cached = cache.get(file)
          if (cached?.stamp !== stamp) {
            const key = `${file}:${stamp}`
            let loading = pending.get(key)
            if (!loading) {
              loading = (async () => {
                const saved = await readRunSummary(safe, id, stamp)
                if (saved) return saved
                const report = JSON.parse(await readBoundedFile(safe)) as RunReport
                const summary = { ...summarizeRun(report), runId: id }
                await writeRunSummary({ ...report, runId: id }, safe, stamp).catch(() => {})
                return summary
              })().finally(() => pending.delete(key))
              pending.set(key, loading)
            }
            const summary = await loading
            cached = { stamp, summary }
            cache.set(file, cached)
          }
          summaries.push(cached!.summary)
        } catch { cache.delete(file) /* 未完成、损坏或刚被清理的报告不占用分页名额。 */ }
      }
    }))
    summaries.sort((a, b) => b.runId.localeCompare(a.runId, undefined, { numeric: true }))
    const models = new Map<string, string>()
    for (const run of summaries) for (const m of run.models) if (!models.has(m.id)) models.set(m.id, m.label)
    const available = query.reportsOnly
      ? summaries.filter(run => existsSync(path.join(root, run.runId, 'report.html')))
      : summaries
    const filtered = available.filter(run => {
      const started = new Date(run.startedAt)
      const day = `${started.getFullYear()}-${String(started.getMonth() + 1).padStart(2, '0')}-${String(started.getDate()).padStart(2, '0')}`
      return (!query.q || [run.runId, ...run.models.flatMap(m => [m.id, m.label])].join(' ').toLowerCase().includes(query.q)) &&
        (!query.model || run.models.some(m => m.id === query.model)) &&
        (!query.source || (query.source === 'mock' ? run.mock : !run.mock)) &&
        (!query.from || day >= query.from) && (!query.to || day <= query.to)
    })
    const total = filtered.length, pages = Math.max(1, Math.ceil(total / query.pageSize)), page = Math.min(query.page, pages)
    const runs = filtered.slice((page - 1) * query.pageSize, page * query.pageSize).map(run => ({ ...run,
      logUrl: existsSync(path.join(root, run.runId, 'events.jsonl')) ? `/runs/${run.runId}/events.jsonl` : null,
      reportUrl: existsSync(path.join(root, run.runId, 'report.html')) ? `/runs/${run.runId}/report.html` : null }))
    return { runs, total, allTotal: summaries.length, page, pages, pageSize: query.pageSize,
      selectedRuns: available.filter(run => query.selected.includes(run.runId)),
      models: Array.from(models, ([id, label]) => ({ id, label })) }
  }
}
