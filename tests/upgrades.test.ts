import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { analyzeReport } from '../src/analysis.ts'
import { readCheckpointManifest, RunCheckpointStore } from '../src/checkpoint.ts'
import { normalizePlan } from '../src/console/plans.ts'
import { createCostTracker, estimateRequestCost } from '../src/cost.ts'
import { runGraderGate, replayTask } from '../src/graderGate.ts'
import { rejudgeRun } from '../src/rejudge.ts'
import { resumeEvaluation } from '../src/resume.ts'
import { runEvaluation } from '../src/runner.ts'
import { buildBusinessTasks } from '../src/tasks/business.ts'
import { selectTasks, validateTaskSet } from '../src/tasks/index.ts'
import { subAbilityFor } from '../src/taskTaxonomy.ts'
import type { CheckOutcome, Task } from '../src/tasks/types.ts'
import type { ModelConfig, RunConfig } from '../src/types.ts'

const silent = () => {}
const quietLogger = { info: silent, success: silent, warn: silent, error: silent, step: silent, plain: silent }

function mockModel(overrides: Partial<ModelConfig> = {}): ModelConfig {
  return {
    id: 'mock-ref',
    label: 'Mock Reference',
    provider: 'mock',
    model: 'reference',
    params: { passRate: 1 },
    ...overrides,
  }
}

function config(dir: string, overrides: Partial<RunConfig> = {}): RunConfig {
  return {
    models: [mockModel()],
    outputDir: dir,
    seed: 20260101,
    repeat: 1,
    taskIds: ['rsn-001'],
    ...overrides,
  }
}

test('业务留出题集：五个维度、参考答案通过且随种子变化', async () => {
  const first = selectTasks({ profile: 'business', seed: 11 })
  const second = selectTasks({ profile: 'business', seed: 12 })
  assert.equal(first.length, 10)
  assert.deepEqual(validateTaskSet(first), [])
  assert.deepEqual(new Set(first.map(task => task.dimension)), new Set(['reasoning', 'instruction', 'coding', 'context', 'tools']))
  for (const task of first) {
    const outcome = await task.check(replayTask(task))
    assert.equal(outcome.error, undefined, `${task.id}: ${outcome.detail}`)
    assert.equal(outcome.passed, true, `${task.id}: ${outcome.detail}`)
    if (task.seeded) {
      const variant = second.find(candidate => candidate.id === task.id)
      assert.ok(variant)
      assert.notEqual(variant.prompt, task.prompt, `${task.id} 的题面应随种子变化`)
    }
  }
  assert.ok(!first.some(task => task.id.startsWith('rsn-')), 'business 不应混入日常 core 题')
  assert.equal(normalizePlan({ modelIds: ['mock-ref'], profile: 'business' }).profile, 'business')
})

test('判分门禁：能发现恒通过的坏判分器，并接受现代码的通用探针', async () => {
  const good: Task = {
    id: 'gate-good',
    dimension: 'instruction',
    difficulty: 1,
    title: '门禁正例',
    prompt: '只输出严格 JSON {"ok":true}',
    mock: [{ assistant: '{"ok":true}' }],
    check: ctx => {
      try {
        const parsed = JSON.parse(ctx.output) as { ok?: unknown }
        const passed = parsed && Object.keys(parsed).length === 1 && parsed.ok === true
        return { passed, score: Number(passed), detail: passed ? 'ok' : 'wrong' }
      } catch {
        return { passed: false, score: 0, detail: 'invalid json' }
      }
    },
  }
  const goodSummary = await runGraderGate([good])
  assert.deepEqual(goodSummary.issues, [])
  assert.ok(goodSummary.probes >= 7)

  const broken: Task = { ...good, id: 'gate-broken', check: () => ({ passed: true, score: 1, detail: 'always' }) }
  const brokenSummary = await runGraderGate([broken])
  assert.ok(brokenSummary.issues.some(issue => issue.probe === 'empty'))
  assert.ok(brokenSummary.issues.some(issue => issue.probe === 'json-trailing-text'))
  assert.ok(brokenSummary.issues.some(issue => issue.probe === 'sentinel'))
})

