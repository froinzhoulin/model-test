import { regressionGate } from '../regression.ts'
import { cleanupRuns } from '../cleanup.ts'
import { estimateRunCost, requestOutputLimit, resolveCostBudget, validatePricing } from '../cost.ts'
import { compareRuns } from '../compare.ts'
import { validateBudget, budgetFor } from '../budget.ts'
import { findPython } from '../checkers/codeRunner.ts'
import http from 'node:http'
import path from 'node:path'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { expandEnv, readRawConfig, updateRawConfig, type RawConfig } from '../config.ts'
import { normalizePlan, planFromSnapshot, presetName, type TestPreset } from './plans.ts'
import { createRunHistory, historyQuery } from './history.ts'
import { createClient } from '../providers/index.ts'
import { renderReport } from '../report/html.ts'
import { analyzeReport } from '../analysis.ts'
import { readReviews, saveReview, validateReview } from '../reviews.ts'
import { auditHumanReviews } from '../reviewAudit.ts'
import { runEvaluation } from '../runner.ts'
import { ALL_TASKS, selectTasks, tasksByDimension } from '../tasks/index.ts'
import {
  BUILTIN_TASK_SETS, TaskSetError, createStoredTaskSet, customProfileSummary, parseSingleTask, selectTasksForProfile,
  taskSetDetail, taskSetSummaries, tasksFromStoredSet,
} from '../taskSets.ts'
import type { CostControlSnapshot, ModelConfig, ProviderKind, RunConfig, RunReport, RunEvent } from '../types.ts'
import { DIMENSIONS, DIMENSION_LABELS } from '../types.ts'
import { createLogger } from '../util/logger.ts'
import { fetchGuarded, readResponseText } from '../util/safeHttp.ts'
import { FileBoundaryError, runFile, readBoundedFile } from '../util/runFiles.ts'
import { logRedactor, redactValue } from '../runEvents.ts'
import { createReadStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { createProgress } from './progress.ts'
import { validateWorkload } from '../resources.ts'
import { inspectSandbox } from '../checkers/processRunner.ts'

/* ------------------------------------------------------------------ */
/* 类型                                                                */
/* ------------------------------------------------------------------ */

export interface ServeOptions {
  port: number
  configPath: string
  /** 报告根目录，默认取配置里的 outputDir。 */
  outputDir?: string
  webDir: string
}

interface ModelView {
  pricing?: ModelConfig['pricing']
  id: string
  label: string
  provider: ProviderKind
  model: string
  baseUrl: string
  /** 密钥来源：环境变量（已设置/未设置）/ 已内联 / 未配置。 */
  keySource: 'env' | 'env-missing' | 'inline' | 'none'
  /** 脱敏提示，绝不回传明文。 */
  keyHint: string
}

interface ActiveRun {
  runId: string
  total: number
  done: number
  status: 'running' | 'done' | 'error'
  error?: string
  stopped: boolean
  startedAt: number
  finishedAt?: number
  progress: ReturnType<typeof createProgress>
  events: RunEvent[]
  eventCount: number
  controller: AbortController
  outputDir?: string
  reportUrl?: string
  files: Array<{ label: string; url: string }>
  cost?: CostControlSnapshot
}

const DEFAULT_BASE: Record<ProviderKind, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com',
  ollama: 'http://127.0.0.1:11434',
  mock: '',
}

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

function trimSlash(url: string): string {
  return url.replace(/\/+$/, '')
}

function slug(input: string): string {
  const s = input
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return s || 'model'
}

function uniqueId(base: string, taken: Set<string>): string {
  let id = base
  let n = 1
  while (taken.has(id)) {
    n += 1
    id = `${base}-${n}`
  }
  return id
}

function keyInfo(apiKey?: string): { keySource: ModelView['keySource']; keyHint: string } {
  if (!apiKey) return { keySource: 'none', keyHint: '' }
  if (apiKey.includes('${')) {
    // 引用了环境变量：变量没设置的话，界面必须显示成「不可用」而不是「可用」
    const name = apiKey.match(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/)?.[1] ?? ''
    const present = name ? Boolean(process.env[name]) : false
    return { keySource: present ? 'env' : 'env-missing', keyHint: apiKey }
  }
  const tail = apiKey.length > 4 ? apiKey.slice(-4) : ''
  return { keySource: 'inline', keyHint: tail ? `••••${tail}` : '••••' }
}

function toView(m: ModelConfig): ModelView {
  const k = keyInfo(m.apiKey)
  return {
    pricing: m.pricing,
    id: m.id,
    label: m.label,
    provider: m.provider,
    model: m.model,
    baseUrl: m.baseUrl ?? DEFAULT_BASE[m.provider] ?? '',
    keySource: k.keySource,
    keyHint: k.keyHint,
  }
}

