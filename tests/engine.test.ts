import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { findPython } from '../src/checkers/codeRunner.ts'
import { ALL_TASKS, selectTasks, validateTaskSet } from '../src/tasks/index.ts'
import type { CheckContext } from '../src/tasks/types.ts'
import { runEvaluation } from '../src/runner.ts'
import { renderReport } from '../src/report/html.ts'
import { createLogger } from '../src/util/logger.ts'
import { loadConfig } from '../src/config.ts'
import type { ModelConfig, RunConfig } from '../src/types.ts'

/** 构造一个「什么都没答对」的上下文，用来验证判定器不会误判成功。 */
function emptyCtx(taskId: string): CheckContext {
  const task = ALL_TASKS.find((t) => t.id === taskId)
  assert.ok(task, `题目不存在: ${taskId}`)
  return {
    task,
    output: '',
    messages: [],
    toolCalls: [],
    toolResults: [],
    transcript: [],
  }
}

test('题集自洽：id 唯一、判定器齐全、都有 mock 脚本', () => {
  const errors = validateTaskSet()
  assert.deepEqual(errors, [])
  assert.ok(ALL_TASKS.length >= 30, `题目数偏少: ${ALL_TASKS.length}`)
})

test('五个维度都有题', () => {
  for (const dim of ['reasoning', 'instruction', 'coding', 'context', 'tools'] as const) {
    const n = ALL_TASKS.filter((t) => t.dimension === dim).length
    assert.ok(n > 0, `维度 ${dim} 没有题目`)
  }
})

test('判定器不会把空回答判为满分', async () => {
  const bad: string[] = []
  for (const task of ALL_TASKS) {
    const outcome = await task.check(emptyCtx(task.id))
    if (outcome.score >= 1 || outcome.passed) bad.push(`${task.id} 空回答得了 ${outcome.score}`)
  }
  assert.deepEqual(bad, [])
})

test('按维度与 id 过滤生效', () => {
  const onlyReasoning = selectTasks({ dimensions: ['reasoning'] })
  assert.ok(onlyReasoning.length > 0)
  assert.ok(onlyReasoning.every((t) => t.dimension === 'reasoning'))

  const one = selectTasks({ taskIds: ['rsn-001'] })
  assert.equal(one.length, 1)
  assert.equal(one[0].id, 'rsn-001')
})

test('配置校验：未知维度会被拒绝', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-cfg-'))
  const file = path.join(dir, 'bad.json')
  await writeFile(file, JSON.stringify({ models: [], run: { dimensions: ['nope'] } }), 'utf8')
  await assert.rejects(() => loadConfig(file))
  await rm(dir, { recursive: true, force: true })
})

test('配置校验：apiKey 环境变量未设置时报错', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-cfg2-'))
  const file = path.join(dir, 'bad2.json')
  await writeFile(
    file,
    JSON.stringify({
      models: [
        {
          id: 'x',
          label: 'X',
          provider: 'openai',
          model: 'x',
          apiKey: '${DEFINITELY_NOT_SET_VAR_123}',
        },
      ],
    }),
    'utf8',
  )
  await assert.rejects(() => loadConfig(file), /环境变量未设置/)
  await rm(dir, { recursive: true, force: true })
})

test('配置文件带 UTF-8 BOM 也能正常读取', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-bom-'))
  const file = path.join(dir, 'bom.json')
  // Windows 编辑器与 PowerShell 的 -Encoding utf8 都会写入 BOM
  await writeFile(
    file,
    '\uFEFF' + JSON.stringify({ models: [{ id: 'm', label: 'M', provider: 'mock', model: 'm' }] }),
    'utf8',
  )
  const cfg = await loadConfig(file)
  assert.equal(cfg.models.length, 1)
  assert.equal(cfg.models[0].id, 'm')
  await rm(dir, { recursive: true, force: true })
})

test('连续两次运行不会写到同一个目录', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-collide-'))
  const noop = () => {}
  const silent = { info: noop, success: noop, warn: noop, error: noop, step: noop, plain: noop }
  const config: RunConfig = {
    models: [{ id: 'm', label: 'M', provider: 'mock', model: 'm', params: { passRate: 1 } }],
    concurrency: 1,
    outputDir: dir,
    seed: 1,
  }
  const tasks = selectTasks({ taskIds: ['rsn-001'] })

  const a = await runEvaluation({ config, tasks, logger: silent })
  const b = await runEvaluation({ config, tasks, logger: silent })
  assert.notEqual(a.outputDir, b.outputDir, '两次运行应有各自的目录')
  assert.notEqual(a.resultsPath, b.resultsPath)

  await rm(dir, { recursive: true, force: true })
})

