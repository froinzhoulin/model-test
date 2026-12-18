import assert from 'node:assert/strict'
import { test } from 'node:test'
import http from 'node:http'
import { mkdtemp, rm, writeFile, mkdir, readFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { startConsole } from '../src/console/server.ts'
import { selectTasks } from '../src/tasks/index.ts'
import { readRawConfig, updateRawConfig, writeRawConfig } from '../src/config.ts'
import { normalizePlan } from '../src/console/plans.ts'

const WEB_DIR = path.resolve(import.meta.dirname ?? '.', '..', 'web')

interface Ctx {
  server: http.Server
  base: string
  dir: string
  configPath: string
  close: () => Promise<void>
}

async function boot(): Promise<Ctx> {
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-console-'))
  const configPath = path.join(dir, 'config', 'models.json')
  await mkdir(path.dirname(configPath), { recursive: true })
  await writeFile(
    configPath,
    JSON.stringify({
      models: [
        { id: 'm1', label: '参考实现', provider: 'mock', model: 'mock', params: { passRate: 1 } },
        { id: 'm2', label: '弱模型', provider: 'mock', model: 'mock', params: { passRate: 0.4 } },
      ],
      run: { concurrency: 2, temperature: 0 },
    }),
    'utf8',
  )

  const server = await startConsole({
    port: 0,
    configPath,
    webDir: WEB_DIR,
    outputDir: path.join(dir, 'reports'),
  })
  const addr = server.address()
  const port = addr && typeof addr === 'object' ? addr.port : 0

  return {
    server,
    base: `http://127.0.0.1:${port}`,
    dir,
    configPath,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
      }),
  }
}

const json = async (res: Response) => ({ status: res.status, body: await res.json() })

test('控制台：页面可打开', async () => {
  const ctx = await boot()
  try {
    const res = await fetch(`${ctx.base}/`)
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type') ?? '', /text\/html/)
    const html = await res.text()
    assert.ok(html.includes('控制台'), '页面应包含标题')
    assert.ok(html.includes('/assets/console.js'), '页面应加载控制台脚本')
    for (const [asset, type] of [['admin.css', 'text/css'], ['admin.js', 'text/javascript'], ['console.js', 'text/javascript'], ['selection.js', 'text/javascript'], ['compare.js', 'text/javascript'], ['run-picker.js', 'text/javascript']]) {
      const assetRes = await fetch(`${ctx.base}/assets/${asset}`)
      assert.equal(assetRes.status, 200)
      assert.equal(assetRes.headers.get('content-type'), type + '; charset=utf-8')
      assert.equal(assetRes.headers.get('cache-control'), 'no-store')
      assert.equal(assetRes.headers.get('x-content-type-options'), 'nosniff')
      const content = await assetRes.text()
      assert.ok(content.length > 0)
      if (asset === 'console.js') assert.ok(content.includes('/api/state'), '脚本应调用 API')
      if (asset.endsWith('.js')) assert.doesNotThrow(() => new Function(content), '脚本语法应有效')
    }
    for (const page of ['/selection', '/compare']) {
      const pageRes = await fetch(ctx.base + page)
      assert.equal(pageRes.status, 200)
      const pageHtml = await pageRes.text()
      assert.equal(pageHtml, html, '分析页深链接应使用相同应用文档，支持刷新与页内返回')
      assert.ok(pageHtml.includes('data-view="selection"'))
      assert.ok(pageHtml.includes('data-view="compare"'))
    }
    for (const asset of ['/assets/unknown.js', '/assets/../config/models.json', '/assets/%2e%2e%2fconfig%2fmodels.json', '/assets/constructor']) {
      assert.equal((await fetch(ctx.base + asset)).status, 404, '只应提供明确允许的界面资源')
    }
  } finally {
    await ctx.close()
    await rm(ctx.dir, { recursive: true, force: true })
  }
})

test('控制台：读取配置（密钥不回传明文）', async () => {
  const ctx = await boot()
  try {
    const { status, body } = await json(await fetch(`${ctx.base}/api/state`))
    assert.equal(status, 200)
    assert.equal(body.models.length, 2)
    assert.equal(body.tasks.total >= 35, true)
    assert.equal(body.models[0].label, '参考实现')
    assert.equal(body.dimensions.length, 5)
    // mock 模型无密钥
    assert.equal(body.models[0].keySource, 'none')
    assert.ok(!JSON.stringify(body).includes('apiKey'), '不应回传 apiKey 字段')
  } finally {
    await ctx.close()
    await rm(ctx.dir, { recursive: true, force: true })
  }
})

