import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ALL_TASKS } from '../src/tasks/index.ts'
import { CONTEXT_ANSWERS } from '../src/tasks/context.ts'
import type { CheckContext } from '../src/tasks/types.ts'
import type { ToolCall } from '../src/providers/types.ts'
import { renderReport } from '../src/report/html.ts'
import type { RunReport } from '../src/types.ts'
import { runJsTests } from '../src/checkers/codeRunner.ts'
import {
  chineseCountBetween,
  containsNone,
  exactText,
  fail,
  jsonKeysExactly,
  jsonMatches,
  keyValuePairs,
  lineCount,
  matchesRegex,
  normalizedEquals,
  notMatchesRegex,
  pass,
  startsWith,
  wordCountBetween,
} from '../src/checkers/index.ts'
import { extractCode } from '../src/util/text.ts'

/**
 * 审计目标：错误答案绝不能被判满分。
 * 这里每一例都是「模型很可能给出的、但明确错误」的答案。
 */
interface Case {
  id: string
  label: string
  output: string
  toolCalls?: ToolCall[]
}

function ctxFor(c: Case): CheckContext {
  const task = ALL_TASKS.find((t) => t.id === c.id)
  assert.ok(task, `题目不存在: ${c.id}`)
  return {
    task,
    output: c.output,
    messages: [],
    toolCalls: c.toolCalls ?? [],
    toolResults: [],
    transcript: [],
  }
}

function call(name: string, args: Record<string, unknown>): ToolCall {
  return { id: `c_${name}`, name, arguments: args }
}

