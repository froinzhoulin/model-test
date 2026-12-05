import assert from 'node:assert/strict'
import { test } from 'node:test'
import { renderReport } from '../src/report/html.ts'
import type { RunReport } from '../src/types.ts'

/**
 * 报告交互的可执行验证。
 *
 * 没有浏览器可用，所以用一个最小假 DOM 真正跑一遍报告里的内联脚本：
 * 验证视图路由（不同模型不同报告）、点单元格开抽屉、维度筛选、
 * 只看未通过、Esc 关闭，确实会执行，而不是只有语法正确。
 */

class FakeClassList {
  el: FakeEl
  constructor(el: FakeEl) {
    this.el = el
  }
  contains(c: string): boolean {
    return this.el.classes.has(c)
  }
  add(c: string): void {
    this.el.classes.add(c)
  }
  remove(c: string): void {
    this.el.classes.delete(c)
  }
  toggle(c: string, force?: boolean): boolean {
    const on = force === undefined ? !this.el.classes.has(c) : force
    if (on) this.el.classes.add(c)
    else this.el.classes.delete(c)
    return on
  }
}

type Listener = (ev: unknown) => void

class FakeEl {
  tagName: string
  attrs = new Map<string, string>()
  classes = new Set<string>()
  children: FakeEl[] = []
  parent: FakeEl | null = null
  innerHTML = ''
  textContent = ''
  hidden = false
  style: Record<string, string> = {}
  listeners = new Map<string, Listener[]>()
  classList: FakeClassList

  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase()
    this.classList = new FakeClassList(this)
  }

  append(child: FakeEl): FakeEl {
    child.parent = this
    this.children.push(child)
    return child
  }

  getAttribute(name: string): string | null {
    return this.attrs.has(name) ? this.attrs.get(name)! : null
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value)
  }

  addEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type) ?? []
    list.push(fn)
    this.listeners.set(type, list)
  }

  dispatch(type: string, ev: unknown): void {
    for (const fn of this.listeners.get(type) ?? []) fn(ev)
  }

  focus(): void {
    /* noop */
  }

  matches(selector: string): boolean {
    let rest = selector.trim()
    const tagMatch = rest.match(/^([a-zA-Z][a-zA-Z0-9]*)/)
    if (tagMatch) {
      if (this.tagName !== tagMatch[1].toUpperCase()) return false
      rest = rest.slice(tagMatch[1].length)
    }
    for (const m of rest.matchAll(/#([\w-]+)/g)) {
      if (this.attrs.get('id') !== m[1]) return false
    }
    for (const m of rest.matchAll(/\.([\w-]+)/g)) {
      if (!this.classes.has(m[1])) return false
    }
    for (const m of rest.matchAll(/\[([\w-]+)\]/g)) {
      if (!this.attrs.has(m[1])) return false
    }
    return true
  }

  closest(selector: string): FakeEl | null {
    let el: FakeEl | null = this
    while (el) {
      if (el.matches(selector)) return el
      el = el.parent
    }
    return null
  }
}

interface FakeWindow {
  location: { hash: string }
  listeners: Map<string, Listener[]>
  scrollTo(): void
  addEventListener(type: string, fn: Listener): void
  go(hash: string): void
}

interface FakeDoc {
  body: FakeEl
  activeElement: FakeEl | null
  all: FakeEl[]
  byId: Map<string, FakeEl>
  listeners: Map<string, Listener[]>
  getElementById(id: string): FakeEl | null
  querySelectorAll(selector: string): FakeEl[]
  addEventListener(type: string, fn: Listener): void
  dispatch(type: string, ev: unknown): void
  createElement(tag: string): FakeEl
}

function makeDoc(): FakeDoc {
  return {
    body: new FakeEl('body'),
    activeElement: null,
    all: [],
    byId: new Map(),
    listeners: new Map(),
    getElementById(id) {
      return this.byId.get(id) ?? null
    },
    querySelectorAll(selector) {
      const wanted = selector
        .split(',')
        .map((s) => s.trim().split(/\s+/).pop() ?? '')
        .filter(Boolean)
      const out = new Set<FakeEl>()
      for (const el of this.all) {
        if (wanted.some((sel) => el.matches(sel))) out.add(el)
      }
      return [...out]
    },
    addEventListener(type, fn) {
      const list = this.listeners.get(type) ?? []
      list.push(fn)
      this.listeners.set(type, list)
    },
    dispatch(type, ev) {
      for (const fn of this.listeners.get(type) ?? []) fn(ev)
    },
    createElement(tag) {
      return new FakeEl(tag)
    },
  }
}

