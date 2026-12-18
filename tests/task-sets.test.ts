import assert from 'node:assert/strict'
import { test } from 'node:test'
import http from 'node:http'
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  createStoredTaskSet, parseTaskSetDocument, selectTasksForProfile, taskSetDetail, taskSetSummaries,
} from '../src/taskSets.ts'
import { tasksFromStoredSet } from '../src/taskSets.ts'
import { validateTaskSet } from '../src/tasks/index.ts'
import { normalizePlan } from '../src/console/plans.ts'
import { startConsole } from '../src/console/server.ts'

const WEB_DIR = path.resolve(import.meta.dirname ?? '.', '..', 'web')

const document = {
  name: '导入测试题集',
  description: '用于验证导入与判定规则',
  version: '1.2',
  tasks: [
    {
      id: 'in-s01',
      dimension: 'reasoning',
      title: '加法并提取答案行',
      difficulty: 1,
      prompt: '计算 128 + 256，最后一行输出「答案：384」。',
      grading: { type: 'exact', expected: '384', fromAnswerLine: true },
    },
    {
      id: 'in-i01',
      dimension: 'instruction',
      title: '严格 JSON 输出',
      difficulty: 2,
      prompt: '只输出 JSON：{"ok":true,"items":[1,2]}',
      grading: { type: 'json', expected: { ok: true, items: [1, 2] } },
    },
    {
      id: 'in-c01',
      dimension: 'coding',
      title: '正则检查函数定义',
      difficulty: 2,
      prompt: '输出 function double(x) 的代码。',
      grading: { type: 'regex', pattern: 'function\\s+double\\s*\\(', flags: 'i' },
      sampleAnswer: 'function double(x) { return x * 2 }',
    },
    {
      id: 'in-c02',
      dimension: 'context',
      title: '数值容差判定',
      difficulty: 2,
      prompt: '答案取 3.14。',
      grading: { type: 'number', expected: 3.14, tolerance: 0.01 },
    },
    {
      id: 'in-c03',
      dimension: 'tools',
      title: '包含关键词',
      difficulty: 1,
      prompt: '说明退款需要审核。',
      grading: { type: 'contains', expected: ['退款', '审核'], ignoreCase: true },
      sampleAnswer: '退款需要审核后处理',
    },
  ],
}

function context(output: string) {
  return { task: {} as never, output, messages: [], toolCalls: [], toolResults: [], transcript: [] }
}

test('题集导入：声明式判定器执行与不合法内容校验', async () => {
  const parsed = parseTaskSetDocument(document)
  assert.equal(parsed.tasks.length, 5)
  const set = createStoredTaskSet(document, [])
  const tasks = tasksFromStoredSet(set)
  assert.deepEqual(validateTaskSet(tasks), [])
  const byId = new Map(tasks.map(task => [task.id, task]))
  const check = async (id: string, output: string) => (await byId.get(id)!.check(context(output))).passed

  assert.equal(await check('in-s01', '过程略\n答案：384'), true)
  assert.equal(await check('in-s01', '答案：385'), false)
  assert.equal(await check('in-s01', '384'), false)
  assert.equal(await check('in-i01', '```json\n{"ok":true,"items":[1,2]}\n```'), true)
  assert.equal(await check('in-i01', '{"ok":true,"items":[1,3]}'), false)
  assert.equal(await check('in-c01', 'function DOUBLE (x) { return x * 2 }'), true)
  assert.equal(await check('in-c01', 'const double = x => x * 2'), false)
  assert.equal(await check('in-c02', '结果是 3.1415'), true)
  assert.equal(await check('in-c02', '结果是 3.2'), false)
  assert.equal(await check('in-c03', '退款必须先审核'), true)
  assert.equal(await check('in-c03', '立即退款'), false)

  // 正则判定允许多个等价答案，不强制要求 sampleAnswer
  const noSample = createStoredTaskSet({ name: '无示例', tasks: [{
    id: 'r1', dimension: 'coding', title: '正则题', prompt: '随便答', grading: { type: 'regex', pattern: 'ok' },
  }] }, [])
  assert.deepEqual(validateTaskSet(tasksFromStoredSet(noSample)), [])

  assert.throws(() => parseTaskSetDocument({ name: '坏题集', tasks: [{ ...document.tasks[0], dimension: 'other' }] }), /dimension/)
  assert.throws(() => parseTaskSetDocument({ name: '坏题集', tasks: [{ ...document.tasks[0], grading: { type: 'shell', expected: 'x' } }] }), /type/)
  assert.throws(() => parseTaskSetDocument({ name: '坏题集', tasks: [{ ...document.tasks[0], grading: { type: 'regex', pattern: '[' } }] }), /正则/)
  assert.throws(() => parseTaskSetDocument({ name: '坏题集', tasks: [document.tasks[0], document.tasks[0]] }), /重复/)
  assert.throws(() => createStoredTaskSet(document, [set]), /同名题集/)
})

