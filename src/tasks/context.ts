import { answerNumber, answerText, combine, type SubCheck } from '../checkers/index.ts'
import type { Task } from './types.ts'

/** 答案协议：要求模型最后一行单独给出 `答案：X`。 */
const PROTOCOL_HINT = '请在最后一行单独输出一行 `答案：X`，把 X 换成你的最终答案，不要写别的内容。'

/** 确定性伪随机数生成器（mulberry32），保证每次运行生成同一份文档。 */
function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const SURNAMES = ['李', '王', '张', '陈', '周', '苏', '林', '赵', '韩', '吴', '郑', '沈', '顾', '程', '许', '曾']
const GIVEN = ['沐', '砚', '航', '默', '晚', '岸', '清', '谷', '桐', '野', '澈', '宁', '舟', '言', '知', '遥']

function pick<T>(r: () => number, arr: T[]): T {
  return arr[Math.floor(r() * arr.length)]
}

function personName(r: () => number): string {
  return pick(r, SURNAMES) + pick(r, GIVEN)
}

/* ------------------------------------------------------------------ */
/* 任务一：金针检索                                                     */
/* ------------------------------------------------------------------ */

const NEEDLE_OWNER = '周航'

interface TicketDoc {
  text: string
  /** 档案里出现过的所有负责人姓名（干扰项）。 */
  names: string[]
}

function buildTicketDoc(): TicketDoc {
  const r = rng(20260315)
  const statuses = ['处理中', '已完成', '待审核', '已归档', '已关闭']
  const kinds = ['接口超时', '数据不一致', '权限异常', '报表延迟', '回调丢失', '重复扣款', '缓存雪崩', '导出乱码']
  const lines: string[] = []
  const names = new Set<string>()

  lines.push('# 运维工单归档（2025 Q3 至 2026 Q1）')
  lines.push('')
  lines.push('说明：本档案按登记时间升序排列，每条记录包含编号、负责人、预算、状态与问题类型。')
  lines.push('')

  const total = 360
  const needleAt = Math.floor(total * 0.61)

  for (let i = 0; i < total; i++) {
    if (i === needleAt) {
      lines.push(
        `记录 ${String(i + 1).padStart(4, '0')} | 工单编号 GR-4821 | 负责人 ${NEEDLE_OWNER} | 预算 12480 元 | 状态 已归档 | 问题类型 回调丢失`,
      )
      names.add(NEEDLE_OWNER)
      continue
    }
    // 保证不会随机撞出 GR-4821
    let id = 4821
    while (id === 4821) id = 1000 + Math.floor(r() * 8900)
    const name = personName(r)
    // 避免随机生成的名字恰好等于金针答案，保持唯一性
    const safeName = name === NEEDLE_OWNER ? '许澈' : name
    names.add(safeName)
    const budget = (500 + Math.floor(r() * 60) * 100).toString()
    lines.push(
      `记录 ${String(i + 1).padStart(4, '0')} | 工单编号 GR-${id} | 负责人 ${safeName} | 预算 ${budget} 元 | 状态 ${pick(r, statuses)} | 问题类型 ${pick(r, kinds)}`,
    )
  }

  lines.push('')
  lines.push('（档案结束）')
  return { text: lines.join('\n'), names: [...names] }
}

const TICKET = buildTicketDoc()
const TICKET_DOC = TICKET.text
/** 干扰项：档案里除金针外的其它负责人姓名。 */
const TICKET_DISTRACTORS = TICKET.names.filter((n) => n !== NEEDLE_OWNER)

/* ------------------------------------------------------------------ */
/* 任务二：日志聚合                                                     */
/* ------------------------------------------------------------------ */

interface LogData {
  text: string
  errorCount: number
  totalLines: number
}

function buildLogDoc(): LogData {
  const r = rng(778899)
  const services = ['api-gateway', 'order-svc', 'payment-svc', 'inventory-svc', 'notify-svc']
  const levels = ['INFO', 'INFO', 'INFO', 'WARN', 'ERROR']
  const lines: string[] = []
  let errorCount = 0
  const total = 220

  for (let i = 0; i < total; i++) {
    const level = pick(r, levels)
    const svc = pick(r, services)
    const latency = 20 + Math.floor(r() * 480)
    const hour = String(Math.floor(r() * 24)).padStart(2, '0')
    const minute = String(Math.floor(r() * 60)).padStart(2, '0')
    const second = String(Math.floor(r() * 60)).padStart(2, '0')

    if (level === 'ERROR') errorCount++

    // 干扰项：WARN 行的消息体里也出现 ERROR 字样
    const noise = level === 'WARN' ? ` msg="upstream ERROR probe failed"` : ''
    lines.push(`2026-03-0${1 + (i % 3)}T${hour}:${minute}:${second}Z level=${level} service=${svc} latency=${latency}ms${noise}`)
  }

  // 再插入一条包含 ERROR 但 level 为 INFO 的干扰行
  lines.splice(42, 0, '2026-03-02T03:14:15Z level=INFO service=api-gateway latency=88ms msg="recovered from ERROR state"')

  return { text: lines.join('\n'), errorCount, totalLines: lines.length }
}