test('判分门禁：全部业务题通过参考、工具证据与错值探针', async () => {
  const summary = await runGraderGate(buildBusinessTasks(20260101))
  assert.deepEqual(summary.issues, [])
  assert.equal(summary.tasks, 10)
  assert.ok(summary.probes >= 70)
})

test('判分门禁：只在负例返回负分或非有限值也会触发门禁，允许合法部分分', async () => {
  const base = selectTasks({ taskIds: ['rsn-001'] })[0]!
  for (const score of [-1, NaN, -Infinity, Infinity, 1.1, 0.5]) {
    const task: Task = {
      ...base,
      mock: [{ assistant: '答案：42' }],
      check: ctx => {
        const passed = ctx.output === '答案：42'
        return { passed, score: passed ? 1 : score, detail: '测试' }
      },
    }
    const { issues } = await runGraderGate([task])
    if (score === 0.5) assert.deepEqual(issues, [])
    else assert.ok(issues.some(issue => issue.probe === 'score-range' && issue.message.includes('empty')), String(score))
  }
})

test('总账：只保留同一科目最后一笔入账的实现不能满分', async () => {
  for (const seed of [20260101, 20260102, 20260202]) {
    const task = buildBusinessTasks(seed).find(t => t.id === 'biz-c02')!
    const ctx = replayTask(task)
    ctx.output = `function summarizeLedger(entries) {
      const balances = Object.fromEntries(entries.filter(e => e.status === 'posted')
        .map(e => [e.account, e.amountCents]).sort());
      return { balanced: Object.values(balances).reduce((a, b) => a + b, 0) === 0, balances };
    }`
    const result = await task.check(ctx)
    assert.equal(result.passed, false)
    assert.ok(result.score > 0 && result.score < 1, result.detail)
  }
})

test('业务编码：正确返回结果也不能清空数组、修改权重或改写内嵌记录', async () => {
  for (const [id, name, change] of [
    ['biz-c01', 'allocateDiscount', 'args[1].length = 0'],
    ['biz-c01', 'allocateDiscount', 'args[1][0] += 1'],
    ['biz-c02', 'summarizeLedger', 'args[0].length = 0'],
    ['biz-c02', 'summarizeLedger', 'args[0][0].amountCents += 1'],
  ]) {
    const task = buildBusinessTasks(11).find(t => t.id === id)!
    const ctx = replayTask(task)
    ctx.output = ctx.output.replace(name, 'compute') + `
      function ${name}(...args) {
        const result = compute(...args);
        ${change};
        return result;
      }`
    const result = await task.check(ctx)
    assert.equal(result.passed, false, change)
    assert.ok(result.score < 1, change)
    assert.match(result.detail, /项.*测试通过/)
  }
})

test('付款证据：回执正确时也必须在工具结果及对话记录同时确认 paid', async () => {
  const task = buildBusinessTasks(12).find(t => t.id === 'biz-t02')!
  for (const target of ['results', 'transcript', 'both']) {
    const ctx = replayTask(task)
    const result = ctx.toolResults.at(-1)!
    const reply = ctx.transcript.filter(entry => entry.role === 'tool').at(-1)!
    const unpaid = JSON.stringify({ ...JSON.parse(result.content), status: 'unpaid' })
    if (target !== 'transcript') result.content = unpaid
    if (target !== 'results') reply.content = unpaid
    assert.equal((await task.check(ctx)).passed, false, target)
  }
  const valid = replayTask(task)
  const receipt = JSON.parse(valid.output).receipt
  valid.toolResults.at(-1)!.content = JSON.stringify({ receipt, status: 'paid' }, null, 2)
  assert.equal((await task.check(valid)).passed, true)
})

