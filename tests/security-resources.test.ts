import assert from 'node:assert/strict'
import { test } from 'node:test'
import http from 'node:http'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, mkdir, writeFile, readFile, symlink, unlink, rm } from 'node:fs/promises'
import { postJson } from '../src/providers/http.ts'
import { runEvaluation } from '../src/runner.ts'
import { renderReport } from '../src/report/html.ts'
import { startConsole } from '../src/console/server.ts'
import type { Task } from '../src/tasks/types.ts'
import { readResponseText } from '../src/util/safeHttp.ts'
import { runJsTests } from '../src/checkers/codeRunner.ts'
import { runSandbox, sandboxBackend } from '../src/checkers/processRunner.ts'
import { createProgress } from '../src/console/progress.ts'
import { createEvidenceBudget, validateWorkload } from '../src/resources.ts'
import { createRunHistory, historyQuery } from '../src/console/history.ts'
import type { TaskResult } from '../src/types.ts'
import { writeRawConfig } from '../src/config.ts'
import { logRedactor } from '../src/runEvents.ts'

const logger = { info() {}, warn() {}, error() {}, success() {}, step() {}, plain() {} }
const key = 'security-test-dummy-key'
const model = { id: 'audit', label: 'Audit', provider: 'openai' as const, model: 'stub', apiKey: key, maxRetries: 0 }
async function listen(handler: http.RequestListener) {
  const server = http.createServer(handler)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  return { server, base: `http://127.0.0.1:${port}` }
}
const close = (server: http.Server) => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()) })
async function consoleFixture() {
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-security-'))
  const outputDir = path.join(dir, 'reports'), configPath = path.join(dir, 'models.json')
  await mkdir(outputDir)
  await writeFile(configPath, JSON.stringify({ models: [{ ...model, provider: 'mock' }], run: { outputDir } }))
  const server = await startConsole({ port: 0, configPath, outputDir, webDir: path.resolve('web') })
  return { dir, outputDir, configPath, base: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    async close() { await close(server); assert.equal(path.dirname(path.resolve(dir)), path.resolve(tmpdir())); await rm(dir, { recursive: true, force: true }) } }
}

test('provider and discovery redirects never forward credentials, including custom headers', async () => {
  let forwarded = 0, redirected = 0
  const receiver = await listen((req, res) => { forwarded++; req.resume(); res.end('{}') })
  const source = await listen((req, res) => { redirected++; req.resume(); res.writeHead(307, { location: receiver.base }); res.end() })
  const ctx = await consoleFixture()
  try {
    await assert.rejects(postJson(source.base, { 'x-api-key': key }, {}, { timeoutMs: 1000, maxRetries: 2 }), /重定向/)
    assert.equal(redirected, 1, 'a boundary violation must not be retried')
    const res = await fetch(ctx.base + '/api/discover', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'anthropic', baseUrl: source.base, apiKey: key }) })
    assert.match((await res.json()).error, /重定向/)
    assert.equal(forwarded, 0)
  } finally { await ctx.close(); await close(source.server); await close(receiver.server) }
})

test('scoring sees original content but every persisted result, transcript and report is redacted', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-redact-'))
  const fixture = await listen((req, res) => { req.resume(); res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: 'answer ' + key }, finish_reason: 'stop' }] })) })
  let checkedOriginal = 0
  const task: Task = { id: 'audit-1', title: 'Audit', dimension: 'reasoning', difficulty: 1, prompt: 'answer',
    check(ctx) { assert.ok(ctx.output.includes(key)); checkedOriginal++; return { passed: true, score: 1, detail: key, actual: ctx.output } } }
  try {
    const outcome = await runEvaluation({ config: { models: [{ ...model, baseUrl: fixture.base }], outputDir: dir, repeat: 2 }, tasks: [task], logger })
    assert.equal(checkedOriginal, 2)
    assert.equal(outcome.report.results[0].score, 1)
    for (const filename of ['raw.jsonl', 'results.json', 'events.jsonl', 'analysis.json']) {
      assert.ok(!(await readFile(path.join(outcome.outputDir, filename), 'utf8')).includes(key), filename)
    }
    assert.ok(!JSON.stringify(outcome.report).includes(key))
    assert.ok(!renderReport(outcome.report).includes(key))
  } finally { await close(fixture.server); assert.equal(path.dirname(path.resolve(dir)), path.resolve(tmpdir())); await rm(dir, { recursive: true, force: true }) }
})

