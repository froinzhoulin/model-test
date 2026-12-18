#!/usr/bin/env node
import { regressionGate } from './regression.ts'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { findPython } from './checkers/codeRunner.ts'
import { analyzeReport } from './analysis.ts'
import { loadConfig, readRawConfig, stripBom } from './config.ts'
import { startConsole } from './console/server.ts'
import { renderReport, suggestDifficulty } from './report/html.ts'
import { applyRejudge, rejudgeRun } from './rejudge.ts'
import { runEvaluation } from './runner.ts'
import { ALL_TASKS, allProfileTasks, selectTasks, tasksByDimension, validateTaskSet, DEFAULT_SEED } from './tasks/index.ts'
import { isKnownProfile, selectTasksForProfile } from './taskSets.ts'
import { readResumeManifest, resumeEvaluation } from './resume.ts'
import type { Dimension, RunConfig, RunReport } from './types.ts'
import { DIMENSIONS, DIMENSION_LABELS } from './types.ts'
import { EXAMPLE_CONFIG, MOCK_CONFIG, README } from './templates.ts'
import { color, createLogger } from './util/logger.ts'

const VERSION = '0.1.0'

/* ------------------------------------------------------------------ */
/* 终端表格对齐（中文按双宽计算）                                       */
/* ------------------------------------------------------------------ */

function displayWidth(s: string): number {
  let n = 0
  for (const ch of s) {
    n += /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/.test(ch)
      ? 2
      : 1
  }
  return n
}

function rpad(s: string, width: number): string {
  return s + ' '.repeat(Math.max(0, width - displayWidth(s)))
}

/** 按显示宽度截断（中文按双宽算），避免长标题把后面的列顶掉。 */
function fit(s: string, width: number): string {
  if (displayWidth(s) <= width) return s
  let out = ''
  let w = 0
  for (const ch of s) {
    const cw = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/.test(ch) ? 2 : 1
    if (w + cw > width - 1) break
    out += ch
    w += cw
  }
  return out + '…'
}

function scoreColor(score: number): (s: string) => string {
  if (score >= 0.8) return color.green
  if (score >= 0.5) return color.yellow
  return color.red
}

/* ------------------------------------------------------------------ */
/* 命令                                                                */
/* ------------------------------------------------------------------ */

function printHelp(): void {
  console.log(`
${color.bold('模型能力评测台')} v${VERSION}

用法:
  node src/cli.ts <命令> [选项]

命令:
  run       跑一次评测并生成报告
  resume    从运行目录断点续跑，或定向重跑失败/指定样本
  serve     启动本地控制台（网页里配置模型、试连、发起评测）
  tasks     列出题集
  report    从已有 results.json 重新生成 HTML
  rejudge   用当前判定器重判历史运行，输出新旧分数对比
  calibrate 依据实测通过率校准题目难度
  analyze   从已有结果生成能力分析 JSON
  regress   回归门禁 --baseline 基线/results.json --input 新运行/results.json [--tolerance 0.02] [--out gate.json]
  init      生成配置模板与 README
  doctor    环境与题集自检

serve 选项:
      --port <n>           监听端口（默认 43131）
  -c, --config <path>      配置文件（默认 config/models.json）
  -o, --out <dir>          报告根目录

run 选项:
  -c, --config <path>      配置文件（默认 config/models.json）
      --models <a,b>       只跑指定模型 id
  -d, --dimensions <a,b>   只跑指定维度: reasoning,instruction,coding,context,tools
      --tasks <id,id>      只跑指定题目 id
      --concurrency <n>    并发度（默认取配置）
      --temperature <t>    温度覆盖
      --repeat <n>         每题重复采样次数（默认 1），用于统计 pass@1 / pass@n
      --seeds <a,b,c>      多种子复测，固定题仅运行一次
      --seed <n>           题目生成种子（换种子即换一套参数化难题）
      --profile <name>     full 全量 / quick 快速 / challenge 应用挑战 / holdout 留出 / project 项目修复 / business 业务留出 / custom:<题集id> 导入题集
      --provider-concurrency <n> 同一供应商接口最大并发数（默认不额外限制）
      --max-cost <n>       费用上限（按配置单价估算，达到后不再发起新的采样）
  -o, --out <dir>          报告根目录（默认 reports）

  rejudge 选项:
      --input <dir>        运行目录（默认最近一次）
      --all                显示全部条目，不只显示分数变化的

resume 选项:
      --input <dir>        原运行目录（默认最近一次）
  -c, --config <path>      当前模型配置（用于读取最新密钥；模型身份须与原运行一致）
      --retry <mode>       missing（默认，只补缺失）/ failed（失败、超时、限流）/ all
      --samples <a,b>      只重跑指定 1 起始采样序号
      --concurrency <n>    调整后续调度并发
      --max-cost <n>       调整或补充费用上限

示例:
  node src/cli.ts run -c config/models.mock.json
  node src/cli.ts run -c config/models.json -d reasoning,coding
  node src/cli.ts run -c config/models.json --models gpt-4o-mini --concurrency 8
  node src/cli.ts rejudge --input reports/20261023-130921
  node src/cli.ts resume --input reports/20261023-130921 -c config/models.json --retry failed
`)
}