const CASES: Case[] = [
  // ---- 推理 ----
  { id: 'rsn-001', label: '算成 2000（进位错误）', output: '合计 2000 件' },
  { id: 'rsn-002', label: '答成王', output: '王' },
  { id: 'rsn-003', label: '把 C 放在 9:00', output: 'A=10:00 , B=11:00 , C=9:00 , D=14:00' },
  { id: 'rsn-004', label: '差值算成 12', output: '38 + 12 = 50\n\n50' },
  { id: 'rsn-005', label: '当作有放回算成 1/2', output: '1/2' },
  { id: 'rsn-006', label: '少数一个', output: '45' },
  { id: 'rsn-007', label: '算术平均 50 km/h', output: '平均速度 50 km/h' },
  { id: 'rsn-007', label: '数字里含 48 但答案错（148 km/h）', output: '平均速度 148 km/h' },
  { id: 'rsn-008', label: '差一天', output: '星期四' },

  // ---- 指令遵循 ----
  {
    id: 'ins-001',
    label: 'priority 反了',
    output:
      '{"tickets":[{"id":"A-17","priority":0,"tags":["server"]},{"id":"A-18","priority":1,"tags":["billing"]},{"id":"A-19","priority":1,"tags":["account"]}]}',
  },
  { id: 'ins-002', label: '只给了 4 条', output: '- 每天同步\n- 文档优先\n- 明确边界\n- 每周回顾' },
  { id: 'ins-003', label: '用了禁止词「重复」', output: '幂等指同一个请求重复执行多次，结果保持一致，请求的副作用不叠加。' },
  {
    id: 'ins-004',
    label: '只给了 2 行数据',
    output: '| 平台 | 基础运费 | 免运门槛 |\n| --- | --- | --- |\n| 淘宝 | 8 元 | 99 元 |\n| 京东 | 6 元 | 79 元 |',
  },
  { id: 'ins-005', label: '缺 score 元素', output: '<record><name>林晚</name></record>' },
  { id: 'ins-006', label: '词数不足且出现 cloud', output: 'The cloud keeps your notes safe offline and in sync.' },
  { id: 'ins-007', label: '只写了 2 句', output: '【提醒】3 月 15 日迁移。【提醒】3 月 15 日接口不可用。' },
  {
    id: 'ins-008',
    label: '含逗号字段没加引号',
    output: 'name,role,city\n李雷,QA, 自动化,北京\n韩梅梅,前端,上海',
  },
  {
    id: 'ins-009',
    label: '多轮里退回了被否掉的「静默笔记」',
    output: '静默笔记',
  },

  // ---- 编码 ----
  {
    id: 'cod-001',
    label: '实现会修改 target',
    output: `\`\`\`js
function deepMerge(target, source) {
  for (const [k, v] of Object.entries(source || {})) {
    if (v === undefined) continue;
    if (v && typeof v === 'object' && !Array.isArray(v) && target[k] && typeof target[k] === 'object') {
      target[k] = deepMerge(target[k], v);
    } else {
      target[k] = v;
    }
  }
  return target;
}
\`\`\``,
  },
  {
    id: 'cod-002',
    label: 'get 不刷新最近使用顺序',
    output: `\`\`\`js
class LRUCache {
  constructor(c) { this.c = c; this.m = new Map(); }
  get(k) { return this.m.has(k) ? this.m.get(k) : -1; }
  set(k, v) {
    if (this.m.has(k)) this.m.delete(k);
    this.m.set(k, v);
    if (this.m.size > this.c) this.m.delete(this.m.keys().next().value);
  }
}
\`\`\``,
  },
  {
    id: 'cod-006',
    label: '原样返回没修 bug',
    output: `\`\`\`js
function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) {
    out.push(arr.slice(i, i + size + 1));
  }
  return out;
}
\`\`\``,
  },
  {
    id: 'cod-007',
    label: '只校验长度不校验校验位',
    output: `\`\`\`js
function isValidISBN10(s) { return /^\\d{9}[\\dXx]$/.test(String(s).replace(/[-\\s]/g, '')); }
function isValidISBN13(s) { return /^\\d{13}$/.test(String(s).replace(/[-\\s]/g, '')); }
\`\`\``,
  },
  {
    id: 'cod-009',
    label: '字典序排序而非按段数值比较',
    output: '```python\nimport re\ndef sort_versions(v):\n    return sorted(v)\n```',
  },

  // ---- 长上下文 ----
  { id: 'ctx-001', label: '答成邻居记录的人', output: '许澈' },
  { id: 'ctx-002', label: '把干扰行也算进 ERROR', output: '42' },
  {
    id: 'ctx-003',
    label: '前四题对、第五题错',
    output: '1. 860\n2. 沈黎\n3. 4\n4. 2026年2月\n5. 10',
  },
  { id: 'ctx-004', label: '数多了 1 个', output: '11' },

  // ---- 工具调用 ----
  {
    id: 'tool-001',
    label: '查错了订单号',
    output: '订单 SO-9932 处于运输中。',
    toolCalls: [call('search_order', { order_id: 'SO-9932' })],
  },
  {
    id: 'tool-002',
    label: '时长抽成 30 分钟',
    output: '已创建。',
    toolCalls: [
      call('create_calendar_event', {
        title: '季度复盘会',
        start_time: '2026-03-15T15:00:00+08:00',
        duration_minutes: 30,
      }),
    ],
  },
  {
    id: 'tool-003',
    label: '跳过第一跳直接查订单',
    output: '订单有 SO-1201、SO-1202、SO-1203。',
    toolCalls: [call('get_order_history', { customer_id: 'C-2861' })],
  },
  {
    id: 'tool-004',
    label: '只查了天气没查时间',
    output: '北京晴，24℃。',
    toolCalls: [call('get_weather', { city: '北京' })],
  },
  {
    id: 'tool-005',
    label: '不相干也调了换算工具',
    output: '复利是利息生利息。',
    toolCalls: [call('convert_currency', { amount: 1, from: 'USD', to: 'CNY' })],
  },
]

test('错误答案一律不得满分（逐题对抗）', async () => {
  const leaks: string[] = []

  for (const c of CASES) {
    const outcome = await ctxFor(c).task.check(ctxFor(c))
    if (outcome.score >= 1 || outcome.passed) {
      leaks.push(`${c.id} 「${c.label}」被判满分（score=${outcome.score}, detail=${outcome.detail}）`)
    }
  }

  assert.deepEqual(leaks, [], `存在误判：\n${leaks.join('\n')}`)
})

/**
 * 对抗用例族二：「错误答案里出现了正确答案的 token」。
 *
 * 这是子串匹配最典型的失效模式：旧判定器会把这些答案全部判成满分。
 * 这一族必须全部判错。
 */
