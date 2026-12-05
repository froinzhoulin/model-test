import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DIAGNOSIS_JS } from '../src/report/diagnosis.ts'

const tick = () => new Promise(resolve => setTimeout(resolve, 0))
const decode = (value: string) => value.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')

/** Minimal rendered-control DOM; runs the actual report script and records API writes. */
async function setup(options: { offline?: boolean; attempts?: unknown[]; dimension?: string; failureKind?: string; error?: string; detail?: string; saved?: unknown[] } = {}) {
  const nodes = new Map<string, FakeElement>()
  const elements = new Set<FakeElement>()
  const listeners = new Map<string, Array<(event: any) => void>>()
  let focused: FakeElement | null = null
  class FakeElement {
    private identifier = ''
    private html = ''
    attrs = new Map<string, string>()
    children: FakeElement[] = []
    parent: FakeElement | null = null
    textContent = ''
    className = ''
    value = ''
    disabled = false
    tag = 'div'
    constructor() { elements.add(this) }
    get id() { return this.identifier }
    set id(value: string) { this.identifier = value; nodes.set(value, this) }
    get firstChild() { return this.children[0] ?? null }
    get innerHTML() { return this.html }
    set innerHTML(value: string) {
      for (const child of [...this.children]) child.remove()
      this.html = value
      for (const match of value.matchAll(/<([a-z][\w-]*)\b([^>]*)(?:>([^<]*))?/gi)) {
        const attrs = new Map(Array.from(match[2].matchAll(/([\w-]+)="([^"]*)"/g), item => [item[1], decode(item[2])]))
        if (!attrs.has('id') && !attrs.has('data-review-reason')) continue
        const child = new FakeElement()
        child.tag = match[1]; child.attrs = attrs
        if (attrs.has('id')) child.id = attrs.get('id')!
        child.value = attrs.get('value') ?? (child.tag === 'textarea' ? decode(match[3] ?? '') : '')
        child.disabled = /\sdisabled(?:\s|$)/.test(match[2])
        this.appendChild(child)
      }
    }
    getAttribute(name: string) { return this.attrs.get(name) ?? null }
    setAttribute(name: string, value: string) { this.attrs.set(name, value) }
    insertBefore(child: FakeElement, _before: FakeElement | null) { child.parent = this; this.children.unshift(child) }
    appendChild(child: FakeElement) { child.parent = this; this.children.push(child) }
    remove() {
      for (const child of [...this.children]) child.remove()
      if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this)
      if (nodes.get(this.id) === this) nodes.delete(this.id)
      elements.delete(this)
    }
    matches(selector: string): boolean {
      if (selector.startsWith('#')) return this.id === selector.slice(1)
      if (selector === 'button') return this.tag === 'button'
      if (selector === '.drawer') return this.id === 'drawer'
      if (selector.startsWith('[')) return Array.from(selector.matchAll(/\[([^\]]+)\]/g)).every(match => this.attrs.has(match[1]))
      return false
    }
    closest(selector: string): FakeElement | null { return this.matches(selector) ? this : this.parent?.closest(selector) ?? null }
    focus() { focused = this }
    click() { if (!this.disabled) dispatch('click', this) }
  }
  const make = (id: string) => { const element = new FakeElement(); element.id = id; return element }
  const reportData = make('report-data')
  reportData.textContent = JSON.stringify({ runId: '20261102-123456', scoringVersion: 'v1', models: [],
    tasks: [{ id: 't1', dimension: options.dimension ?? 'reasoning', prompt: 'first' }, { id: 't2', dimension: 'reasoning', prompt: 'second' }],
    results: [{ modelId: 'm', taskId: 't1', score: 0, passed: false, detail: options.detail ?? 'wrong', actual: 'bad', expected: 'expected', trace: [],
      ...(options.attempts ? { attempts: options.attempts } : {}), failureKind: options.failureKind, error: options.error },
      { modelId: 'm', taskId: 't2', score: 1, passed: true, detail: 'ok', actual: 'good', trace: [] }] })
  const drawer = make('drawer'); drawer.setAttribute('data-open', '0')
  const body = make('drawer-body'); drawer.appendChild(body); make('view-overview')
  const document = { getElementById: (id: string) => nodes.get(id) ?? null, get activeElement() { return focused },
    createElement: () => new FakeElement(),
    addEventListener: (name: string, listener: (event: any) => void) => listeners.set(name, [...(listeners.get(name) ?? []), listener]) }
  const dispatch = (name: string, target: FakeElement, extra = {}) => { for (const listener of listeners.get(name) ?? []) listener({ target, preventDefault() {}, ...extra }) }
  const opened: string[] = []
  const window = { openReportDetail: (_modelId: string, taskId: string) => { opened.push(taskId); drawer.setAttribute('data-open', '1'); body.innerHTML = '' } }
  const stored = new Map<string, string>(options.saved ? [['model-test-reviews::20261102-123456', JSON.stringify(options.saved)]] : [])
  const localStorage = { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, value) } }
  const reviews: any[] = [...(options.saved ?? [])]
  const requests: any[] = []
  const network = { beforeSave: null as null | (() => Promise<void>), rejectSave: false }
  const fetch = async (url: string, request?: { method?: string; body?: string }) => {
    if (request?.method === 'PUT') {
      requests.push(JSON.parse(request.body!))
      if (network.beforeSave) await network.beforeSave()
      if (network.rejectSave) throw Error('保存连接失败')
    }
    return { ok: true, json: async () => {
      if (request?.method === 'PUT') {
        const review = { ...JSON.parse(request.body!), reviewedAt: '2026-11-02T00:00:00.000Z' }
        const index = reviews.findIndex(row => row.modelId === review.modelId && row.taskId === review.taskId && row.attempt === review.attempt)
        if (index < 0) reviews.push(review); else reviews[index] = review
        return { reviews }
      }
      if (url.endsWith('/review-audit')) return { currentScoringVersion: 'v2', summary: { reviewed: 1, comparable: 1,
        oldAgreement: 0, newAgreement: 1, fixed: 1, regressions: 0, unresolved: 0, skipped: 0, referenceRejected: 0 }, rows: [] }
      return { reviews }
    } }
  }
  new Function('document', 'Element', 'window', 'location', 'localStorage', 'fetch', DIAGNOSIS_JS)(
    document, FakeElement, window, { protocol: options.offline ? 'file:' : 'http:' }, localStorage, fetch,
  )
  await tick()
  const node = (id: string) => { assert.ok(nodes.has(id), 'missing rendered control: ' + id); return nodes.get(id)! }
  const click = (id: string) => node(id).click()
  const input = (id: string, value: string) => { node(id).value = value; dispatch('input', node(id)); dispatch('change', node(id)) }
  const preset = (code: string) => { const button = [...elements].find(element => element.getAttribute('data-review-reason') === code); assert.ok(button, 'missing preset: ' + code); button.click() }
  const open = (taskId = 't1') => { window.openReportDetail('m', taskId); const cell = new FakeElement(); cell.setAttribute('data-model', 'm'); cell.setAttribute('data-task', taskId); dispatch('click', cell) }
  return { node, click, input, preset, open, dispatch, opened, reviews, requests, stored, network, focusedId: () => focused?.id }
}

