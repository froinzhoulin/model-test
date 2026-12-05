import { writeFile, rename, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type { RunReport } from './types.ts'
import { REVIEW_REASONS } from './reviewGuidance.ts'
import type { ReviewReasonCode } from './reviewGuidance.ts'
import { safeFile, readBoundedFile } from './util/runFiles.ts'

export type ReviewVerdict = 'correct' | 'misjudged' | 'disputed'
export interface HumanReview {
  modelId: string
  taskId: string
  attempt: number
  verdict: ReviewVerdict
  reason: string
  reasonCode?: ReviewReasonCode
  referenceAnswer: string
  scoringVersion: string
  reviewedAt: string
}

export function validateReview(input: unknown, report: RunReport): HumanReview {
  if (!input || typeof input !== 'object') throw new Error('复核内容无效')
  const value = input as Record<string, unknown>
  const modelId = value.modelId
  const taskId = value.taskId
  const attempt = value.attempt
  if (typeof modelId !== 'string' || typeof taskId !== 'string' || typeof attempt !== 'number') throw new Error('复核目标无效')
  const result = report.results.find(r => r.modelId === modelId && r.taskId === taskId)
  if (!result || !Number.isSafeInteger(attempt) || attempt < 0 || attempt >= (result.attempts?.length ?? 1)) {
    throw new Error('复核目标不存在')
  }
  if (typeof value.verdict !== 'string' || !['correct', 'misjudged', 'disputed'].includes(value.verdict)) throw new Error('复核标记无效')
  if (typeof value.reason !== 'string' || typeof value.scoringVersion !== 'string' ||
      (value.referenceAnswer !== undefined && typeof value.referenceAnswer !== 'string')) throw new Error('复核字段类型无效')
  const reason = value.reason.trim()
  const referenceAnswer = (value.referenceAnswer ?? '').trim()
  const scoringVersion = value.scoringVersion.trim()
  let reasonCode: ReviewReasonCode | undefined
  if (value.reasonCode !== undefined) {
    const option = REVIEW_REASONS.find(option => option.id === value.reasonCode)
    if (!option || option.verdict !== value.verdict) throw new Error('常用原因与复核结论不匹配')
    reasonCode = option.id
  }
  if (!reason || reason.length > 4000) throw new Error('请填写 1–4000 字的复核理由')
  if (/【待补充：[\s\S]*?】/.test(reason)) throw new Error('请补充理由模板中的关键证据')
  if (referenceAnswer.length > 20000) throw new Error('人工标准答案过长')
  if (!scoringVersion || scoringVersion.length > 200) throw new Error('请填写评分版本')
  return { modelId, taskId, attempt, verdict: value.verdict as ReviewVerdict,
    reason, ...(reasonCode ? { reasonCode } : {}), referenceAnswer, scoringVersion, reviewedAt: new Date().toISOString() }
}

export async function readReviews(runDir: string): Promise<HumanReview[]> {
  try {
    const data = JSON.parse(await readBoundedFile(await safeFile(runDir, 'human-reviews.json'), 4 * 1024 * 1024))
    return Array.isArray(data) ? data : []
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

const pending = new Map<string, Promise<void>>()

export async function saveReview(runDir: string, review: HumanReview): Promise<HumanReview[]> {
  const target = path.join(runDir, 'human-reviews.json')
  const previous = pending.get(target) ?? Promise.resolve()
  const operation = previous.then(async () => {
    const reviews = await readReviews(runDir)
    const index = reviews.findIndex(r => r.modelId === review.modelId && r.taskId === review.taskId && r.attempt === review.attempt)
    if (index >= 0) reviews[index] = review
    else reviews.push(review)
    const temporary = `${target}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, JSON.stringify(reviews, null, 2), 'utf8')
      await rename(temporary, target)
    } finally {
      await unlink(temporary).catch(() => {})
    }
    return reviews
  })
  const tail = operation.then(() => {}, () => {})
  pending.set(target, tail)
  try { return await operation }
  finally { if (pending.get(target) === tail) pending.delete(target) }
}