function makeWindow(): FakeWindow {
  const win: FakeWindow = {
    location: { hash: '' },
    listeners: new Map(),
    scrollTo() {
      /* noop */
    },
    addEventListener(type, fn) {
      const list = this.listeners.get(type) ?? []
      list.push(fn)
      this.listeners.set(type, list)
    },
    go(hash) {
      this.location.hash = hash
      for (const fn of this.listeners.get('hashchange') ?? []) fn({})
    },
  }
  return win
}

function extract(html: string): { data: string; script: string } {
  const data = html.match(/<script id="report-data" type="application\/json">([\s\S]*?)<\/script>/)
  const script = html.match(/<script>([\s\S]*?)<\/script>/)
  assert.ok(data, '缺少数据块')
  assert.ok(script, '缺少内联脚本')
  return { data: data[1], script: script[1] }
}

function sampleReport(): RunReport {
  return {
    runId: 'dom-check',
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    durationMs: 1200,
    toolVersion: '0.1.0',
    config: { concurrency: 1, seed: 1, models: [{ id: 'm1', label: '模型甲', provider: 'mock', model: 'm1' }] },
    models: [
      {
        modelId: 'm1',
        label: '模型甲',
        provider: 'mock',
        model: 'm1',
        score: 0.5,
        passed: 1,
        total: 2,
        byDimension: { reasoning: { score: 0.5, passed: 1, total: 2 } },
        totalTokens: 10,
        totalLatencyMs: 100,
        errorCount: 0,
      },
    ],
    tasks: [
      { id: 'rsn-001', dimension: 'reasoning', title: '题目甲', difficulty: 1, prompt: '提示词甲' },
      { id: 'rsn-002', dimension: 'reasoning', title: '题目乙', difficulty: 2, prompt: '提示词乙' },
    ],
    results: [
      {
        taskId: 'rsn-001',
        dimension: 'reasoning',
        title: '题目甲',
        difficulty: 1,
        modelId: 'm1',
        passed: true,
        score: 1,
        detail: '全对',
        actual: '模型写的答案甲',
        latencyMs: 10,
      },
      {
        taskId: 'rsn-002',
        dimension: 'reasoning',
        title: '题目乙',
        difficulty: 2,
        modelId: 'm1',
        passed: false,
        score: 0,
        detail: '答错了',
        actual: '模型写的答案乙',
        latencyMs: 20,
      },
    ],
  }
}

function bootDom(html: string) {
  const { data, script } = extract(html)
  const doc = makeDoc()
  const win = makeWindow()

  const el = (id: string, tag = 'div', classes: string[] = []) => {
    const node = new FakeEl(tag)
    node.attrs.set('id', id)
    for (const c of classes) node.classes.add(c)
    doc.byId.set(id, node)
    doc.all.push(node)
    return node
  }

  const dataEl = el('report-data', 'script')
  dataEl.textContent = data.replace(/\\u003c/g, '<')
  const drawer = el('drawer', 'div', ['drawer'])
  el('drawer-head')
  el('drawer-body')
  el('dim-note', 'span')
  el('toggle-failed', 'button').attrs.set('data-toggle-failed', '')

  // 两个视图：概览 + 模型甲
  const overview = el('view-overview', 'div', ['view'])
  const modelView = el('view-m-m1', 'div', ['view'])

  // 导航锚点
  for (const [nav, href] of [['view-overview', '#overview'], ['view-m-m1', '#view-m-m1']]) {
    const a = new FakeEl('a')
    a.attrs.set('data-nav', nav)
    a.attrs.set('href', href)
    doc.all.push(a)
  }

  // 维度 chip
  for (const dim of ['reasoning', 'instruction']) {
    const chip = new FakeEl('button')
    chip.attrs.set('data-filter', dim)
    chip.attrs.set('aria-pressed', 'true')
    doc.all.push(chip)
  }

  // 矩阵列
  const cols = [new FakeEl('td'), new FakeEl('td')]
  cols[0].classes.add('col-reasoning')
  cols[1].classes.add('col-instruction')
  doc.all.push(...cols)

  // 逐题行
  const rows = [new FakeEl('tr'), new FakeEl('tr')]
  rows[0].classList.add('taskrow')
  rows[0].setAttribute('data-failed', '0')
  rows[0].setAttribute('data-model', 'm1')
  rows[0].setAttribute('data-task', 'rsn-001')
  rows[1].classList.add('taskrow')
  rows[1].setAttribute('data-failed', '1')
  rows[1].setAttribute('data-model', 'm1')
  rows[1].setAttribute('data-task', 'rsn-002')
  doc.all.push(...rows)

  const run = new Function('document', 'Element', 'window', script)
  run(doc, FakeEl, win)

  return { doc, win, drawer, rows, cols, overview, modelView }
}