test('复核入口可保存当前样本并导航到下一条，校准结果可见', async () => {
  const ui = await setup()
  ui.click('review-start')
  assert.deepEqual(ui.opened, ['t1'])
  ui.click('review-misjudged')
  ui.input('review-reason', 'human check')
  ui.input('review-answer', 'right')
  ui.click('review-save-next')
  await tick()
  assert.deepEqual(ui.opened, ['t1', 't2'])
  assert.equal(ui.reviews.length, 1)
  assert.match(ui.node('diagnosis-panel').innerHTML, /second/)
  ui.click('audit-run')
  await tick()
  assert.match(ui.node('audit-result').innerHTML, /修复 1 条/)
})

test('不预选人工结论，选择判对和原因即可保存结构化理由', async () => {
  const ui = await setup()
  ui.open()
  assert.equal(ui.node('review-verdict').value, '')
  assert.match(ui.node('review-panel').innerHTML, /认可未通过/)
  assert.match(ui.node('review-panel').innerHTML, /数值、单位、取整/)
  assert.match(ui.node('diagnosis-panel').innerHTML, /判分器参考值/)
  ui.click('review-correct'); ui.preset('content_error')
  assert.equal(ui.focusedId(), 'review-preset-content_error')
  assert.match(ui.node('review-reason').value, /核对的判分依据：wrong/)
  ui.click('review-save'); await tick()
  assert.equal(ui.reviews[0].reasonCode, 'content_error')
  assert.equal(ui.reviews[0].scoringVersion, 'v1')
  assert.equal(ui.node('review-correct').getAttribute('aria-pressed'), 'true')
  assert.match(ui.node('review-status').textContent || ui.node('review-panel').innerHTML, /已保存/)
})