async function cmdRun(flags: Record<string, string | boolean | undefined>): Promise<number> {
  const logger = createLogger()
  const configPath = String(flags.config ?? 'config/models.json')

  if (!existsSync(configPath)) {
    logger.error(`找不到配置文件：${configPath}`)
    logger.info('先运行 `node src/cli.ts init` 生成模板，或用 -c 指定路径。')
    return 1
  }

  let config: RunConfig
  try {
    config = await loadConfig(configPath)
  } catch (err) {
    logger.error((err as Error).message)
    return 1
  }

  // ---- 命令行覆盖 ----
  if (flags.models) {
    const wanted = String(flags.models).split(',').map((s) => s.trim()).filter(Boolean)
    const missing = wanted.filter((m) => !config.models.some((x) => x.id === m))
    if (missing.length) {
      logger.error(`配置里没有这些模型：${missing.join(',')}`)
      logger.info(`可用：${config.models.map((m) => m.id).join(', ')}`)
      return 1
    }
    config.models = config.models.filter((m) => wanted.includes(m.id))
  }

  if (flags.dimensions) {
    const dims = String(flags.dimensions).split(',').map((s) => s.trim()).filter(Boolean)
    const bad = dims.filter((d) => !DIMENSIONS.includes(d as Dimension))
    if (bad.length) {
      logger.error(`未知维度：${bad.join(',')}（可选 ${DIMENSIONS.join(',')}）`)
      return 1
    }
    config.dimensions = dims as Dimension[]
  }

  if (flags.tasks) {
    config.taskIds = String(flags.tasks).split(',').map((s) => s.trim()).filter(Boolean)
  }

  if (flags.concurrency) {
    const n = Number(flags.concurrency)
    if (!Number.isFinite(n) || n < 1) {
      logger.error('--concurrency 必须是正整数')
      return 1
    }
    config.concurrency = Math.floor(n)
  }

  if (flags.temperature !== undefined && flags.temperature !== false) {
    const t = Number(flags.temperature)
    if (!Number.isFinite(t)) {
      logger.error('--temperature 必须是数字')
      return 1
    }
    config.temperature = t
  }

  if (flags.out) config.outputDir = String(flags.out)

  if (flags.seed !== undefined && flags.seed !== false) {
    const n = Number(flags.seed)
    if (!Number.isFinite(n)) {
      logger.error('--seed 必须是数字')
      return 1
    }
    config.seed = Math.floor(n)
  }

  if (flags.repeat) {
    const n = Number(flags.repeat)
    if (!Number.isFinite(n) || n < 1) {
      logger.error('--repeat 必须是正整数')
      return 1
    }
    config.repeat = Math.floor(n)
  }

  if (flags['provider-concurrency'] !== undefined) {
    const n = Number(flags['provider-concurrency'])
    if (!Number.isSafeInteger(n) || n < 1 || n > 32) {
      logger.error('--provider-concurrency 必须是 1–32 的整数')
      return 1
    }
    config.providerConcurrency = n
  }

  if (flags['max-cost'] !== undefined) {
    const n = Number(flags['max-cost'])
    if (!Number.isFinite(n) || n <= 0) {
      logger.error('--max-cost 必须是大于 0 的数字')
      return 1
    }
    config.maxCost = n
  }

  if(flags.seeds) config.seeds=String(flags.seeds).split(',').map(Number)
  const profile = (flags.profile ?? config.profile ?? 'full') as RunConfig['profile']
  const customTaskSets = config.taskSets ?? []
  if (!isKnownProfile(profile, customTaskSets)) {
    logger.error('--profile 可选 full / quick / challenge / holdout / project / business / custom:<题集id>')
    return 1
  }
  let tasks
  try {
    tasks = selectTasksForProfile({
      seeds: config.seeds,
      profile,
      dimensions: config.dimensions,
      taskIds: config.taskIds,
      seed: config.seed,
    }, customTaskSets)
  } catch (err) {
    logger.error((err as Error).message)
    return 1
  }
  config.profile = profile
  if (tasks.length === 0) {
    logger.error('筛选后没有可执行的题目，请检查 --dimensions / --tasks。')
    logger.info(`可用题目：${ALL_TASKS.map((t) => t.id).join(', ')}`)
    return 1
  }

  const scopedTasks = profile.startsWith('custom:') ? selectTasksForProfile({ profile }, customTaskSets) : allProfileTasks(config.seeds?.[0] ?? config.seed ?? DEFAULT_SEED)
  const knownIds = new Set(scopedTasks.map((t) => t.id))
  const unknown = (config.taskIds ?? []).filter((id) => !knownIds.has(id))
  if (unknown.length) {
    logger.warn(`忽略了未知题目 id：${unknown.join(',')}`)
  }

  const errors = validateTaskSet(tasks)
  if (errors.length) {
    logger.error(`题集校验失败：\n  - ${errors.join('\n  - ')}`)
    return 1
  }

  let outcome
  try {
    outcome = await runEvaluation({ config, tasks, logger })
  } catch (err) {
    logger.error((err as Error).message)
    return 1
  }

  // ---- 生成 HTML 报告 ----
  const reportPath = path.join(outcome.outputDir, 'report.html')
  await writeFile(reportPath, renderReport(outcome.report), 'utf8')

  if (flags.split) logger.warn('--split 已停用，所有模型的结果都在同一份报告中。')

  printSummary(outcome.report, logger)
  logger.plain('')
  logger.success(`报告已生成：${reportPath}`)
  logger.info(`原始数据：${path.join(outcome.outputDir, 'results.json')}`)
  logger.info(`逐条日志：${path.join(outcome.outputDir, 'raw.jsonl')}`)
  return 0
}

