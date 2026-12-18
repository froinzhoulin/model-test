import { validatePricing } from './cost.ts'
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { Dimension, ModelConfig, ProviderKind, RunConfig, RunProfile } from './types.ts'
import { DIMENSIONS } from './types.ts'
import type { TestPreset } from './console/plans.ts'
import type { StoredTaskSet } from './taskSets.ts'

/** 配置文件原始结构。 */
export interface RawConfig {
  models?: ModelConfig[]
  presets?: TestPreset[]
  taskSets?: StoredTaskSet[]
  run?: {
    profile?: RunProfile
    dimensions?: Dimension[]
    taskIds?: string[]
    concurrency?: number
    temperature?: number
    requestTimeoutMs?: number
    taskTimeoutMs?: number
    maxTokens?: number
    outputDir?: string
    seeds?: number[]
    seed?: number
    /** 每个 (模型 × 任务) 的采样次数。 */
    repeat?: number
    maxRetries?: number
    providerConcurrency?: number
    maxCost?: number
  }
}

const PROVIDERS: ProviderKind[] = ['openai', 'anthropic', 'ollama', 'mock']

/** 去掉 UTF-8 BOM。Windows 编辑器、记事本、PowerShell 的 `-Encoding utf8` 都会写进去。 */
export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

/**
 * 宽容读取配置：不展开环境变量、不做校验，供控制台展示与编辑。
 * 文件不存在时返回空配置，方便从零开始添加模型。
 */
export async function readRawConfig(file: string): Promise<RawConfig> {
  const abs = path.resolve(file)
  if (!existsSync(abs)) return { models: [], run: {} }
  const parsed = JSON.parse(stripBom(await readFile(abs, 'utf8'))) as RawConfig
  return { ...parsed, models: parsed.models ?? [], run: parsed.run ?? {} }
}

const writes = new Map<string, Promise<unknown>>()

/** 同一进程内将整个读取、修改、写入事务串行化，失败不阻塞后续保存。 */
function serialize<T>(file: string, action: () => Promise<T>): Promise<T> {
  const key = process.platform === 'win32' ? path.resolve(file).toLowerCase() : path.resolve(file)
  const current = (writes.get(key) ?? Promise.resolve()).catch(() => {}).then(action)
  writes.set(key, current)
  const release = () => { if (writes.get(key) === current) writes.delete(key) }
  void current.then(release, release)
  return current
}

async function replaceConfig(file: string, raw: RawConfig): Promise<void> {
  const abs = path.resolve(file)
  const content = `${JSON.stringify(raw, null, 2)}\n`
  await mkdir(path.dirname(abs), { recursive: true })
  const temp = path.join(path.dirname(abs), `.${path.basename(abs)}.${randomUUID()}.tmp`)
  try {
    const handle = await open(temp, 'wx', 0o600)
    try {
      await handle.writeFile(content, 'utf8')
      await handle.sync()
    } finally { await handle.close() }
    // 临时文件与目标同目录；替换失败时保留完整的原配置。
    for (let attempt = 0; ; attempt++) {
      try { await rename(temp, abs); break }
      catch (error) {
        // Windows 上读取句柄、索引器或杀毒扫描可能短暂占用目标；不删除原文件来规避占用。
        if (process.platform !== 'win32' || attempt >= 15 || !['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
        await delay(Math.min(10 * 2 ** attempt, 100))
      }
    }
  } finally {
    await unlink(temp).catch(error => { if (error.code !== 'ENOENT') throw error })
  }
}

/** 完整替换配置；编辑已有字段时使用 updateRawConfig，避免丢失并发修改。 */
export function writeRawConfig(file: string, raw: RawConfig): Promise<void> {
  const snapshot = structuredClone(raw)
  return serialize(file, () => replaceConfig(file, snapshot))
}

export function updateRawConfig<T>(file: string, update: (raw: RawConfig) => T | Promise<T>): Promise<T> {
  return serialize(file, async () => {
    const raw = await readRawConfig(file)
    const result = await update(raw)
    await replaceConfig(file, raw)
    return result
  })
}

/** 把 `${VAR}` 展开为环境变量；未设置的变量保留原样以便报错定位。 */
export function expandEnv(value: string): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name: string) => {
    const v = process.env[name]
    return v === undefined ? `\${${name}}` : v
  })
}

function expandDeep<T>(value: T): T {
  if (typeof value === 'string') return expandEnv(value) as unknown as T
  if (Array.isArray(value)) return value.map(expandDeep) as unknown as T
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = expandDeep(v)
    return out as unknown as T
  }
  return value
}

function validateModel(m: ModelConfig, index: number): string[] {
  const errs: string[] = []
  if (!m.id) errs.push(`models[${index}] 缺少 id`)
  if (!m.label) errs.push(`models[${index}] (${m.id}) 缺少 label`)
  if (!m.model) errs.push(`models[${index}] (${m.id}) 缺少 model`)
  if (!PROVIDERS.includes(m.provider)) {
    errs.push(`models[${index}] (${m.id}) provider 非法: ${m.provider}（可选 ${PROVIDERS.join(' / ')}）`)
  }
  if (m.provider !== 'mock' && m.apiKey && m.apiKey.includes('${')) {
    errs.push(`models[${index}] (${m.id}) apiKey 引用的环境变量未设置: ${m.apiKey}`)
  }
  if (m.provider !== 'mock' && m.provider !== 'ollama' && !m.apiKey) {
    errs.push(`models[${index}] (${m.id}) 缺少 apiKey`)
  }
  return errs
}

/** 读取并校验配置文件。 */
export async function loadConfig(configPath: string): Promise<RunConfig> {
  const abs = path.resolve(configPath)
  if (!existsSync(abs)) {
    throw new Error(`配置文件不存在: ${abs}`)
  }
  const raw = JSON.parse(stripBom(await readFile(abs, 'utf8'))) as RawConfig
  const expanded = expandDeep(raw)

  if (!expanded.models?.length) {
    throw new Error(`配置文件里没有 models: ${abs}`)
  }
  expanded.models.forEach(m=>{m.pricing=validatePricing(m.pricing)})
  const errs = expanded.models.flatMap((m, i) => validateModel(m, i))
  if (errs.length) {
    throw new Error(`配置校验失败:\n  - ${errs.join('\n  - ')}`)
  }

  const seen = new Set<string>()
  for (const m of expanded.models) {
    if (seen.has(m.id)) throw new Error(`模型 id 重复: ${m.id}`)
    seen.add(m.id)
  }

  const run = expanded.run ?? {}
  if (run.dimensions?.length) {
    for (const d of run.dimensions) {
      if (!DIMENSIONS.includes(d)) throw new Error(`未知维度: ${d}（可选 ${DIMENSIONS.join(' / ')}）`)
    }
  }

  return {
    models: expanded.models,
    profile: run.profile ?? 'full',
    dimensions: run.dimensions,
    taskIds: run.taskIds,
    concurrency: run.concurrency ?? 3,
    temperature: run.temperature,
    maxTokens: run.maxTokens,
    requestTimeoutMs: run.requestTimeoutMs,
    taskTimeoutMs: run.taskTimeoutMs,
    outputDir: run.outputDir ?? 'reports',
    seeds: run.seeds,
    seed: run.seed ?? 20260101,
    repeat: run.repeat ?? 1,
    maxRetries: run.maxRetries,
    providerConcurrency: run.providerConcurrency,
    maxCost: run.maxCost,
    ...(expanded.taskSets ? { taskSets: expanded.taskSets } : {}),
  }
}
