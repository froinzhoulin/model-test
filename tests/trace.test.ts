import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { runEvaluation } from '../src/runner.ts'
import { selectTasks } from '../src/tasks/index.ts'
import { postJson } from '../src/providers/http.ts'
import type { TimingEvent, RunEvent } from '../src/types.ts'
import type { Task } from '../src/tasks/types.ts'
import { createEventLog } from '../src/runEvents.ts'

const logger = { info() {}, warn() {}, error() {}, success() {}, step() {}, plain() {} }

test('新运行记录模型、工具和判分阶段的时间及重复采样轨迹', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'trace-'))
  try {
    const { report } = await runEvaluation({ config: { models: [{ id: 'm', label: 'm', provider: 'mock', model: 'reference' }],
      outputDir: root, repeat: 2 }, tasks: selectTasks({ taskIds: ['rsn-001', 'tool-001'] }), logger })
    for (const result of report.results) {
      assert.equal(result.attempts?.length, 2)
      for (const attempt of result.attempts!) {
        assert.ok(attempt.trace?.some(event => event.phase === 'model'))
        assert.ok(attempt.trace?.some(event => event.phase === 'grader'))
        for (const event of attempt.trace!) {
          assert.ok(Date.parse(event.endedAt) >= Date.parse(event.startedAt))
          assert.ok(event.durationMs >= 0)
        }
        assert.ok(attempt.transcript?.every(entry => entry.startedAt && entry.endedAt))
      }
    }
    assert.ok(report.results.find(result => result.taskId === 'tool-001')?.attempts?.[0].trace?.some(event => event.phase === 'tool'))
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('HTTP 重试逐次记录状态码和耗时', async () => {
  let calls = 0
  const server = http.createServer((_req, res) => {
    calls++
    res.writeHead(calls === 1 ? 429 : 200, { 'content-type': 'application/json' })
    res.end('{}')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const events: TimingEvent[] = []
    await postJson(`http://127.0.0.1:${address.port}/`, {}, {}, { timeoutMs: 2000, maxRetries: 1,
      onHttpAttempt: event => events.push(event) })
    assert.deepEqual(events.map(event => [event.retry, event.status]), [[0, 429], [1, 200]])
    assert.ok(events.every(event => event.durationMs >= 0 && event.startedAt && event.endedAt))
  } finally { await new Promise<void>(resolve => server.close(() => resolve())) }
})

const logTask: Task = {
  id: 'log-tool', title: '查库存', dimension: 'tools', difficulty: 1, prompt: '查 A-1 库存',
  tools: [{ name: 'lookup_stock', description: '查库存', parameters: { type: 'object', properties: { sku: { type: 'string' } } } }],
  toolImpl: (_name, args) => JSON.stringify({ sku: args.sku, stock: 3 }),
  check: ctx => ({ passed: ctx.output === '库存 3', score: ctx.output === '库存 3' ? 1 : 0, detail: '已核对库存和工具证据' }),
}
const logModel = { id: 'm', label: '模拟接口', provider: 'openai' as const, model: 'stub', maxRetries: 0, apiKey: 'sk-logging-test-secret' }
const toolReply = (reasoning?: string) => new Response(JSON.stringify({ choices: [{ message: {
  content: '查询库存', reasoning_content: reasoning,
  tool_calls: [{ id: 'stock-1', type: 'function', function: { name: 'lookup_stock', arguments: '{"sku":"A-1","api_key":"argument-secret"}' } }],
}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } }))

test('执行日志在模型返回前可见，关联采样和工具参数，并按序脱敏落盘', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'live-log-'))
  const old = globalThis.fetch
  const events: RunEvent[] = [], terminal: string[] = []
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const reasoning = '先查询库存，再核对结果。' + logModel.apiKey
  let calls = 0
  globalThis.fetch = async (_url, init) => {
    calls++
    const body = JSON.parse(init!.body as string)
    const previous = body.messages.find((message: any) => message.role === 'assistant')
    if (!previous) { await release.promise; return toolReply(reasoning) }
    assert.equal(previous.reasoning_content, reasoning, '协议回传保持原文')
    assert.equal(JSON.parse(previous.tool_calls[0].function.arguments).api_key, 'argument-secret', '脱敏不能改变模型输入')
    assert.equal(body.messages.at(-1).tool_call_id, 'stock-1')
    return new Response(JSON.stringify({ choices: [{ message: { content: '库存 3' }, finish_reason: 'stop' }] }))
  }
  try {
    const running = runEvaluation({ config: { models: [logModel], outputDir: root, repeat: 2 }, tasks: [logTask],
      logger: { ...logger, plain: value => terminal.push(value) },
      onEvent: event => { events.push(event); if (event.kind === 'model_start') started.resolve() } })
    await started.promise
    assert.deepEqual(events.map(event => event.kind), ['attempt_start', 'model_start'])
    release.resolve()
    const { report, outputDir } = await running
    assert.equal(calls, 4)
    assert.equal(report.results[0].score, 1)
    assert.deepEqual([...new Set(events.map(event => event.attempt))], [1, 2])
    assert.ok(events.every((event, index) => event.seq === index + 1 && event.at && event.runId === report.runId))
    for (const attempt of [1, 2]) {
      const mine = events.filter(event => event.attempt === attempt)
      assert.deepEqual(mine.map(event => event.kind), ['attempt_start', 'model_start', 'http_end', 'reasoning', 'model_end', 'tool_start', 'tool_end', 'model_start', 'http_end', 'model_end', 'grader_start', 'attempt_end'])
      assert.equal(mine.find(event => event.kind === 'tool_start')?.arguments, '{\n  "sku": "A-1",\n  "api_key": "[已隐藏敏感字段]"\n}')
      assert.equal(mine.find(event => event.kind === 'tool_end')?.callId, 'stock-1')
      assert.match(mine.find(event => event.kind === 'tool_end')!.content!, /"stock":3/)
      assert.ok(mine.some(event => event.kind === 'model_end' && event.round === 2 && /未返回推理说明/.test(event.message)))
    }
    const disk = await readFile(path.join(outputDir, 'events.jsonl'), 'utf8')
    assert.deepEqual(disk.trim().split('\n').map(line => JSON.parse(line)), JSON.parse(JSON.stringify(events)))
    assert.ok(!disk.includes(logModel.apiKey) && !disk.includes('argument-secret'))
    assert.ok(!terminal.join('\n').includes(logModel.apiKey))
    assert.equal(report.results[0].attempts?.[0].transcript?.[0].reasoningContent, '先查询库存，再核对结果。[已隐藏密钥]')
  } finally { release.resolve(); globalThis.fetch = old; await rm(root, { recursive: true, force: true }) }
})