test('题集导入：内置题集摘要与详情可读取', () => {
  const summaries = taskSetSummaries([])
  assert.deepEqual(summaries.map(set => set.id), ['full', 'quick', 'challenge', 'holdout', 'project', 'business'])
  assert.equal(summaries.find(set => set.id === 'full')!.taskCount, 67)
  const detail = taskSetDetail('full', [], 20260101)
  assert.equal(detail.tasks.length, 67)
  assert.ok(detail.tasks.every(task => task.id && task.title && task.prompt && task.grading.type === 'builtin'))
  assert.equal(detail.byDimension.reasoning + detail.byDimension.instruction + detail.byDimension.coding +
    detail.byDimension.context + detail.byDimension.tools, 67)
})

test('题集导入：自定义题集进入计划校验与任务选择', () => {
  const set = createStoredTaskSet(document, [])
  const profile = `custom:${set.id}`
  const plan = normalizePlan({ modelIds: ['m1'], profile, repeat: 1 }, {}, [set])
  assert.equal(plan.profile, profile)
  assert.equal(selectTasksForProfile({ profile }, [set]).length, 5)
  assert.deepEqual(selectTasksForProfile({ profile, dimensions: ['coding'] }, [set]).map(task => task.id), ['in-c01'])
  assert.deepEqual(selectTasksForProfile({ profile, taskIds: ['in-i01'] }, [set]).map(task => task.id), ['in-i01'])
  assert.throws(() => normalizePlan({ modelIds: ['m1'], profile: 'custom:missing' }, {}, []), /题集不存在/)
})