test('业务子能力：十道题映射到现有分类，历史报告和多种子变体按题型重算', async () => {
  const expected: Record<string, string> = {
    'biz-r01': 'math', 'biz-r02': 'math', 'biz-i01': 'structured', 'biz-i02': 'structured',
    'biz-c01': 'implementation', 'biz-c02': 'implementation', 'biz-x01': 'state', 'biz-x02': 'aggregation',
    'biz-t01': 'tool_dependency', 'biz-t02': 'recovery',
  }
  const tasks = selectTasks({ profile: 'business', seeds: [11, 12] })
  for (const task of tasks) {
    assert.equal(task.subAbility, expected[task.familyId!])
    assert.equal(subAbilityFor({ id: task.id, dimension: task.dimension }), task.subAbility)
  }
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-business-labels-'))
  try {
    const runConfig = config(dir, { profile: 'business', taskIds: ['biz-r01', 'biz-t02'] })
    const { report } = await runEvaluation({ config: runConfig, tasks: selectTasks(runConfig), logger: quietLogger })
    assert.deepEqual(report.tasks.map(task => task.subAbility), ['math', 'recovery'])
    report.config.taxonomyVersion = '2026.11-v2'
    report.tasks[0].subAbility = 'logic'
    report.tasks[1].subAbility = 'tool_dependency'
    const abilities = analyzeReport(report).models[0].subAbilities.filter(ability => ability.tasks)
    assert.deepEqual(abilities.map(ability => ability.id), ['math', 'recovery'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('费用预留：并发在途额度不能穿透上限，实际结算会退回差额', () => {
  const price = { currency: 'USD', inputPerMillion: 10, outputPerMillion: 0 }
  const tracker = createCostTracker({ currency: 'USD', maxCost: 100 })
  const first = tracker.reserve(60)
  const second = tracker.reserve(40)
  assert.equal(tracker.reserved, 100)
  assert.throws(() => tracker.reserve(1), /费用预算达到上限/)
  assert.equal(tracker.blockedReservations, 1)

  // 新一轮独立账本验证结算退款；并发账本已因无法满足预留而停止。
  const refunding = createCostTracker({ currency: 'USD', maxCost: 100 })
  const held = refunding.reserve(60)
  assert.equal(refunding.reserved, 60)
  const actual = held.settle({ promptTokens: 1_000_000, completionTokens: 0 }, price)
  assert.equal(actual, 10)
  assert.equal(refunding.confirmedCost, 10)
  assert.equal(refunding.reserved, 0)
  assert.equal(refunding.spent, 10)
  assert.equal(refunding.exceeded, false)

  const unknown = refunding.reserve(80)
  assert.equal(unknown.settle({ promptTokens: 1 }, price), null)
  assert.equal(refunding.unknownUsage, 1)
  assert.equal(refunding.unknownChargedCost, 80)
  assert.equal(refunding.spent, 90)
  assert.equal(unknown.active, false)
  assert.equal(first.active, true)
  assert.equal(second.active, true)
})

test('费用预留：请求估算覆盖完整输入、输出上限和内部重试；在途崩溃按预留保守恢复', () => {
  const model = mockModel({
    maxRetries: 2,
    params: { passRate: 1 },
    pricing: { currency: 'USD', inputPerMillion: 1, outputPerMillion: 1 },
  })
  const estimate = estimateRequestCost(model, { maxTokens: 100 }, {
    messages: [{ role: 'user', content: '核对这笔付款' }],
  })
  assert.equal(estimate.maxCompletionTokens, 100)
  assert.equal(estimate.maxAttempts, 3)
  assert.ok(estimate.amount >= 300 / 1_000_000, '应预留三次最大输出')

  const restored = createCostTracker({ currency: 'USD', maxCost: 10 }, {
    currency: 'USD',
    maxCost: 10,
    spent: 2,
    reserved: 3,
    confirmedCost: 2,
    unknownChargedCost: 0,
    unknownUsage: 0,
    blockedReservations: 0,
    exceeded: false,
  })
  assert.equal(restored.spent, 5)
  assert.equal(restored.unknownChargedCost, 3)
  assert.equal(restored.unknownUsage, 1)
  assert.equal(restored.reserved, 0)
})

const paidModel: ModelConfig = {
  id: 'paid', label: 'paid', provider: 'openai', model: 'test', baseUrl: 'http://local.test',
  maxRetries: 0, pricing: { currency: 'USD', inputPerMillion: 0, outputPerMillion: 1 },
}

test('费用上限：三种协议实际发送的输出上限与预留和报告一致', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-output-limit-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const savedFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = savedFetch })
  const cases: Array<{ model: ModelConfig; field: string; limit: number; override?: number }> = [
    { model: paidModel, field: 'max_tokens', limit: 4096 },
    { model: { ...paidModel, provider: 'anthropic' }, field: 'max_tokens', limit: 2048 },
    { model: { ...paidModel, provider: 'ollama' }, field: 'num_predict', limit: 2048 },
    { model: { ...paidModel, params: { max_completion_tokens: 128 } }, field: 'max_completion_tokens', limit: 128 },
    { model: { ...paidModel, provider: 'ollama', params: { options: { num_predict: 512 } } },
      field: 'num_predict', limit: 64, override: 64 },
  ]
  for (const { model, field, limit, override } of cases) {
    const sent: number[] = []
    const reservations: number[] = []
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body))
      const cap = (model.provider === 'ollama' ? body.options : body)[field]
      sent.push(cap)
      const tokens = Math.min(4500, cap ?? 4500)
      if (model.provider === 'ollama') {
        return Response.json({ message: { content: '1910' }, prompt_eval_count: 90, eval_count: tokens })
      }
      if (model.provider === 'anthropic') {
        return Response.json({ content: [{ type: 'text', text: '1910' }], usage: { input_tokens: 90, output_tokens: tokens } })
      }
      return Response.json({ choices: [{ message: { content: '1910' } }], usage: { prompt_tokens: 90, completion_tokens: tokens } })
    }
    const runConfig = config(dir, { models: [model], maxCost: (limit + 4) / 1e6, maxTokens: override })
    const { report } = await runEvaluation({
      config: runConfig, tasks: selectTasks(runConfig), logger: quietLogger,
      onCost: snapshot => { if (snapshot.reserved) reservations.push(snapshot.reserved) },
    })
    assert.deepEqual(sent, [limit])
    assert.deepEqual(reservations, [limit / 1e6])
    assert.equal(report.config.models[0].effective?.sampling[field], limit)
    assert.equal(report.costControl?.spent, limit / 1e6)
    assert.ok(report.costControl!.spent <= runConfig.maxCost!)
    assert.equal(report.results[0].passed, true)
  }
})