test('upstream errors redact keys before shortening the diagnostic', async () => {
  const upstream = await listen((req, res) => {
    req.resume()
    res.writeHead(req.url === '/invalid' ? 200 : 503)
    res.end('x'.repeat(395) + key + ' diagnostic')
  })
  try {
    for (const route of ['/error', '/invalid']) {
      await assert.rejects(postJson(upstream.base + route, { authorization: 'Bearer ' + key }, {}, { timeoutMs: 1000, maxRetries: 0 }),
        (error: Error & { body?: string }) => {
          assert.ok(!error.message.includes(key.slice(0, 5)), 'a clipped excerpt must not disclose a credential prefix')
          assert.ok(!error.body?.includes(key))
          return true
        })
    }
    const redact = logRedactor([{ apiKey: 'k' }])
    assert.equal(redact('mock key=k'), 'mock key=[已隐藏密钥]')
    assert.ok(!redact('{"x-api-key":"unknown-value"}').includes('unknown-value'))
  } finally { await close(upstream.server) }
})

test('report downloads and report APIs reject a Windows junction or directory symlink', async () => {
  const ctx = await consoleFixture(), id = '20261103-120000'
  const outside = path.join(ctx.dir, 'outside'), link = path.join(ctx.outputDir, id)
  await mkdir(outside)
  await writeFile(path.join(outside, 'results.json'), '{"canary":"outside"}')
  await symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir')
  try {
    for (const route of [`/runs/${id}/results.json`, `/api/runs/${id}/selection`, `/api/runs/${id}/reviews`,
      `/api/runs/${id}/review-audit`, `/api/runs/${id}/plan`, `/api/compare?before=${id}&after=${id}`]) {
      const response = await fetch(ctx.base + route)
      assert.equal(response.status, 403, route)
      assert.ok(!(await response.text()).includes('canary'))
    }
    assert.deepEqual((await (await fetch(ctx.base + '/api/runs')).json()).runs, [])
  } finally { await unlink(link); await ctx.close() }
})

test('response byte limits cover chunked bodies, false lengths and split UTF-8', async () => {
  let cancelled = false
  const stream = new ReadableStream<Uint8Array>({ pull(controller) { controller.enqueue(new Uint8Array(80)) }, cancel() { cancelled = true } })
  await assert.rejects(readResponseText(new Response(stream, { headers: { 'content-length': '1' } }), 100), /上限/)
  assert.equal(cancelled, true)
  const bytes = new TextEncoder().encode('汉字')
  const unicode = new ReadableStream<Uint8Array>({ start(controller) {
    controller.enqueue(bytes.slice(0, 2)); controller.enqueue(bytes.slice(2)); controller.close()
  } })
  assert.equal(await readResponseText(new Response(unicode), 6), '汉字')
  const original = globalThis.fetch
  let calls = 0
  globalThis.fetch = async () => { calls++; return new Response('x'.repeat(2 * 1024 * 1024 + 1)) }
  try {
    await assert.rejects(postJson('http://localhost/', {}, {}, { timeoutMs: 1000, maxRetries: 2 }), /上限/)
    assert.equal(calls, 1, 'oversized responses must not be retried')
  } finally { globalThis.fetch = original }
})