async function cmdResume(flags: Record<string, string | boolean | undefined>): Promise<number> {
  const logger = createLogger()
  const input = flags.input ? String(flags.input) : await latestRunDir()
  if (!input) {
    logger.error('没有找到可续跑的运行记录，请用 --input 指定运行目录')
    return 1
  }
  const runDir = path.resolve(input)
  let manifest
  try {
    manifest = await readResumeManifest(runDir)
  } catch (error) {
    logger.error((error as Error).message)
    return 1
  }
  const retry = String(flags.retry ?? 'missing') as 'missing' | 'failed' | 'all'
  if (!['missing', 'failed', 'all'].includes(retry)) {
    logger.error('--retry 可选 missing / failed / all')
    return 1
  }
  let concurrency: number | undefined
  if (flags.concurrency !== undefined) {
    concurrency = Number(flags.concurrency)
    if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 32) {
      logger.error('--concurrency 必须是 1–32 的整数')
      return 1
    }
  }
  let maxCost: number | undefined
  if (flags['max-cost'] !== undefined) {
    maxCost = Number(flags['max-cost'])
    if (!Number.isFinite(maxCost) || maxCost <= 0) {
      logger.error('--max-cost 必须是大于 0 的数字')
      return 1
    }
  }
  let sampleIndexes: number[] | undefined
  if (flags.samples !== undefined && flags.samples !== false) {
    sampleIndexes = String(flags.samples).split(',').map(part => Number(part.trim()))
    if (!sampleIndexes.length || sampleIndexes.some(index => !Number.isSafeInteger(index) || index < 1)) {
      logger.error('--samples 必须是逗号分隔的正整数采样序号')
      return 1
    }
    sampleIndexes = [...new Set(sampleIndexes)]
  }
  const configPath = String(flags.config ?? 'config/models.json')
  if (!existsSync(configPath)) {
    logger.error(`找不到配置文件：${configPath}`)
    return 1
  }
  logger.info(`断点：${manifest.runId}（${manifest.status === 'complete' ? '已完成' : manifest.status === 'stopped' ? '已停止' : '未完成'}），${manifest.plan.taskIds.length} 题 × ${manifest.plan.modelIds.length} 模型 × ${manifest.plan.selection.repeat} 次`)
  if (manifest.stopReason) logger.info(`上次停止原因：${manifest.stopReason}`)
  let outcome
  try {
    outcome = await resumeEvaluation({
      runDir,
      configPath,
      logger,
      retry,
      ...(sampleIndexes ? { sampleIndexes } : {}),
      ...(concurrency !== undefined ? { concurrency } : {}),
      ...(maxCost !== undefined ? { maxCost } : {}),
    })
  } catch (error) {
    logger.error((error as Error).message)
    return 1
  }
  const reportPath = path.join(outcome.outputDir, 'report.html')
  await writeFile(reportPath, renderReport(outcome.report), 'utf8')
  if (flags.split) logger.warn('--split 已停用，所有模型的结果都在同一份报告中。')
  printSummary(outcome.report, logger)
  logger.success(`续跑结果已写入：${reportPath}`)
  logger.info(`断点样本：${path.join(outcome.outputDir, 'checkpoint-samples')}`)
  return 0
}