test('费用上限：接口忽略请求上限时如实记账、标明协议错误并停止后续采样', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-output-overrun-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const savedFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = savedFetch })
  const sent: number[] = []
  globalThis.fetch = async (_url, init) => {
    sent.push(JSON.parse(String(init?.body)).max_tokens)
    return Response.json({ choices: [{ message: { content: '1910' } }], usage: { prompt_tokens: 90, completion_tokens: 4500 } })
  }
  for (const maxCost of [0.0041, 1]) {
    const runConfig = config(dir, { models: [paidModel], maxCost, repeat: 2 })
    const { report } = await runEvaluation({ config: runConfig, tasks: selectTasks(runConfig), logger: quietLogger })
    assert.deepEqual(sent.splice(0), [4096])
    assert.equal(report.costControl?.spent, 0.0045)
    assert.match(report.stopReason ?? '', /4500.*超出请求上限 4096/)
    assert.equal(report.results[0].attempts?.[0].failureKind, 'protocol')
    assert.equal(report.results[0].passed, false)
  }
})

test('费用上限：参数兼容重试不能丢掉令牌上限，多个候选都要预留', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-limit-retry-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const savedFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = savedFetch })
  const caps: number[] = []
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body))
    const field = 'max_tokens' in body ? 'max_tokens' : 'max_completion_tokens'
    caps.push(body[field])
    return Response.json({ error: { param: field, message: 'unsupported parameter' } }, { status: 400 })
  }
  const runConfig = config(dir, { models: [paidModel], maxCost: 0.0041 })
  const options = { config: runConfig, tasks: selectTasks(runConfig), logger: quietLogger }
  const { report } = await runEvaluation(options)
  assert.deepEqual(caps, [4096, 4096])
  assert.match(report.results[0].error ?? '', /输出上限/)
  assert.equal(report.costControl?.spent, 0)
  const multiple = await runEvaluation({
    ...options, config: { ...runConfig, models: [{ ...paidModel, params: { n: 2 } }] },
  })
  assert.equal(multiple.report.costControl?.blockedReservations, 1)
  assert.equal(caps.length, 2)
})

