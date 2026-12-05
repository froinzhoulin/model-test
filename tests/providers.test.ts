import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { AnthropicClient } from '../src/providers/anthropic.ts'
import { OllamaClient } from '../src/providers/ollama.ts'
import { OpenAICompatibleClient } from '../src/providers/openai.ts'
import { postJson } from '../src/providers/http.ts'
import type { ChatMessage, ToolSpec } from '../src/providers/types.ts'
import { runEvaluation } from '../src/runner.ts'
import { selectTasks } from '../src/tasks/index.ts'
import type { RunConfig } from '../src/types.ts'

/**
 * 用本地 HTTP 桩验证三个适配器的协议映射。
 * 没有真实 API Key 也能确认：路径、鉴权头、请求体字段、响应解析、工具往返。
 */

interface Captured {
  path: string
  headers: http.IncomingHttpHeaders
  body: Record<string, any>
}

let server: http.Server
let base = ''
const captured: Captured[] = []
let retryHits = 0

const TOOL: ToolSpec = {
  name: 'search_order',
  description: '查订单',
  parameters: { type: 'object', properties: { order_id: { type: 'string' } }, required: ['order_id'] },
}

const CONVERSATION: ChatMessage[] = [
  { role: 'system', content: '你是助手' },
  { role: 'user', content: '查订单 SO-1' },
]

before(async () => {
  server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => (raw += chunk))
    req.on('end', () => {
      let body: Record<string, any> = {}
      try {
        body = raw ? JSON.parse(raw) : {}
      } catch {
        body = { _raw: raw }
      }
      captured.push({ path: req.url ?? '', headers: req.headers, body })

      const url = req.url ?? ''
      const send = (code: number, payload: unknown) => {
        res.writeHead(code, { 'content-type': 'application/json' })
        res.end(JSON.stringify(payload))
      }

      if (url.startsWith('/status/')) {
        return send(Number(url.split('/')[2]), { error: 'test status' })
      }
      if (url === '/invalid-json') {
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end('invalid json')
      }

      if (url.startsWith('/retry/')) {
        retryHits++
        if (retryHits === 1) return send(500, { error: 'boom' })
        return send(200, {
          choices: [{ message: { content: '重试成功' } }],
          usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
        })
      }

      if (url.startsWith('/slow/')) {
        // 不响应，用于验证客户端超时
        return
      }

      if (url.endsWith('/v1/messages')) {
        return send(200, {
          content: [
            { type: 'thinking', thinking: '先查询订单，再核对状态。', signature: 'opaque-signature' },
            { type: 'redacted_thinking', data: 'encrypted-thinking' },
            { type: 'text', text: '正在查询' },
            { type: 'tool_use', id: 'toolu_1', name: 'search_order', input: { order_id: 'SO-1' } },
          ],
          usage: { input_tokens: 11, output_tokens: 7 },
        })
      }

      if (url.endsWith('/api/chat')) {
        return send(200, {
          message: {
            thinking: '需要查询订单状态。',
            content: '这是回答',
            tool_calls: [{ function: { name: 'search_order', arguments: { order_id: 'SO-9' } } }],
          },
          prompt_eval_count: 5,
          eval_count: 6,
        })
      }

      if (url.endsWith('/chat/completions')) {
        return send(200, {
          choices: [
            {
              message: {
                content: '这是回答',
                tool_calls: [
                  {
                    id: 'call_1',
                    type: 'function',
                    function: { name: 'search_order', arguments: '{"order_id":"SO-7"}' },
                  },
                ],
              },
            },
          ],
          usage: { prompt_tokens: 9, completion_tokens: 5, total_tokens: 14 },
        })
      }

      send(404, { error: 'unknown path' })
    })
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('无法获取测试端口')
  base = `http://127.0.0.1:${address.port}`
})

after(() => {
  server.close()
})