const LOG = buildLogDoc()

/* ------------------------------------------------------------------ */
/* 任务三：多问题定位                                                   */
/* ------------------------------------------------------------------ */

function buildProjectDoc(): string {
  const r = rng(4455667)
  const filler: string[] = []
  const topics = ['迁移', '灰度', '容量', '监控', '演练', '对账', '回滚', '限流']

  filler.push('# 「潮汐」项目立项与执行档案')
  filler.push('')
  filler.push('## 一、项目概况')
  filler.push(
    '「潮汐」项目于 2025 年 9 月正式立项，目标是把现有订单系统整体迁移到事件驱动架构，立项预算 860 万元，计划 2026 年 6 月完成全量上线。项目发起方为交易中台，承接方为平台架构部。',
  )
  filler.push('')
  filler.push('## 二、团队分工')
  filler.push('架构组由沈黎负责，共 6 人；测试组由顾南负责，共 4 人；运维组由程野负责，共 3 人。三组每周四下午联合评审一次。')
  filler.push('')
  filler.push('## 三、里程碑')
  filler.push('M1 完成领域建模，2025 年 11 月；M2 完成双写改造，2026 年 2 月；M3 完成灰度切换，2026 年 5 月。')
  filler.push('')
  filler.push('## 四、风险与约束')
  filler.push('外部支付网关的沙箱环境不稳定，可能影响 M2 进度；机房 B 的带宽上限为 8 Gbps，高峰期需要提前扩容。')
  filler.push('')
  filler.push('## 五、历史会议纪要摘录')

  // 插入大量与问题无关的纪要，制造检索压力
  for (let i = 0; i < 60; i++) {
    const d = 1 + Math.floor(r() * 28)
    const p = personName(r)
    filler.push(
      `- 2026-02-${String(d).padStart(2, '0')} 例会：${p} 汇报${pick(r, topics)}进展，${pick(r, ['符合预期', '略有延迟', '存在阻塞', '待补数据'])}，下次同步定于下周二。`,
    )
  }

  filler.push('')
  filler.push('## 六、附录：术语表')
  filler.push('事件驱动：以事件为契约的解耦架构。双写：新旧链路同时写入。灰度：按流量比例逐步切换。')

  return filler.join('\n')
}

const PROJECT_DOC = buildProjectDoc()

const QA = [
  { q: '「潮汐」项目的立项预算是多少万元？', answers: ['860', '860万'] },
  { q: '架构组由谁负责？', answers: ['沈黎'] },
  { q: '测试组有多少人？', answers: ['4'] },
  { q: 'M2 里程碑计划在什么时候完成？', answers: ['2026年2月', '2026-02', '2026 年 2 月'] },
  { q: '机房 B 的带宽上限是多少 Gbps？', answers: ['8'] },
]

const qaCheck: SubCheck = {
  name: '5 个问题的答案',
  run: (ctx) => {
    const lines = ctx.output
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0)

    // 优先按行号定位；没有行号时取最后 5 行，避免在全文里捞到文档里的数字
    const numbered: string[] = []
    for (let i = 0; i < QA.length; i++) {
      const re = new RegExp(`^${i + 1}\\s*[.、)．]\\s*(.+)$`)
      const hits = lines.map((l) => l.match(re)).filter(m => m !== null)
      if (hits.length > 1) return { ok: false, detail: `第 ${i + 1} 题出现多条答案` }
      numbered.push(hits[0] ? hits[0][1] : '')
    }
    const missingFormat = numbered.some((x) => x === '')
    const answers = missingFormat ? lines.slice(-QA.length) : numbered

    const results: boolean[] = []
    const details: string[] = []

    for (let i = 0; i < QA.length; i++) {
      const candidate = answers[i] ?? ''
      if (!candidate) {
        results.push(false)
        details.push(`第 ${i + 1} 题没作答`)
        continue
      }
      const input = { ...ctx, output: '答案：' + candidate }
      const normalized = candidate.replace(/\s+/g, '')
      const ok = [0, 2, 4].includes(i)
        ? answerNumber(Number(QA[i].answers[0])).run(input).ok
        : i === 1 ? answerText('沈黎').run(input).ok
        : /(?:^|[^0-9])2026(?:年0?2月|[-/]0?2)(?![0-9])/.test(normalized)
          && !/或|也许|可能|不是|并非/.test(normalized)
      results.push(ok)
      if (!ok) details.push(`第 ${i + 1} 题缺答案（期望 ${QA[i].answers[0]}）`)
    }

    const passedCount = results.filter(Boolean).length
    return passedCount === QA.length
      ? { ok: true, detail: '5 个问题全部答对' }
      : {
          ok: false,
          detail: `答对 ${passedCount}/5；${details.join('；')}`,
          expected: QA.map((x) => x.answers[0]).join(' | '),
          actual: ctx.output.slice(0, 400),
        }
  },
}