/** 把界面传来的模型表单合并进已有配置；apiKey 缺省表示「保持原样」。 */
function mergeModel(existing: ModelConfig | undefined, input: Record<string, unknown>): ModelConfig {
  const provider = (String(input.provider ?? existing?.provider ?? 'openai') as ProviderKind)
  const next: ModelConfig = {
    id: existing?.id ?? String(input.id ?? ''),
    label: String(input.label ?? existing?.label ?? '').trim(),
    provider,
    model: String(input.model ?? existing?.model ?? '').trim(),
    baseUrl: String(input.baseUrl ?? existing?.baseUrl ?? DEFAULT_BASE[provider] ?? '').trim() || undefined,
    apiKey: existing?.apiKey,
    pricing: input.pricing === undefined ? existing?.pricing : validatePricing(input.pricing),
    params: existing?.params,
    notes: existing?.notes,
    timeoutMs: existing?.timeoutMs,
    maxRetries: existing?.maxRetries,
    headers: existing?.headers,
  }

  if (typeof input.apiKey === 'string') {
    const v = input.apiKey.trim()
    // 留空 = 不改；填写 = 覆盖
    if (v) next.apiKey = v
  }
  if (input.clearKey === true) next.apiKey = undefined

  if (input.params && typeof input.params === 'object') {
    next.params = input.params as Record<string, unknown>
  }

  if (!next.label) next.label = next.model || next.id
  return next
}

/** 运行用的 ModelConfig：展开环境变量并校验密钥可解析。 */
function resolveForRun(m: ModelConfig): ModelConfig {
  const apiKey = m.apiKey ? expandEnv(m.apiKey) : undefined
  if (m.provider !== 'mock' && m.provider !== 'ollama') {
    if (!apiKey) throw new Error(`「${m.label}」还没有配置 API Key`)
    if (apiKey.includes('${')) throw new Error(`「${m.label}」的密钥引用了未设置的环境变量：${apiKey}`)
  }
  return {
    ...m,
    pricing: validatePricing(m.pricing),
    apiKey,
    baseUrl: m.baseUrl ? expandEnv(m.baseUrl) : DEFAULT_BASE[m.provider],
  }
}

async function fetchJson(
  url: string,
  headers: Record<string, string>,
  timeoutMs = 15_000,
): Promise<unknown> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetchGuarded(url, { headers, signal: controller.signal })
    const text = await readResponseText(res)
    if (!res.ok) {
      const redact = logRedactor([{ headers }])
      throw new Error(`HTTP ${res.status} ${redact(res.statusText)} — ${redact(text).slice(0, 200)}`)
    }
    try { return text.trim() ? JSON.parse(text) : {} }
    catch { throw new Error('模型列表接口返回的内容不是有效的 JSON') }
  } finally {
    clearTimeout(timer)
  }
}

/* ------------------------------------------------------------------ */
/* 与供应商交互：试连 / 拉模型列表                                      */
/* ------------------------------------------------------------------ */

interface ProbeInput {
  provider: ProviderKind
  baseUrl?: string
  model?: string
  apiKey?: string
  id?: string
}

type Connection = Pick<ModelConfig, 'provider' | 'baseUrl'>
const endpoint = (model: Connection) => trimSlash(expandEnv(model.baseUrl || DEFAULT_BASE[model.provider] || ''))

/** Only credentials belonging to the actual request target can be reused. */
function credentialsFor(stored: ModelConfig | undefined, target: Connection, suppliedKey?: string, clearKey = false) {
  const same = !!stored && stored.provider === target.provider && endpoint(stored) === endpoint(target)
  const fresh = suppliedKey?.trim()
  if (stored && !same && !clearKey && !fresh && (stored.apiKey || Object.keys(stored.headers ?? {}).length)) {
    throw new RequestError(400, '更改接口地址或协议后，请重新填写 API Key，或为新地址单独添加模型')
  }
  return { apiKey: clearKey ? undefined : fresh || (same ? stored?.apiKey : undefined), headers: same ? stored?.headers : undefined }
}

function authHeaders(provider: ProviderKind, apiKey?: string): Record<string, string> {
  if (provider === 'anthropic') {
    return { 'anthropic-version': '2023-06-01', ...(apiKey ? { 'x-api-key': apiKey } : {}) }
  }
  return apiKey ? { authorization: `Bearer ${apiKey}` } : {}
}

async function discoverModels(input: ProbeInput, raw: RawConfig): Promise<string[]> {
  const stored = input.id ? raw.models?.find((m) => m.id === input.id) : undefined
  const target = { provider: input.provider, baseUrl: input.baseUrl ?? stored?.baseUrl }
  const credentials = credentialsFor(stored, target, input.apiKey)
  const base = endpoint(target)
  const headers = { ...authHeaders(input.provider, credentials.apiKey ? expandEnv(credentials.apiKey) : undefined), ...credentials.headers }

  if (input.provider === 'mock') return ['mock-reference', 'mock-mid', 'mock-weak']

  if (input.provider === 'ollama') {
    const json = (await fetchJson(`${base}/api/tags`, headers)) as {
      models?: Array<{ name?: string }>
    }
    return (json.models ?? []).map((m) => m.name ?? '').filter(Boolean).sort()
  }

  const json = (await fetchJson(`${base}/models`, headers)) as {
    data?: Array<{ id?: string }>
    models?: Array<{ id?: string; name?: string }>
  }
  const list = json.data ?? json.models ?? []
  return list
    .map((m) => m.id ?? m.name ?? '')
    .filter(Boolean)
    .sort()
}