function printSummary(report: RunReport, logger: ReturnType<typeof createLogger>): void {
  const models = [...report.models].sort((a, b) => b.score - a.score)
  const dims = DIMENSIONS.filter((d) => report.tasks.some((t) => t.dimension === d))

  const nameW = Math.min(28, Math.max(12, ...models.map((m) => displayWidth(m.label))) + 2)

  const head =
    rpad('模型', nameW) +
    rpad('总分', 9) +
    rpad('通过', 9) +
    dims.map((d) => rpad(DIMENSION_LABELS[d], 12)).join('')
  logger.plain('')
  logger.plain(color.bold(head))
  logger.plain('─'.repeat(displayWidth(head)))

  for (const m of models) {
    const line =
      rpad(m.label, nameW) +
      scoreColor(m.score)(rpad(`${(m.score * 100).toFixed(1)}%`, 9)) +
      rpad(`${m.passed}/${m.total}`, 9) +
      dims
        .map((d) => {
          const s = m.byDimension[d]
          return s ? scoreColor(s.score)(rpad(`${Math.round(s.score * 100)}%`, 12)) : rpad('—', 12)
        })
        .join('')
    logger.plain(line)
  }

  const calls = report.results.length
  const errors = report.results.filter((r) => r.error).length
  const secs = (report.durationMs / 1000).toFixed(1)
  logger.plain('')
  logger.info(`共 ${calls} 个模型题目结果，用时 ${secs}s${errors ? `，其中 ${errors} 个结果调用失败` : ''}`)
}

async function cmdTasks(flags: Record<string, string | boolean | undefined>): Promise<number> {
  const profile = String(flags.profile ?? 'full') as RunConfig['profile']
  const customTaskSets = profile.startsWith('custom:')
    ? (await readRawConfig(String(flags.config ?? 'config/models.json'))).taskSets ?? []
    : []
  if (!isKnownProfile(profile, customTaskSets)) {
    console.error('--profile 可选 full / quick / challenge / holdout / project / business / custom:<题集id>')
    return 1
  }
  const tasks = selectTasksForProfile({ profile, seed: flags.seed !== undefined ? Number(flags.seed) : DEFAULT_SEED }, customTaskSets)
  if (flags.json) {
    console.log(
      JSON.stringify(
        tasks.map((t) => ({
          id: t.id,
          dimension: t.dimension,
          title: t.title,
          difficulty: t.difficulty,
          hasTools: Boolean(t.tools?.length),
          answerProtocol: usesAnswerProtocol(t.prompt),
        })),
        null,
        2,
      ),
    )
    return 0
  }

  const stats = tasksByDimension(tasks)
  const logger = createLogger()
  logger.plain(color.bold(`共 ${tasks.length} 道题（${profile}）`))
  logger.plain('')

  for (const dim of DIMENSIONS) {
    const list = tasks.filter((t) => t.dimension === dim)
    if (!list.length) continue
    logger.plain(`${color.bold(DIMENSION_LABELS[dim])} ${color.gray(`(${list.length} 题)`)}`)
    for (const t of list) {
      const stars = '★'.repeat(t.difficulty) + '☆'.repeat(3 - t.difficulty)
      const protocol = usesAnswerProtocol(t.prompt)
        ? color.green('协议')
        : color.gray('  —  ')
      logger.plain(
        `  ${color.gray(t.id.padEnd(10))} ${color.yellow(stars)}  ${t.title.padEnd(30)} ${protocol}`,
      )
    }
    logger.plain('')
  }

  logger.plain(color.gray(Object.entries(stats).map(([k, v]) => `${k}=${v}`).join('  ')))
  const protocolCount = tasks.filter((t) => usesAnswerProtocol(t.prompt)).length
  logger.plain(color.gray(`其中 ${protocolCount} 题使用答案协议（最后一行输出「答案：X」）`))
  return 0
}

async function cmdAnalyze(flags: Record<string, string | boolean | undefined>): Promise<number> {
  const input = flags.input ? String(flags.input) : await latestRunDir()
  if (!input) throw new Error('没有找到运行记录，请通过 --input 指定 results.json 或运行目录')
  const file = input.endsWith('.json') ? input : path.join(input, 'results.json')
  const report = JSON.parse(stripBom(await readFile(file, 'utf8'))) as RunReport
  const analysis = analyzeReport(report)
  const output = flags.out ? String(flags.out) : path.join(path.dirname(file), 'analysis.json')
  await writeFile(output, JSON.stringify(analysis, null, 2), 'utf8')
  console.log(`能力分析已生成：${path.resolve(output)}`)
  for (const m of analysis.models) console.log(`${m.label}: 均分 ${((m.score ?? 0) * 100).toFixed(1)}%，维度均衡分 ${((m.balancedScore ?? 0) * 100).toFixed(1)}%，${m.tasks} 题 / ${m.attempts} 次采样`)
  for (const warning of analysis.warnings) console.log(`提示：${warning}`)
  return 0
}