test('OpenAI 兼容：路径、鉴权、请求体与工具解析', async () => {
  captured.length = 0
  const client = new OpenAICompatibleClient({
    id: 'oa',
    label: 'OA',
    provider: 'openai',
    model: 'test-model',
    baseUrl: `${base}/v1`,
    apiKey: 'sk-test',
    params: { top_p: 0.9 },
  })

  const res = await client.chat({ messages: CONVERSATION, tools: [TOOL], temperature: 0, maxTokens: 128 })

  const req = captured[0]
  assert.equal(req.path, '/v1/chat/completions')
  assert.equal(req.headers.authorization, 'Bearer sk-test')
  assert.equal(req.body.model, 'test-model')
  assert.equal(req.body.temperature, 0)
  assert.equal(req.body.max_tokens, 128)
  assert.equal(req.body.top_p, 0.9, 'params 应并入请求体')
  assert.equal(req.body.messages[0].role, 'system')
  assert.equal(req.body.tools[0].type, 'function')
  assert.equal(req.body.tools[0].function.name, 'search_order')

  assert.equal(res.content, '这是回答')
  assert.equal(res.toolCalls.length, 1)
  assert.equal(res.toolCalls[0].name, 'search_order')
  assert.deepEqual(res.toolCalls[0].arguments, { order_id: 'SO-7' }, 'arguments 应被解析成对象')
  assert.equal(res.usage?.totalTokens, 14)
})

test('Anthropic：system 外提、tools 用 input_schema、content block 解析', async () => {
  captured.length = 0
  const client = new AnthropicClient({
    id: 'an',
    label: 'AN',
    provider: 'anthropic',
    model: 'claude-test',
    baseUrl: base,
    apiKey: 'sk-ant',
  })

  const res = await client.chat({ messages: CONVERSATION, tools: [TOOL] })

  const req = captured[0]
  assert.equal(req.path, '/v1/messages')
  assert.equal(req.headers['x-api-key'], 'sk-ant')
  assert.equal(req.headers['anthropic-version'], '2023-06-01')
  assert.equal(req.body.system, '你是助手', 'system 应被提到顶层')
  assert.equal(req.body.messages.length, 1, 'system 不应留在 messages 里')
  assert.equal(req.body.messages[0].role, 'user')
  assert.equal(req.body.tools[0].input_schema.type, 'object', 'Anthropic 用 input_schema')
  assert.ok(typeof req.body.max_tokens === 'number', 'max_tokens 必填')

  assert.equal(res.content, '正在查询')
  assert.equal(res.reasoningContent, '先查询订单，再核对状态。')
  await client.chat({ messages: [...CONVERSATION, { role: 'assistant', content: res.content,
    toolCalls: res.toolCalls, providerContent: res.providerContent },
    { role: 'tool', content: '运输中', toolCallId: 'toolu_1' }] })
  assert.deepEqual(captured[1].body.messages[1].content, res.providerContent, 'thinking 签名与加密块必须原样回传')
  assert.equal(res.toolCalls[0].name, 'search_order')
  assert.deepEqual(res.toolCalls[0].arguments, { order_id: 'SO-1' })
  assert.equal(res.usage?.promptTokens, 11)
  assert.equal(res.usage?.totalTokens, 18)
})

test('Anthropic：tool_result 回到 user 消息且与 tool_use 配对', async () => {
  captured.length = 0
  const client = new AnthropicClient({
    id: 'an',
    label: 'AN',
    provider: 'anthropic',
    model: 'claude-test',
    baseUrl: base,
    apiKey: 'sk-ant',
  })

  await client.chat({
    messages: [
      { role: 'user', content: '查订单' },
      {
        role: 'assistant',
        content: '正在查询',
        toolCalls: [{ id: 'toolu_1', name: 'search_order', arguments: { order_id: 'SO-1' } }],
      },
      { role: 'tool', content: '{"status":"运输中"}', toolCallId: 'toolu_1', toolName: 'search_order' },
    ],
  })

  const body = captured[0].body
  const assistant = body.messages.find((m: any) => m.role === 'assistant')
  const toolUse = assistant.content.find((b: any) => b.type === 'tool_use')
  assert.equal(toolUse.id, 'toolu_1')

  const userWithResult = body.messages.find(
    (m: any) => m.role === 'user' && Array.isArray(m.content) && m.content.some((b: any) => b.type === 'tool_result'),
  )
  assert.ok(userWithResult, '工具结果必须作为 user 消息里的 tool_result 块')
  assert.equal(userWithResult.content[0].tool_use_id, 'toolu_1')
})