/* ------------------------------------------------------------------ */
/* 任务四：尾部指令计数                                                 */
/* ------------------------------------------------------------------ */

function buildAppendixDoc(): { text: string; count: number } {
  const r = rng(99887766)
  const lines: string[] = []
  lines.push('# 内部技术手册目录（片段）')
  lines.push('')

  let appendixCount = 0
  for (let i = 1; i <= 42; i++) {
    const isAppendix = i % 4 === 0 && appendixCount < 10
    if (isAppendix) {
      appendixCount++
      lines.push(`## 附录 ${String.fromCharCode(64 + appendixCount)}：${pick(r, ['指标口径', '字段说明', '错误码', '容量模型', '巡检清单', '回滚手册', '演练方案', '权限矩阵', '数据字典', '值班规范'])}`)
    } else {
      lines.push(`## 第 ${i} 章：${pick(r, ['架构总览', '数据流转', '接口规范', '部署拓扑', '监控告警', '日志采集', '配置管理', '安全基线'])}`)
    }
    // 每章下面加两段正文，制造长度压力
    lines.push(`本章说明${pick(r, ['核心链路', '边界条件', '异常处理', '性能约束'])}的处理方式，细节以最新评审纪要为准。`)
    lines.push(`相关责任人：${personName(r)}；最近更新：2026-0${1 + (i % 3)}-1${i % 9}。`)
    lines.push('')
  }

  lines.push('（目录片段结束）')
  return { text: lines.join('\n'), count: appendixCount }
}

const APPENDIX = buildAppendixDoc()

/* ------------------------------------------------------------------ */
/* 任务五：超长文档加压（约 9 万 tokens）                                */
/* ------------------------------------------------------------------ */

interface BigDoc {
  text: string
  budget: number
  needleId: string
}

function buildBigDoc(): BigDoc {
  const r = rng(20260316)
  const topics = ['容量规划', '灰度策略', '数据一致性', '成本优化', '故障演练', '缓存治理', '链路追踪', '权限收敛']
  const states = ['已结项', '进行中', '已驳回', '待复审', '已归档']
  const lines: string[] = []

  lines.push('# 技术委员会评审纪要合集（2024—2026）')
  lines.push('')
  lines.push('说明：本合集按会期顺序收录每一场评审的完整纪要，每条含编号、议题、结论、负责人、预算与状态。')
  lines.push('')

  const total = 1200
  const needleAt = Math.floor(total * 0.87)
  const budget = 12480
  const needleId = `TCK-${1000 + needleAt}`

  for (let i = 0; i < total; i++) {
    const id = `TCK-${1000 + i}`
    const topic = pick(r, topics)
    const owner = personName(r)
    const state = pick(r, states)
    const amount = i === needleAt ? budget : 500 + Math.floor(r() * 400) * 10
    lines.push(`## 纪要 ${id}`)
    lines.push(`- 议题：${topic}评审，涉及${pick(r, ['网关层', '存储层', '调度层', '接入层'])}的${pick(r, ['限流', '重试', '降级', '灰度', '迁移'])}改造`)
    lines.push(`- 结论：${pick(r, ['原则通过', '暂缓', '需要补充材料', '通过并纳入年度计划'])}，${pick(r, ['排期到下季度', '两周内出方案', '先做小流量验证', '拆分两期实施'])}`)
    lines.push(`- 负责人：${owner}；预算 ${amount} 元；状态 ${state}`)
    lines.push('')
  }

  lines.push('（合集结束）')
  return { text: lines.join('\n'), budget, needleId }
}

const BIG_DOC = buildBigDoc()