test('控制台题集 API：查看内容、导入、模板占用保护、删除与运行', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-tasksets-'))
  const configPath = path.join(dir, 'models.json')
  await writeFile(configPath, JSON.stringify({
    models: [{ id: 'm1', label: 'Mock 参考', provider: 'mock', model: 'mock', params: { passRate: 1 } }],
    run: { concurrency: 1 },
  }), 'utf8')
  const server = await startConsole({ port: 0, configPath, webDir: WEB_DIR, outputDir: path.join(dir, 'reports') })
  const addr = server.address()
  const base = `http://127.0.0.1:${addr && typeof addr === 'object' ? addr.port : 0}`
  const request = async (url: string, init?: RequestInit) => {
    const response = await fetch(base + url, init)
    return { status: response.status, body: await response.json() }
  }
  try {
    const list = await request('/api/task-sets')
    assert.equal(list.status, 200)
    assert.equal(list.body.sets.length, 6)
    const builtin = await request('/api/task-sets/full')
    assert.equal(builtin.status, 200)
    assert.match(builtin.body.set.tasks[0].prompt, /\S/)
    assert.equal((await request('/api/task-sets/missing')).status, 404)

    const script = await fetch(`${base}/assets/tasksets.js`)
    assert.equal(script.status, 200)
    assert.match(await script.text(), /gradingSummary/)
    const html = await (await fetch(`${base}/`)).text()
    assert.ok(html.includes('data-view="tasksets"'))
    assert.ok(html.includes('/assets/tasksets.js'))

    const bad = await request('/api/task-sets', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '坏题集', tasks: [{ id: 'bad', dimension: 'reasoning', title: 't', prompt: 'p', grading: { type: 'exact' } }] }) })
    assert.equal(bad.status, 400)
    assert.match(bad.body.error, /expected/)

    const created = await request('/api/task-sets', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(document) })
    assert.equal(created.status, 201)
    const setId = created.body.set.id
    assert.match(setId, /^custom-/)
    assert.equal(created.body.set.profile, 'custom:' + setId)
    const stored = JSON.parse(await readFile(configPath, 'utf8'))
    assert.equal(stored.taskSets.length, 1)
    assert.equal(stored.taskSets[0].name, document.name)
    const duplicate = await request('/api/task-sets', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(document) })
    assert.equal(duplicate.status, 409)

    const detail = await request('/api/task-sets/' + setId)
    assert.equal(detail.status, 200)
    assert.equal(detail.body.set.builtin, false)
    assert.equal(detail.body.set.tasks.length, 5)
    assert.equal(detail.body.set.tasks[0].grading.type, 'exact')
    const state = await request('/api/state')
    assert.ok(state.body.taskSets.some((set: { id: string }) => set.id === setId))
    assert.equal(state.body.tasks.profiles['custom:' + setId].total, 5)

    const plan = { modelIds: ['m1'], profile: 'custom:' + setId, repeat: 1, dimensions: ['reasoning', 'instruction'] }
    const preflight = await request('/api/preflight', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(plan) })
    assert.equal(preflight.status, 200)
    assert.equal(preflight.body.samples, 2)
    const started = await request('/api/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(plan) })
    assert.equal(started.status, 202)
    let payload: any = null
    for (let i = 0; i < 200; i++) {
      payload = (await request('/api/run')).body
      if (payload.status !== 'running') break
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    assert.equal(payload.status, 'done', JSON.stringify(payload).slice(0, 300))
    const results = JSON.parse(await readFile(path.join(dir, 'reports', payload.runId, 'results.json'), 'utf8'))
    assert.equal(results.results.length, 2)
    assert.ok(results.results.every((item: { passed: boolean }) => item.passed), '导入题集的示例答案应全部通过')
    assert.ok(results.config.profile.startsWith('custom:'))

    // 被测试模板引用时不能删除题集
    const preset = await request('/api/presets', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '使用导入题集', plan: { ...plan, repeat: 1 } }) })
    assert.equal(preset.status, 200)
    const blocked = await request('/api/task-sets/' + setId, { method: 'DELETE' })
    assert.equal(blocked.status, 409)
    await request('/api/presets/' + preset.body.preset.id, { method: 'DELETE' })
    assert.equal((await request('/api/task-sets/full', { method: 'DELETE' })).status, 400)
    const removed = await request('/api/task-sets/' + setId, { method: 'DELETE' })
    assert.equal(removed.status, 200)
    assert.equal(JSON.parse(await readFile(configPath, 'utf8')).taskSets.length, 0)
    assert.equal((await request('/api/task-sets/missing')).status, 404)
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(dir, { recursive: true, force: true })
  }
})

