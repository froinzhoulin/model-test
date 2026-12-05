import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  extractAnswerSegment,
  extractNumericCandidates,
  matchTextAnswer,
  normalizeAnswerText,
  normalizeMathText,
  parseExpectedNumber,
} from '../src/checkers/answer.ts'
import { answerNumber, answerText, combine, containsNumber } from '../src/checkers/index.ts'
import type { CheckContext } from '../src/tasks/types.ts'
import type { Task } from '../src/tasks/types.ts'

const DUMMY_TASK: Task = {
  id: 'test-000',
  dimension: 'reasoning',
  title: '测试题',
  difficulty: 1,
  prompt: 'p',
  check: () => ({ score: 0, passed: false, detail: '' }),
}

function ctx(output: string): CheckContext {
  return {
    task: DUMMY_TASK,
    output,
    messages: [],
    toolCalls: [],
    toolResults: [],
    transcript: [],
  }
}

/* ------------------------------------------------------------------ */
/* 答案片段定位                                                        */
/* ------------------------------------------------------------------ */

test('答案片段：协议行优先，其次最后一行', () => {
  const s1 = extractAnswerSegment('推理过程……\n答案：1910')
  assert.equal(s1.source, 'protocol')
  assert.equal(s1.text, '1910')

  const s2 = extractAnswerSegment('推理过程……\n1910')
  assert.equal(s2.source, 'last-line')
  assert.equal(s2.text, '1910')

  // 中间先给一次结论、最后又改口 → 取最后一次
  const s3 = extractAnswerSegment('答案：2000\n再算一遍\n答案：1910')
  assert.equal(s3.text, '1910')

  // markdown 强调不影响识别
  const s4 = extractAnswerSegment('**答案**：1910')
  assert.equal(s4.source, 'protocol')
  assert.equal(s4.text, '1910')

  // 英文协议
  assert.equal(extractAnswerSegment('Final answer: 48').source, 'protocol')
})

/* ------------------------------------------------------------------ */
/* 归一化                                                              */
/* ------------------------------------------------------------------ */

test('LaTeX 归一化：\\frac{2}{5} → 2/5', () => {
  assert.equal(normalizeMathText('\\frac{2}{5}'), '2/5')
  assert.equal(normalizeMathText('\\left( x \\right)'), '( x )')
  assert.equal(normalizeMathText('15\\%'), '15%')
  assert.equal(normalizeMathText('$2/5$'), '2/5')
})

test('文本归一化：忽略空白、标点与全角', () => {
  assert.equal(normalizeAnswerText('　周航。'), '周航')
  assert.equal(normalizeAnswerText('Friday'), 'friday')
})

/* ------------------------------------------------------------------ */
/* 数值等价                                                            */
/* ------------------------------------------------------------------ */

test('数值候选项能识别分数、百分数与千分位', () => {
  const vals = (t: string) => extractNumericCandidates(t).map((c) => c.value)
  assert.deepEqual(vals('2/5'), [0.4])
  assert.deepEqual(vals('4/10'), [0.4])
  assert.deepEqual(vals('40%'), [0.4])
  assert.deepEqual(vals('\\frac{2}{5}'), [0.4])
  assert.deepEqual(vals('1,910'), [1910])
  assert.deepEqual(vals('0.4'), [0.4])
})

test('等价判定：2/5 ≡ 4/10 ≡ 0.4 ≡ 40%', () => {
  const exp = parseExpectedNumber('2/5')
  const ok = (t: string) => extractNumericCandidates(t).some((c) => !c.negated && c.value === exp.value)
  assert.ok(ok('2/5'))
  assert.ok(ok('4/10'))
  assert.ok(ok('0.4'))
  assert.ok(ok('40%'))
  assert.ok(!ok('3/10'))
  assert.ok(!ok('30%'))
})