/** 题干里是否要求了答案协议（最后一行输出 `答案：X`）。 */
function usesAnswerProtocol(prompt: string): boolean {
  return /答案[：:]\s*X/.test(prompt)
}

/** 找到最近一次运行的目录。 */
async function latestRunDir(): Promise<string | null> {  const root = 'reports'
  if (!existsSync(root)) return null
  const entries = (await readdir(root, { withFileTypes: true }))
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort()
  if (!entries.length) return null
  return path.join(root, entries[entries.length - 1])
}

/**
 * 重判：用当前判定器给历史运行重新打分，并输出新旧对比表。
 */
async function cmdRejudge(flags: Record<string, string | boolean | undefined>): Promise<number> {
  const logger = createLogger()
  let input = flags.input ? String(flags.input) : ''

  if (!input) {
    const dir = await latestRunDir()
    if (!dir) {
      logger.error('没有找到任何运行记录，先跑一次 `run`。')
      return 1
    }
    input = dir
    logger.info(`使用最近一次运行：${input}`)
  }

  // 也允许直接传 results.json
  const runDir = input.endsWith('.json') ? path.dirname(input) : input
  if (!existsSync(path.join(runDir, 'raw.jsonl'))) {
    logger.error(`找不到原始记录：${path.join(runDir, 'raw.jsonl')}`)
    return 1
  }

  const outcome = await rejudgeRun(runDir)
  const showAll = flags.all === true

  logger.plain('')
  logger.plain(color.bold('重判结果（同一批模型输出，新旧判定器对比）'))
  logger.plain('')

  const idW = Math.max(12, ...outcome.rows.map((r) => displayWidth(r.taskId))) + 2
  const modelW = Math.min(24, Math.max(12, ...outcome.rows.map((r) => displayWidth(r.modelId))) + 2)
  const head =
    rpad('题目', idW) +
    rpad('模型', modelW) +
    rpad('旧分', 8) +
    rpad('新分', 8) +
    rpad('变化', 8) +
    '说明'
  logger.plain(color.bold(head))
  logger.plain('─'.repeat(displayWidth(head)))

  for (const r of outcome.rows) {
    if (!showAll && !r.changed) continue
    const delta = r.newScore - r.oldScore
    const deltaText = Math.abs(delta) < 1e-9 ? '—' : `${delta > 0 ? '+' : ''}${Math.round(delta * 100)}pt`
    const deltaColor = Math.abs(delta) < 1e-9 ? color.gray : delta > 0 ? color.green : color.red
    logger.plain(
      rpad(r.taskId, idW) +
        rpad(r.modelId, modelW) +
        rpad(`${Math.round(r.oldScore * 100)}%`, 8) +
        rpad(`${Math.round(r.newScore * 100)}%`, 8) +
        rpad(deltaColor(deltaText), 8) +
        color.gray(r.detail.slice(0, 80)),
    )
  }

  if (!showAll && outcome.changedCount === 0) {
    logger.plain(color.gray('（没有分数变化，用 --all 查看全部条目）'))
  }

  logger.plain('')
  logger.plain(color.bold('按模型汇总'))
  logger.plain('')
  const sHead = rpad('模型', modelW) + rpad('旧总分', 10) + rpad('新总分', 10) + rpad('旧通过', 10) + rpad('新通过', 10)
  logger.plain(color.bold(sHead))
  logger.plain('─'.repeat(displayWidth(sHead)))
  for (const s of outcome.summary) {
    logger.plain(
      rpad(s.modelId, modelW) +
        rpad(`${(s.oldScore * 100).toFixed(1)}%`, 10) +
        rpad(`${(s.newScore * 100).toFixed(1)}%`, 10) +
        rpad(`${s.oldPassed}/${s.total}`, 10) +
        rpad(`${s.newPassed}/${s.total}`, 10),
    )
  }

  for (const s of outcome.skipped) {
    logger.plain(color.gray(`  跳过 ${s.taskId} / ${s.modelId}：${s.reason}`))
  }

  // ---- 落盘：新结果 + 新报告 ----
  const resultsFile = path.join(runDir, 'results.json')
  if (existsSync(resultsFile)) {
    const report = JSON.parse(stripBom(await readFile(resultsFile, 'utf8'))) as RunReport
    const updated = applyRejudge(report, outcome)
    const outJson = path.join(runDir, 'results-rejudged.json')
    await writeFile(outJson, JSON.stringify(updated, null, 2), 'utf8')
    await writeFile(path.join(runDir, 'analysis-rejudged.json'), JSON.stringify(analyzeReport(updated), null, 2), 'utf8')
    const outHtml = path.join(runDir, 'report-rejudged.html')
    await writeFile(outHtml, renderReport(updated), 'utf8')
    logger.plain('')
    logger.success(`重判结果已写入：${outJson}`)
    logger.success(`重判报告已生成：${outHtml}`)
  }

  return 0
}

