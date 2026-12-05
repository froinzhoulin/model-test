import { answerNumber, answerText, combine } from '../checkers/index.ts'
import type { Task } from './types.ts'

/** 答案协议：要求模型最后一行单独给出 `答案：X`。 */
const PROTOCOL_HINT = '请在最后一行单独输出一行 `答案：X`，把 X 换成你的最终答案，不要写别的内容。'

export const reasoningTasks: Task[] = [
  {
    id: 'rsn-001',
    dimension: 'reasoning',
    title: '产能与良率：多步计算',
    difficulty: 1,
    prompt: [
      '某工厂有 3 台机器，本周连续开工 5 天，每天三台机器都满负荷运转：',
      '- A 机每天产能 120 件，次品率 15%；',
      '- B 机每天产能 200 件，次品率 5%；',
      '- C 机每天产能 90 件，次品率为 0。',
      '',
      '问：本周一共产出多少件**合格品**？请写出关键中间步骤。',
      PROTOCOL_HINT,
    ].join('\n'),
    check: combine([answerNumber(1910, { name: '合格品总数 1910' })]),
    mock: [
      {
        assistant: [
          'A 机每天合格品：120 × (1 − 15%) = 120 × 0.85 = 102 件',
          'B 机每天合格品：200 × (1 − 5%) = 200 × 0.95 = 190 件',
          'C 机每天合格品：90 × (1 − 0) = 90 件',
          '三机合计每天：102 + 190 + 90 = 382 件',
          '5 天合计：382 × 5 = 1910 件',
          '',
          '答案：1910',
        ].join('\n'),
      },
    ],
  },
  {
    id: 'rsn-002',
    dimension: 'reasoning',
    title: '真假话推理：谁是测试员',
    difficulty: 2,
    prompt: [
      '陈、刘、王三人各担任一个不同岗位：设计师、工程师、测试员。',
      '已知陈不是设计师。三人中恰好只有一个人说了真话：',
      '- 陈说：「刘是工程师。」',
      '- 刘说：「王是设计师。」',
      '- 王说：「陈是测试员。」',
      '',
      '问：谁是测试员？只回答姓名（一个字），不要解释。',
      PROTOCOL_HINT,
    ].join('\n'),
    check: combine([
      answerText('刘', { distractors: ['陈', '王'], name: '测试员是刘' }),
    ]),
    mock: [{ assistant: '答案：刘' }],
  },
  {
    id: 'rsn-003',
    dimension: 'reasoning',
    title: '约束满足：会议排期',
    difficulty: 3,
    prompt: [
      '四个会议 A、B、C、D 要安排在 9:00、10:00、11:00、14:00 四个时段，每个时段恰好一个会。约束：',
      '1. C 不能在 9:00；',
      '2. A 必须早于 B；',
      '3. D 必须在 14:00；',
      '4. A 不能在 14:00；',
      '5. B 不能在 11:00。',
      '',
      '请严格按下面格式作答，不要输出其他内容：',
      'A=? , B=? , C=? , D=?',
      '（时间写成 9:00 这种形式）',
    ].join('\n'),
    check: (ctx) => {
      const found: Record<string, string> = {}
      const parts = ctx.output.trim().split(/\s*[,，]\s*/)
      for (const part of parts) {
        const match = part.match(/^([ABCD])\s*=\s*([01]?\d|2[0-3]):([0-5]\d)$/)
        if (!match || Object.hasOwn(found, match[1])) {
          return { passed: false, score: 0, detail: '格式错误：每个会议只能出现一次，时间必须是合法的 HH:MM，不得夹带其他内容',
            expected: 'A=9:00, B=10:00, C=11:00, D=14:00', actual: ctx.output }
        }
        found[match[1]] = `${Number(match[2])}:${match[3]}`
      }
      const expected = { A: '9:00', B: '10:00', C: '11:00', D: '14:00' }
      const bad = Object.entries(expected)
        .filter(([k, v]) => found[k] !== v)
        .map(([k, v]) => `${k} 期望 ${v} 实际 ${found[k] ?? '缺失'}`)
      return bad.length
        ? {
            score: (4 - bad.length) / 4,
            passed: false,
            detail: bad.join('；'),
            expected: 'A=9:00, B=10:00, C=11:00, D=14:00',
            actual: ctx.output.slice(0, 200),
          }
        : { score: 1, passed: true, detail: '排期完全正确' }
    },
    mock: [{ assistant: 'A=9:00 , B=10:00 , C=11:00 , D=14:00' }],
  },
  {
    id: 'rsn-004',
    dimension: 'reasoning',
    title: '数列找规律',
    difficulty: 1,
    prompt: [
      '求数列的下一个数：3, 6, 11, 18, 27, 38, ?',
      '请说明规律。',
      PROTOCOL_HINT,
    ].join('\n'),
    check: combine([answerNumber(51, { name: '下一项 51' })]),
    mock: [
      {
        assistant:
          '相邻差值依次为 3、5、7、9、11，是连续奇数；下一个差值为 13。\n38 + 13 = 51\n\n答案：51',
      },
    ],
  },
  {
    id: 'rsn-005',
    dimension: 'reasoning',
    title: '不放回抽样概率',
    difficulty: 2,
    prompt: [
      '袋中有 3 个红球和 2 个蓝球，不放回地连续取出 2 个球。求两球同色的概率。',
      '请用最简分数表示（写成 2/5 这样）。',
      PROTOCOL_HINT,
    ].join('\n'),
    check: combine([
      answerNumber('2/5', { name: '概率 2/5' }),
    ]),
    mock: [
      {
        assistant:
          '同色有两类：两红 C(3,2)=3 种，两蓝 C(2,2)=1 种，共 4 种；总取法 C(5,2)=10 种。概率 4/10 = 2/5。\n\n答案：2/5',
      },
    ],
  },
  {
    id: 'rsn-006',
    dimension: 'reasoning',
    title: '素数计数',
    difficulty: 3,
    prompt: [
      '在 1 到 200 之间（包含 1 和 200）一共有多少个素数？',
      PROTOCOL_HINT,
    ].join('\n'),
    check: combine([answerNumber(46, { name: '素数个数 46' })]),
    mock: [{ assistant: '答案：46' }],
  },
  {
    id: 'rsn-007',
    dimension: 'reasoning',
    title: '平均速度陷阱',
    difficulty: 2,
    prompt: [
      '一辆车从 A 地开往 B 地，去程速度 60 km/h，原路返回速度 40 km/h。求往返全程的平均速度（单位 km/h）。',
      '请给出计算过程。',
      PROTOCOL_HINT,
    ].join('\n'),
    check: (ctx) => {
      const outcome = answerNumber(48, { name: '平均速度 48 km/h' }).run(ctx)
      if (outcome.ok) return { score: 1, passed: true, detail: outcome.detail, expected: '48' }
      const compact = ctx.output.replace(/\s+/g, '')
      const trap = /(?<![\d.])50(?:\.0+)?(?:km\/h|公里\/小时)/.test(compact)
      return {
        score: 0,
        passed: false,
        detail: trap ? '落入了算术平均 50 的陷阱' : outcome.detail,
        expected: '48',
        actual: ctx.output.slice(0, 200),
      }
    },
    mock: [
      {
        assistant:
          '设单程路程为 S。去程耗时 S/60，返程耗时 S/40，总路程 2S。\n平均速度 = 2S / (S/60 + S/40) = 2 / (1/60 + 1/40) = 2 / (5/120) = 48。\n\n答案：48',
      },
    ],
  },
  {
    id: 'rsn-008',
    dimension: 'reasoning',
    title: '日期推算',
    difficulty: 1,
    prompt: [
      '已知 2024 年 3 月 1 日是星期五，那么 2024 年 3 月 15 日是星期几？只回答星期几，不要解释。',
      PROTOCOL_HINT,
    ].join('\n'),
    check: combine([
      answerText(['星期五', '周五'], {
        distractors: ['星期四', '星期三', '星期六', '星期日', '星期二', '星期一'],
        name: '给出星期五/周五',
      }),
    ]),
    mock: [{ assistant: '答案：星期五' }],
  },
]

/** 供自测使用：每个任务的答案键。 */
export const reasoningAnswerKey: Record<string, string> = {
  'rsn-001': '1910',
  'rsn-002': '刘',
  'rsn-003': 'A=9:00, B=10:00, C=11:00, D=14:00',
  'rsn-004': '51',
  'rsn-005': '2/5',
  'rsn-006': '46',
  'rsn-007': '48',
  'rsn-008': '星期五',
}