test('async code grading leaves HTTP responsive and enforces total process memory', async () => {
  const ctx = await consoleFixture()
  let ticks = 0, finished = false
  const ticking = setInterval(() => ticks++, 20)
  try {
    const grading = runJsTests('const until=Date.now()+500;while(Date.now()<until){}', 'test("normal",()=>ok(true));', 1500)
      .then(result => { finished = true; return result })
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.equal((await fetch(ctx.base + '/api/state')).status, 200)
    assert.equal(finished, false, 'HTTP must respond before CPU grading completes')
    assert.equal((await grading).passed, 1)
    assert.ok(ticks >= 3, 'the main event loop must continue running')
    const memory = await runJsTests('const bytes=new Uint8Array(160*1024*1024);for(let i=0;i<bytes.length;i+=4096)bytes[i]=1;',
      'test("allocated",()=>ok(true));', 2000)
    assert.equal(memory.passed, 0)
    assert.ok(memory.error, 'external ArrayBuffer allocation must not bypass the process limit')
  } finally { clearInterval(ticking); await ctx.close() }
})

test('cancelling a sandbox kills its child and frees the execution slot', async () => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 400)
  try {
    const result = await runSandbox(process.execPath, ['-e', 'console.log(process.pid);setInterval(()=>{},1000)'],
      { input: '', timeoutMs: 10000, memoryMiB: 128, signal: controller.signal })
    assert.match(result.error?.message ?? '', /取消/)
    const pid = Number(result.stdout.trim())
    assert.ok(Number.isInteger(pid) && pid > 0)
    assert.throws(() => process.kill(pid, 0), /ESRCH/, 'the child must not survive its job host')
    assert.equal((await runJsTests('', 'test("next",()=>ok(true));')).passed, 1)
  } finally { clearTimeout(timer) }
})

const row = (id: number): TaskResult => ({ modelId: 'm', taskId: String(id), title: 'Task', dimension: 'reasoning', difficulty: 1,
  passed: true, score: 1, detail: 'ok', actual: 'large-secret-evidence'.repeat(1000), latencyMs: 10 })
test('sandbox backend mapping covers Windows x64, Linux and macOS', () => {
  assert.equal(sandboxBackend('win32', 'x64'), 'windows-job-node-permission-vm')
  assert.equal(sandboxBackend('win32', 'arm64'), 'unavailable')
  assert.equal(sandboxBackend('linux', 'x64'), 'posix-rss-node-permission-vm')
  assert.equal(sandboxBackend('linux', 'arm64'), 'posix-rss-node-permission-vm')
  assert.equal(sandboxBackend('darwin', 'x64'), 'posix-rss-node-permission-vm')
  assert.equal(sandboxBackend('darwin', 'arm64'), 'posix-rss-node-permission-vm')
  assert.equal(sandboxBackend('freebsd', 'x64'), 'unavailable')
})

test('web progress retains only bounded summaries, and evidence overflow stops the run explicitly', () => {
  const progress = createProgress()
  for (let i = 0; i < 100; i++) progress.record(row(i))
  const payload = progress.payload()
  assert.equal(payload.recent.length, 12)
  assert.equal(payload.summary[0].total, 100)
  assert.equal(payload.summary[0].score, 1)
  assert.ok(!JSON.stringify(payload).includes('large-secret-evidence'))
  const budget = createEvidenceBudget(1024)
  const result = budget.retain(row(1))
  assert.equal(budget.controller.signal.aborted, true)
  assert.equal(result.failureKind, 'resource_limit')
  assert.equal(result.actual, undefined)
  assert.match(result.error!, /停止评测/)
  assert.throws(() => validateWorkload(200, 100, 100), /采样/)
})