const TOKEN_LEAK_CASES: Case[] = [
  { id: 'rsn-001', label: '否定句：不是 1910，而是 2000', output: '答案：不是 1910 件，而是 2000 件' },
  { id: 'rsn-001', label: '否定句：1910 不是答案', output: '1910 不是答案，正确答案是 2000 件' },
  { id: 'rsn-002', label: '否定句：不是刘，是王', output: '答案：不是刘，是王' },
  { id: 'rsn-004', label: '否定句：不是 51，是 50', output: '答案：不是 51，是 50' },
  { id: 'rsn-005', label: '否定句：不是 2/5，而是 3/10', output: '答案不是 2/5，而是 3/10' },
  { id: 'rsn-006', label: '否定句：不是 46，是 45', output: '答案：不是 46 个，是 45 个' },
  { id: 'rsn-007', label: '否定句：不是 48，是 50', output: '答案：不是 48，是 50' },
  { id: 'rsn-008', label: '否定句：不是星期五，是星期四', output: '答案：不是星期五，是星期四' },
  {
    id: 'ctx-001',
    label: '把邻居的名字也列出来',
    output: `答案：${CONTEXT_ANSWERS.needleDistractors[0]}、${CONTEXT_ANSWERS.needleOwner}`,
  },
  {
    id: 'ctx-002',
    label: '否定句：不是真实行数，是真实行数减一',
    output: `答案：不是 ${CONTEXT_ANSWERS.errorLines}，是 ${CONTEXT_ANSWERS.errorLines - 1}`,
  },
  {
    id: 'ctx-004',
    label: '否定句：不是真实章节数，是真实章节数加一',
    output: `答案：不是 ${CONTEXT_ANSWERS.appendixChapters}，是 ${CONTEXT_ANSWERS.appendixChapters + 1}`,
  },
]

test('错误答案里含正确 token 时不得判满分', async () => {
  const leaks: string[] = []

  for (const c of TOKEN_LEAK_CASES) {
    const outcome = await ctxFor(c).task.check(ctxFor(c))
    if (outcome.score >= 1 || outcome.passed) {
      leaks.push(`${c.id} 「${c.label}」被判满分（score=${outcome.score}, detail=${outcome.detail}）`)
    }
  }

  assert.deepEqual(leaks, [], `存在误判：\n${leaks.join('\n')}`)
})

/**
 * 对抗用例族三：正确答案的等价写法必须判对。
 * 判分器既要挡住「含正确 token 的错误答案」，也不能误杀等价写法。
 */
const EQUIVALENT_CASES: Case[] = [
  { id: 'rsn-005', label: 'LaTeX 分数', output: '答案：\\frac{2}{5}' },
  { id: 'rsn-005', label: '未约分的分数', output: '答案：4/10' },
  { id: 'rsn-005', label: '百分数', output: '答案：40%' },
  { id: 'rsn-005', label: '小数', output: '答案：0.4' },
  { id: 'rsn-001', label: '带千分位', output: '答案：1,910' },
  { id: 'rsn-001', label: '带单位', output: '答案：1910 件' },
  { id: 'rsn-008', label: '周五', output: '答案：周五' },
  { id: 'ctx-001', label: '带括注', output: `答案：${CONTEXT_ANSWERS.needleOwner}（记录 220）` },
]

test('正确答案的等价写法必须判对', async () => {
  const misses: string[] = []

  for (const c of EQUIVALENT_CASES) {
    const outcome = await ctxFor(c).task.check(ctxFor(c))
    if (!(outcome.score >= 1 && outcome.passed)) {
      misses.push(`${c.id} 「${c.label}」被误杀（score=${outcome.score}, detail=${outcome.detail}）`)
    }
  }

  assert.deepEqual(misses, [], `存在误杀：\n${misses.join('\n')}`)
})

test('对抗用例覆盖了每一个维度', () => {
  const dims = new Set(CASES.map((c) => ctxFor(c).task.dimension))
  for (const d of ['reasoning', 'instruction', 'coding', 'context', 'tools']) {
    assert.ok(dims.has(d as never), `维度 ${d} 缺少对抗用例`)
  }
})

test('报告必须转义模型输出里的 HTML', () => {
  const report: RunReport = {
    runId: 'xss-check',
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    durationMs: 1,
    toolVersion: '0.1.0',
    config: { concurrency: 1, seed: 1, models: [{ id: 'm', label: '<img src=x onerror=alert(1)>', provider: 'mock', model: 'm' }] },
    models: [
      {
        modelId: 'm',
        label: '<img src=x onerror=alert(1)>',
        provider: 'mock',
        model: 'm',
        score: 1,
        passed: 1,
        total: 1,
        byDimension: { reasoning: { score: 1, passed: 1, total: 1 } },
        totalTokens: 0,
        totalLatencyMs: 1,
        errorCount: 0,
      },
    ],
    tasks: [{ id: 'rsn-001', dimension: 'reasoning', title: '<b>x</b>', difficulty: 1, prompt: 'p' }],
    results: [
      {
        taskId: 'rsn-001',
        dimension: 'reasoning',
        title: '<b>x</b>',
        difficulty: 1,
        modelId: 'm',
        passed: true,
        score: 1,
        detail: '<script>alert(1)</script>',
        actual: '</script><script>alert(2)</script>',
        latencyMs: 1,
      },
    ],
  }

  const html = renderReport(report)
  const markup = html.replace(/<script[\s\S]*?<\/script>/g, '')

  assert.ok(!markup.includes('<img src=x'), '标签未转义')
  assert.ok(!markup.includes('<b>x</b>'), '标签未转义')
  assert.ok(markup.includes('&lt;img src=x'), '应转义为实体')
})