test('误判模板必须补充关键证据，完成后才保存', async () => {
  const ui = await setup()
  ui.open(); ui.click('review-misjudged'); ui.preset('equivalent_answer')
  ui.click('review-save'); await tick()
  assert.equal(ui.requests.length, 0)
  assert.match(ui.node('review-status').textContent, /关键证据/)
  ui.input('review-reason', ui.node('review-reason').value.replace('【待补充：等价表述与对应的题目要求】', '模型给出 1/2，题目要求的结果为 0.5'))
  ui.click('review-save'); await tick()
  assert.equal(ui.reviews[0].verdict, 'misjudged')
  assert.equal(ui.reviews[0].reasonCode, 'equivalent_answer')
})

test('切换原因保留手写理由，模板可追加且切换结论清除旧原因标记', async () => {
  const ui = await setup()
  ui.open(); ui.click('review-misjudged')
  ui.input('review-reason', '人工已核对第 2 条要求。')
  ui.preset('equivalent_answer')
  assert.equal(ui.node('review-reason').value, '人工已核对第 2 条要求。')
  ui.click('review-insert-template')
  assert.match(ui.node('review-reason').value, /^人工已核对第 2 条要求。\n\n答案使用了等价表达/)
  const appended = ui.node('review-reason').value
  ui.click('review-insert-template')
  assert.equal(ui.node('review-reason').value, appended)
  ui.click('review-disputed')
  assert.equal(ui.node('review-reason').value, appended)
  assert.equal(ui.node('review-reason-code').value, '')
})

test('未编辑的模板可快捷切换，切换结论不会留下相反的自动理由', async () => {
  const ui = await setup()
  ui.open(); ui.click('review-correct'); ui.preset('content_error'); ui.preset('format_violation')
  assert.match(ui.node('review-reason').value, /明确格式要求/)
  assert.doesNotMatch(ui.node('review-reason').value, /内容或计算错误/)
  ui.click('review-misjudged')
  assert.equal(ui.node('review-reason').value, '')
})

test('采样间草稿保留原因与证据，缺失输出不借用另一次回答', async () => {
  const ui = await setup({ attempts: [
    { passed: false, score: 0, actual: 'ONLY_FIRST_ATTEMPT', detail: 'first reason' },
    { passed: false, score: 0, detail: 'second reason' },
  ] })
  ui.open(); ui.click('review-correct'); ui.preset('content_error')
  ui.input('review-reason', '本次证据已人工核对。')
  ui.input('review-attempt', '1')
  assert.doesNotMatch(ui.node('diagnosis-panel').innerHTML, /ONLY_FIRST_ATTEMPT/)
  assert.match(ui.node('diagnosis-panel').innerHTML, /未记录输出/)
  assert.equal(ui.node('review-verdict').value, '')
  ui.input('review-attempt', '0')
  assert.equal(ui.node('review-reason').value, '本次证据已人工核对。')
  assert.equal(ui.node('review-reason-code').value, 'content_error')
})

