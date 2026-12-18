import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, open, readdir, readFile, rename, rmdir, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type {
  CostControlSnapshot,
  Dimension,
  RunConfig,
  RunProfile,
  TaskResult,
} from './types.ts'
import type { Task } from './tasks/types.ts'
import { taskInputHash } from './provenance.ts'
import { readBoundedFile } from './util/runFiles.ts'

export const CHECKPOINT_VERSION = 1
export const CHECKPOINT_FILE = 'checkpoint.json'
export const CHECKPOINT_SAMPLES_DIR = 'checkpoint-samples'

function ownerIsAlive(pid: number): boolean {
  // 信号 0 仅检查进程是否存在，权限不足时也保留原锁。
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

async function removeLockOwner(directory: string, owner?: string): Promise<void> {
  // 回收者只删除自己看到的唯一标记。另一个进程接手后，非空目录不会被 rmdir 删除。
  if (owner) {
    await unlink(path.join(directory, owner)).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
  }
  await rmdir(directory).catch(error => {
    if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error
  })
}

/** 先写好所有者再原子发布非空目录，避免并发续跑读到相同的旧样本和可用额度。 */
export async function withRunLock<T>(runDir: string, action: () => Promise<T>): Promise<T> {
  const target = path.join(runDir, '.run.lock')
  const staging = await mkdtemp(path.join(runDir, '.run.lock-'))
  const owner = `${process.pid}-${randomUUID()}`
  let acquired = false
  const busy = () => Error('该运行目录正在评测或续跑，请等当前运行结束后再试')
  try {
    await writeFile(path.join(staging, owner), '', { flag: 'wx' })
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await rename(staging, target)
        acquired = true
        break
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (!['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(code ?? '')) throw error
        const owners = await readdir(target).catch(cause => {
          if (cause.code === 'ENOENT') return []
          throw cause
        })
        if (owners.length) {
          const match = owners[0].match(/^(\d+)-[0-9a-f-]{36}$/)
          if (owners.length !== 1 || !match || ownerIsAlive(Number(match[1]))) throw busy()
        }
        await removeLockOwner(target, owners[0])
      }
    }
    if (!acquired) throw busy()
    return await action()
  } finally {
    await removeLockOwner(acquired ? target : staging, owner)
  }
}

export interface CheckpointSelection {
  profile: RunProfile
  dimensions?: Dimension[]
  taskIds?: string[]
  seeds?: number[]
  seed: number
  repeat: number
}

export interface CheckpointPlan {
  selection: CheckpointSelection
  settings: {
    temperature?: number
    maxTokens?: number
    requestTimeoutMs?: number
    taskTimeoutMs?: number
    maxRetries?: number
    providerConcurrency?: number
  }
  modelIds: string[]
  taskIds: string[]
  taskHashes: Record<string, string>
  sourceHash: string
  benchmarkVersion: string
  graderVersion: string
  fingerprint: string
}

export interface RunCheckpointManifest {
  schemaVersion: typeof CHECKPOINT_VERSION
  runId: string
  startedAt: string
  updatedAt: string
  status: 'running' | 'stopped' | 'complete'
  stopReason?: string
  plan: CheckpointPlan
  controls: {
    concurrency: number
    maxCost?: number
  }
  cost?: CostControlSnapshot
  eventSeq: number
}

interface CheckpointSampleFile {
  schemaVersion: typeof CHECKPOINT_VERSION
  modelId: string
  taskId: string
  index: number
  savedAt: string
  result: TaskResult
}

export interface CheckpointSample {
  modelId: string
  taskId: string
  index: number
  savedAt: string
  result: TaskResult
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue)
  if (!value || typeof value !== 'object') return value
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    const child = (value as Record<string, unknown>)[key]
    if (child !== undefined) out[key] = stableValue(child)
  }
  return out
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

export function selectionFromConfig(config: RunConfig): CheckpointSelection {
  return {
    profile: config.profile ?? 'full',
    ...(config.dimensions ? { dimensions: [...config.dimensions] } : {}),
    ...(config.taskIds ? { taskIds: [...config.taskIds] } : {}),
    ...(config.seeds ? { seeds: [...config.seeds] } : {}),
    seed: config.seeds?.[0] ?? config.seed ?? 20260101,
    repeat: Math.max(1, Math.floor(config.repeat ?? 1)),
  }
}