/**
 * 校准：依据一次运行里的实测通过率，重新给出每道题的难度建议。
 *
 * 难度标签是主观的，只有实测通过率能说明一题到底难不难。
 */
async function cmdCalibrate(flags: Record<string, string | boolean | undefined>): Promise<number> {
  const logger = createLogger()
  let input = flags.input ? String(flags.input) : ''

  if (!input) {
    const dir = await latestRunDir()
    if (!dir) {
      logger.error('没有找到任何运行记录，先跑一次 `run`。')
      return 1
    }
    input = path.join(dir, 'results.json')
  } else if (!input.endsWith('.json')) {
    // 传的是运行目录 → 取其中的 results.json
    input = path.join(input, 'results.json')
  }

  if (!existsSync(input)) {
    logger.error(`找不到结果文件：${input}`)
    return 1
  }

  const report = JSON.parse(stripBom(await readFile(input, 'utf8'))) as RunReport

  logger.plain('')
  logger.plain(color.bold('难度校准（按实测得分）'))
  logger.plain('')

  const idW = Math.max(12, ...report.tasks.map((t) => displayWidth(t.id))) + 2
  const titleW = Math.min(34, Math.max(14, ...report.tasks.map((t) => displayWidth(t.title))) + 2)
  const head =
    rpad('题目', idW) +
    rpad('标题', titleW) +
    rpad('维度', 12) +
    rpad('标注', 8) +
    rpad('实测平均', 12) +
    rpad('建议', 8) +
    '状态'
  logger.plain(color.bold(head))
  logger.plain('─'.repeat(displayWidth(head)))

  const suggestions: Array<{ id: string; declared: number; suggested: number; mean: number }> = []

  for (const t of report.tasks) {
    const scores = report.results.filter((r) => r.taskId === t.id).map((r) => r.score)
    if (!scores.length) continue
    const mean = scores.reduce((s, x) => s + x, 0) / scores.length
    const suggested = suggestDifficulty(mean)
    suggestions.push({ id: t.id, declared: t.difficulty, suggested, mean })
    const state =
      suggested === t.difficulty
        ? color.gray('一致')
        : suggested > t.difficulty
          ? color.yellow(`偏易（实测更像 d${suggested}）`)
          : color.blue(`偏难（实测更像 d${suggested}）`)
    logger.plain(
      rpad(t.id, idW) +
        rpad(fit(t.title, titleW), titleW) +
        rpad(DIMENSION_LABELS[t.dimension], 12) +
        rpad(`d${t.difficulty}`, 8) +
        rpad(`${(mean * 100).toFixed(0)}%`, 12) +
        rpad(`d${suggested}`, 8) +
        state,
    )
  }

  const mismatch = suggestions.filter((s) => s.declared !== s.suggested)
  logger.plain('')
  logger.info(
    `共 ${suggestions.length} 题，其中 ${mismatch.length} 题的难度标注与实测不一致${mismatch.length ? '：' : '。'}`,
  )
  if (mismatch.length) {
    logger.info(
      `建议调整：${mismatch.map((s) => `${s.id} d${s.declared}→d${s.suggested}`).join('，')}`,
    )
  }
  logger.plain('')
  logger.info('提示：只有 2 个模型的一次采样不足以校准难度，建议用 --repeat 3 跑一轮再校准。')

  return 0
}

async function cmdReport(flags: Record<string, string | boolean | undefined>): Promise<number> {
  const logger = createLogger()
  let input = flags.input ? String(flags.input) : ''

  if (!input) {
    const root = 'reports'
    if (!existsSync(root)) {
      logger.error('没有找到 reports 目录，先跑一次 `run`。')
      return 1
    }
    const entries = (await readdir(root, { withFileTypes: true }))
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort()
    if (!entries.length) {
      logger.error('reports 目录为空，先跑一次 `run`。')
      return 1
    }
    input = path.join(root, entries[entries.length - 1], 'results.json')
    logger.info(`使用最近一次运行：${input}`)
  }

  if (!existsSync(input)) {
    logger.error(`找不到结果文件：${input}`)
    return 1
  }

  const report = JSON.parse(stripBom(await readFile(input, 'utf8'))) as RunReport
  const out = flags.out ? String(flags.out) : path.join(path.dirname(input), 'report.html')
  await writeFile(out, renderReport(report), 'utf8')
  logger.success(`报告已生成：${out}`)
  return 0
}