async function probeModel(input: ProbeInput, raw: RawConfig): Promise<{
  ok: boolean
  latencyMs: number
  sample?: string
  error?: string
}> {
  const stored = input.id ? raw.models?.find((m) => m.id === input.id) : undefined
  const cfg = mergeModel(stored, {
    provider: input.provider,
    baseUrl: input.baseUrl,
    model: input.model,
    apiKey: input.apiKey,
    label: stored?.label ?? input.model ?? 'probe',
  })
  cfg.id = stored?.id ?? 'probe'
  const redact = logRedactor([...(stored ? [stored] : []), cfg])

  const started = Date.now()
  try {
    Object.assign(cfg, credentialsFor(stored, cfg, input.apiKey))
    const resolved = resolveForRun(cfg)
    const client = createClient(resolved)
    const res = await client.chat({
      messages: [{ role: 'user', content: '只回复两个字：可用' }],
      maxTokens: 32,
    })
    return { ok: true, latencyMs: Date.now() - started, sample: redact(res.content).slice(0, 120) || '（返回空内容）' }
  } catch (err) {
    return { ok: false, latencyMs: Date.now() - started, error: redact((err as Error).message) }
  }
}

/* ------------------------------------------------------------------ */
/* 服务器                                                              */
/* ------------------------------------------------------------------ */