export function runIdentityFingerprint(config: RunConfig, tasks: Task[], sourceHash: string, benchmarkVersion: string, graderVersion: string): string {
  const models = config.models.map(model => ({
    id: model.id,
    label: model.label,
    provider: model.provider,
    model: model.model,
    // 端点和参数只参与摘要，不把可能含密钥的原值写入续跑清单。
    baseUrl: model.baseUrl,
    params: model.params,
    timeoutMs: model.timeoutMs,
    maxRetries: model.maxRetries,
    providerConcurrency: model.providerConcurrency,
    pricing: model.pricing,
  }))
  return sha256(JSON.stringify(stableValue({
    sourceHash,
    benchmarkVersion,
    graderVersion,
    profile: config.profile ?? 'full',
    dimensions: config.dimensions,
    taskIds: config.taskIds,
    seeds: config.seeds,
    seed: config.seeds?.[0] ?? config.seed ?? 20260101,
    repeat: Math.max(1, Math.floor(config.repeat ?? 1)),
    temperature: config.temperature,
    maxTokens: config.maxTokens,
    requestTimeoutMs: config.requestTimeoutMs,
    taskTimeoutMs: config.taskTimeoutMs,
    maxRetries: config.maxRetries,
    providerConcurrency: config.providerConcurrency,
    models,
    tasks: tasks.map(task => [task.id, taskInputHash(task)]),
  })))
}

