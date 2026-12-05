import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

function element(value = '') {
  return { value, textContent: '', innerHTML: '', disabled: false, hidden: false, checked: false,
    options: [] as Array<{ value: string; text: string }>, listeners: {} as Record<string, () => unknown>,
    add(option: { value: string; text: string }) { this.options.push(option); if (!this.value) this.value = option.value },
    replaceChildren() { this.options = []; this.value = '' },
    addEventListener(event: string, callback: () => unknown) { this.listeners[event] = callback },
  }
}

test('历史下拉框：加载跨页记录、保留旧选择、请求乱序及失败重试', async () => {
  const elements = new Map(['run', 'more', 'note'].map(id => [id, element()]))
  const pending: Array<{ url: string; respond: (body: unknown, ok?: boolean) => void }> = []
  const fetch = (url: string) => new Promise(resolve => pending.push({ url, respond: (body, ok = true) => resolve({ ok, json: async () => body }) }))
  const window: any = {}
  new Function('document', 'fetch', 'window', 'Option', readFileSync(new URL('../web/run-picker.js', import.meta.url), 'utf8'))(
    { getElementById: (id: string) => elements.get(id) }, fetch, window,
    class Option { text: string; value: string; constructor(text: string, value: string) { this.text = text; this.value = value } },
  )
  const picker = window.createRunPicker({ selects: ['run'], more: 'more', note: 'note', loaded() {} })
  const run = (id: string) => ({ runId: id, profile: 'quick', models: [{}] })
  const recent = run('20261103-120000'), old = run('20261001-120000')
  const first = picker.refresh()
  pending.shift()!.respond({ runs: [recent], total: 2, pages: 2, page: 1, selectedRuns: [] })
  await first
  const more = elements.get('more')!.listeners.click()
  assert.match(pending[0].url, /page=2/)
  pending.shift()!.respond({ runs: [old], total: 2, pages: 2, page: 2, selectedRuns: [recent] })
  await more
  assert.equal(elements.get('run')!.options.length, 2)
  elements.get('run')!.value = old.runId
  const refresh = picker.refresh()
  assert.ok(pending[0].url.includes('selected=' + old.runId))
  pending.shift()!.respond({ runs: [recent], total: 2, pages: 2, page: 1, selectedRuns: [old] })
  await refresh
  assert.equal(elements.get('run')!.value, old.runId)
  const stale = picker.refresh(), latest = picker.refresh()
  const staleResponse = pending.shift()!, latestResponse = pending.shift()!
  latestResponse.respond({ runs: [recent], total: 1, pages: 1, page: 1, selectedRuns: [] })
  await latest
  staleResponse.respond({ runs: [old], total: 2, pages: 2, page: 1, selectedRuns: [old] })
  await stale
  assert.deepEqual(elements.get('run')!.options.map(o => o.value), [recent.runId], '旧响应不能重新带回已经被删除的记录')
  const failed = picker.refresh()
  pending.shift()!.respond({ error: '临时读取失败' }, false)
  await failed
  assert.equal(elements.get('more')!.textContent, '重试读取')
  const retry = elements.get('more')!.listeners.click()
  assert.match(pending[0].url, /page=1/, '刷新失败时应重试第一页，不得跳到下一页')
  pending.shift()!.respond({ runs: [], total: 0, page: 1, pages: 1, selectedRuns: [] })
  await retry
  assert.equal(elements.get('run')!.value, '')
  assert.equal(elements.get('run')!.disabled, true)
})

test('比较页：更换基线后清除旧结果，迟到响应不能错配当前选择', async () => {
  const ids = ['before', 'after', 'compare', 'changed', 'result', 'status', 'export']
  const elements = new Map(ids.map(id => [id, { ...element(id === 'before' ? 'old' : id === 'after' ? 'new' : ''), onclick: async () => {}, onchange: () => {} }]))
  const pending: Array<(value: unknown) => void> = []
  const fetch = () => new Promise(resolve => pending.push(body => resolve({ ok: true, json: async () => body })))
  new Function('document', 'fetch', 'window', readFileSync(new URL('../web/compare.js', import.meta.url), 'utf8'))(
    { getElementById: (id: string) => elements.get(id) }, fetch,
    { createRunPicker: () => ({ refresh() {} }), Admin: { onView() {} } },
  )
  const response = (name: string) => ({ warnings: [], methodology: name, models: [] })
  const oldRequest = elements.get('compare')!.onclick()
  elements.get('before')!.value = 'different-baseline'
  elements.get('before')!.onchange()
  assert.equal(elements.get('export')!.hidden, true)
  const newRequest = elements.get('compare')!.onclick()
  pending[1](response('current-result'))
  await newRequest
  assert.match(elements.get('result')!.innerHTML, /current-result/)
  pending[0](response('stale-result'))
  await oldRequest
  assert.doesNotMatch(elements.get('result')!.innerHTML, /stale-result/)
  elements.get('after')!.value = 'different-baseline'
  elements.get('after')!.onchange()
  assert.equal(elements.get('result')!.innerHTML, '')
  assert.equal(elements.get('compare')!.disabled, true, '同一次运行不能作为两个比较对象')
})