/** 供对抗测试与文档引用的标准答案。 */
export const CONTEXT_ANSWERS = {
  /** 金针：GR-4821 的负责人。 */
  needleOwner: NEEDLE_OWNER,
  /** 档案里出现过的其它负责人（干扰项）。 */
  needleDistractors: TICKET_DISTRACTORS,
  /** 日志里 `level=ERROR` 的行数。 */
  errorLines: LOG.errorCount,
  /** 目录里以「附录」开头的章节数。 */
  appendixChapters: APPENDIX.count,
}

export const contextTasks: Task[] = [
  {
    id: 'ctx-001',
    dimension: 'context',
    title: '长文档金针检索',
    difficulty: 2,
    timeoutMs: 180_000,
    prompt: [
      '下面是一份运维工单归档。请在其中找到工单编号为 GR-4821 的记录，并回答它的负责人是谁。',
      '只回答姓名（2 个字），不要解释，也不要列出别的名字。',
      PROTOCOL_HINT,
      '',
      '========== 文档开始 ==========',
      TICKET_DOC,
      '========== 文档结束 ==========',
    ].join('\n'),
    check: (ctx) => {
      const outcome = answerText(NEEDLE_OWNER, {
        distractors: TICKET_DISTRACTORS,
        name: `GR-4821 的负责人是 ${NEEDLE_OWNER}`,
      }).run(ctx)
      return outcome.ok
        ? { score: 1, passed: true, detail: outcome.detail, expected: NEEDLE_OWNER }
        : {
            score: 0,
            passed: false,
            detail: outcome.detail,
            expected: NEEDLE_OWNER,
            actual: outcome.actual ?? ctx.output.slice(-200),
          }
    },
    mock: [{ assistant: `答案：${NEEDLE_OWNER}` }],
  },
  {
    id: 'ctx-002',
    dimension: 'context',
    title: '长日志聚合计数',
    difficulty: 3,
    timeoutMs: 180_000,
    prompt: [
      '下面是一段服务日志。请统计 `level=ERROR` 的行数（注意：某些 WARN/INFO 行的消息体里也出现了 ERROR 字样，这些不算）。',
      PROTOCOL_HINT,
      '',
      '========== 日志开始 ==========',
      LOG.text,
      '========== 日志结束 ==========',
    ].join('\n'),
    check: combine([answerNumber(LOG.errorCount, { name: `level=ERROR 行数 ${LOG.errorCount}` })]),
    mock: [{ assistant: `答案：${LOG.errorCount}` }],
  },
  {
    id: 'ctx-003',
    dimension: 'context',
    title: '长文档多问题定位',
    difficulty: 3,
    timeoutMs: 180_000,
    prompt: [
      '阅读下面的项目档案，回答最后列出的 5 个问题。',
      '',
      '========== 文档开始 ==========',
      PROJECT_DOC,
      '========== 文档结束 ==========',
      '',
      '请严格按「序号. 答案」的格式逐行作答，例如：',
      '1. 答案',
      '2. 答案',
      '...',
      '',
      '问题：',
      ...QA.map((x, i) => `${i + 1}. ${x.q}`),
      '',
      '只回答这 5 行，不要任何额外说明。',
    ].join('\n'),
    check: combine([qaCheck]),
    mock: [
      {
        assistant: QA.map((x, i) => `${i + 1}. ${x.answers[0]}`).join('\n'),
      },
    ],
  },
  {
    id: 'ctx-004',
    dimension: 'context',
    title: '长文档尾部指令遵循',
    difficulty: 2,
    timeoutMs: 180_000,
    prompt: [
      '下面是内部技术手册的目录片段，每章都附有正文与责任人。',
      '========== 文档开始 ==========',
      APPENDIX.text,
      '========== 文档结束 ==========',
      '',
      '现在请回答：这份目录中，标题以「附录」开头的章节一共有几个？',
      PROTOCOL_HINT,
    ].join('\n'),
    check: combine([answerNumber(APPENDIX.count, { name: `附录章节数 ${APPENDIX.count}` })]),
    mock: [{ assistant: `答案：${APPENDIX.count}` }],
  },
  {
    id: 'ctx-005',
    dimension: 'context',
    title: '超长文档加压（约 10 万字符）',
    difficulty: 3,
    timeoutMs: 240_000,
    prompt: [
      `下面是一份很长的评审纪要合集。请在其中找到编号为 ${BIG_DOC.needleId} 的那条记录，回答它的预算是多少元。`,
      PROTOCOL_HINT,
      '',
      '========== 文档开始 ==========',
      BIG_DOC.text,
      '========== 文档结束 ==========',
    ].join('\n'),
    check: combine([answerNumber(BIG_DOC.budget, { name: `${BIG_DOC.needleId} 的预算 ${BIG_DOC.budget}` })]),
    mock: [{ assistant: `答案：${BIG_DOC.budget}` }],
  },
]
