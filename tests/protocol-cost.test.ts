import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { postJson, parseRetryAfter, resetProviderRateState } from '../src/providers/http.ts'
import { OpenAICompatibleClient } from '../src/providers/openai.ts'
import { AnthropicClient } from '../src/providers/anthropic.ts'
import { runEvaluation } from '../src/runner.ts'
import { selectTasks } from '../src/tasks/index.ts'
import { validatePricing, costOfUsage, costSummary, resolveCostBudget, estimateRunCost } from '../src/cost.ts'
import { startConsole } from '../src/console/server.ts'
import { normalizePlan } from '../src/console/plans.ts'
import type { TimingEvent, RunConfig } from '../src/types.ts'

const logger = { info() {}, warn() {}, error() {}, success() {}, step() {}, plain() {} }

async function withServer(handler: (req: http.IncomingMessage, res: http.ServerResponse, body: Record<string, any>) => void) {
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', chunk => { raw += chunk })
    req.on('end', () => {
      let body: Record<string, any> = {}
      try { body = raw ? JSON.parse(raw) : {} } catch { /* 保留空对象 */ }
      handler(req, res, body)
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('无法获取测试端口')
  return {
    base: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  }
}

const json = (res: http.ServerResponse, code: number, payload: unknown, headers: Record<string, string> = {}) => {
  res.writeHead(code, { 'content-type': 'application/json', ...headers })
  res.end(JSON.stringify(payload))
}

test('Retry-After：支持秒数与 HTTP 日期，并限制最大等待', () => {
  const now = Date.UTC(2026, 0, 1, 0, 0, 0)
  assert.equal(parseRetryAfter('2', now), 2000)
  assert.equal(parseRetryAfter('1000', now), 120_000)
  assert.equal(parseRetryAfter(new Date(now + 3000).toUTCString(), now), 3000)
  assert.equal(parseRetryAfter('not-a-date', now), undefined)
  assert.equal(parseRetryAfter(null, now), undefined)
})

test('HTTP：Retry-After 控制重试等待，并让同 origin 的后续请求共享冷却', async () => {
  resetProviderRateState()
  let hits = 0
  const server = await withServer((req, res) => {
    if (req.url === '/retry-after') {
      hits++
      if (hits === 1) return json(res, 429, { error: 'slow down' }, { 'retry-after': '1' })
      return json(res, 200, { ok: true })
    }
    if (req.url === '/always-429') return json(res, 429, { error: 'slow down' }, { 'retry-after': '1' })
    return json(res, 200, { ok: true })
  })
  try {
    const events: TimingEvent[] = []
    const started = Date.now()
    const result = await postJson(`${server.base}/retry-after`, {}, {}, {
      timeoutMs: 2000, maxRetries: 1, onHttpAttempt: event => events.push(event),
    })
    const elapsed = Date.now() - started
    assert.deepEqual(result, { ok: true })
    assert.equal(hits, 2)
    assert.ok(elapsed >= 900, `应按 Retry-After 等待约 1 秒，实际 ${elapsed}ms`)
    assert.equal(events[0]?.status, 429)
    assert.equal(events[0]?.retryAfterMs, 1000)
    assert.equal(events[1]?.status, 200)

    await assert.rejects(() => postJson(`${server.base}/always-429`, {}, {}, { timeoutMs: 2000, maxRetries: 0 }))
    const nextStart = Date.now()
    await postJson(`${server.base}/ok`, {}, {}, { timeoutMs: 2000, maxRetries: 0 })
    const waited = Date.now() - nextStart
    assert.ok(waited >= 800, `同供应商请求应共享冷却时间，实际只等待 ${waited}ms`)
  } finally {
    resetProviderRateState()
    await server.close()
  }
})

test('HTTP：providerConcurrency 限制同一接口的并发请求数', async () => {
  resetProviderRateState()
  let active = 0, maxActive = 0, requests = 0
  const server = await withServer((_req, res) => {
    requests++
    active++
    maxActive = Math.max(maxActive, active)
    setTimeout(() => { active--; json(res, 200, { ok: true }) }, 60)
  })
  try {
    await Promise.all(Array.from({ length: 4 }, () => postJson(`${server.base}/limited`, {}, {}, {
      timeoutMs: 3000, maxRetries: 0, maxConcurrent: 2,
    })))
    assert.equal(requests, 4)
    assert.equal(maxActive, 2, '同时进行中的请求数不应超过 maxConcurrent')
  } finally {
    resetProviderRateState()
    await server.close()
  }
})

test('协议兼容：推理模型拒绝 temperature 与 max_tokens 时自动调整并记住', async () => {
  resetProviderRateState()
  const bodies: Array<Record<string, any>> = []
  const server = await withServer((_req, res, body) => {
    bodies.push(body)
    if (body.temperature !== undefined) {
      return json(res, 400, { error: { message: "Unsupported parameter: 'temperature' is not supported with this model.", param: 'temperature' } })
    }
    if (body.max_tokens !== undefined) {
      return json(res, 400, { error: { message: "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.", param: 'max_tokens' } })
    }
    return json(res, 200, {
      choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, prompt_tokens_details: { cached_tokens: 4 } },
    })
  })
  try {
    const client = new OpenAICompatibleClient({
      id: 'reasoning', label: 'reasoning', provider: 'openai', model: 'reasoner',
      baseUrl: `${server.base}/v1`, apiKey: 'k', maxRetries: 0,
    })
    const first = await client.chat({ messages: [{ role: 'user', content: 'hi' }], temperature: 0, maxTokens: 64 })
    assert.equal(first.content, 'ok')
    assert.equal(first.usage?.promptTokens, 10)
    assert.equal(first.usage?.cachedPromptTokens, 4)
    assert.equal(first.usage?.totalTokens, 15)
    assert.deepEqual(first.adjustments, ['移除不支持的参数 temperature', 'max_tokens → max_completion_tokens'])
    assert.equal(bodies.length, 3)
    assert.equal(bodies[0].temperature, 0)
    assert.equal(bodies[0].max_tokens, 64)
    assert.equal(bodies[1].temperature, undefined)
    assert.equal(bodies[1].max_tokens, 64)
    assert.equal(bodies[2].temperature, undefined)
    assert.equal(bodies[2].max_tokens, undefined)
    assert.equal(bodies[2].max_completion_tokens, 64)

    const second = await client.chat({ messages: [{ role: 'user', content: 'again' }], temperature: 0, maxTokens: 32 })
    assert.equal(second.adjustments, undefined, '调整应被记住，后续请求不再触发 400')
    assert.equal(bodies.length, 4, '第二次请求应一次成功')
    assert.equal(bodies[3].temperature, undefined)
    assert.equal(bodies[3].max_completion_tokens, 32)
  } finally {
    resetProviderRateState()
    await server.close()
  }
})

test('协议兼容：Anthropic 在 thinking 模式下移除 temperature，并统计缓存读取用量', async () => {
  resetProviderRateState()
  const bodies: Array<Record<string, any>> = []
  const server = await withServer((_req, res, body) => {
    bodies.push(body)
    if (body.temperature !== undefined) {
      return json(res, 400, { type: 'error', error: { type: 'invalid_request_error', message: 'temperature may only be set to 1 when thinking is enabled' } })
    }
    return json(res, 200, {
      content: [{ type: 'text', text: 'done' }],
      usage: { input_tokens: 5, cache_read_input_tokens: 3, cache_creation_input_tokens: 2, output_tokens: 4 },
    })
  })
  try {
    const client = new AnthropicClient({
      id: 'claude', label: 'claude', provider: 'anthropic', model: 'claude-test',
      baseUrl: server.base, apiKey: 'k', maxRetries: 0,
    })
    const res = await client.chat({ messages: [{ role: 'user', content: 'hi' }], temperature: 0.2 })
    assert.equal(res.content, 'done')
    assert.equal(res.adjustments?.[0], '移除不支持的参数 temperature')
    assert.equal(bodies.length, 2)
    assert.equal(bodies[0].temperature, 0.2)
    assert.equal(bodies[1].temperature, undefined)
    assert.equal(res.usage?.promptTokens, 10, '输入用量应包含缓存读取与缓存写入 token')
    assert.equal(res.usage?.cachedPromptTokens, 3)
    assert.equal(res.usage?.totalTokens, 14)
  } finally {
    resetProviderRateState()
    await server.close()
  }
})

test('OpenAI 兼容：params 里显式指定的 tool_choice 不被 auto 覆盖', async () => {
  resetProviderRateState()
  const bodies: Array<Record<string, any>> = []
  const server = await withServer((_req, res, body) => {
    bodies.push(body)
    json(res, 200, { choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })
  })
  try {
    const client = new OpenAICompatibleClient({
      id: 'tc', label: 'tc', provider: 'openai', model: 'm', baseUrl: `${server.base}/v1`, apiKey: 'k',
      params: { tool_choice: 'required' }, maxRetries: 0,
    })
    await client.chat({
      messages: [{ role: 'user', content: 'hi' }],
      tools: [{ name: 'lookup', description: '查询', parameters: { type: 'object', properties: {} } }],
    })
    assert.equal(bodies[0].tool_choice, 'required')
  } finally {
    resetProviderRateState()
    await server.close()
  }
})

test('费用计算：缓存输入单价、缺失用量不补零与费用上限校验', () => {
  const price = validatePricing({ currency: 'USD', inputPerMillion: 10, outputPerMillion: 20, cachedInputPerMillion: 2 })
  assert.ok(price)
  assert.equal(costOfUsage({ promptTokens: 1_000_000, completionTokens: 500_000, cachedPromptTokens: 400_000 }, price), 16.8)
  assert.equal(costOfUsage({ promptTokens: 1_000_000, completionTokens: 500_000 }, price), 20)
  assert.equal(costOfUsage({ promptTokens: 1_000_000 }, price), null)
  assert.throws(() => validatePricing({ currency: 'USD', inputPerMillion: 1, outputPerMillion: 1, cachedInputPerMillion: -1 }))

  const report = {
    config: { models: [{ id: 'm', pricing: price }] },
    results: [{ modelId: 'm', passed: true, score: 1, latencyMs: 10,
      tokens: { promptTokens: 1_000_000, completionTokens: 500_000, cachedPromptTokens: 400_000 } }],
  } as any
  const summary = costSummary(report, 'm')
  assert.equal(summary.reportedCost, 16.8)
  assert.equal(summary.cachedInputTokens, 400_000)

  const model = (id: string, pricing?: any) => ({ id, label: id, provider: 'openai' as const, model: 'm', apiKey: 'k', pricing })
  assert.equal(resolveCostBudget({ models: [model('a', price)], maxCost: 5 })?.currency, 'USD')
  assert.throws(() => resolveCostBudget({ models: [model('a', price), model('b')], maxCost: 5 }), /未配置单价/)
  assert.throws(() => resolveCostBudget({
    models: [model('a', price), model('b', { currency: 'CNY', inputPerMillion: 1, outputPerMillion: 1 })], maxCost: 5,
  }), /不同币种/)
  assert.equal(resolveCostBudget({ models: [model('a', price)] }), null)

  const config: RunConfig = {
    models: [{ ...model('a', price), provider: 'openai' }],
    maxTokens: 4096, repeat: 2,
  }
  const estimate = estimateRunCost(config, selectTasks({ taskIds: ['rsn-001', 'rsn-002'] }))
  assert.equal(estimate.priced, true)
  assert.equal(estimate.currency, 'USD')
  assert.ok(estimate.totalEstimatedCost! > 0)
  assert.ok(estimate.totalUpperBoundCost! > estimate.totalEstimatedCost!)
  const unpriced = estimateRunCost({ ...config, models: [model('b')] }, selectTasks({ taskIds: ['rsn-001'] }))
  assert.equal(unpriced.priced, false)
  assert.equal(unpriced.totalEstimatedCost, null)
})

test('费用预估：模型级输出上限和运行覆盖值用于计算费用区间', () => {
  const pricing = { currency: 'CNY', inputPerMillion: 0, outputPerMillion: 1_000_000 }
  const config: RunConfig = { models: [
    { id: 'anthropic', label: 'Anthropic', provider: 'anthropic', model: 'a', pricing, params: { max_tokens: 8192 } },
    { id: 'openai', label: 'OpenAI', provider: 'openai', model: 'b', pricing, params: { max_tokens: 512, max_completion_tokens: 3072 } },
    { id: 'ollama', label: 'Ollama', provider: 'ollama', model: 'c', pricing, params: { options: { num_predict: 256 } } },
    { id: 'default', label: 'Default', provider: 'anthropic', model: 'd', pricing },
  ] }
  const tasks = selectTasks({ taskIds: ['rsn-001'] })
  const estimate = estimateRunCost(config, tasks)
  assert.deepEqual(estimate.models.map(model => model.maxOutputTokens), [8192, 3072, 256, 2048])
  assert.deepEqual(estimate.models.map(model => model.completionTokens), [1024, 1024, 256, 1024])
  assert.deepEqual(estimate.models.map(model => model.upperBoundCost), [8192, 3072, 256, 2048])
  assert.equal(estimate.totalUpperBoundCost, 13568)

  const overridden = estimateRunCost({ ...config, maxTokens: 384, repeat: 2 }, tasks)
  assert.deepEqual(overridden.models.map(model => model.maxOutputTokens), [384, 384, 384, 384])
  assert.deepEqual(overridden.models.map(model => model.estimatedCost), [768, 768, 768, 768])
  assert.equal(overridden.totalUpperBoundCost, 3072)
})

test('运行器：达到费用上限后停止发起新的采样并保留已完成结果', async () => {
  resetProviderRateState()
  let calls = 0
  const server = await withServer((_req, res) => {
    calls++
    json(res, 200, {
      choices: [{ message: { content: '答案：42' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1_000_000, completion_tokens: 0, total_tokens: 1_000_000 },
    })
  })
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-cost-'))
  try {
    const config: RunConfig = {
      models: [{
        id: 'paid', label: 'Paid', provider: 'openai', model: 'stub', baseUrl: `${server.base}/v1`, apiKey: 'k',
        maxRetries: 0, pricing: { currency: 'USD', inputPerMillion: 1, outputPerMillion: 0 },
      }],
      concurrency: 1, outputDir: dir, maxCost: 1.5, seed: 1,
    }
    const tasks = selectTasks({ dimensions: ['reasoning'] }).slice(0, 3)
    const outcome = await runEvaluation({ config, tasks, logger: logger as never })
    assert.equal(calls, 2, '第二次采样达到上限后不应再发起第三次')
    assert.equal(outcome.report.results.length, 2)
    assert.equal(outcome.report.config.maxCost, 1.5)
    assert.match(outcome.report.stopReason ?? '', /费用预算达到上限/)
  } finally {
    await rm(dir, { recursive: true, force: true })
    resetProviderRateState()
    await server.close()
  }
})

test('运行器：费用上限缺少模型单价时在启动前拒绝', async () => {
  const config: RunConfig = {
    models: [{ id: 'unpriced', label: 'Unpriced', provider: 'mock', model: 'reference' }],
    outputDir: await mkdtemp(path.join(tmpdir(), 'mt-cost-reject-')),
    maxCost: 1,
  }
  try {
    await assert.rejects(() => runEvaluation({ config, tasks: selectTasks({ taskIds: ['rsn-001'] }), logger: logger as never }), /未配置单价/)
  } finally {
    await rm(config.outputDir!, { recursive: true, force: true })
  }
})

test('控制台：预检返回费用估算，费用上限按币种与单价校验', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-cost-console-'))
  const configPath = path.join(dir, 'config', 'models.json')
  await mkdir(path.dirname(configPath), { recursive: true })
  await writeFile(configPath, JSON.stringify({
    models: [
      { id: 'priced', label: '已定价', provider: 'mock', model: 'mock', pricing: { currency: 'CNY', inputPerMillion: 2, outputPerMillion: 4 } },
      { id: 'free', label: '未定价', provider: 'mock', model: 'mock' },
    ],
    run: { concurrency: 1 },
  }), 'utf8')
  const server = await startConsole({ port: 0, configPath, webDir: path.resolve(import.meta.dirname ?? '.', '..', 'web'), outputDir: path.join(dir, 'reports') })
  const address = server.address()
  const base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`
  const post = async (pathname: string, body: unknown) => {
    const res = await fetch(base + pathname, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    return { status: res.status, body: await res.json() }
  }
  try {
    const html = await (await fetch(`${base}/`)).text()
    assert.ok(html.includes('id="r-maxcost"'), '控制台应提供费用上限输入')
    assert.ok(html.includes('id="r-provider-conc"'), '控制台应提供同供应商并发上限输入')
    assert.ok(html.includes('id="f-price-cached"'), '模型表单应提供缓存输入单价')
    const script = await (await fetch(`${base}/assets/console.js`)).text()
    assert.ok(script.includes("maxCost: 'r-maxcost'") && script.includes("providerConcurrency: 'r-provider-conc'"))
    const good = await post('/api/preflight', { modelIds: ['priced'], profile: 'quick', repeat: 1, maxCost: 10, providerConcurrency: 2 })
    assert.equal(good.status, 200)
    assert.equal(good.body.costEstimate.priced, true)
    assert.equal(good.body.costEstimate.currency, 'CNY')
    assert.ok(good.body.costEstimate.totalEstimatedCost > 0)
    assert.deepEqual(good.body.costEstimate.budget, { currency: 'CNY', maxCost: 10 })

    const missing = await post('/api/preflight', { modelIds: ['priced', 'free'], profile: 'quick', repeat: 1, maxCost: 10 })
    assert.equal(missing.status, 400)
    assert.match(missing.body.error, /未配置单价/)

    const plan = normalizePlan({ modelIds: ['priced'], profile: 'quick', maxCost: 2.5, providerConcurrency: 2 })
    assert.equal(plan.maxCost, 2.5)
    assert.equal(plan.providerConcurrency, 2)
    for (const bad of [{ maxCost: 0 }, { maxCost: -1 }, { maxCost: 'abc' }, { providerConcurrency: 0 }, { providerConcurrency: 33 }, { providerConcurrency: 1.5 }]) {
      assert.throws(() => normalizePlan({ modelIds: ['priced'], profile: 'quick', ...bad }))
    }
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(dir, { recursive: true, force: true })
  }
})