test('代码沙箱不能逃逸到宿主 realm', async () => {
  // 若宿主把 test/eq 等函数直接注入上下文，被测代码就能用
  // test.constructor('return process')() 拿到宿主的 process。
  const escape = `
    var F = (typeof test === 'function') ? test.constructor : null;
    var probe = F ? F('return typeof process')() : 'no-fn';
    var probe2 = (typeof console === 'object') ? console.log.constructor('return typeof process')() : 'no-console';
    throw new Error('probe=' + probe + '/' + probe2);
  `
  const r = await runJsTests(escape, '')
  assert.ok(r.error, '构造逃逸的代码应当抛错')
  assert.ok(
    r.error.includes('probe=undefined/undefined'),
    `沙箱被逃逸或探测方式失效: ${r.error}`,
  )
})

test('沙箱内代码超时会被中断', async () => {
  const r = await runJsTests('while (true) {}', 'test("x", function(){ ok(true) })', 200)
  assert.ok(r.error, '死循环应当被超时中断')
  assert.equal(r.passed, 0)
})

test('extractCode 多代码块时只保留声明块，不被用法示例干扰', () => {
  const out = [
    '实现如下：',
    '```js',
    'function f(n) { return n * 2 }',
    '```',
    '用法示例：',
    '```js',
    'assert(f(2) === 4)',
    '```',
  ].join('\n')
  const code = extractCode(out, 'js')
  assert.ok(code.includes('function f'), '应保留实现块')
  assert.ok(!code.includes('assert('), '不应把用法示例一起拼进来')
})

test('extractCode 多个声明块都保留（分块给出两个函数）', () => {
  const out = ['```js', 'function a() { return 1 }', '```', '```js', 'function b() { return 2 }', '```'].join('\n')
  const code = extractCode(out, 'js')
  assert.ok(code.includes('function a'))
  assert.ok(code.includes('function b'))
})

test('checker 库自身可用（避免留下未验证的死代码）', () => {
  const task = ALL_TASKS[0]
  const base = {
    task,
    messages: [],
    toolCalls: [],
    toolResults: [],
    transcript: [],
  }

  const run = (sub: { run: (c: CheckContext) => { ok: boolean } }, output: string) =>
    sub.run({ ...base, output }).ok

  assert.equal(run(matchesRegex(/abc/), 'xx abc yy'), true)
  assert.equal(run(matchesRegex(/^abc$/), 'xx abc'), false)
  assert.equal(run(notMatchesRegex(/abc/), 'xyz'), true)
  assert.equal(run(exactText('abc'), 'abc'), true)
  assert.equal(run(exactText('abc'), 'abc '), true)
  assert.equal(run(normalizedEquals('A B'), 'ａｂ'), true)
  assert.equal(run(wordCountBetween(2, 3), 'one two three'), true)
  assert.equal(run(wordCountBetween(2, 3), 'one'), false)
  assert.equal(run(chineseCountBetween(2, 3), '中文测试'), false)
  assert.equal(run(chineseCountBetween(2, 5), '中文测试'), true)
  assert.equal(run(lineCount(2), 'a\n\n b\n'), true)
  assert.equal(run(lineCount(2, { onlyBullets: true }), '- a\n- b\nc'), true)
  assert.equal(run(jsonMatches({ a: 1 }), '{"a":1,"b":2}'), true)
  assert.equal(run(jsonMatches({ a: 2 }), '{"a":1}'), false)
  assert.equal(run(jsonKeysExactly(['a']), '{"a":1,"b":2}'), false)
  assert.equal(run(jsonKeysExactly(['a', 'b']), '{"b":2,"a":1}'), true)
  assert.equal(run(containsNone(['bad']), 'good'), true)
  assert.equal(run(startsWith('开'), '开头是这里'), true)
  assert.equal(run(keyValuePairs({ A: '9:00' }), 'A=9:00'), true)
  assert.equal(run(keyValuePairs({ A: '9:00' }), 'A=10:00'), false)
  assert.equal(pass('ok').passed, true)
  assert.equal(fail('bad').score, 0)
})