test('报告脚本初始化不报错，默认停在概览', () => {
  const html = renderReport(sampleReport())
  const { overview, modelView } = bootDom(html)
  assert.equal(overview.hidden, false, '概览应可见')
  assert.equal(modelView.hidden, true, '模型视图初始应隐藏')
})

test('通过 hash 切到某个模型的专属报告', () => {
  const { win, overview, modelView } = bootDom(renderReport(sampleReport()))

  win.go('#view-m-m1')
  assert.equal(modelView.hidden, false, '模型视图应显示')
  assert.equal(overview.hidden, true, '概览应隐藏')

  win.go('')
  assert.equal(overview.hidden, false, '空 hash 应回到概览')
})

test('点击矩阵单元格 → 抽屉打开并填入题目与模型输出', () => {
  const { doc, drawer } = bootDom(renderReport(sampleReport()))

  const cell = new FakeEl('button')
  cell.setAttribute('data-model', 'm1')
  cell.setAttribute('data-task', 'rsn-002')

  doc.dispatch('click', { target: cell })

  assert.equal(drawer.getAttribute('data-open'), '1', '抽屉应被打开')
  const head = doc.getElementById('drawer-head')!
  const body = doc.getElementById('drawer-body')!
  assert.ok(head.innerHTML.includes('题目乙'), '抽屉标题应是题目名')
  assert.ok(body.innerHTML.includes('提示词乙'), '应显示题目提示词原文')
  assert.ok(body.innerHTML.includes('模型写的答案乙'), '应显示模型原始输出')
  assert.ok(body.innerHTML.includes('答错了'), '应显示判定说明')
})

test('点击维度 chip → 其它维度列被淡化', () => {
  const { doc, cols } = bootDom(renderReport(sampleReport()))

  const chip = doc.querySelectorAll('[data-filter]').find((c) => c.getAttribute('data-filter') === 'instruction')!
  chip.dispatch('click', { target: chip })

  assert.equal(chip.getAttribute('aria-pressed'), 'false')
  assert.equal(cols[1].classList.contains('muted-col'), true, 'instruction 列应被淡化')
  assert.equal(cols[0].classList.contains('muted-col'), false, 'reasoning 列应保持可见')
  assert.ok(doc.getElementById('dim-note')!.textContent.includes('淡化'), '应提示淡化了几列')
})

test('只看未通过 → 隐藏通过的行', () => {
  const { doc, rows } = bootDom(renderReport(sampleReport()))

  const btn = doc.getElementById('toggle-failed')!
  btn.dispatch('click', { target: btn })

  assert.equal(btn.getAttribute('aria-pressed'), 'true')
  assert.equal(rows[0].style.display, 'none', '通过的行应隐藏')
  assert.equal(rows[1].style.display, '', '未通过的行应保留')

  btn.dispatch('click', { target: btn })
  assert.equal(rows[0].style.display, '', '再次点击应恢复')
})

test('Esc 关闭抽屉', () => {
  const { doc, drawer } = bootDom(renderReport(sampleReport()))

  const cell = new FakeEl('button')
  cell.setAttribute('data-model', 'm1')
  cell.setAttribute('data-task', 'rsn-001')
  doc.dispatch('click', { target: cell })
  assert.equal(drawer.getAttribute('data-open'), '1')

  doc.dispatch('keydown', { key: 'Escape' })
  assert.equal(drawer.getAttribute('data-open'), '0', 'Esc 应关闭抽屉')
})