export function startConsole(opts: ServeOptions): Promise<http.Server> {
  const logger = createLogger('[console]')
  const configPath = path.resolve(opts.configPath)
  let active: ActiveRun | null = null
  const acceptedStarts = new Map<string, string>()
  const listHistory = createRunHistory()

  const rootDir = (raw: RawConfig) => path.resolve(raw.run?.outputDir ?? opts.outputDir ?? 'reports')
  let cleaning = false
  async function cleanOldRuns(): Promise<void> {
    if (cleaning) return
    cleaning = true
    try {
      const result = await cleanupRuns({ root: rootDir(await readRawConfig(configPath)), apply: true })
      if (result.removed.length) logger.info(`已清理 ${result.removed.length} 个超过 30 天的旧运行目录`)
    } catch (error) {
      logger.warn(`旧运行目录清理失败：${(error as Error).message}`)
    } finally { cleaning = false }
  }

  async function state() {
    const raw = await readRawConfig(configPath)
    const runSettings = raw.run ?? {}
    const customSets = raw.taskSets ?? []
    const builtinProfiles = Object.fromEntries(BUILTIN_TASK_SETS.map(({ profile }) => {
      const tasks = selectTasks({ profile })
      return [profile, { total: tasks.length, byDimension: tasksByDimension(tasks), seededByDimension: tasksByDimension(tasks.filter(t => t.seeded)),
        catalog: (profile === 'quick' ? ALL_TASKS : tasks).map(t => ({ id: t.id, dimension: t.dimension, seeded: !!t.seeded })) }]
    }))
    const customProfiles = Object.fromEntries(customSets.map(set => {
      const tasks = tasksFromStoredSet(set)
      return [`custom:${set.id}`, { name: set.name, total: tasks.length, byDimension: tasksByDimension(tasks),
        seededByDimension: tasksByDimension([]), catalog: tasks.map(t => ({ id: t.id, dimension: t.dimension, seeded: false })) }]
    }))
    return {
      configPath,
      outputDir: rootDir(raw),
      baseUrls: DEFAULT_BASE,
      models: (raw.models ?? []).map(toView),
      run: {
        concurrency: runSettings.concurrency ?? 3,
        temperature: runSettings.temperature ?? 0,
        seed: runSettings.seed ?? 20260101,
      },
      dimensions: DIMENSIONS.map((d) => ({ id: d, label: DIMENSION_LABELS[d] })),
      tasks: { total: ALL_TASKS.length, byDimension: tasksByDimension(),
        seeded: ALL_TASKS.filter((t) => t.seeded).length,
        applied: ALL_TASKS.filter((t) => t.id.startsWith('app-')).length,
        profiles: { ...builtinProfiles, ...customProfiles },
      },
      taskSets: taskSetSummaries(customSets),
      active: active
        ? {
            runId: active.runId,
            total: active.total,
            done: active.done,
            status: active.status,
          }
        : null,
    }
  }

  function runPayload(after = 0, eventRunId?: string) {
    if (!active) return { status: 'idle' as const }
    const cursor = eventRunId === active.runId && Number.isSafeInteger(after) && after >= 0 ? after : 0
    const { recent, summary } = active.progress.payload()
    return {
      status: active.status,
      runId: active.runId,
      total: active.total,
      done: active.done,
      stopped: active.stopped,
      elapsedMs: (active.finishedAt ?? Date.now()) - active.startedAt,
      recent,
      events: active.events.filter(event => event.seq > cursor),
      eventCount: active.eventCount,
      firstEventSeq: active.events[0]?.seq ?? 0,
      logUrl: active.runId ? `/runs/${active.runId}/events.jsonl` : undefined,
      summary,
      cost: active.cost,
      reportUrl: active.reportUrl,
      files: active.files,
      error: active.error,
    }
  }

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const method = req.method ?? 'GET'

    // 防 DNS rebinding：只接受本机 Host
    const host = req.headers.host ?? ''
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) {
      return send(res, 403, { error: '只允许从本机访问' })
    }

    if ((req.headers.origin && req.headers.origin !== `http://${host}`) || req.headers['sec-fetch-site'] === 'cross-site') {
      return send(res, 403, { error: '不允许跨来源访问控制台' })
    }

    try {
      const url = new URL(req.url ?? '/', `http://${host}`)
      if (url.pathname.startsWith('/api/') && ['POST', 'PUT', 'PATCH'].includes(method) &&
          (Number(req.headers['content-length']) > 0 || req.headers['transfer-encoding']) &&
          req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
        return send(res, 415, { error: '请求体必须使用 application/json' })
      }
      // ---------- 静态 ----------
      const assets: Record<string, [string, string]> = {
        '/assets/admin.css': ['admin.css', 'text/css'],
        '/assets/theme.css': ['theme.css', 'text/css'],
        '/assets/report.css': ['report.css', 'text/css'],
        '/assets/admin.js': ['admin.js', 'text/javascript'],
        '/assets/reports.js': ['reports.js', 'text/javascript'],
        '/assets/tasksets.js': ['tasksets.js', 'text/javascript'],
        '/assets/console.js': ['console.js', 'text/javascript'],
        '/assets/selection.js': ['selection.js', 'text/javascript'],
        '/assets/compare.js': ['compare.js', 'text/javascript'],
        '/assets/run-picker.js': ['run-picker.js', 'text/javascript'],
      }
      if (method === 'GET' && Object.hasOwn(assets, url.pathname)) {
        const [filename, type] = assets[url.pathname]
        const content = await readFile(path.join(opts.webDir, filename), 'utf8')
        res.writeHead(200, {
          'content-type': `${type}; charset=utf-8`,
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        })
        res.end(content)
        return
      }
      if (method === 'GET' && ['/', '/index.html', '/reports', '/selection', '/compare'].includes(url.pathname)) {
        const html = await readFile(path.join(opts.webDir, 'console.html'), 'utf8')
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
        res.end(html)
        return
      }

      const selectionMatch = url.pathname.match(/^\/api\/runs\/(\d{8}-\d{6}(?:-\d+)?)\/selection$/)
      if (method === 'GET' && selectionMatch) {
        const file = await runFile(rootDir(await readRawConfig(configPath)), selectionMatch[1], 'results.json')
        const report = JSON.parse(await readBoundedFile(file)) as RunReport
        const analysis = analyzeReport(report)
        return send(res, 200, { runId: report.runId, repeat: report.config.repeat ?? 1,
          plannedTasks: analysis.plannedTasks, models: analysis.models, warnings: analysis.warnings })
      }

      const auditMatch = url.pathname.match(/^\/api\/runs\/(\d{8}-\d{6}(?:-\d+)?)\/review-audit$/)
      if (method === 'GET' && auditMatch) {
        const raw = await readRawConfig(configPath)
        const runDir = path.dirname(await runFile(rootDir(raw), auditMatch[1], 'results.json'))
        return send(res, 200, await auditHumanReviews(runDir, raw.taskSets ?? []))
      }

      if (method === 'GET' && url.pathname.startsWith('/runs/')) {
        return await serveRunFile(url.pathname, res)
      }

      const reviewMatch = url.pathname.match(/^\/api\/runs\/(\d{8}-\d{6}(?:-\d+)?)\/reviews$/)
      if (reviewMatch && (method === 'GET' || method === 'PUT')) {
        const file = await runFile(rootDir(await readRawConfig(configPath)), reviewMatch[1], 'results.json')
        const runDir = path.dirname(file)
        if (method === 'GET') return send(res, 200, { reviews: await readReviews(runDir) })
        const report = JSON.parse(await readBoundedFile(file)) as RunReport
        let review
        try { review = validateReview(await readJson(req), report) }
        catch (error) { return send(res, 400, { error: (error as Error).message }) }
        return send(res, 200, { reviews: await saveReview(runDir, review) })
      }

      // ---------- API ----------
      if (method === 'GET' && url.pathname === '/api/state') {
        return send(res, 200, await state())
      }

      const taskSetSeed = (value: string | null) => {
        if (value === null || value === '') return 20260101
        const seed = Number(value)
        if (!Number.isSafeInteger(seed)) throw new RequestError(400, 'seed 必须是整数')
        return seed
      }
      const taskSetMatch = url.pathname.match(/^\/api\/task-sets\/([A-Za-z0-9][A-Za-z0-9-]{0,63})$/)
      if (method === 'GET' && url.pathname === '/api/task-sets') {
        const raw = await readRawConfig(configPath)
        return send(res, 200, { sets: taskSetSummaries(raw.taskSets ?? [], taskSetSeed(url.searchParams.get('seed'))) })
      }
      if (method === 'POST' && url.pathname === '/api/task-sets') {
        const body = await readJson(req, 5_000_000)
        const set = await updateRawConfig(configPath, raw => {
          raw.taskSets = raw.taskSets ?? []
          const created = createStoredTaskSet(body, raw.taskSets)
          raw.taskSets.push(created)
          return created
        })
        return send(res, 201, { set: customProfileSummary(set) })
      }
      if (taskSetMatch && method === 'GET') {
        const raw = await readRawConfig(configPath)
        return send(res, 200, { set: taskSetDetail(taskSetMatch[1], raw.taskSets ?? [], taskSetSeed(url.searchParams.get('seed'))) })
      }
      if (taskSetMatch && method === 'DELETE') {
        const id = taskSetMatch[1]
        if (BUILTIN_TASK_SETS.some(set => set.id === id)) throw new RequestError(400, '内置题集不能删除')
        await updateRawConfig(configPath, raw => {
          const sets = raw.taskSets ?? []
          if (!sets.some(set => set.id === id)) throw new RequestError(404, '题集不存在或已删除')
          if ((raw.presets ?? []).some(preset => preset.plan.profile === `custom:${id}`)) {
            throw new RequestError(409, '有已保存的测试模板正在使用这个题集，请先删除或修改相关模板')
          }
          raw.taskSets = sets.filter(set => set.id !== id)
        })
        return send(res, 200, { deleted: true })
      }

      const taskSetTasksMatch = url.pathname.match(/^\/api\/task-sets\/([A-Za-z0-9][A-Za-z0-9-]{0,63})\/tasks$/)
      const taskSetTaskMatch = url.pathname.match(/^\/api\/task-sets\/([A-Za-z0-9][A-Za-z0-9-]{0,63})\/tasks\/([A-Za-z0-9][A-Za-z0-9_.-]{0,63})$/)
      const taskSetOrderMatch = url.pathname.match(/^\/api\/task-sets\/([A-Za-z0-9][A-Za-z0-9-]{0,63})\/order$/)
      const editableSet = (raw: RawConfig, id: string) => {
        if (BUILTIN_TASK_SETS.some(set => set.id === id)) throw new RequestError(400, '内置题集为只读，不能修改题目')
        const sets = raw.taskSets ?? []
        const set = sets.find(item => item.id === id)
        if (!set) throw new RequestError(404, '题集不存在或已删除')
        return set
      }
      if (method === 'POST' && taskSetTasksMatch) {
        const id = taskSetTasksMatch[1]
        const body = await readJson(req, 5_000_000)
        const detail = await updateRawConfig(configPath, raw => {
          const set = editableSet(raw, id)
          if (set.tasks.length >= 300) throw new TaskSetError(400, '每个题集最多 300 道题')
          set.tasks.push(parseSingleTask(body, set.tasks.map(task => task.id)))
          set.updatedAt = new Date().toISOString()
          return taskSetDetail(id, raw.taskSets ?? [])
        })
        return send(res, 201, { set: detail })
      }
      if (method === 'PUT' && taskSetTaskMatch) {
        const [, id, taskId] = taskSetTaskMatch
        const body = await readJson(req, 5_000_000)
        const detail = await updateRawConfig(configPath, raw => {
          const set = editableSet(raw, id)
          const index = set.tasks.findIndex(task => task.id === taskId)
          if (index < 0) throw new RequestError(404, '题目不存在或已删除')
          set.tasks[index] = parseSingleTask(body, set.tasks.map(task => task.id), taskId)
          set.updatedAt = new Date().toISOString()
          return taskSetDetail(id, raw.taskSets ?? [])
        })
        return send(res, 200, { set: detail })
      }
      if (method === 'DELETE' && taskSetTaskMatch) {
        const [, id, taskId] = taskSetTaskMatch
        const detail = await updateRawConfig(configPath, raw => {
          const set = editableSet(raw, id)
          const index = set.tasks.findIndex(task => task.id === taskId)
          if (index < 0) throw new RequestError(404, '题目不存在或已删除')
          set.tasks.splice(index, 1)
          set.updatedAt = new Date().toISOString()
          return taskSetDetail(id, raw.taskSets ?? [])
        })
        return send(res, 200, { set: detail })
      }
      if (method === 'PUT' && taskSetOrderMatch) {
        const id = taskSetOrderMatch[1]
        const body = await readJson(req)
        const order = body.taskIds
        if (!Array.isArray(order) || order.some(item => typeof item !== 'string')) {
          throw new RequestError(400, 'taskIds 必须是题目编号数组')
        }
        const detail = await updateRawConfig(configPath, raw => {
          const set = editableSet(raw, id)
          const byId = new Map(set.tasks.map(task => [task.id, task]))
          if (order.length !== set.tasks.length || new Set(order).size !== order.length || order.some(item => !byId.has(item as string))) {
            throw new RequestError(400, '题目列表已变化，请刷新后重试')
          }
          set.tasks = (order as string[]).map(item => byId.get(item)!)
          set.updatedAt = new Date().toISOString()
          return taskSetDetail(id, raw.taskSets ?? [])
        })
        return send(res, 200, { set: detail })
      }

      const presetMatch = url.pathname.match(/^\/api\/presets\/([a-zA-Z0-9-]+)$/)
      if (url.pathname === '/api/presets' && method === 'GET') {
        return send(res, 200, { presets: (await readRawConfig(configPath)).presets ?? [] })
      }
      if ((url.pathname === '/api/presets' && method === 'POST') || (presetMatch && ['PUT', 'DELETE'].includes(method))) {
        const body = method === 'DELETE' ? {} : await readJson(req)
        const result = await updateRawConfig(configPath, raw => {
          const presets = raw.presets ?? (raw.presets = [])
          const existing = presetMatch ? presets.find(p => p.id === presetMatch[1]) : undefined
          if (presetMatch && !existing) throw new RequestError(404, '模板不存在，请刷新列表')
          if (method === 'DELETE') {
            raw.presets = presets.filter(p => p !== existing)
            return { presets: raw.presets }
          }
          let plan, name
          try {
            name = presetName(body.name)
            if (!body.plan || typeof body.plan !== 'object' || Array.isArray(body.plan)) throw Error('缺少测试计划')
            plan = normalizePlan(body.plan as Record<string, unknown>, raw.run, raw.taskSets ?? [])
          } catch (error) { throw new RequestError(400, (error as Error).message) }
          if (presets.some(p => p.id !== existing?.id && p.name.toLowerCase() === name.toLowerCase())) throw new RequestError(409, '已有同名模板，请更换名称或更新原模板')
          if (!existing && presets.length >= 100) throw new RequestError(400, '最多保存 100 个模板，请先删除不用的模板')
          if (plan.modelIds.some(id => !raw.models?.some(m => m.id === id))) throw new RequestError(400, '模板引用了已删除的模型，请重新选择')
          const now = new Date().toISOString()
          const preset: TestPreset = { id: existing?.id ?? randomUUID(), name, plan, createdAt: existing?.createdAt ?? now, updatedAt: now }
          if (existing) presets[presets.indexOf(existing)] = preset
          else presets.push(preset)
          return { presets, preset }
        })
        return send(res, 200, result)
      }

      const planMatch = url.pathname.match(/^\/api\/runs\/(\d{8}-\d{6}(?:-\d+)?)\/plan$/)
      if (method === 'GET' && planMatch) {
        const raw = await readRawConfig(configPath)
        const file = await runFile(rootDir(raw), planMatch[1], 'results.json')
        const report = JSON.parse(await readBoundedFile(file)) as RunReport
        try {
          const plan = planFromSnapshot(report.config, raw.taskSets ?? [])
          const warnings = ['复制测试范围和运行参数；模型连接及供应商参数使用当前配置。']
          if (report.config.maxRetries === undefined) warnings.push('旧报告没有单独记录全局重试次数，将使用当前配置或模型默认值。')
          return send(res, 200, { plan, warnings })
        } catch (error) { return send(res, 400, { error: `无法复制旧测试计划：${(error as Error).message}` }) }
      }

      if(method==='GET' && url.pathname==='/api/compare'){
        const ids=[url.searchParams.get('before'),url.searchParams.get('after')]
        if(ids.some(id=>!id||!/^\d{8}-\d{6}(?:-\d+)?$/.test(id)))return send(res,400,{error:'无效运行编号'})
        const root=rootDir(await readRawConfig(configPath))
        const reports = []
        for (const id of ids) reports.push(JSON.parse(await readBoundedFile(await runFile(root, id!, 'results.json'))))
        return send(res,200,{...compareRuns(reports[0],reports[1]),gate:regressionGate(reports[0],reports[1])})
      }
      if (method === 'GET' && url.pathname === '/api/runs') {
        const raw = await readRawConfig(configPath)
        let query
        try { query = historyQuery(url.searchParams) } catch (error) { return send(res, 400, { error: (error as Error).message }) }
        return send(res, 200, await listHistory(rootDir(raw), query))
      }

      if (method === 'POST' && url.pathname === '/api/models') {
        const body = await readJson(req)
        const models = await updateRawConfig(configPath, raw => {
          raw.models = raw.models ?? []
          const taken = new Set(raw.models.map(m => m.id))
          const merged = mergeModel(undefined, body)
          merged.id = uniqueId(slug(merged.label || merged.model), taken)
          raw.models.push(merged)
          return raw.models.map(toView)
        })
        return send(res, 200, { models })
      }

      const modelMatch = url.pathname.match(/^\/api\/models\/([^/]+)$/)
      if (modelMatch && ['PUT', 'DELETE'].includes(method)) {
        const id = decodeURIComponent(modelMatch[1])
        const body = method === 'PUT' ? await readJson(req) : {}
        const models = await updateRawConfig(configPath, raw => {
          const models = raw.models ?? (raw.models = [])
          const idx = models.findIndex(m => m.id === id)
          if (idx < 0) throw new RequestError(404, '模型不存在')
          if (method === 'DELETE') models.splice(idx, 1)
          else {
            const updated = mergeModel(models[idx], body)
            const fresh = typeof body.apiKey === 'string' ? body.apiKey : undefined
            models[idx] = { ...updated, ...credentialsFor(models[idx], updated, fresh, body.clearKey === true) }
          }
          return models.map(toView)
        })
        return send(res, 200, { models })
      }

      if (method === 'POST' && url.pathname === '/api/probe') {
        const body = await readJson(req)
        const raw = await readRawConfig(configPath)
        return send(res, 200, await probeModel(body as ProbeInput, raw))
      }

      if (method === 'POST' && url.pathname === '/api/discover') {
        const body = await readJson(req)
        const raw = await readRawConfig(configPath)
        try {
          const models = await discoverModels(body as ProbeInput, raw)
          return send(res, 200, { models: redactValue(models, logRedactor([...(raw.models ?? []), { apiKey: typeof body.apiKey === 'string' ? body.apiKey : undefined } as ModelConfig])) })
        } catch (err) {
          const redact = logRedactor([...(raw.models ?? []), { apiKey: typeof body.apiKey === 'string' ? body.apiKey : undefined } as ModelConfig])
          return send(res, 200, { models: [], error: redact((err as Error).message) })
        }
      }

      if (method === 'POST' && ['/api/run','/api/preflight'].includes(url.pathname)) {
        const body = await readJson(req)
        const raw = await readRawConfig(configPath)
        let plan
        try { plan = normalizePlan(body, raw.run, raw.taskSets ?? []) }
        catch (error) { return send(res, 400, { error: (error as Error).message }) }
        const requestId = body.requestId
        if (requestId !== undefined && (typeof requestId !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(requestId))) {
          return send(res, 400, { error: '无效的启动请求编号' })
        }
        const signature = JSON.stringify(plan)
        if (url.pathname === '/api/run' && typeof requestId === 'string' && acceptedStarts.has(requestId)) {
          return acceptedStarts.get(requestId) === signature
            ? send(res, 202, { started: true, reused: true })
            : send(res, 409, { error: '该启动请求编号已用于不同参数，请重新提交' })
        }
        const chosen = (raw.models ?? []).filter(m => plan.modelIds.includes(m.id))
        const missing = plan.modelIds.filter(id => !chosen.some(m => m.id === id))
        if (missing.length) return send(res, 400, { error: `选中的模型已不存在，请重新选择：${missing.join('、')}` })

        let models: ModelConfig[]
        try {
          models = chosen.map(resolveForRun)
        } catch (err) {
          return send(res, 400, { error: (err as Error).message })
        }

        const { modelIds: _modelIds, ...settings } = plan
        const config: RunConfig = { ...settings, models, outputDir: rootDir(raw) }
        const tasks = selectTasksForProfile(plan, raw.taskSets ?? [])
        const total = models.length * tasks.length * (plan.repeat ?? 1)
        let costBudget
        try { validateBudget(config); validateWorkload(models.length, tasks.length, plan.repeat ?? 1); costBudget = resolveCostBudget(config) }
        catch(e) { return send(res,400,{error:(e as Error).message}) }
        // 从此检查到 active 赋值之间没有 await，两条并发请求无法同时占用运行槽。
        if (active?.status === 'running') return send(res, 409, { error: '已有评测在运行，请等它结束或先停止' })
        if(url.pathname === '/api/preflight') {
          const pythonAvailable = !tasks.some(t => t.executionRuntime === 'python') || Boolean(await findPython())
          const js = tasks.some(t => t.dimension === 'coding' && t.executionRuntime !== 'python') ? await inspectSandbox() : { available: true }
          const blockedTasks = tasks.filter(t => t.executionRuntime === 'python' ? !pythonAvailable : t.dimension === 'coding' && !js.available).map(t => t.id)
          const estimate = estimateRunCost(config, tasks)
          const warnings = [...(!pythonAvailable ? ['Python WASI 运行时不可用，请运行 npm run setup:python；相关题目不发送模型请求并标记环境失败'] : []),
            ...(!js.available ? ['JavaScript 安全执行不可用：' + js.error + '；相关题目不发送模型请求'] : []),
            ...(costBudget && estimate.totalUpperBoundCost !== null && estimate.totalUpperBoundCost > costBudget.maxCost
              ? [`按输出上限估算的费用上限为 ${costBudget.currency} ${estimate.totalUpperBoundCost.toFixed(2)}，可能超过费用上限 ${costBudget.currency} ${costBudget.maxCost}；达到上限后将停止发起新的采样`] : [])]
          const budgets = models.map(model => ({
            modelId: model.id, ...budgetFor(model, config), maxTokens: requestOutputLimit(model, config),
          }))
          return send(res, 200, { samples: total, blockedTasks, warnings, costEstimate: { ...estimate, budget: costBudget }, budgets })
        }
        const run: ActiveRun = {
          runId: '',
          total,
          done: 0,
          status: 'running',
          stopped: false,
          startedAt: Date.now(),
          progress: createProgress(),
          events: [],
          eventCount: 0,
          controller: new AbortController(),
          files: [],
        }
        active = run
        if (typeof requestId === 'string') {
          acceptedStarts.set(requestId, signature)
          if (acceptedStarts.size > 50) acceptedStarts.delete(acceptedStarts.keys().next().value!)
        }

        void (async () => {
          try {
            const outcome = await runEvaluation({
              config,
              tasks,
              logger,
              signal: run.controller.signal,
              onStart: (runId, outputDir) => {
                run.runId = runId
                run.outputDir = outputDir
              },
              onResult: (r) => {
                run.done += r.completedSamples ?? r.attempts?.length ?? 1
                if (r.completedSamples !== 0) run.progress.record(r)
              },
              onCost: snapshot => {
                run.cost = snapshot
              },
              onEvent: event => {
                run.eventCount = event.seq
                run.events.push(event)
                if (run.events.length > 300) run.events.shift()
              },
            })
            if (outcome.report.stopReason) { run.stopped = true; run.error = outcome.report.stopReason }
            await writeReport(outcome.report, outcome.outputDir, run)
            run.status = 'done'
            run.finishedAt = Date.now()
          } catch (err) {
            run.status = 'error'
            run.finishedAt = Date.now()
            run.error = logRedactor(models)((err as Error).message)
          }
        })()

        return send(res, 202, { started: true })
      }

      if (method === 'GET' && url.pathname === '/api/run') {
        return send(res, 200, runPayload(Number(url.searchParams.get('after') ?? 0), url.searchParams.get('runId') ?? undefined))
      }

      if (method === 'POST' && url.pathname === '/api/run/stop') {
        if (!active || active.status !== 'running') return send(res, 400, { error: '当前没有运行中的评测' })
        active.stopped = true
        active.controller.abort()
        return send(res, 200, { stopped: true })
      }

      return send(res, 404, { error: `未知接口 ${method} ${url.pathname}` })
    } catch (err) {
      if (res.headersSent) { res.destroy(); return }
      const redact = logRedactor((await readRawConfig(configPath).catch(() => ({ models: [] }))).models ?? [])
      const status = err instanceof RequestError || err instanceof FileBoundaryError || err instanceof TaskSetError ? err.status
        : (err as NodeJS.ErrnoException).code === 'ENOENT' ? 404 : 500
      return send(res, status, { error: redact((err as Error).message) })
    }
  }

  async function serveRunFile(pathname: string, res: http.ServerResponse): Promise<void> {
    // /runs/<runId>/<file>
    const parts = pathname.split('/').filter(Boolean)
    if (parts.length < 3) return send(res, 404, { error: '路径不完整' })
    const [, runId, ...rest] = parts
    const rel = rest.join('/')
    if (!/^(?:report(?:-[\w.-]+)?\.html|(?:results|analysis|evaluation-source|human-reviews|summary)\.json|(?:events|raw)\.jsonl)$/.test(rel)) {
      return send(res, 403, { error: '不允许的报告文件' })
    }

    const root = rootDir(await readRawConfig(configPath))
    const target = await runFile(root, runId, rel)
    const type = rel.endsWith('.html')
      ? 'text/html; charset=utf-8'
      : rel.endsWith('.json')
        ? 'application/json; charset=utf-8'
        : 'text/plain; charset=utf-8'
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
    await pipeline(createReadStream(target), res)
  }

  const server = http.createServer((req, res) => {
    void handle(req, res)
  })
  let cleanupTimer: NodeJS.Timeout | undefined
  server.once('close', () => { if (cleanupTimer) clearInterval(cleanupTimer) })

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(opts.port, '127.0.0.1', () => {
      cleanupTimer = setInterval(() => { void cleanOldRuns() }, 24 * 60 * 60 * 1000)
      cleanupTimer.unref()
      void cleanOldRuns()
      resolve(server)
    })
  })
}

