import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

test('选型页：覆盖不足的模型不参与排名，权重可见', async () => {
  const script = readFileSync(new URL('../web/selection.js', import.meta.url), 'utf8')
  const elements = new Map<string, {
    value: string; innerHTML: string; textContent: string; onchange?: () => void;
    addEventListener: (name: string, handler: () => void) => void;
    dispatchEvent: (event: { type: string }) => void
  }>()
  for (const id of ['run', 'scenario', 'ability', 'stability', 'latency', 'cost', 'weight-note', 'rows', 'notice']) {
    const handlers = new Map<string, () => void>()
    elements.set(id, { value: id === 'run' ? '20261102-123456' : id === 'ability' ? '100' : '0',
      innerHTML: '', textContent: '', addEventListener(name, handler) { handlers.set(name, handler) },
      dispatchEvent(event) { if (event.type === 'change') this.onchange?.(); handlers.get(event.type)?.() } })
  }
  const model = (id: string, coverage: number) => ({ modelId: id, label: id, balancedScore: id === 'partial' ? 1 : 0.8,
    coverage, tasks: coverage === 1 ? 2 : 1, effectiveTasks: coverage === 1 ? 2 : 1,
    repeatedTasks: 0, sampleCounts: [1], instability: null, latencyMedianMs: 100,
    cost: { currency: null, coverage: 0, costPerPass: null } })
  const fetch = async (url: string) => ({ ok: true, json: async () => url === '/api/runs'
    ? { runs: [{ runId: '20261102-123456', models: [{}, {}] }] }
    : { repeat: 1, models: [model('partial', 0.5), model('complete', 1)], warnings: [] } })
  new Function('document', 'fetch', 'Event', 'window', script)(
    { getElementById: (id: string) => elements.get(id) }, fetch, class Event { type: string; constructor(type: string) { this.type = type } },
    { Admin: { onView: (_id: string, handler: () => void) => handler() },
      createRunPicker: (options: { loaded: (runs: unknown[], previous: string[]) => void }) => ({ refresh: async () => {
        const list = await (await fetch('/api/runs')).json()
        options.loaded(list.runs!, ['20261102-123456'])
      } }),
    },
  )
  await new Promise(resolve => setTimeout(resolve, 0))
  const rows = elements.get('rows')!.innerHTML
  assert.match(rows, /partial[\s\S]*?数据不足/)
  assert.match(rows, /complete[\s\S]*?80\.0/)
  assert.match(elements.get('weight-note')!.textContent, /能力 100\.0%/)
})