test('控制台：增删改模型会写回配置文件', async () => {
  const ctx = await boot()
  try {
    const created = await json(
      await fetch(`${ctx.base}/api/models`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ label: '新模型', provider: 'openai', model: 'gpt-x', baseUrl: 'https://x/v1', apiKey: 'sk-secret-1234' }),
      }),
    )
    assert.equal(created.status, 200)
    assert.equal(created.body.models.length, 3)

    const added = created.body.models.find((m: { label: string }) => m.label === '新模型')
    assert.ok(added, '应新增模型')
    assert.equal(added.keySource, 'inline')
    assert.equal(added.keyHint, '••••1234', '密钥只回传尾号')
    assert.ok(!JSON.stringify(created.body).includes('sk-secret'), '不得回传明文密钥')

    // 修改
    const updated = await json(
      await fetch(`${ctx.base}/api/models/${encodeURIComponent(added.id)}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ label: '改名了', model: 'gpt-y' }),
      }),
    )
    assert.equal(updated.body.models.find((m: { id: string }) => m.id === added.id).label, '改名了')

    // 留空 apiKey 不应清空已保存的密钥
    const again = await json(
      await fetch(`${ctx.base}/api/models/${encodeURIComponent(added.id)}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ label: '改名了', model: 'gpt-y', apiKey: '' }),
      }),
    )
    const kept = again.body.models.find((m: { id: string }) => m.id === added.id)
    assert.equal(kept.keySource, 'inline', '空字符串应视为不修改')

    // 删除
    const dropped = await json(
      await fetch(`${ctx.base}/api/models/${encodeURIComponent(added.id)}`, { method: 'DELETE' }),
    )
    assert.equal(dropped.body.models.length, 2)
  } finally {
    await ctx.close()
    await rm(ctx.dir, { recursive: true, force: true })
  }
})

test('控制台：试连 mock 模型可用', async () => {
  const ctx = await boot()
  try {
    const { body } = await json(
      await fetch(`${ctx.base}/api/probe`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'm1', provider: 'mock', model: 'mock' }),
      }),
    )
    assert.equal(body.ok, true)
    assert.equal(typeof body.latencyMs, 'number')
  } finally {
    await ctx.close()
    await rm(ctx.dir, { recursive: true, force: true })
  }
})

test('控制台：试连失败会给出可读错误', async () => {
  const ctx = await boot()
  try {
    const { body } = await json(
      await fetch(`${ctx.base}/api/probe`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          provider: 'openai',
          model: 'x',
          baseUrl: 'http://127.0.0.1:1/v1',
          apiKey: 'k',
        }),
      }),
    )
    assert.equal(body.ok, false)
    assert.match(body.error, /ECONNREFUSED|网络错误|超时/)
  } finally {
    await ctx.close()
    await rm(ctx.dir, { recursive: true, force: true })
  }
})

