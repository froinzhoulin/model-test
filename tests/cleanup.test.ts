import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { cleanupRuns } from '../src/cleanup.ts'
import { startConsole } from '../src/console/server.ts'
import { runEvaluation } from '../src/runner.ts'
import { ALL_TASKS } from '../src/tasks/index.ts'

test('cleanup previews first, preserves recent and reviewed runs, removes only eligible old runs', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'model-test-cleanup-'))
  const old = new Date('2026-01-01T00:00:00Z')
  try {
    for (const [id, marker, reviewed] of [
      ['20260101-000001', true, false],
      ['20260101-000002', true, true],
      ['20260101-000003', false, false],
      ['20260101-000004', true, false],
      ['20260101-000005', true, false],
    ] as const) {
      const dir = path.join(root, id)
      await mkdir(dir)
      if (marker) await writeFile(path.join(dir, 'results.json'), '{}')
      if (reviewed) await writeFile(path.join(dir, 'human-reviews.json'), '[]')
      await utimes(dir, old, old)
    }
    const unrelated = path.join(root, 'notes')
    await mkdir(unrelated)
    await writeFile(path.join(unrelated, 'results.json'), 'keep')
    const opts = { root, now: new Date('2026-03-01T00:00:00Z'), retentionDays: 30, keepLatest: 1 }
    const preview = await cleanupRuns(opts)
    assert.deepEqual(preview.candidates.map(x => x.runId), ['20260101-000004', '20260101-000001'])
    assert.equal(preview.removed.length, 0)
    const applied = await cleanupRuns({ ...opts, apply: true })
    assert.deepEqual(applied.removed, preview.candidates.map(x => x.runId))
    assert.equal(await readFile(path.join(root, '20260101-000005', 'results.json'), 'utf8'), '{}')
    assert.equal(await readFile(path.join(root, '20260101-000002', 'human-reviews.json'), 'utf8'), '[]')
    assert.equal(await readFile(path.join(unrelated, 'results.json'), 'utf8'), 'keep')
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('starting an evaluation automatically removes expired run cache', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'model-test-autocleanup-'))
  const old = new Date('2025-01-01T00:00:00Z')
  const logger = { info() {}, warn() {}, error() {}, success() {}, step() {}, plain() {} }
  try {
    for (let i = 1; i <= 11; i++) {
      const dir = path.join(root, `20250101-0000${String(i).padStart(2, '0')}`)
      await mkdir(dir)
      await writeFile(path.join(dir, 'results.json'), '{}')
      await utimes(dir, old, old)
    }
    await runEvaluation({
      config: { models: [{ id: 'm', label: 'M', provider: 'mock', model: 'm', params: { passRate: 1 } }], outputDir: root },
      tasks: [ALL_TASKS[0]], logger,
    })
    assert.equal(existsSync(path.join(root, '20250101-000001')), false)
    assert.equal(existsSync(path.join(root, '20250101-000002')), true)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('opening the console automatically checks expired run cache', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'model-test-console-cleanup-'))
  const reports = path.join(root, 'reports')
  let server: Awaited<ReturnType<typeof startConsole>> | undefined
  try {
    await mkdir(reports)
    const old = new Date('2025-01-01T00:00:00Z')
    for (let i = 1; i <= 11; i++) {
      const dir = path.join(reports, `20250101-0000${String(i).padStart(2, '0')}`)
      await mkdir(dir)
      await writeFile(path.join(dir, 'results.json'), '{}')
      await utimes(dir, old, old)
    }
    const configPath = path.join(root, 'models.json')
    await writeFile(configPath, JSON.stringify({ models: [], run: { outputDir: reports } }))
    server = await startConsole({ port: 0, configPath, webDir: path.resolve('web') })
    for (let i = 0; i < 100 && existsSync(path.join(reports, '20250101-000001')); i++) {
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    assert.equal(existsSync(path.join(reports, '20250101-000001')), false)
  } finally {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()))
    await rm(root, { recursive: true, force: true })
  }
})