export async function atomicWriteFile(file: string, content: string, mode = 0o600): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true })
  const temporary = path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID()}.tmp`)
  try {
    const handle = await open(temporary, 'wx', mode)
    try {
      await handle.writeFile(content, 'utf8')
      await handle.sync()
    } finally {
      await handle.close()
    }
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(temporary, file)
        break
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (process.platform !== 'win32' || attempt >= 15 || !['EPERM', 'EACCES', 'EBUSY'].includes(code ?? '')) throw error
        await delay(Math.min(10 * 2 ** attempt, 100))
      }
    }
  } finally {
    await unlink(temporary).catch(error => { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error })
  }
}

export async function writeCheckpointManifest(runDir: string, manifest: RunCheckpointManifest): Promise<void> {
  await atomicWriteFile(path.join(runDir, CHECKPOINT_FILE), JSON.stringify(manifest, null, 2) + '\n')
}

export async function readCheckpointManifest(runDir: string): Promise<RunCheckpointManifest> {
  const file = path.join(path.resolve(runDir), CHECKPOINT_FILE)
  let parsed: unknown
  try {
    parsed = JSON.parse(await readBoundedFile(file, 2 * 1024 * 1024))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw Error(`找不到断点清单：${file}（旧版本或未完成初始化的运行无法续跑）`)
    }
    throw Error(`断点清单损坏：${(error as Error).message}`)
  }
  const manifest = parsed as RunCheckpointManifest
  if (!manifest || manifest.schemaVersion !== CHECKPOINT_VERSION || typeof manifest.runId !== 'string' ||
      !manifest.plan || typeof manifest.plan.fingerprint !== 'string' || !Array.isArray(manifest.plan.taskIds) ||
      !Array.isArray(manifest.plan.modelIds) || !Number.isFinite(Date.parse(manifest.startedAt))) {
    throw Error(`不支持的断点清单版本或结构：${file}`)
  }
  return manifest
}

function sampleDigest(modelId: string, taskId: string, index: number): string {
  return createHash('sha256').update(`${modelId}\u0000${taskId}\u0000${index}`).digest('hex')
}

function sampleFileName(modelId: string, taskId: string, index: number): string {
  return `${sampleDigest(modelId, taskId, index)}.json`
}

/**
 * 每次样本独立原子落盘，避免每完成一次采样就重写整个运行历史。
 * 元数据（计划与控制状态）更新仍通过单文件原子替换。
 */
export class RunCheckpointStore {
  readonly runDir: string
  readonly manifest: RunCheckpointManifest
  readonly samples = new Map<string, CheckpointSample>()
  private pending: Promise<void> = Promise.resolve()

  constructor(runDir: string, manifest: RunCheckpointManifest) {
    this.runDir = path.resolve(runDir)
    this.manifest = manifest
  }

  static async create(runDir: string, manifest: RunCheckpointManifest): Promise<RunCheckpointStore> {
    await mkdir(runDir, { recursive: true })
    await writeCheckpointManifest(runDir, manifest)
    return new RunCheckpointStore(runDir, manifest)
  }

  static async open(runDir: string): Promise<RunCheckpointStore> {
    const directory = path.resolve(runDir)
    const manifest = await readCheckpointManifest(directory)
    const store = new RunCheckpointStore(directory, manifest)
    await store.loadSamples()
    return store
  }

  key(modelId: string, taskId: string, index: number): string {
    return `${modelId}\u0000${taskId}\u0000${index}`
  }

  getSample(modelId: string, taskId: string, index: number): CheckpointSample | undefined {
    return this.samples.get(this.key(modelId, taskId, index))
  }

  private queueWrite(file: string, content: string): Promise<void> {
    const write = this.pending.catch(() => {}).then(() => atomicWriteFile(file, content))
    this.pending = write.catch(() => {})
    return write
  }

  private async loadSamples(): Promise<void> {
    const folder = path.join(this.runDir, CHECKPOINT_SAMPLES_DIR)
    let names: string[]
    try {
      names = (await readdir(folder)).filter(name => name.endsWith('.json'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    if (names.length > 10_100) throw Error('断点样本数量超过运行上限')
    for (const name of names) {
      let raw: CheckpointSampleFile
      try {
        raw = JSON.parse(await readBoundedFile(path.join(folder, name), 64 * 1024 * 1024)) as CheckpointSampleFile
      } catch (error) {
        throw Error(`断点样本 ${name} 无法读取：${(error as Error).message}`)
      }
      if (raw.schemaVersion !== CHECKPOINT_VERSION || !Number.isSafeInteger(raw.index) || raw.index < 0 ||
          typeof raw.modelId !== 'string' || typeof raw.taskId !== 'string' || !raw.result ||
          name !== sampleFileName(raw.modelId, raw.taskId, raw.index)) {
        throw Error(`断点样本 ${name} 的结构或标识无效`)
      }
      const sample: CheckpointSample = {
        modelId: raw.modelId,
        taskId: raw.taskId,
        index: raw.index,
        savedAt: raw.savedAt,
        result: raw.result,
      }
      this.samples.set(this.key(sample.modelId, sample.taskId, sample.index), sample)
    }
  }

  async saveSample(modelId: string, taskId: string, index: number, result: TaskResult): Promise<void> {
    const savedAt = new Date().toISOString()
    const payload: CheckpointSampleFile = {
      schemaVersion: CHECKPOINT_VERSION,
      modelId,
      taskId,
      index,
      savedAt,
      result,
    }
    const file = path.join(this.runDir, CHECKPOINT_SAMPLES_DIR, sampleFileName(modelId, taskId, index))
    await this.queueWrite(file, JSON.stringify(payload))
    this.samples.set(this.key(modelId, taskId, index), { modelId, taskId, index, savedAt, result })
  }

  async setCost(cost: CostControlSnapshot): Promise<void> {
    this.manifest.cost = cost
    this.manifest.updatedAt = new Date().toISOString()
    const snapshot = structuredClone(this.manifest)
    const file = path.join(this.runDir, CHECKPOINT_FILE)
    await this.queueWrite(file, JSON.stringify(snapshot, null, 2) + '\n')
  }

  async markRunning(): Promise<void> {
    this.manifest.status = 'running'
    delete this.manifest.stopReason
    this.manifest.updatedAt = new Date().toISOString()
    await writeCheckpointManifest(this.runDir, this.manifest)
  }

  async setEventSeq(eventSeq: number): Promise<void> {
    this.manifest.eventSeq = Math.max(this.manifest.eventSeq, eventSeq)
    this.manifest.updatedAt = new Date().toISOString()
    await this.queueWrite(path.join(this.runDir, CHECKPOINT_FILE), JSON.stringify(this.manifest, null, 2) + '\n')
  }

  async finish(status: 'stopped' | 'complete', stopReason?: string, eventSeq = this.manifest.eventSeq): Promise<void> {
    this.manifest.status = status
    this.manifest.eventSeq = Math.max(this.manifest.eventSeq, eventSeq)
    if (stopReason) this.manifest.stopReason = stopReason
    else delete this.manifest.stopReason
    this.manifest.updatedAt = new Date().toISOString()
    const snapshot = structuredClone(this.manifest)
    const file = path.join(this.runDir, CHECKPOINT_FILE)
    await this.queueWrite(file, JSON.stringify(snapshot, null, 2) + '\n')
    await this.pending
  }
}

export function checkpointPlanHash(tasks: Task[]): Record<string, string> {
  return Object.fromEntries(tasks.map(task => [task.id, taskInputHash(task)]))
}

export async function readExistingSourceHash(file: string): Promise<string | undefined> {
  try {
    const source = JSON.parse(await readFile(file, 'utf8')) as { sha256?: unknown }
    return typeof source.sha256 === 'string' ? source.sha256 : undefined
  } catch {
    return undefined
  }
}