test('控制台：从网页发起评测并产出可访问的报告', async () => {
  const ctx = await boot()
  try {
    const started = await json(
      await fetch(`${ctx.base}/api/run`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ modelIds: ['m1', 'm2'], dimensions: ['reasoning'], concurrency: 2 }),
      }),
    )
    assert.equal(started.status, 202)
    assert.equal(started.body.started, true)

    // 轮询直到结束
    let payload: any = null
    for (let i = 0; i < 120; i++) {
      payload = (await json(await fetch(`${ctx.base}/api/run`))).body
      if (payload.status !== 'running') break
      await new Promise((r) => setTimeout(r, 50))
    }

    assert.equal(payload.status, 'done', `运行未完成：${JSON.stringify(payload).slice(0, 200)}`)
    const reasoningCount = selectTasks({ dimensions: ['reasoning'] }).length
    assert.equal(payload.done, 2 * reasoningCount, `2 个模型 × ${reasoningCount} 道推理题`)
    assert.equal(payload.summary.length, 2)
    assert.ok(payload.events.length > 0)
    assert.ok(payload.events.length <= 300, '服务端只缓冲最近 300 条')
    const log = await fetch(`${ctx.base}${payload.logUrl}`)
    assert.equal(log.status, 200)
    const allEvents = (await log.text()).trim().split('\n').map(line => JSON.parse(line))
    assert.equal(allEvents.length, payload.eventCount)
    assert.equal(allEvents[0].kind, 'attempt_start')
    assert.equal(allEvents.at(-1).kind, 'attempt_end')
    const cursor = await (await fetch(`${ctx.base}/api/run?after=${payload.eventCount}&runId=${payload.runId}`)).json()
    assert.deepEqual(cursor.events, [], '重复轮询不再传输已读日志')
    const otherRun = await (await fetch(`${ctx.base}/api/run?after=${payload.eventCount}&runId=old-run`)).json()
    assert.ok(otherRun.events.length > 0, '新运行不能沿用旧游标')
    const historyWithLog = await (await fetch(`${ctx.base}/api/runs`)).json()
    assert.equal(historyWithLog.runs.find((run: any) => run.runId === payload.runId).logUrl, payload.logUrl)

    const ref = payload.summary.find((s: any) => s.modelId === 'm1')
    assert.equal(ref.passed, reasoningCount, '参考实现应全对')

    assert.ok(payload.reportUrl, '应给出报告地址')
    const report = await fetch(`${ctx.base}${payload.reportUrl}`)
    assert.equal(report.status, 200)
    const html = await report.text()
    assert.ok(html.includes('本次结果与证据'))
    assert.ok(html.includes('人工复核'))
    const reviewUrl = `${ctx.base}/api/runs/${payload.runId}/reviews`
    const selectionPage = await fetch(`${ctx.base}/selection`)
    assert.equal(selectionPage.status, 200)
    assert.ok((await selectionPage.text()).includes('你更看重什么'))
    const selection = await json(await fetch(`${ctx.base}/api/runs/${payload.runId}/selection`))
    assert.equal(selection.status, 200)
    assert.equal(selection.body.models.length, 2)
    const invalid = await json(await fetch(reviewUrl, { method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ modelId: 'm1', taskId: 'missing', attempt: 0, verdict: 'correct', reason: 'test', scoringVersion: 'v1' }) }))
    assert.equal(invalid.status, 400)
    const taskId = selectTasks({ dimensions: ['reasoning'] })[0].id
    const malformed = await json(await fetch(reviewUrl, { method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ modelId: 'm1', taskId, attempt: '0', verdict: 'correct', reason: ['not text'], scoringVersion: 'v1' }) }))
    assert.equal(malformed.status, 400)
    const saved = await json(await fetch(reviewUrl, { method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ modelId: 'm1', taskId, attempt: 0, verdict: 'correct', reason: 'Evidence agrees', reasonCode: 'requirements_met', referenceAnswer: 'Expected answer', scoringVersion: 'v1' }) }))
    assert.equal(saved.status, 200)
    assert.equal(saved.body.reviews.length, 1)
    const concurrent = await Promise.all(selectTasks({ dimensions: ['reasoning'] }).slice(1, 9).map(task =>
      fetch(reviewUrl, { method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ modelId: 'm1', taskId: task.id, attempt: 0, verdict: 'disputed', reason: 'Needs review', scoringVersion: 'v1' }) })))
    assert.ok(concurrent.every(response => response.status === 200))
    const loaded = await json(await fetch(reviewUrl))
    assert.equal(loaded.body.reviews[0].referenceAnswer, 'Expected answer')
    assert.equal(loaded.body.reviews[0].reasonCode, 'requirements_met')
    assert.equal(loaded.body.reviews.length, 9)
    assert.equal(JSON.parse(await readFile(path.join(ctx.dir, 'reports', payload.runId, 'human-reviews.json'), 'utf8')).length, 9)
    const audit = await json(await fetch(`${ctx.base}/api/runs/${payload.runId}/review-audit`))
    assert.equal(audit.status, 200)
    assert.equal(audit.body.summary.reviewed, 9)
    assert.equal(audit.body.summary.comparable, 1)
    assert.ok(html.includes('模型能力评测台'), '报告内容正确')

    // 所有模型的结果都在同一份报告中，不再拆分单模型报告
    const reportFiles = payload.files.filter((f: any) => f.url.endsWith('.html'))
    assert.equal(reportFiles.length, 1, '只应生成一份完整报告')
    assert.equal(reportFiles[0].url, payload.reportUrl)
    assert.ok(html.includes('弱模型'), '完整报告应包含全部模型的结果')
  } finally {
    await ctx.close()
    await rm(ctx.dir, { recursive: true, force: true })
  }
})

test('控制台：并发运行会被拒绝', async () => {
  const ctx = await boot()
  try {
    const body = JSON.stringify({ modelIds: ['m1'], dimensions: ['reasoning'] })
    const first = await fetch(`${ctx.base}/api/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    })
    assert.equal(first.status, 202)

    const second = await fetch(`${ctx.base}/api/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    })
    assert.equal(second.status, 409, '运行中应拒绝新的评测')

    // 等它跑完，避免影响后续
    for (let i = 0; i < 120; i++) {
      const p = await (await fetch(`${ctx.base}/api/run`)).json()
      if (p.status !== 'running') break
      await new Promise((r) => setTimeout(r, 50))
    }
  } finally {
    await ctx.close()
    await rm(ctx.dir, { recursive: true, force: true })
  }
})