/* ------------------------------------------------------------------ */
/* 报告落盘                                                            */
/* ------------------------------------------------------------------ */

async function writeReport(report: RunReport, outputDir: string, run: ActiveRun): Promise<void> {
  await mkdir(outputDir, { recursive: true })
  await writeFile(path.join(outputDir, 'report.html'), renderReport(report), 'utf8')
  run.reportUrl = `/runs/${report.runId}/report.html`
  run.files.push({ label: '测试报告', url: run.reportUrl })
  run.files.push({ label: '分析数据', url: `/runs/${report.runId}/analysis.json` })
  run.files.push({ label: '测试过程', url: `/runs/${report.runId}/events.jsonl` })
}

/* ------------------------------------------------------------------ */
/* HTTP 辅助                                                           */
/* ------------------------------------------------------------------ */

class RequestError extends Error {
  status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}

function send(res: http.ServerResponse, code: number, payload: unknown): void {
  const body = JSON.stringify(payload)
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(body)
}

async function readJson(req: http.IncomingMessage, limit = 1_000_000): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > limit) throw new RequestError(413, '请求体过大')
    chunks.push(chunk as Buffer)
  }
  if (!chunks.length) return {}
  let body
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) }
  catch { throw new RequestError(400, '请求体不是有效的 JSON') }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new RequestError(400, '请求体必须为 JSON 对象')
  return body
}