test('后续请求失败保留已完成的模型和工具记录，记录失败轮次与已用令牌', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'failed-log-'))
  const old = globalThis.fetch
  const events: RunEvent[] = []
  let calls = 0
  globalThis.fetch = async () => ++calls === 1 ? toolReply() : new Response('{"error":"upstream unavailable"}', { status: 503 })
  try {
    const { report } = await runEvaluation({ config: { models: [logModel], outputDir: root }, tasks: [logTask], logger, onEvent: event => events.push(event) })
    const result = report.results[0]
    assert.equal(result.transcript?.length, 2)
    assert.equal(result.transcript?.[1].toolCallId, 'stock-1')
    assert.equal(result.tokens?.totalTokens, 5)
    assert.equal(result.tokens?.complete, false)
    assert.ok(events.some(event => event.kind === 'http_end' && event.round === 2 && event.status === 503))
    assert.ok(events.some(event => event.kind === 'error' && event.round === 2 && /503/.test(event.error!)))
    assert.equal(events.at(-1)?.passed, false)
    assert.equal(events.filter(event => event.kind === 'reasoning').length, 0)
  } finally { globalThis.fetch = old; await rm(root, { recursive: true, force: true }) }
})

test('工具返回错误对象会标记失败，后续修正调用和最终结果仍完整保留', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'tool-error-log-'))
  const events: RunEvent[] = []
  try {
    const { report } = await runEvaluation({ config: { models: [{ id: 'm', label: 'mock', provider: 'mock', model: 'reference' }], outputDir: root },
      tasks: selectTasks({ taskIds: ['tool-006'] }), logger, onEvent: event => events.push(event) })
    const returns = events.filter(event => event.kind === 'tool_end')
    assert.equal(returns.length, 2)
    assert.match(returns[0].message, /工具返回错误/)
    assert.match(returns[0].error!, /重试/)
    assert.equal(returns[1].error, undefined)
    assert.equal(report.results[0].passed, true)
    assert.equal(report.results[0].transcript?.find(entry => entry.role === 'tool')?.error, returns[0].error)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('日志限制大文本、清除终端控制字符，并保留顺序标识和下载文件完整行', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'bounded-log-'))
  try {
    const events: RunEvent[] = []
    const file = path.join(root, 'events.jsonl')
    const log = createEventLog(file, 'run-1', [logModel], logger, event => events.push(event))
    log.emit({ kind: 'tool_start', modelId: 'm', taskId: 't', taskTitle: 'title', attempt: 1, attempts: 1,
      message: '大输出', arguments: 'x'.repeat(200_000), content: '\x1b[31m' + logModel.apiKey + 'y'.repeat(200_000) })
    await log.flush()
    assert.equal(events[0].truncated, true)
    assert.ok(events[0].content!.includes('[已隐藏密钥]'))
    assert.equal(events[0].runId, 'run-1')
    assert.ok(Number.isFinite(Date.parse(events[0].at)))
    const saved = await readFile(file, 'utf8')
    assert.ok(saved.length < 26_000)
    assert.ok(!saved.includes(logModel.apiKey) && !saved.includes('\\u001b'))
    assert.equal(JSON.parse(saved).seq, 1)
  } finally { await rm(root, { recursive: true, force: true }) }
})