test('费用上限：HTTP 502 后重试成功，保留前一次的未知费用并按实际用量结算本次', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-cost-unknown-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const savedFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = savedFetch })
  let calls = 0
  globalThis.fetch = async () => {
    if (++calls === 1) return new Response('Bad Gateway', { status: 502, headers: { 'Retry-After': '0' } })
    return Response.json({ choices: [{ message: { content: '1910' } }], usage: { prompt_tokens: 90, completion_tokens: 5 } })
  }
  const runConfig = config(dir, {
    models: [paidModel], maxRetries: 1, maxCost: 0.00021, maxTokens: 100, repeat: 2,
  })
  const { report } = await runEvaluation({ config: runConfig, tasks: selectTasks(runConfig), logger: quietLogger })
  assert.equal(calls, 2)
  assert.equal(report.costControl?.unknownChargedCost, 0.0001)
  assert.equal(report.costControl?.confirmedCost, 0.000005)
  assert.equal(report.costControl?.unknownUsage, 1)
  assert.equal(report.costControl?.blockedReservations, 1)
  assert.equal(report.results[0].completedSamples, 1)
})

test('费用上限：先遇到 502 再调整不兼容参数，不会重新获得 HTTP 重试次数', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-retry-budget-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const savedFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = savedFetch })
  for (const provider of ['openai', 'anthropic'] as const) {
    const sent: Array<{ temperature?: number; max_tokens: number }> = []
    globalThis.fetch = async (_url, init) => {
      sent.push(JSON.parse(String(init?.body)))
      if (sent.length === 2) {
        return Response.json({ error: { param: 'temperature', message: 'unsupported parameter' } }, { status: 400 })
      }
      return new Response('Bad Gateway', { status: 502, headers: { 'Retry-After': '0' } })
    }
    const runConfig = config(dir, {
      models: [{ ...paidModel, provider }], maxRetries: 1, maxCost: 0.00021, maxTokens: 100, temperature: 0,
    })
    const { report } = await runEvaluation({ config: runConfig, tasks: selectTasks(runConfig), logger: quietLogger })
    assert.deepEqual(sent.map(body => body.temperature), [0, 0, undefined], provider)
    assert.ok(sent.every(body => body.max_tokens === 100))
    assert.equal(report.costControl?.unknownUsage, 2)
    assert.equal(report.costControl?.spent, 0.0002)
    assert.equal(report.results[0].failureKind, 'provider')
  }
})

