import type { RunReport, TranscriptEntry } from './types.ts'
import { readReviews } from './reviews.ts'
import { reconstructContext } from './rejudge.ts'
import { taskInputHash, GRADER_VERSION } from './provenance.ts'
import { selectTasksForProfile, type StoredTaskSet } from './taskSets.ts'
import { safeFile, readBoundedFile } from './util/runFiles.ts'

export interface ReviewAuditRow {
  modelId: string
  taskId: string
  attempt: number
  scoringVersion: string
  expectedPassed: boolean
  oldPassed: boolean
  newPassed: boolean
  result: 'fixed' | 'regression' | 'agreed' | 'unresolved'
  referenceAccepted: boolean | null
  detail: string
}

export async function auditHumanReviews(runDir: string, customTaskSets: StoredTaskSet[] = []) {
  const report = JSON.parse(await readBoundedFile(await safeFile(runDir, 'results.json'))) as RunReport
  const reviews = await readReviews(runDir)
  const tasks = new Map(selectTasksForProfile({ profile: report.config.profile, seed: report.config.seed,
    seeds: report.config.seeds }, customTaskSets).map(task => [task.id, task]))
  const rows: ReviewAuditRow[] = []
  const skipped: Array<{ modelId: string; taskId: string; attempt: number; reason: string }> = []
  for (const review of reviews) {
    if (review.verdict === 'disputed') {
      skipped.push({ modelId: review.modelId, taskId: review.taskId, attempt: review.attempt, reason: '人工结论仍有争议' })
      continue
    }
    const result = report.results.find(row => row.modelId === review.modelId && row.taskId === review.taskId)
    const savedTask = report.tasks.find(task => task.id === review.taskId)
    const task = tasks.get(review.taskId)
    const attempt = result?.attempts?.length ? result.attempts[review.attempt] : review.attempt === 0 ? result : undefined
    if (!task || !savedTask || !attempt) {
      skipped.push({ modelId: review.modelId, taskId: review.taskId, attempt: review.attempt, reason: '题目或采样记录不存在' })
      continue
    }
    if (savedTask.inputHash ? savedTask.inputHash !== taskInputHash(task) : savedTask.prompt !== task.prompt) {
      skipped.push({ modelId: review.modelId, taskId: review.taskId, attempt: review.attempt, reason: '题目输入已变化，不能直接回放' })
      continue
    }
    if (attempt.error && attempt.failureKind !== 'grader') {
      skipped.push({ modelId: review.modelId, taskId: review.taskId, attempt: review.attempt, reason: '原采样属于接口或执行失败，不能用于校准答案判分' })
      continue
    }
    if (!attempt.transcript?.length && !attempt.actual) {
      skipped.push({ modelId: review.modelId, taskId: review.taskId, attempt: review.attempt, reason: '缺少模型原文与调用记录' })
      continue
    }
    const transcript: TranscriptEntry[] = attempt.transcript?.length ? attempt.transcript : [{ role: 'assistant', content: attempt.actual ?? '' }]
    const expectedPassed = review.verdict === 'correct' ? attempt.passed : !attempt.passed
    let newPassed: boolean
    let detail: string
    try {
      const outcome = await task.check(reconstructContext(task, transcript))
      if (outcome.error) throw Error(outcome.error)
      newPassed = outcome.passed
      detail = outcome.detail
    } catch (error) {
      skipped.push({ modelId: review.modelId, taskId: review.taskId, attempt: review.attempt,
        reason: '当前判分器执行失败：' + (error as Error).message })
      continue
    }
    let referenceAccepted: boolean | null = null
    if (review.referenceAnswer && !task.tools?.length) {
      try {
        const reference = await task.check(reconstructContext(task, [{ role: 'assistant', content: review.referenceAnswer }]))
        referenceAccepted = !reference.error && reference.passed
      } catch { referenceAccepted = false }
    }
    const oldMatches = attempt.passed === expectedPassed
    const newMatches = newPassed === expectedPassed
    rows.push({ modelId: review.modelId, taskId: review.taskId, attempt: review.attempt,
      scoringVersion: review.scoringVersion, expectedPassed, oldPassed: attempt.passed, newPassed,
      result: oldMatches ? newMatches ? 'agreed' : 'regression' : newMatches ? 'fixed' : 'unresolved',
      referenceAccepted, detail })
  }
  return { runId: report.runId, currentScoringVersion: GRADER_VERSION, rows, skipped,
    summary: { reviewed: reviews.length, comparable: rows.length,
      oldAgreement: rows.filter(row => row.oldPassed === row.expectedPassed).length,
      newAgreement: rows.filter(row => row.newPassed === row.expectedPassed).length,
      fixed: rows.filter(row => row.result === 'fixed').length,
      regressions: rows.filter(row => row.result === 'regression').length,
      unresolved: rows.filter(row => row.result === 'unresolved').length,
      referenceRejected: rows.filter(row => row.referenceAccepted === false).length,
      skipped: skipped.length } }
}