test('控制台：拒绝非本机 Host（防 DNS rebinding）', async () => {
  const ctx = await boot()
  try {
    const port = new URL(ctx.base).port
    const status = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        { host: '127.0.0.1', port: Number(port), path: '/api/state', headers: { host: 'evil.example.com' } },
        (res) => {
          res.resume()
          resolve(res.statusCode ?? 0)
        },
      )
      req.on('error', reject)
      req.end()
    })
    assert.equal(status, 403)
  } finally {
    await ctx.close()
    await rm(ctx.dir, { recursive: true, force: true })
  }
})

test('控制台：缺少密钥时给出明确错误而不是静默发请求', async () => {
  const ctx = await boot()
  try {
    // 加一个需要密钥但没给密钥的模型
    const created = await json(
      await fetch(`${ctx.base}/api/models`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ label: '没Key', provider: 'openai', model: 'x', baseUrl: 'https://x/v1' }),
      }),
    )
    const id = created.body.models.find((m: { label: string }) => m.label === '没Key').id

    const run = await json(
      await fetch(`${ctx.base}/api/run`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ modelIds: [id], dimensions: ['reasoning'] }),
      }),
    )
    assert.equal(run.status, 400)
    assert.match(run.body.error, /API Key/)
  } finally {
    await ctx.close()
    await rm(ctx.dir, { recursive: true, force: true })
  }
})

test('控制台：拒绝跨来源及非 JSON 写入，允许同源操作', async () => {
  const ctx = await boot()
  try {
    const original = await readFile(ctx.configPath, 'utf8')
    for (const origin of ['https://evil.example', 'null', 'http://localhost:9999']) {
      for (const route of ['/api/models', '/api/discover', '/api/probe', '/api/run/stop']) {
        const response = await fetch(ctx.base + route, {
          method: 'POST', headers: { origin, 'content-type': 'text/plain' }, body: '{}',
        })
        assert.equal(response.status, 403)
      }
    }
    assert.equal((await fetch(ctx.base + '/api/models', {
      method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}',
    })).status, 415)
    assert.equal(await readFile(ctx.configPath, 'utf8'), original)
    const response = await fetch(ctx.base + '/api/models', {
      method: 'POST', headers: { origin: ctx.base, 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ provider: 'mock', model: 'same-origin', label: 'same-origin' }),
    })
    assert.equal(response.status, 200)
  } finally {
    await ctx.close()
    await rm(ctx.dir, { recursive: true, force: true })
  }
})

test('控制台：已存密钥不能被试连或模型列表请求转发至新端点', async () => {
  const ctx = await boot()
  const received: string[] = []
  const upstream = http.createServer((req, res) => {
    received.push(String(req.headers.authorization))
    req.resume()
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ id: 'test' }], choices: [{ message: { content: '可用' } }] }))
  })
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  const addr = upstream.address()
  assert.ok(addr && typeof addr === 'object')
  const baseUrl = `http://127.0.0.1:${addr.port}/v1`
  try {
    await writeFile(ctx.configPath, JSON.stringify({ models: [{
      id: 'stored', label: 'Stored', model: 'test', provider: 'openai', baseUrl, apiKey: 'audit-dummy-secret',
    }] }))
    for (const route of ['/api/discover', '/api/probe']) {
      for (const changes of [{ baseUrl: baseUrl + '/other' }, { provider: 'anthropic' }]) {
        const response = await fetch(ctx.base + route, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: 'stored', provider: 'openai', ...changes }),
        })
        const body = await response.json()
        assert.match(body.error, /重新填写 API Key/)
      }
      assert.equal(received.length, 0, '拦截请求不能携带已存密钥发往上游')
    }
    for (const route of ['/api/discover', '/api/probe']) {
      const response = await fetch(ctx.base + route, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'stored', provider: 'openai', baseUrl: baseUrl + '/' }),
      })
      assert.equal((await response.json()).error, undefined, '原端点仍可复用已存密钥')
    }
    assert.deepEqual(received, ['Bearer audit-dummy-secret', 'Bearer audit-dummy-secret'])
    const response = await fetch(ctx.base + '/api/discover', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'stored', provider: 'openai', baseUrl: baseUrl + '/other', apiKey: 'new-dummy-key' }),
    })
    assert.equal((await response.json()).error, undefined)
    assert.equal(received[2], 'Bearer new-dummy-key', '显式提供的新密钥可用于新端点')
  } finally {
    await ctx.close()
    upstream.closeAllConnections()
    await new Promise<void>((resolve) => upstream.close(() => resolve()))
    await rm(ctx.dir, { recursive: true, force: true })
  }
})