test('renaming a model preserves custom authentication headers for probe and discovery', async () => {
  const seen: string[] = []
  const provider = await listen((req, res) => { req.resume(); seen.push(String(req.headers['x-tenant-token']));
    res.setHeader('content-type', 'application/json'); res.end(req.url?.endsWith('/models') ? '{"data":[{"id":"m1"},{"id":"m2"}]}'
      : '{"choices":[{"message":{"content":"ok"}}]}') })
  const ctx = await consoleFixture()
  try {
    await writeRawConfig(ctx.configPath, { models: [{ ...model, baseUrl: provider.base, headers: { 'x-tenant-token': 'dummy-custom-token' } }], run: { outputDir: ctx.outputDir } })
    const response = await fetch(ctx.base + '/api/models/audit', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{"label":"Renamed"}' })
    assert.equal(response.status, 200)
    assert.equal(JSON.parse(await readFile(ctx.configPath, 'utf8')).models[0].headers['x-tenant-token'], 'dummy-custom-token')
    for (const route of ['/api/probe', '/api/discover']) {
      const res = await fetch(ctx.base + route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: model.id, provider: model.provider }) })
      const body = await res.json()
      assert.ok(!body.error, JSON.stringify(body))
      if (route.endsWith('discover')) assert.deepEqual(body.models, ['m1', 'm2'])
    }
    assert.deepEqual(seen, ['dummy-custom-token', 'dummy-custom-token'])
    const changeTarget = (body: Record<string, unknown>) => fetch(ctx.base + '/api/models/audit', {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ baseUrl: provider.base + '/other', ...body }),
    })
    const blocked = await changeTarget({})
    assert.equal(blocked.status, 400)
    assert.match((await blocked.json()).error, /重新填写 API Key/)
    assert.equal(JSON.parse(await readFile(ctx.configPath, 'utf8')).models[0].baseUrl, provider.base)
    assert.equal((await changeTarget({ apiKey: 'new-dummy-key' })).status, 200)
    const changed = JSON.parse(await readFile(ctx.configPath, 'utf8')).models[0]
    assert.equal(changed.apiKey, 'new-dummy-key')
    assert.equal(changed.headers, undefined, 'old custom credentials must not be reused at a changed endpoint')
  } finally { await ctx.close(); await close(provider.server) }
})

test('history persists a small summary index and invalidates it when the report changes', async () => {
  const ctx = await consoleFixture()
  try {
    const task: Task = { id: 'summary-1', title: 'summary', dimension: 'reasoning', difficulty: 1, prompt: 'test',
      check: () => ({ passed: true, score: 1, detail: 'ok' }), mock: [{ assistant: 'answer' }] }
    const outcome = await runEvaluation({ config: { models: [{ ...model, provider: 'mock', model: 'reference' }], outputDir: ctx.outputDir }, tasks: [task], logger })
    const index = JSON.parse(await readFile(path.join(outcome.outputDir, 'summary.json'), 'utf8'))
    assert.equal(index.summary.runId, outcome.report.runId)
    assert.ok(!('results' in index))
    const history = createRunHistory(), query = historyQuery(new URLSearchParams())
    assert.equal((await history(ctx.outputDir, query)).runs[0].models[0].label, 'Audit')
    outcome.report.models[0].label = 'Changed'
    await writeFile(outcome.resultsPath, JSON.stringify(outcome.report))
    assert.equal((await history(ctx.outputDir, query)).runs[0].models[0].label, 'Changed')
    assert.equal(JSON.parse(await readFile(path.join(outcome.outputDir, 'summary.json'), 'utf8')).summary.models[0].label, 'Changed')
  } finally { await ctx.close() }
})

test('simultaneous evaluations reserve distinct report directories', async () => {
  const ctx = await consoleFixture()
  const task: Task = { id: 'distinct', title: 'Distinct reports', prompt: 'test', dimension: 'reasoning', difficulty: 1,
    mock: [{ assistant: 'ok' }], check: () => ({ score: 1, passed: true, detail: 'ok' }) }
  try {
    const runs = await Promise.all(['first', 'second'].map(id => runEvaluation({ logger, tasks: [task],
      config: { outputDir: ctx.outputDir, models: [{ id, label: id, provider: 'mock', model: 'reference' }] } })))
    assert.notEqual(runs[0].outputDir, runs[1].outputDir)
    for (const run of runs) {
      const line = JSON.parse((await readFile(path.join(run.outputDir, 'raw.jsonl'), 'utf8')).trim())
      assert.equal(line.modelId, run.report.models[0].modelId)
    }
  } finally { await ctx.close() }
})