test('运行前预留：上限不足以覆盖最坏请求时不发送模型调用，并持久化阻止原因', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-reserve-block-'))
  let checks = 0
  const base = selectTasks({ taskIds: ['rsn-001'] })[0]!
  const task: Task = {
    ...base,
    check: ctx => {
      checks += 1
      return base.check(ctx)
    },
  }
  try {
    const outcome = await runEvaluation({
      config: config(dir, {
        models: [mockModel({
          maxRetries: 0,
          pricing: { currency: 'USD', inputPerMillion: 0, outputPerMillion: 1 },
        })],
        maxTokens: 1024,
        maxCost: 0.001,
        concurrency: 1,
      }),
      tasks: [task],
      logger: quietLogger,
    })
    assert.equal(checks, 0, '预留失败时不应进入模型响应或判分')
    assert.equal(outcome.report.results.length, 0)
    assert.equal(outcome.report.costControl?.blockedReservations, 1)
    assert.match(outcome.report.stopReason ?? '', /费用预算达到上限/)

    const resumed = await runEvaluation({
      config: config(dir, {
        models: [mockModel({
          maxRetries: 0,
          pricing: { currency: 'USD', inputPerMillion: 0, outputPerMillion: 1 },
        })],
        maxTokens: 1024,
        maxCost: 0.01,
        concurrency: 1,
      }),
      tasks: [task],
      logger: quietLogger,
      resume: { runDir: outcome.outputDir },
    })
    assert.equal(checks, 1, '调高上限后应能续跑被阻止的样本')
    assert.equal(resumed.report.results[0]?.passed, true)
    assert.equal(resumed.report.costControl?.blockedReservations, 1)
    assert.equal(resumed.report.stopReason, undefined)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('断点续跑：按样本落盘，中止后复用 runId 只补缺失样本', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-resume-partial-'))
  const controller = new AbortController()
  const runConfig = config(dir, { repeat: 3 })
  runConfig.models = [mockModel({ id: 'mock-ref', apiKey: 'sk-resume-secret' })]
  const tasks = selectTasks({ taskIds: ['rsn-001'] })
  try {
    const first = await runEvaluation({
      config: runConfig,
      tasks,
      logger: quietLogger,
      signal: controller.signal,
      onEvent: event => {
        if (event.kind === 'attempt_end' && event.attempt === 1) controller.abort()
      },
    })
    assert.equal(first.report.results[0]?.completedSamples, 1)
    assert.equal(first.report.results[0]?.attempts?.length, 1)
    assert.equal(first.report.results[0]?.passed, false)
    assert.match(first.report.stopReason ?? '', /取消/)
    const checkpoint = await readCheckpointManifest(first.outputDir)
    assert.equal(checkpoint.status, 'stopped')
    assert.ok(!(await readFile(path.join(first.outputDir, 'checkpoint.json'), 'utf8')).includes('sk-resume-secret'))

    const configPath = path.join(dir, 'models.json')
    await writeFile(configPath, JSON.stringify({
      models: [mockModel({ id: 'mock-ref', apiKey: 'sk-resume-secret' })],
      run: { seed: 20260101, repeat: 3, taskIds: ['rsn-001'] },
    }), 'utf8')
    const second = await resumeEvaluation({ runDir: first.outputDir, configPath, logger: quietLogger })
    assert.equal(second.outputDir, first.outputDir)
    assert.equal(second.report.runId, first.report.runId)
    assert.equal(second.report.results[0]?.attempts?.length, 3)
    assert.equal(second.report.results[0]?.completedSamples, 3)
    assert.equal(second.report.results[0]?.passed, true)
    assert.equal((await readdir(path.join(second.outputDir, 'checkpoint-samples'))).filter(name => name.endsWith('.json')).length, 3)
    assert.equal((await readFile(second.outputDir + path.sep + 'raw.jsonl', 'utf8')).trim().split('\n').length, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

function statefulRetryTask(sequence: boolean[]): { task: Task; remaining: () => number } {
  const base = selectTasks({ taskIds: ['rsn-001'] })[0]!
  let cursor = 0
  return {
    task: {
      ...base,
      check: (): CheckOutcome => {
        const passed = sequence[cursor] ?? false
        cursor += 1
        return { passed, score: Number(passed), detail: passed ? '通过' : '待重试失败' }
      },
    },
    remaining: () => sequence.length - cursor,
  }
}

test('断点：只完成第 1、3 次时保持停止，重判也不会误报全部通过', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-resume-gap-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const controller = new AbortController()
  const runConfig = config(dir, { repeat: 3 })
  const options = { config: runConfig, tasks: selectTasks(runConfig), logger: quietLogger }
  const first = await runEvaluation({
    ...options,
    signal: controller.signal,
    onEvent: event => { if (event.kind === 'attempt_end') controller.abort() },
  })
  const runDir = first.outputDir
  const partial = await runEvaluation({ ...options, resume: { runDir, sampleIndexes: [3] } })
  const row = partial.report.results[0]
  assert.deepEqual(row.attempts?.map(a => a.sampleNumber), [1, 3])
  assert.equal(row.completedSamples, 2)
  assert.equal(row.passed, false)
  assert.match(partial.report.stopReason ?? '', /1 个计划样本待续跑/)
  assert.equal((await readCheckpointManifest(runDir)).status, 'stopped')
  assert.equal(analyzeReport(partial.report).models[0].stablePass, 0)
  assert.equal((await rejudgeRun(runDir)).rows[0].newPassed, false)
  const attempts: number[] = []
  const final = await runEvaluation({
    ...options, resume: { runDir },
    onEvent: event => { if (event.kind === 'attempt_start') attempts.push(event.attempt) },
  })
  assert.deepEqual(attempts, [2])
  assert.equal(final.report.results[0].passed, true)
  assert.equal((await readCheckpointManifest(runDir)).status, 'complete')
  assert.equal(final.report.stopReason, undefined)
})

test('定向重试：failed 仅重跑已保存的失败，遇到缺失序号不额外调用', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-failed-gap-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const state = statefulRetryTask([true, false, true])
  const options = { config: config(dir, { repeat: 3 }), tasks: [state.task], logger: quietLogger }
  const controller = new AbortController()
  const first = await runEvaluation({
    ...options, signal: controller.signal,
    onEvent: event => { if (event.kind === 'attempt_end' && event.attempt === 2) controller.abort() },
  })
  const attempts: number[] = []
  for (const expected of [[2], []]) {
    const retry = await runEvaluation({
      ...options, resume: { runDir: first.outputDir, retry: 'failed' },
      onEvent: event => { if (event.kind === 'attempt_start') attempts.push(event.attempt) },
    })
    assert.deepEqual(attempts.splice(0), expected)
    assert.equal(retry.report.results[0].completedSamples, 2)
    assert.equal((await readCheckpointManifest(first.outputDir)).status, 'stopped')
  }
  assert.equal(state.remaining(), 0)
})

test('采样统计：取消的尝试仅保留证据，单次和重复采样在续跑时都补齐', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-cancel-count-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  for (const [repeat, abortAt] of [[1, 1], [3, 1], [3, 2]]) {
    const controller = new AbortController()
    const runConfig = config(dir, { repeat })
    const options = { config: runConfig, tasks: selectTasks(runConfig), logger: quietLogger }
    const first = await runEvaluation({
      ...options, signal: controller.signal,
      onEvent: event => {
        if (event.kind === 'grader_start' && event.attempt === abortAt) controller.abort()
      },
    })
    const row = first.report.results[0]
    const completed = abortAt - 1
    assert.equal(row.completedSamples, completed)
    assert.equal(row.attempts?.at(-1)?.failureKind ?? row.failureKind, 'cancelled')
    assert.equal(row.passed, false)
    assert.equal(row.score, completed ? 1 : 0)
    assert.equal((await RunCheckpointStore.open(first.outputDir)).samples.size, completed)
    const analysis = analyzeReport(first.report).models[0]
    assert.equal(analysis.attempts, completed)
    assert.equal(analysis.cost.totalAttempts, completed)
    assert.equal(analysis.errors, 0)
    const started: number[] = []
    const final = await runEvaluation({
      ...options, resume: { runDir: first.outputDir },
      onEvent: event => { if (event.kind === 'attempt_start') started.push(event.attempt) },
    })
    assert.deepEqual(started, Array.from({ length: repeat - completed }, (_, i) => i + abortAt))
    assert.equal(final.report.results[0].completedSamples, repeat)
    assert.equal(final.report.results[0].passed, true)
  }
})

test('中止重试：原样本和后续题目的已保存结果都保留在新报告中', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-keep-evidence-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const runConfig = config(dir, { taskIds: ['rsn-001', 'rsn-002'], concurrency: 1 })
  const options = { config: runConfig, tasks: selectTasks(runConfig), logger: quietLogger }
  const first = await runEvaluation(options)
  const controller = new AbortController()
  const retry = await runEvaluation({
    ...options, signal: controller.signal, resume: { runDir: first.outputDir, retry: 'all' },
    onEvent: event => { if (event.kind === 'model_start') controller.abort() },
  })
  assert.match(retry.report.stopReason ?? '', /取消/)
  assert.deepEqual(retry.report.results, JSON.parse(JSON.stringify(first.report.results)))
})

test('并发续跑：同一运行目录只允许一个写入者，共用一份费用账本', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-resume-lock-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const savedFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = savedFetch })
  const runConfig = config(dir, {
    models: [paidModel],
    maxCost: 0.0001, maxTokens: 100,
  })
  const options = { config: runConfig, tasks: selectTasks(runConfig), logger: quietLogger }
  const first = await runEvaluation({ ...options, signal: AbortSignal.abort() })
  const resume = { runDir: first.outputDir }
  const arrived = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let calls = 0
  globalThis.fetch = async () => {
    calls++
    arrived.resolve()
    if (calls === 1) await release.promise
    return Response.json({ choices: [{ message: { content: '1910' } }], usage: { prompt_tokens: 90, completion_tokens: 60 } })
  }
  const running = runEvaluation({ ...options, resume })
  try {
    await Promise.race([arrived.promise, running])
    const active = await readCheckpointManifest(first.outputDir)
    assert.equal(active.status, 'running')
    assert.equal(active.cost?.reserved, 0.0001)
    await assert.rejects(runEvaluation({ ...options, resume }), /正在评测或续跑/)
  } finally {
    release.resolve()
    await running
  }
  const result = await runEvaluation({ ...options, config: { ...runConfig, maxCost: undefined }, resume })
  assert.equal(calls, 1)
  assert.equal(result.report.costControl?.spent, 0.00006)
  assert.equal(result.report.costControl?.reserved, 0)
  assert.equal(result.report.results[0].passed, true)
})