test('控制台：自定义输出目录的重复采样报告可访问，完成进度为 100%', async () => {
  const ctx = await boot()
  try {
    const raw = JSON.parse(await readFile(ctx.configPath, 'utf8'))
    raw.run.outputDir = path.join(ctx.dir, 'custom-reports')
    await writeFile(ctx.configPath, JSON.stringify(raw))
    for (const repeat of [0, -1, 1.5, 'bad']) {
      const response = await fetch(ctx.base + '/api/run', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ modelIds: ['m1'], dimensions: ['reasoning'], repeat }),
      })
      assert.equal(response.status, 400)
    }
    const started = await fetch(ctx.base + '/api/run', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ modelIds: ['m1'], dimensions: ['reasoning'], repeat: 2 }),
    })
    assert.equal(started.status, 202)
    let payload: any
    for (let i = 0; i < 120; i++) {
      payload = await (await fetch(ctx.base + '/api/run')).json()
      if (payload.status !== 'running') break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(payload.status, 'done')
    assert.equal(payload.total, selectTasks({ dimensions: ['reasoning'] }).length * 2)
    assert.equal(payload.done, payload.total)
    const state = await (await fetch(ctx.base + '/api/state')).json()
    assert.equal(state.outputDir, raw.run.outputDir)
    for (const file of payload.files) assert.equal((await fetch(ctx.base + file.url)).status, 200)
    const saved = JSON.parse(await readFile(path.join(raw.run.outputDir, payload.runId, 'results.json'), 'utf8'))
    assert.equal(saved.config.repeat, 2)
    const analysis = await (await fetch(`${ctx.base}/runs/${payload.runId}/analysis.json`)).json()
    assert.equal(analysis.models[0].attempts, payload.total)
    const history = await (await fetch(ctx.base + '/api/runs')).json()
    assert.equal(history.runs[0].runId, payload.runId)
    assert.equal(history.runs[0].mock, true)
  } finally {
    await ctx.close()
    await rm(ctx.dir, { recursive: true, force: true })
  }
})

test('控制台：快速方案与自定义种子进入运行快照，错误参数被拒绝', async () => {
  const ctx = await boot()
  try {
    for (const changes of [{ profile: 'unknown' }, { seed: 1.5 }, { concurrency: 0 }, { maxTokens: -1 }, { temperature: 'NaN' }]) {
      const response = await fetch(ctx.base + '/api/run', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ modelIds: ['m1'], ...changes }),
      })
      assert.equal(response.status, 400)
    }
    const started = await fetch(ctx.base + '/api/run', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ modelIds: ['m1'], profile: 'quick', seed: 777, maxTokens: 2048 }),
    })
    assert.equal(started.status, 202)
    let state: any
    for (let i = 0; i < 120; i++) {
      state = await (await fetch(ctx.base + '/api/run')).json()
      if (state.status !== 'running') break
      await new Promise((r) => setTimeout(r, 50))
    }
    assert.equal(state.status, 'done')
    assert.equal(state.total, 10)
    const saved = await (await fetch(`${ctx.base}/runs/${state.runId}/results.json`)).json()
    assert.equal(saved.config.seed, 777)
    assert.equal(saved.config.profile, 'quick')
    assert.equal(saved.config.maxTokens, 2048)
    assert.equal(saved.config.plannedTaskIds.length, 10)
  } finally {
    await ctx.close()
    await rm(ctx.dir, { recursive: true, force: true })
  }
})

test('控制台：预检返回统一预算且不启动评测，拒绝非法预算',async()=>{
 const ctx=await boot()
 try{
  const request=async(body:unknown)=>json(await fetch(ctx.base+'/api/preflight',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}))
  const good=await request({modelIds:['m1'],profile:'quick',requestTimeoutMs:1000,taskTimeoutMs:2000,maxRetries:0,maxTokens:512})
  assert.equal(good.status,200);assert.equal(good.body.budgets[0].maxRetries,0);assert.equal(good.body.budgets[0].requestTimeoutMs,1000)
  const bad=await request({modelIds:['m1'],maxRetries:-1});assert.equal(bad.status,400)
  const status=await (await fetch(ctx.base+'/api/run')).json();assert.ok(!status || status.status!=='running')
 }finally{await ctx.close();await rm(ctx.dir,{recursive:true,force:true})}
})