test('Ollama：/api/chat、stream=false、工具调用解析', async () => {
  captured.length = 0
  const client = new OllamaClient({
    id: 'ol',
    label: 'OL',
    provider: 'ollama',
    model: 'qwen-test',
    baseUrl: `${base}/`,
  })

  const res = await client.chat({ messages: CONVERSATION, temperature: 0.2, maxTokens: 64 })

  const req = captured[0]
  assert.equal(req.path, '/api/chat')
  assert.equal(req.body.stream, false)
  assert.equal(req.body.options.temperature, 0.2)
  assert.equal(req.body.options.num_predict, 64)
  assert.equal(res.content, '这是回答')
  assert.equal(res.reasoningContent, '需要查询订单状态。')
  await client.chat({ messages: [...CONVERSATION, { role: 'assistant', content: res.content,
    toolCalls: res.toolCalls, reasoningContent: res.reasoningContent }, { role: 'tool', content: '运输中' }] })
  assert.equal(captured[1].body.messages.find((message: any) => message.role === 'assistant').thinking, res.reasoningContent)
  assert.equal(res.toolCalls[0].name, 'search_order')
  assert.deepEqual(res.toolCalls[0].arguments, { order_id: 'SO-9' })
  assert.equal(res.usage?.totalTokens, 11)
})

test('5xx 会按 maxRetries 重试', async () => {
  retryHits = 0
  const client = new OpenAICompatibleClient({
    id: 'rt',
    label: 'RT',
    provider: 'openai',
    model: 'm',
    baseUrl: `${base}/retry/v1`,
    apiKey: 'k',
    maxRetries: 1,
  })

  const res = await client.chat({ messages: [{ role: 'user', content: 'hi' }] })
  assert.equal(res.content, '重试成功')
  assert.equal(retryHits, 2, '应当请求两次')
})

test('超时会中止请求并给出明确错误', async () => {
  const client = new OpenAICompatibleClient({
    id: 'to',
    label: 'TO',
    provider: 'openai',
    model: 'm',
    baseUrl: `${base}/slow/v1`,
    apiKey: 'k',
    timeoutMs: 250,
    maxRetries: 0,
  })

  await assert.rejects(
    () => client.chat({ messages: [{ role: 'user', content: 'hi' }] }),
    /超时/,
  )
})

test('HTTP：4xx、禁用状态重试和无效 JSON 不会重发请求', async () => {
  for (const [route, retryOnStatus] of [
    ['/status/400', true], ['/status/401', true], ['/status/403', true],
    ['/status/429', false], ['/status/500', false], ['/invalid-json', true],
  ] as const) {
    captured.length = 0
    await assert.rejects(() => postJson(`${base}${route}`, {}, {}, {
      timeoutMs: 1000, maxRetries: 2, retryOnStatus,
    }))
    assert.equal(captured.length, 1, `${route} 应当只请求一次`)
  }
})

test('HTTP：429 仍会按配置重试', async () => {
  captured.length = 0
  await assert.rejects(() => postJson(`${base}/status/429`, {}, {}, {
    timeoutMs: 1000, maxRetries: 1,
  }))
  assert.equal(captured.length, 2)
})

test('端到端：runEvaluation 经真实 HTTP 层跑通，温度与 maxTokens 进入请求体', async () => {
  captured.length = 0
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-e2e-'))
  const noop = () => {}
  const silent = { info: noop, success: noop, warn: noop, error: noop, step: noop, plain: noop }

  const config: RunConfig = {
    models: [
      {
        id: 'stub',
        label: 'Stub',
        provider: 'openai',
        model: 'stub-model',
        baseUrl: `${base}/v1`,
        apiKey: 'k',
      },
    ],
    concurrency: 2,
    temperature: 0.7,
    maxTokens: 99,
    outputDir: dir,
    seed: 1,
  }

  const outcome = await runEvaluation({
    config,
    tasks: selectTasks({ taskIds: ['rsn-001', 'rsn-002'] }),
    logger: silent as never,
  })

  assert.equal(captured.length, 2, '两个任务应各发一次请求')
  for (const c of captured) {
    assert.equal(c.body.model, 'stub-model')
    assert.equal(c.body.temperature, 0.7, '命令行/配置的温度应进入请求体')
    assert.equal(c.body.max_tokens, 99)
  }

  assert.equal(outcome.report.results.length, 2)
  assert.equal(outcome.report.models[0].total, 2)
  // 桩返回的是无关文本，这两题应当判错，但不应出现调用失败
  assert.equal(outcome.report.results.filter((r) => r.error).length, 0, '不应有调用失败')
  assert.equal(outcome.report.models[0].errorCount, 0)

  await rm(dir, { recursive: true, force: true })
})
