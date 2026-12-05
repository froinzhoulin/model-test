import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { runEvaluation } from '../src/runner.ts'
import { selectTasks } from '../src/tasks/index.ts'
import { saveReview, validateReview } from '../src/reviews.ts'
import { auditHumanReviews } from '../src/reviewAudit.ts'
import type { RunReport } from '../src/types.ts'

const logger = { info() {}, warn() {}, error() {}, success() {}, step() {}, plain() {} }

test('复核原因兼容旧记录，校验选项与结论并拒绝未完成模板', () => {
  const report = { results: [{ modelId: 'm', taskId: 't' }] } as RunReport
  const input = { modelId: 'm', taskId: 't', attempt: 0, verdict: 'misjudged', reason: '模型的 1/2 与要求的 0.5 等价', scoringVersion: 'v1' }
  assert.equal(validateReview(input, report).reasonCode, undefined)
  assert.throws(() => validateReview({ ...input, verdict: ['misjudged'] }, report), /标记无效/)
  assert.equal(validateReview({ ...input, reasonCode: 'equivalent_answer' }, report).reasonCode, 'equivalent_answer')
  assert.throws(() => validateReview({ ...input, reasonCode: 'content_error' }, report), /不匹配/)
  assert.throws(() => validateReview({ ...input, reasonCode: 'invented' }, report), /不匹配/)
  assert.throws(() => validateReview({ ...input, reasonCode: ['equivalent_answer'] }, report), /不匹配/)
  assert.throws(() => validateReview({ ...input, reason: '关键证据：【待补充：原文】' }, report), /关键证据/)
})

test('人工标准样本能检出已修复误判与新回归', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'review-audit-'))
  try {
    const tasks = selectTasks({ taskIds: ['rsn-001', 'rsn-002'] })
    const outcome = await runEvaluation({ config: { models: [{ id: 'm', label: 'm', provider: 'mock', model: 'reference' }], outputDir: root }, tasks, logger })
    const report = JSON.parse(await readFile(outcome.resultsPath, 'utf8')) as RunReport
    report.results[0].passed = false
    report.results[0].score = 0
    report.results[1].transcript = [{ role: 'assistant', content: 'wrong' }]
    await writeFile(outcome.resultsPath, JSON.stringify(report), 'utf8')
    await saveReview(outcome.outputDir, validateReview({ modelId: 'm', taskId: 'rsn-001', attempt: 0,
      verdict: 'misjudged', reason: '原文正确', referenceAnswer: report.results[0].actual,
      scoringVersion: 'old' }, report))
    await saveReview(outcome.outputDir, validateReview({ modelId: 'm', taskId: 'rsn-002', attempt: 0,
      verdict: 'correct', reason: '原判正确', scoringVersion: 'old' }, report))
    const audit = await auditHumanReviews(outcome.outputDir)
    assert.equal(audit.summary.reviewed, 2)
    assert.equal(audit.summary.fixed, 1)
    assert.equal(audit.summary.regressions, 1)
    assert.equal(audit.summary.newAgreement, 1)
    assert.equal(audit.rows.find(row => row.taskId === 'rsn-001')?.referenceAccepted, true)
  } finally { await rm(root, { recursive: true, force: true }) }
})