test('第二轮：留出与多种子预检、比较接口路径校验',async()=>{
 const ctx=await boot();try{
 const state=await(await fetch(ctx.base+'/api/state')).json();assert.equal(state.tasks.profiles.holdout.total,7)
 const r=await fetch(ctx.base+'/api/preflight',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({modelIds:['m1'],profile:'holdout',seeds:[11,22,33]})});const body=await r.json();assert.equal(r.status,200);assert.equal(body.samples,19)
 assert.equal((await fetch(ctx.base+'/api/compare?before=../../config&after=x')).status,400)
 assert.equal((await fetch(ctx.base+'/compare')).status,200)
 }finally{await ctx.close();await rm(ctx.dir,{recursive:true,force:true})}
})

test('第三轮：价格配置保存并返回，项目预检不调用模型',async()=>{
 const ctx=await boot();try{
 const r=await fetch(ctx.base+'/api/models/m1',{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({pricing:{currency:'CNY',inputPerMillion:2,outputPerMillion:5}})});assert.equal(r.status,200)
 const state=await(await fetch(ctx.base+'/api/state')).json();assert.equal(state.models[0].pricing.inputPerMillion,2);assert.equal(state.tasks.profiles.project.total,4)
 const p=await fetch(ctx.base+'/api/preflight',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({modelIds:['m1'],profile:'project'})});assert.equal(p.status,200);assert.equal((await p.json()).samples,4)
 const html=await(await fetch(ctx.base+'/')).text();assert.ok(html.includes('id="f-price-in"'));assert.ok(html.includes('id="f-price-out"'))
 }finally{await ctx.close();await rm(ctx.dir,{recursive:true,force:true})}
})

test('配置：并发事务不丢更新，读者只看到完整 JSON，失败后可继续保存', async () => {
  const ctx = await boot()
  try {
    let reading = true
    const reader = (async () => { while (reading) JSON.parse(await readFile(ctx.configPath, 'utf8')) })()
    try {
      const writes = await Promise.allSettled(Array.from({ length: 20 }, (_, i) => updateRawConfig(ctx.configPath, async raw => {
        await new Promise(resolve => setImmediate(resolve))
        raw.models!.push({ id: `parallel-${i}`, label: `parallel-${i}`, provider: 'mock', model: 'mock' })
      })))
      for (const write of writes) if (write.status === 'rejected') throw write.reason
    } finally { reading = false; await reader }
    assert.equal((await readRawConfig(ctx.configPath)).models!.length, 22)
    const original = await readFile(ctx.configPath, 'utf8')
    await assert.rejects(updateRawConfig(ctx.configPath, raw => { raw.models = []; throw Error('cancel save') }), /cancel save/)
    assert.equal(await readFile(ctx.configPath, 'utf8'), original)
    await updateRawConfig(ctx.configPath, raw => { raw.run!.seed = 123 })
    assert.equal((await readRawConfig(ctx.configPath)).run!.seed, 123)
    assert.deepEqual(await readdir(path.dirname(ctx.configPath)), ['models.json'])
    const blocked = path.join(ctx.dir, 'blocked.json')
    await mkdir(blocked)
    await assert.rejects(writeRawConfig(blocked, { models: [] }))
    assert.equal((await readdir(ctx.dir)).some(file => file.endsWith('.tmp')), false, '替换失败后应清理临时文件')
  } finally { await ctx.close(); await rm(ctx.dir, { recursive: true, force: true }) }
})

test('模板：增改删、持久化、参数校验与并发模型保存互不覆盖', async () => {
  const ctx = await boot()
  const request = (route: string, method: string, body?: unknown) => fetch(ctx.base + route, {
    method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  }).then(json)
  const plan = { modelIds: ['m1'], dimensions: ['reasoning'], profile: 'quick', seeds: [11, 22], repeat: 4,
    concurrency: 2, maxTokens: 2048, maxRetries: 0, requestTimeoutMs: 1500, taskTimeoutMs: 3000,
    apiKey: 'must-not-persist', baseUrl: 'must-not-persist', models: [{ apiKey: 'must-not-persist' }] }
  try {
    const [created, ...models] = await Promise.all([
      request('/api/presets', 'POST', { name: '日常检查', plan }),
      ...Array.from({ length: 8 }, (_, i) => request('/api/models', 'POST', { label: '并发模型', model: `mock-${i}`, provider: 'mock' })),
    ])
    assert.equal(created.status, 200)
    assert.ok(models.every(r => r.status === 200))
    const stored = await readRawConfig(ctx.configPath)
    assert.equal(stored.models!.length, 10)
    assert.equal(new Set(stored.models!.map(m => m.id)).size, 10)
    assert.equal(stored.presets!.length, 1)
    assert.equal(JSON.stringify(stored).includes('must-not-persist'), false)
    const id = created.body.preset.id
    const updated = await request('/api/presets/' + id, 'PUT', { name: '稳定性检查', plan: { ...plan, repeat: 6 } })
    assert.equal(updated.body.preset.plan.repeat, 6)
    assert.equal(updated.body.preset.createdAt, created.body.preset.createdAt)
    assert.deepEqual((await request('/api/presets', 'GET')).body.presets, (await readRawConfig(ctx.configPath)).presets)
    assert.equal((await request('/api/presets', 'POST', { name: '稳定性检查', plan })).status, 409)
    for (const changes of [{ repeat: 0 }, { dimensions: [] }, { modelIds: ['m1', 'gone'] }, { seeds: [1, 1] }, { concurrency: 33 }, { maxTokens: null }, { taskIds: ['missing-task'] }]) {
      assert.equal((await request('/api/presets', 'POST', { name: '无效模板', plan: { ...plan, ...changes } })).status, 400)
    }
    assert.equal((await request('/api/presets/not-found', 'PUT', { name: 'missing', plan })).status, 404)
    await request('/api/models/m1', 'DELETE')
    assert.deepEqual((await request('/api/presets', 'GET')).body.presets[0].plan.modelIds, ['m1'], '模型删除后保留模板引用，由界面明确提示')
    assert.equal((await request('/api/run', 'POST', plan)).status, 400, '不应默默跳过缺失模型')
    assert.equal((await request('/api/presets/' + id, 'DELETE')).body.presets.length, 0)
    assert.deepEqual(await readdir(path.dirname(ctx.configPath)), ['models.json'])
  } finally { await ctx.close(); await rm(ctx.dir, { recursive: true, force: true }) }
})