async function cmdInit(flags: Record<string, string | boolean | undefined>): Promise<number> {
  const logger = createLogger()
  const target = String(flags.path ?? 'config/models.json')
  await mkdir(path.dirname(path.resolve(target)), { recursive: true })

  if (existsSync(target)) {
    logger.warn(`${target} 已存在，未覆盖。`)
  } else {
    await writeFile(target, EXAMPLE_CONFIG, 'utf8')
    logger.success(`已生成配置模板：${target}`)
  }

  const mockPath = path.join(path.dirname(target), 'models.mock.json')
  if (!existsSync(mockPath)) {
    await writeFile(mockPath, MOCK_CONFIG, 'utf8')
    logger.info(`已生成离线自检配置：${mockPath}`)
  }

  if (!existsSync('README.md')) {
    await writeFile('README.md', README, 'utf8')
    logger.info('已生成 README.md')
  }

  logger.plain('')
  logger.plain('下一步：')
  logger.plain('  1. 把配置里的 ${OPENAI_API_KEY} 等占位符换成真实 Key，或设置对应环境变量')
  logger.plain(`  2. node src/cli.ts run -c ${mockPath}   # 先离线验证流水线`)
  logger.plain(`  3. node src/cli.ts run -c ${target}`)
  return 0
}

async function cmdDoctor(flags: Record<string, string | boolean | undefined>): Promise<number> {
  const logger = createLogger()
  let failures = 0

  const ok = (label: string, detail: string) => logger.plain(`  ${color.green('✓')} ${rpad(label, 18)}${detail}`)
  const bad = (label: string, detail: string) => {
    failures++
    logger.plain(`  ${color.red('✗')} ${rpad(label, 18)}${detail}`)
  }
  const warn = (label: string, detail: string) => logger.plain(`  ${color.yellow('!')} ${rpad(label, 18)}${detail}`)

  logger.plain(color.bold('环境'))
  const major = Number(process.versions.node.split('.')[0])
  const minor = Number(process.versions.node.split('.')[1])
  if (major > 22 || (major === 22 && minor >= 18)) {
    ok('Node 版本', `v${process.versions.node}（支持原生运行 .ts）`)
  } else {
    bad('Node 版本', `v${process.versions.node} 过低，需要 22.18+`)
  }

  const py = await findPython()
  if (py) {
    ok('Python', `Python ${py.pythonVersion} / Wasmtime ${py.engineVersion}（无需 Docker，cod-009 可用）`)
  } else {
    warn('Python', 'WASI 运行时不可用；运行 npm run setup:python 安装项目内运行时。cod-009 暂记环境错误，不执行本机 Python')
  }

  logger.plain('')
  logger.plain(color.bold('题集'))
  const errors = validateTaskSet()
  if (errors.length) {
    for (const e of errors) bad('题集校验', e)
  } else {
    ok('题集校验', `${ALL_TASKS.length} 道题，id 唯一、判定器齐全`)
  }

  const stats = tasksByDimension()
  for (const dim of DIMENSIONS) {
    ok(DIMENSION_LABELS[dim], `${stats[DIMENSION_LABELS[dim]] ?? 0} 题`)
  }

  logger.plain('')
  logger.plain(color.bold('判定协议'))
  const protocolTasks = ALL_TASKS.filter((t) => usesAnswerProtocol(t.prompt)).length
  ok('答案协议', `${protocolTasks}/${ALL_TASKS.length} 题要求最后一行输出「答案：X」`)
  const seedTasks = ALL_TASKS.filter((t) => t.seeded).length
  if (seedTasks) ok('参数化题', `${seedTasks} 题按运行种子随机生成，抗记忆`)

  logger.plain('')
  logger.plain(color.bold('配置'))
  const configPath = String(flags.config ?? 'config/models.json')
  if (existsSync(configPath)) {
    try {
      const cfg = await loadConfig(configPath)
      ok('配置文件', `${configPath} → ${cfg.models.length} 个模型`)
      for (const m of cfg.models) {
        const keyed = m.provider === 'ollama' || m.provider === 'mock' || Boolean(m.apiKey && !m.apiKey.includes('${'))
        logger.plain(
          `      ${keyed ? color.green('·') : color.yellow('·')} ${rpad(m.id, 20)}${m.provider.padEnd(10)}${
            keyed ? '' : color.yellow('未读到 API Key')
          }`,
        )
      }
    } catch (err) {
      bad('配置文件', (err as Error).message.split('\n')[0])
    }
  } else {
    warn('配置文件', `${configPath} 不存在（先运行 init）`)
  }

  logger.plain('')
  if (failures) {
    logger.error(`${failures} 项检查未通过`)
    return 1
  }
  logger.success('环境就绪。')
  return 0
}