test('续跑锁：子进程持锁异常退出后可恢复，校验失败时也会释放', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-resume-crash-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const runConfig = config(dir)
  const options = { config: runConfig, tasks: selectTasks(runConfig), logger: quietLogger }
  const first = await runEvaluation({ ...options, signal: AbortSignal.abort() })
  const resume = { runDir: first.outputDir }
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { withRunLock } from '${new URL('../src/checkpoint.ts', import.meta.url).href}'
    await withRunLock(process.argv[1], () => process.exit(17))
  `, resume.runDir], { encoding: 'utf8', timeout: 10_000 })
  assert.equal(child.status, 17, child.stderr)
  await assert.rejects(runEvaluation({ ...options, config: { ...runConfig, temperature: 1 }, resume }), /无法续跑/)
  const final = await runEvaluation({ ...options, resume })
  assert.equal(final.report.results[0].passed, true)
  assert.ok(!(await readdir(resume.runDir)).some(name => name.startsWith('.run.lock')))
})

test('定向重试：retry=failed 只重跑失败样本并保持其他样本证据不变', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-resume-failed-'))
  const state = statefulRetryTask([true, false, true, true])
  const runConfig = config(dir, { repeat: 3, concurrency: 1 })
  try {
    const first = await runEvaluation({ config: runConfig, tasks: [state.task], logger: quietLogger })
    assert.deepEqual(first.report.results[0]?.attempts?.map(attempt => attempt.passed), [true, false, true])
    assert.equal(first.report.results[0]?.passed, false)
    const second = await runEvaluation({
      config: runConfig,
      tasks: [state.task],
      logger: quietLogger,
      resume: { runDir: first.outputDir, retry: 'failed' },
    })
    assert.deepEqual(second.report.results[0]?.attempts?.map(attempt => attempt.passed), [true, true, true])
    assert.equal(second.report.results[0]?.passed, true)
    assert.equal(state.remaining(), 0, '应只增加一次失败样本的调用')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('指定样本：sampleIndexes 只运行明确列出的 1 起始序号', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-resume-sample-'))
  const state = statefulRetryTask([true, false, true, true])
  const runConfig = config(dir, { repeat: 3, concurrency: 1 })
  try {
    const first = await runEvaluation({ config: runConfig, tasks: [state.task], logger: quietLogger })
    assert.deepEqual(first.report.results[0]?.attempts?.map(attempt => attempt.passed), [true, false, true])
    const second = await runEvaluation({
      config: runConfig,
      tasks: [state.task],
      logger: quietLogger,
      resume: { runDir: first.outputDir, sampleIndexes: [2] },
    })
    assert.deepEqual(second.report.results[0]?.attempts?.map(attempt => attempt.passed), [true, true, true])
    assert.equal(state.remaining(), 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('续跑身份：题面或模型变化会拒绝混跑', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-resume-identity-'))
  const runConfig = config(dir, { repeat: 2, concurrency: 1 })
  const tasks = selectTasks({ taskIds: ['rsn-001'] })
  try {
    const first = await runEvaluation({
      config: runConfig,
      tasks,
      logger: quietLogger,
      signal: AbortSignal.abort('测试提前停止'),
    })
    const changedTask: Task = { ...tasks[0]!, prompt: tasks[0]!.prompt + '\n新增约束' }
    await assert.rejects(() => runEvaluation({
      config: runConfig,
      tasks: [changedTask],
      logger: quietLogger,
      resume: { runDir: first.outputDir },
    }), /题目集合或题面输入已经变化/)
    await assert.rejects(() => runEvaluation({
      config: { ...runConfig, models: [mockModel({ model: 'different' })] },
      tasks,
      logger: quietLogger,
      resume: { runDir: first.outputDir },
    }), /无法续跑/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
