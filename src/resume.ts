import path from 'node:path'
import { loadConfig } from './config.ts'
import { readCheckpointManifest, type RunCheckpointManifest } from './checkpoint.ts'
import { runEvaluation, type ResumeRetry, type RunOptions, type RunOutcome } from './runner.ts'
import { selectTasksForProfile } from './taskSets.ts'

export interface ResumeEvaluationOptions {
  runDir: string
  configPath: string
  logger: RunOptions['logger']
  retry?: ResumeRetry
  sampleIndexes?: number[]
  /** 续跑时只允许调整并发和费用上限，不改题面、模型配置或采样参数。 */
  concurrency?: number
  maxCost?: number
  signal?: AbortSignal
  onStart?: RunOptions['onStart']
  onResult?: RunOptions['onResult']
  onEvent?: RunOptions['onEvent']
  onCost?: RunOptions['onCost']
}

/** 读取断点元数据，供 CLI 在装载密钥前显示计划。 */
export async function readResumeManifest(runDir: string): Promise<RunCheckpointManifest> {
  return readCheckpointManifest(path.resolve(runDir))
}

/**
 * 从同一运行目录继续评测。
 *
 * 密钥始终从当前配置文件展开，不写入断点；其余模型身份与采样条件必须与原始运行一致。
 */
export async function resumeEvaluation(options: ResumeEvaluationOptions): Promise<RunOutcome> {
  const runDir = path.resolve(options.runDir)
  const manifest = await readResumeManifest(runDir)
  const loaded = await loadConfig(options.configPath)
  const saved = manifest.plan
  const byId = new Map(loaded.models.map(model => [model.id, model]))
  const missing = saved.modelIds.filter(id => !byId.has(id))
  if (missing.length) {
    throw Error(`无法续跑：配置文件缺少原运行模型 ${missing.join('、')}`)
  }
  const tasks = selectTasksForProfile(saved.selection, loaded.taskSets ?? [])
  const config = {
    models: saved.modelIds.map(id => byId.get(id)!),
    profile: saved.selection.profile,
    ...(saved.selection.dimensions ? { dimensions: saved.selection.dimensions } : {}),
    ...(saved.selection.taskIds ? { taskIds: saved.selection.taskIds } : {}),
    ...(saved.selection.seeds ? { seeds: saved.selection.seeds } : {}),
    seed: saved.selection.seed,
    repeat: saved.selection.repeat,
    ...saved.settings,
    outputDir: runDir,
    concurrency: options.concurrency ?? manifest.controls.concurrency,
    // 未指定新上限时，运行器取得写锁后再读最新账本的上限。
    maxCost: options.maxCost,
  }
  return runEvaluation({
    config,
    tasks,
    logger: options.logger,
    signal: options.signal,
    onStart: options.onStart,
    onResult: options.onResult,
    onEvent: options.onEvent,
    onCost: options.onCost,
    resume: {
      runDir,
      retry: options.retry ?? 'missing',
      ...(options.sampleIndexes ? { sampleIndexes: options.sampleIndexes } : {}),
    },
  })
}