async function cmdServe(flags: Record<string, string | boolean | undefined>): Promise<number> {
  const logger = createLogger()
  const port = Number(flags.port ?? 43131)
  const configPath = String(flags.config ?? 'config/models.json')

  if (!Number.isFinite(port) || port < 0) {
    logger.error('--port 必须是正整数')
    return 1
  }

  if (!existsSync(configPath)) {
    await mkdir(path.dirname(path.resolve(configPath)), { recursive: true })
    await writeFile(configPath, EXAMPLE_CONFIG, 'utf8')
    logger.info(`已生成配置模板：${configPath}`)
  }

  const webDir = path.resolve(import.meta.dirname ?? '.', '..', 'web')
  if (!existsSync(path.join(webDir, 'console.html'))) {
    logger.error(`找不到控制台页面：${path.join(webDir, 'console.html')}`)
    return 1
  }

  try {
    const server = await startConsole({
      port,
      configPath,
      webDir,
      ...(flags.out ? { outputDir: String(flags.out) } : {}),
    })
    const address = server.address()
    const actual = address && typeof address === 'object' ? address.port : port
    logger.success(`控制台已启动：http://127.0.0.1:${actual}/`)
    logger.info(`配置文件：${path.resolve(configPath)}`)
    logger.info('在浏览器里添加模型、试连、直接发起评测；Ctrl+C 退出。')

    await new Promise<void>((resolve) => {
      const stop = () => {
        server.close(() => resolve())
      }
      process.once('SIGINT', stop)
      process.once('SIGTERM', stop)
    })
    return 0
  } catch (err) {
    const e = err as NodeJS.ErrnoException
    logger.error(
      e.code === 'EADDRINUSE'
        ? `端口 ${port} 已被占用，换一个：--port 43132`
        : `启动失败：${e.message}`,
    )
    return 1
  }
}

/* ------------------------------------------------------------------ */
/* 入口                                                                */
/* ------------------------------------------------------------------ */

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    options: {
      config: { type: 'string', short: 'c' },
      models: { type: 'string' },
      dimensions: { type: 'string', short: 'd' },
      tasks: { type: 'string' },
      concurrency: { type: 'string' },
      temperature: { type: 'string' },
      repeat: { type: 'string' },
      samples: { type: 'string' },
      retry: { type: 'string' },
      seeds: { type: 'string' },
      seed: { type: 'string' },
      profile: { type: 'string' },
      'provider-concurrency': { type: 'string' },
      'max-cost': { type: 'string' },
      out: { type: 'string', short: 'o' },
      input: { type: 'string' },
      baseline: { type: 'string' },
      tolerance: { type: 'string' },
      path: { type: 'string' },
      json: { type: 'boolean' },
      split: { type: 'boolean' },
      all: { type: 'boolean' },
      port: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
    allowPositionals: true,
  })

  if (values.version) {
    console.log(VERSION)
    return 0
  }
  if (values.help || positionals.length === 0) {
    printHelp()
    return values.help ? 0 : 1
  }

  const command = positionals[0]
  const flags = values as Record<string, string | boolean | undefined>

  switch (command) {
    case 'regress': {
      if(!flags.baseline||!flags.input)throw Error('regress 需要 --baseline 和 --input，均为 results.json 路径')
      const before=JSON.parse(stripBom(await readFile(String(flags.baseline),'utf8')))
      const after=JSON.parse(stripBom(await readFile(String(flags.input),'utf8')))
      const gate=regressionGate(before,after,Number(flags.tolerance??0))
      if(flags.out)await writeFile(String(flags.out),JSON.stringify(gate,null,2),'utf8')
      console.log(JSON.stringify(gate,null,2));return gate.status==='pass'?0:gate.status==='fail'?1:2
    }
    case 'run':
      return cmdRun(flags)
    case 'resume':
      return cmdResume(flags)
    case 'tasks':
      return cmdTasks(flags)
    case 'report':
      return cmdReport(flags)
    case 'rejudge':
      return cmdRejudge(flags)
    case 'calibrate':
      return cmdCalibrate(flags)
    case 'analyze':
      return cmdAnalyze(flags)
    case 'init':
      return cmdInit(flags)
    case 'doctor':
      return cmdDoctor(flags)
    case 'serve':
      return cmdServe(flags)
    default:
      console.error(`未知命令：${command}`)
      printHelp()
      return 1
  }
}

main()
  .then((code) => {
    process.exitCode = code
  })
  .catch((err: unknown) => {
    const e = err as Error
    console.error(color.red(`\n运行失败：${e.message}`))
    if (process.env.DEBUG) console.error(e.stack)
    process.exitCode = 1
  })