test('保存中重复点击只提交一次，新编辑不会被回包覆盖或自动翻页', async () => {
  const ui = await setup()
  let release!: () => void
  ui.network.beforeSave = () => new Promise<void>(resolve => { release = resolve })
  ui.open(); ui.click('review-correct'); ui.preset('content_error'); ui.click('review-save-next')
  ui.click('review-save')
  ui.input('review-reason', '保存过程中补充的新证据。')
  release(); await tick()
  assert.equal(ui.requests.length, 1)
  assert.deepEqual(ui.opened, ['t1'])
  assert.equal(ui.node('review-reason').value, '保存过程中补充的新证据。')
  assert.match(ui.node('review-status').textContent, /新修改已保留/)
})

test('保存失败保留理由且可重试，快捷键支持保存下一条', async () => {
  const ui = await setup()
  ui.network.rejectSave = true
  ui.open(); ui.click('review-correct'); ui.preset('content_error'); ui.click('review-save')
  await tick()
  assert.match(ui.node('review-status').textContent, /保存连接失败/)
  assert.equal(ui.node('review-save').disabled, false)
  assert.match(ui.node('review-reason').value, /内容或计算错误/)
  ui.network.rejectSave = false
  ui.dispatch('keydown', ui.node('review-reason'), { key: 'Enter', ctrlKey: true })
  await tick()
  assert.deepEqual(ui.opened, ['t1', 't2'])
})

test('执行失败提供对应提示与原因，离线保存并恢复结构化原因', async () => {
  const ui = await setup({ offline: true, failureKind: 'network', error: 'HTTP connection failed' })
  ui.open()
  assert.match(ui.node('review-panel').innerHTML, /避免把执行失败当成答案错误/)
  ui.click('review-disputed'); ui.preset('execution_unresolved'); ui.click('review-save')
  await tick()
  assert.equal(ui.requests.length, 0)
  const saved = JSON.parse([...ui.stored.values()][0])
  assert.equal(saved[0].reasonCode, 'execution_unresolved')
  const reopened = await setup({ offline: true, failureKind: 'network', error: 'HTTP connection failed', saved })
  reopened.open()
  assert.equal(reopened.node('review-reason-code').value, 'execution_unresolved')
  assert.equal(reopened.node('review-verdict').value, 'disputed')
})

test('工具与判分异常有针对性提示，证据作为文本安全展示', async () => {
  const tools = await setup({ dimension: 'tools', detail: '<img src=x onerror=alert(1)>' })
  tools.open(); tools.click('review-correct'); tools.preset('tool_constraint')
  assert.match(tools.node('review-panel').innerHTML, /调用顺序、参数和工具返回/)
  assert.match(tools.node('review-template').innerHTML, /&lt;img/)
  assert.doesNotMatch(tools.node('review-template').innerHTML, /<img/)
  const grader = await setup({ failureKind: 'grader', error: 'checker error' })
  grader.open(); grader.click('review-disputed'); grader.preset('grader_exception')
  assert.match(grader.node('review-reason').value, /修复判分器后重判/)
})

test('有耗时轨迹时仍展示推理说明、工具参数及结果，并转义外部内容', async () => {
  const ui = await setup({ dimension: 'tools', attempts: [{ passed: true, score: 1, detail: 'ok', actual: 'done',
    trace: [{ phase: 'model', round: 1, startedAt: '2026-11-02T00:00:00Z', durationMs: 20 }],
    transcript: [
      { role: 'assistant', round: 1, content: '正在查询', reasoningContent: '<img src=x onerror=alert(1)>',
        toolCalls: [{ id: 'stock-1', name: 'lookup_stock', arguments: { sku: 'A-1' } }] },
      { role: 'tool', round: 1, toolName: 'lookup_stock', content: '{"stock":3}' },
    ] }] })
  ui.open()
  const html = ui.node('diagnosis-panel').innerHTML
  for (const evidence of ['20 ms', '接口返回的推理说明', '工具调用参数', 'stock-1', 'A-1', '工具返回结果', '&quot;stock&quot;:3']) assert.ok(html.includes(evidence), evidence)
  assert.match(html, /&lt;img/)
  assert.doesNotMatch(html, /<img/)
})