test('测试计划：清空多种子与指定题目后，不隐式继承 CLI 的筛选', () => {
  const plan = normalizePlan({ modelIds: ['m1'], seed: 777 }, { seeds: [11, 22], taskIds: ['rsn-001'], dimensions: ['reasoning'], concurrency: 2 })
  assert.equal(plan.seeds, undefined)
  assert.equal(plan.taskIds, undefined)
  assert.equal(plan.dimensions, undefined)
  assert.equal(plan.seed, 777)
  assert.equal(plan.concurrency, 2)
  const custom = normalizePlan({ modelIds: ['m1'], profile: 'quick', taskIds: ['rsn-003', 'rsn-004', 'rsn-005'] })
  assert.deepEqual(selectTasks(custom).map(t => t.id), ['rsn-003', 'rsn-004'], 'CLI 快速方案先筛选指定题，再取每个维度前两题')
})

test('启动防重：较早的慢请求不能越过运行锁，同一请求重试不重复调用模型', async () => {
  const ctx = await boot()
  let release!: () => void, entered!: () => void, calls = 0
  const held = new Promise<void>(resolve => { release = resolve })
  const received = new Promise<void>(resolve => { entered = resolve })
  const upstream = http.createServer(async (req, res) => {
    calls++; req.resume(); entered(); await held
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ message: { content: '1910' }, done: true }))
  })
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve))
  const address = upstream.address() as { port: number }
  const body = { modelIds: ['m1'], dimensions: ['reasoning'], taskIds: ['rsn-001'], requestId: 'start-once', maxRetries: 0 }
  const start = (input: unknown) => fetch(ctx.base + '/api/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) }).then(json)
  let slow: http.ClientRequest | undefined
  try {
    await updateRawConfig(ctx.configPath, raw => { raw.models![0].provider = 'ollama'; raw.models![0].baseUrl = `http://127.0.0.1:${address.port}` })
    let resolveSlow!: (value: number) => void
    const slowResult = new Promise<number>(resolve => { resolveSlow = resolve })
    const slowArrived = new Promise<void>(resolve => ctx.server.once('request', () => resolve()))
    slow = http.request(new URL('/api/run', ctx.base), { method: 'POST', headers: { 'content-type': 'application/json' } }, res => { res.resume(); resolveSlow(res.statusCode!) })
    slow.write('{"modelIds":["m1"],')
    await slowArrived
    assert.equal((await start(body)).status, 202)
    await received
    slow.end('"dimensions":["reasoning"],"taskIds":["rsn-001"]}')
    assert.equal(await slowResult, 409)
    const duplicate = await start(body)
    assert.equal(duplicate.status, 202); assert.equal(duplicate.body.reused, true)
    assert.equal((await start({ ...body, repeat: 2 })).status, 409)
    const starts = await Promise.all(Array.from({ length: 8 }, (_, i) => start({ ...body, requestId: `other-${i}` })))
    assert.ok(starts.every(r => r.status === 409))
    assert.equal(calls, 1)
    release()
    let status
    for (let i = 0; i < 120; i++) {
      status = await (await fetch(ctx.base + '/api/run')).json()
      if (status.status !== 'running') break
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    assert.equal(status.status, 'done')
    assert.equal((await start(body)).body.reused, true, '完成后重发同一请求也不能再次计费')
    assert.equal(calls, 1)
    assert.equal((await start({ ...body, repeat: 0, requestId: 'invalid' })).status, 400)
    assert.equal((await start({ ...body, requestId: 'valid-after-invalid' })).status, 202)
    for (let i = 0; i < 120; i++) {
      if ((await (await fetch(ctx.base + '/api/run')).json()).status !== 'running') break
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    assert.equal(calls, 2)
  } finally {
    release(); slow?.destroy(); await ctx.close(); upstream.closeAllConnections()
    await new Promise<void>(resolve => upstream.close(() => resolve()))
    await rm(ctx.dir, { recursive: true, force: true })
  }
})

test('历史：超过 12 条的分页、全量搜索、日期与模型筛选，损坏目录不占页，复制保留条件', async () => {
  const ctx = await boot()
  const root = path.join(ctx.dir, 'reports')
  const read = (query = '') => fetch(ctx.base + '/api/runs' + query).then(json)
  try {
    await mkdir(root, { recursive: true })
    for (let i = 1; i <= 28; i++) {
      const id = `202611${String(i).padStart(2, '0')}-120000`, dir = path.join(root, id)
      await mkdir(dir)
      await writeFile(path.join(dir, 'results.json'), JSON.stringify({
        runId: id, startedAt: `2026-11-${String(i).padStart(2, '0')}T12:00:00+08:00`, tasks: [{ id: 'rsn-001' }],
        config: { profile: 'full', models: [{ id: i === 1 ? 'older' : 'm1', apiKey: 'must-not-return' }], taskIds: ['rsn-001'],
          dimensions: ['reasoning'], seeds: [3, 5], seed: 3, repeat: 5, concurrency: 2, maxTokens: 512, maxRetries: 0 },
        models: [{ modelId: i === 1 ? 'older' : 'm1', label: i === 1 ? '早期模型' : '参考实现', score: 1, provider: i % 2 ? 'mock' : 'openai' }],
      }))
    }
    await mkdir(path.join(root, '20261201-000000'))
    await writeFile(path.join(root, '20261201-000000', 'results.json'), '{broken')
    const first = await read()
    assert.equal(first.body.total, 28); assert.equal(first.body.runs.length, 12); assert.equal(first.body.pages, 3)
    const second = await read('?page=2'), third = await read('?page=3')
    assert.equal(second.body.runs.length, 12); assert.equal(third.body.runs.length, 4)
    assert.equal(new Set([...first.body.runs, ...second.body.runs, ...third.body.runs].map(r => r.runId)).size, 28)
    assert.equal((await read('?q=' + encodeURIComponent('早期模型'))).body.runs[0].runId, '20261101-120000')
    assert.equal((await read('?model=older')).body.total, 1)
    assert.equal((await read('?selected=20261101-120000')).body.selectedRuns[0].runId, '20261101-120000', '旧选择可跨页保留')
    assert.equal((await read('?source=real')).body.total, 14)
    assert.equal((await read('?from=2026-11-10&to=2026-11-12')).body.total, 3)
    assert.equal((await read('?page=999')).body.page, 3)
    assert.equal((await read('?q=does-not-exist')).body.pages, 1)
    for (const query of ['?page=0', '?pageSize=101', '?pageSize=NaN', '?from=2026-02-30', '?from=2026-11-12&to=2026-11-01', '?source=bad']) {
      assert.equal((await read(query)).status, 400)
    }
    const copied = await (await fetch(ctx.base + '/api/runs/20261101-120000/plan')).json()
    assert.deepEqual(copied.plan.modelIds, ['older']); assert.deepEqual(copied.plan.taskIds, ['rsn-001'])
    assert.deepEqual(copied.plan.seeds, [3, 5]); assert.equal(copied.plan.repeat, 5); assert.equal(copied.plan.maxRetries, 0)
    assert.equal(JSON.stringify(copied).includes('must-not-return'), false)
    // 索引缓存随内容修改或目录删除刷新。
    const latest = path.join(root, '20261128-120000', 'results.json')
    const report = JSON.parse(await readFile(latest, 'utf8')); report.models[0].label = '更新后的模型名'
    await writeFile(latest, JSON.stringify(report))
    assert.equal((await read('?q=' + encodeURIComponent('更新后的模型名'))).body.total, 1)
    await rm(path.join(root, '20261128-120000'), { recursive: true })
    assert.equal((await read()).body.total, 27)
  } finally { await ctx.close(); await rm(ctx.dir, { recursive: true, force: true }) }
})