test('控制台题集 API：新建题集并添加、修改、排序与删除题目', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mt-tasksets-edit-'))
  const configPath = path.join(dir, 'models.json')
  await writeFile(configPath, JSON.stringify({ models: [], run: { concurrency: 1 } }), 'utf8')
  const server = await startConsole({ port: 0, configPath, webDir: WEB_DIR, outputDir: path.join(dir, 'reports') })
  const addr = server.address()
  const base = `http://127.0.0.1:${addr && typeof addr === 'object' ? addr.port : 0}`
  const request = async (url: string, init?: RequestInit) => {
    const response = await fetch(base + url, init)
    return { status: response.status, body: await response.json() }
  }
  const jsonHeaders = { 'content-type': 'application/json' }
  try {
    const created = await request('/api/task-sets', { method: 'POST', headers: jsonHeaders,
      body: JSON.stringify({ name: '可编辑题集', description: '新建后调整', version: '0.1', tasks: [] }) })
    assert.equal(created.status, 201)
    const id = created.body.set.id
    assert.equal(created.body.set.taskCount, 0)
    let detail = await request('/api/task-sets/' + id)
    assert.deepEqual(detail.body.set.tasks, [])

    const first = {
      id: 'edit-001', dimension: 'reasoning', title: '第一题', difficulty: 1,
      prompt: '1 + 1 等于多少？最后一行输出「答案：2」。',
      grading: { type: 'exact', expected: '2', fromAnswerLine: true },
    }
    const second = {
      id: 'edit-002', dimension: 'instruction', title: '第二题', difficulty: 2,
      prompt: '输出 {"ok":true}', grading: { type: 'json', expected: { ok: true } },
    }
    const added = await request('/api/task-sets/' + id + '/tasks', { method: 'POST', headers: jsonHeaders, body: JSON.stringify(first) })
    assert.equal(added.status, 201)
    assert.equal(added.body.set.tasks.length, 1)
    assert.equal(added.body.set.tasks[0].timeoutMs, null)
    assert.equal(added.body.set.tasks[0].sampleAnswer, null)
    assert.equal(added.body.set.tasks[0].mockSample, '答案：2')
    const addedSecond = await request('/api/task-sets/' + id + '/tasks', { method: 'POST', headers: jsonHeaders, body: JSON.stringify(second) })
    assert.equal(addedSecond.status, 201)
    assert.deepEqual(addedSecond.body.set.tasks.map((task: { id: string }) => task.id), ['edit-001', 'edit-002'])

    const duplicateId = await request('/api/task-sets/' + id + '/tasks', { method: 'POST', headers: jsonHeaders, body: JSON.stringify(first) })
    assert.equal(duplicateId.status, 400)
    assert.match(duplicateId.body.error, /重复/)
    const invalid = await request('/api/task-sets/' + id + '/tasks', { method: 'POST', headers: jsonHeaders,
      body: JSON.stringify({ ...first, id: 'edit-bad', grading: { type: 'exact' } }) })
    assert.equal(invalid.status, 400)

    const edited = await request('/api/task-sets/' + id + '/tasks/edit-001', { method: 'PUT', headers: jsonHeaders,
      body: JSON.stringify({ ...first, title: '修改后的第一题', prompt: '计算 2 + 2。', difficulty: 3,
        grading: { type: 'number', expected: 4, tolerance: 0.01, fromAnswerLine: true }, sampleAnswer: '答案：4', timeoutMs: 5000 }) })
    assert.equal(edited.status, 200)
    const changed = edited.body.set.tasks.find((task: { id: string }) => task.id === 'edit-001')
    assert.equal(changed.title, '修改后的第一题')
    assert.equal(changed.difficulty, 3)
    assert.equal(changed.grading.type, 'number')
    assert.equal(changed.grading.tolerance, 0.01)
    assert.equal(changed.sampleAnswer, '答案：4')
    assert.equal(changed.timeoutMs, 5000)
    // 与第一题示例答案一致的判定器能够通过
    const taskModel = tasksFromStoredSet(JSON.parse(await readFile(configPath, 'utf8')).taskSets[0])
      .find((task: { id: string }) => task.id === 'edit-001')!
    assert.equal((await taskModel.check(context('过程略\n答案：4.005'))).passed, true)
    assert.equal((await taskModel.check(context('答案：4.5'))).passed, false)

    const reordered = await request('/api/task-sets/' + id + '/order', { method: 'PUT', headers: jsonHeaders,
      body: JSON.stringify({ taskIds: ['edit-002', 'edit-001'] }) })
    assert.equal(reordered.status, 200)
    assert.deepEqual(reordered.body.set.tasks.map((task: { id: string }) => task.id), ['edit-002', 'edit-001'])
    const badOrder = await request('/api/task-sets/' + id + '/order', { method: 'PUT', headers: jsonHeaders,
      body: JSON.stringify({ taskIds: ['edit-002'] }) })
    assert.equal(badOrder.status, 400)

    const removedTask = await request('/api/task-sets/' + id + '/tasks/edit-002', { method: 'DELETE' })
    assert.equal(removedTask.status, 200)
    assert.deepEqual(removedTask.body.set.tasks.map((task: { id: string }) => task.id), ['edit-001'])
    assert.equal((await request('/api/task-sets/' + id + '/tasks/missing', { method: 'DELETE' })).status, 404)
    assert.equal((await request('/api/task-sets/full/tasks', { method: 'POST', headers: jsonHeaders, body: JSON.stringify(first) })).status, 400)

    const stored = JSON.parse(await readFile(configPath, 'utf8'))
    assert.equal(stored.taskSets.length, 1)
    assert.equal(stored.taskSets[0].tasks.length, 1)
    assert.equal(stored.taskSets[0].tasks[0].title, '修改后的第一题')
    const html = await (await fetch(`${base}/`)).text()
    assert.ok(html.includes('taskset-create-dialog'))
    assert.ok(html.includes('task-editor-dialog'))
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(dir, { recursive: true, force: true })
  }
})