test('否定语境：数字出现在否定标记之后或之后跟随「不是答案」都被否掉', () => {
  const cands = (t: string) => extractNumericCandidates(t)
  assert.equal(cands('不是 1910 件，而是 2000 件')[0].negated, true)
  assert.equal(cands('不是 1910 件，而是 2000 件')[1].negated, false)
  assert.equal(cands('答案是 2000 而不是 1910')[1].negated, true)
  assert.equal(cands('答案是 2000 而不是 1910')[0].negated, false)
  assert.equal(cands('1910 不是答案')[0].negated, true)
  assert.equal(cands('答案不是 2/5，而是 3/10')[0].negated, true)
  assert.equal(cands('答案不是 2/5，而是 3/10')[1].negated, false)
})

/* ------------------------------------------------------------------ */
/* 判定器                                                              */
/* ------------------------------------------------------------------ */

test('answerNumber：等价写法都算对', () => {
  const check = answerNumber('2/5')
  for (const out of ['2/5', '答案是 2/5', '答案：\\frac{2}{5}', '答案：4/10', '答案：40%', '答案：0.4']) {
    assert.equal(check.run(ctx(out)).ok, true, `应判对：${out}`)
  }
})

test('answerNumber：否定句不得判对', () => {
  const check = answerNumber('2/5')
  for (const out of ['答案不是 2/5，而是 3/10', '不是 2/5', '答案是 3/10']) {
    const r = check.run(ctx(out))
    assert.equal(r.ok, false, `不应判对：${out}`)
  }
})

test('answerNumber：百分数只转换一次，不能接受百倍或百分之一的值', () => {
  for (const expected of ['2/5', 0.4, '40%']) {
    const check = answerNumber(expected)
    for (const answer of ['40%', '0.4', '2/5']) {
      assert.equal(check.run(ctx(`答案：${answer}`)).ok, true)
    }
    for (const answer of ['0.4%', '4000%']) {
      assert.equal(check.run(ctx(`答案：${answer}`)).ok, false, `${expected} 不等于 ${answer}`)
    }
  }
  assert.equal(answerNumber('40%').run(ctx('答案：40')).ok, true, '保留裸写百分数的兼容行为')
})

test('answerNumber：整数答案不会被百分数或小数混过', () => {
  const check = answerNumber(1910)
  assert.equal(check.run(ctx('答案：1910')).ok, true)
  assert.equal(check.run(ctx('答案：1910.0')).ok, true)
  assert.equal(check.run(ctx('答案：19.10')).ok, false)
  assert.equal(check.run(ctx('答案：191000')).ok, false)
  assert.equal(check.run(ctx('答案：1910%')).ok, false)
})

test('answerNumber：协议行里没有数字就去正文里捞', () => {
  const check = answerNumber(1910)
  const r = check.run(ctx('答案：见上\n\n合计 1910 件'))
  assert.equal(r.ok, false, '协议行存在时应以协议行为准')
})

test('answerText：干扰项与否定句都不得判对', () => {
  const check = answerText('周航', { distractors: ['许澈'] })
  assert.equal(check.run(ctx('答案：周航')).ok, true)
  assert.equal(check.run(ctx('答案：许澈')).ok, false)
  assert.equal(check.run(ctx('答案：许澈、周航')).ok, false)
  assert.equal(check.run(ctx('答案：不是周航，是许澈')).ok, false)
})

test('answerText：老数据没有协议行时按包含判定，不误杀正确答案', () => {
  const check = answerText('周航', { distractors: ['许澈'] })
  assert.equal(check.run(ctx('该工单 GR-4821 的负责人是周航')).ok, true)
})

test('containsNumber：否定语境里的数字不算命中', () => {
  const check = containsNumber(1910)
  assert.equal(check.run(ctx('合计 1910 件')).ok, true)
  assert.equal(check.run(ctx('不是 1910 件，而是 2000 件')).ok, false)
})

test('combine：子判定部分通过时给部分分', () => {
  const check = combine([answerNumber(1910), answerNumber(2000)])
  const r = check(ctx('答案：1910'))
  assert.equal(r.passed, false)
  assert.equal(r.score, 0.5)
})

test('matchTextAnswer：整行相等直接命中', () => {
  const m = matchTextAnswer(extractAnswerSegment('答案：周航'), ['周航'], [])
  assert.equal(m.ok, true)
})