test('端到端：参考实现应全部通过，并生成结构完整的报告', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-run-'))

  const model: ModelConfig = {
    id: 'ref',
    label: '参考实现',
    provider: 'mock',
    model: 'ref',
    params: { passRate: 1 },
  }
  const config: RunConfig = {
    models: [model],
    concurrency: 4,
    temperature: 0,
    outputDir: dir,
    seed: 1,
  }

  const logger = createLogger()
  const silenced = { ...logger, plain: () => {}, info: () => {}, success: () => {}, warn: () => {}, error: () => {}, step: () => {} }

  const outcome = await runEvaluation({ config, tasks: ALL_TASKS, logger: silenced })
  const report = outcome.report

  assert.equal(report.results.length, ALL_TASKS.length)
  assert.equal(report.models.length, 1)
  assert.equal(report.models[0].total, ALL_TASKS.length)

  const pythonAvailable = Boolean(await findPython())
  const unavailable = report.results.filter(r => r.error?.includes('Python 安全执行不可用'))
  assert.equal(unavailable.length, pythonAvailable ? 0 : 1)
  const failed = report.results.filter((r) => !r.passed && !unavailable.includes(r))
  assert.deepEqual(
    failed.map((f) => `${f.taskId}: ${f.detail}`),
    [],
    '参考实现存在未通过的题目',
  )
  assert.equal(report.models[0].score, (ALL_TASKS.length - unavailable.length) / ALL_TASKS.length)

  // ---- 报告结构 ----
  const html = renderReport(report)
  // 数据块与脚本里会合法出现题目原文（例如题目本身就在讲 undefined），
  // 因此先剥掉脚本再检查标记语言里有没有插值漏网。
  const markup = html.replace(/<script[\s\S]*?<\/script>/g, '')

  assert.ok(html.startsWith('<!doctype html>'), '缺少 doctype')
  assert.ok(html.includes('</html>'), 'HTML 未闭合')
  assert.ok(!markup.includes('undefined'), 'HTML 中出现了 undefined')
  assert.ok(!/NaN/.test(markup), 'HTML 中出现了 NaN')
  assert.ok(!markup.includes('[object Object]'), 'HTML 中出现了 [object Object]')

  const cells = html.match(/class="cellbtn"/g) ?? []
  assert.equal(cells.length, ALL_TASKS.length, '矩阵单元格数量应等于题目数')

  const radarCount = (html.match(/<svg class="radar"/g) ?? []).length
  assert.equal(radarCount, 1 + report.models.length, '概览一张雷达 + 每个模型各一张')

  const series = html.match(/class="series"/g) ?? []
  assert.equal(series.length, radarCount * report.models.length, '每张雷达应画出对应数量的多边形')

  // 表头分组 colspan 之和应等于题目数
  const spans = [...html.matchAll(/class="dimcell"[^>]*colspan="(\d+)"/g)].map((m) => Number(m[1]))
  assert.equal(
    spans.reduce((a, b) => a + b, 0),
    ALL_TASKS.length,
    '维度分组 colspan 之和应等于题目数',
  )

  // 内联 JSON 必须可解析
  const jsonMatch = html.match(/<script id="report-data" type="application\/json">([\s\S]*?)<\/script>/)
  assert.ok(jsonMatch, '缺少数据块')
  const parsed = JSON.parse(jsonMatch[1].replace(/\\u003c/g, '<')) as { results: unknown[]; tasks: unknown[] }
  assert.equal(parsed.tasks.length, ALL_TASKS.length)
  assert.equal(parsed.results.length, ALL_TASKS.length)

  // 内联脚本必须语法正确（无属性 <script> 只有交互脚本一个）
  const inlineScripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  assert.equal(inlineScripts.length, 2, '报告脚本数量异常')
  for (const script of inlineScripts) assert.doesNotThrow(() => new Function(script[1]), '报告脚本语法错误')

  // 区块顺序与完整性
  const sectionIds = [...html.matchAll(/<section id="([a-z]+)"/g)].map((m) => m[1])
  assert.deepEqual(sectionIds, ['matrix', 'discrimination', 'rank', 'charts'])

  // 视图：概览 + 每个模型一份
  const viewIds = [...html.matchAll(/<div class="view" id="([^"]+)"/g)].map((m) => m[1])
  assert.deepEqual(viewIds, ['view-overview', 'view-m-ref'], '应有概览视图与每个模型的视图')
  assert.ok(html.includes('class="topbar"'), '全量报告应有粘性导航')
  assert.ok(html.includes('data-nav="view-overview"'), '导航应能切回概览')

  // 单模型导出：独立文件形态
  const single = renderReport(report, { singleModelId: 'ref' })
  assert.ok(!single.includes('class="topbar"'), '单模型报告不应带模型导航')
  assert.equal((single.match(/<div class="view" id="/g) ?? []).length, 1, '单模型报告只应有一个视图')
  assert.ok(single.includes('参考实现'), '单模型报告应包含模型名')
  assert.doesNotThrow(() => new Function((single.match(/<script>([\s\S]*?)<\/script>/) ?? [])[1]), '单模型报告脚本语法错误')

  // 交互脚本引用的 DOM 节点必须真实存在（否则点了没反应）
  const ids = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]))
  const referenced = [...inlineScripts[0][1].matchAll(/getElementById\('([^']+)'\)/g)].map((m) => m[1])
  assert.ok(referenced.length > 0, '没有找到任何 DOM 引用')
  for (const id of referenced) {
    assert.ok(ids.has(id), `脚本引用了不存在的 id: ${id}`)
  }

  // 事件委托依赖的属性必须出现在标记里
  for (const attr of ['data-filter=', 'data-task=', 'data-model=', 'data-failed=', 'data-toggle-failed']) {
    assert.ok(html.includes(attr), `缺少交互必需的属性 ${attr}`)
  }

  await rm(dir, { recursive: true, force: true })
})
