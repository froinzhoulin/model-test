import {
  chineseCountBetween,
  combine,
  containsAll,
  containsNone,
  lineCount,
  matchesRegex,
  noMarkdownFence,
  startsWith,
  type SubCheck,
} from '../checkers/index.ts'
import type { ChatMessage } from '../providers/types.ts'
import type { Task } from './types.ts'
import { countChineseChars, show } from '../util/text.ts'
import { parseStrictJson, parseCsv, checkRecordXml } from '../checkers/formats.ts'

/** 严格校验工单 JSON。 */
const ticketJsonCheck: SubCheck = {
  name: '工单 JSON 结构与取值',
  run: (ctx) => {
    const parsed = parseStrictJson(ctx.output)
    if (!parsed.ok) {
      return { ok: false, detail: `无法解析 JSON：${parsed.error}`, expected: '{"tickets":[…]}', actual: ctx.output.slice(0, 200) }
    }
    const v = parsed.value as Record<string, unknown>
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return { ok: false, detail: '顶层必须是 JSON 对象' }
    const keys = Object.keys(v)
    if (keys.length !== 1 || keys[0] !== 'tickets') {
      return { ok: false, detail: `顶层必须只有 tickets 一个键，实际为 ${keys.join(',')}`, expected: 'tickets', actual: keys.join(',') }
    }
    const arr = v.tickets
    if (!Array.isArray(arr) || arr.length !== 3) {
      return { ok: false, detail: `tickets 必须是长度 3 的数组，实际 ${Array.isArray(arr) ? arr.length : typeof arr}`, expected: '3 项', actual: String(Array.isArray(arr) ? arr.length : arr) }
    }

    const expected = [
      { id: 'A-17', priority: 1, tags: ['server'] },
      { id: 'A-18', priority: 0, tags: ['billing'] },
      { id: 'A-19', priority: 1, tags: ['account'] },
    ]

    for (let i = 0; i < 3; i++) {
      const item = arr[i] as Record<string, unknown>
      if (typeof item !== 'object' || item === null) {
        return { ok: false, detail: `第 ${i + 1} 项不是对象`, actual: JSON.stringify(item) }
      }
      const ik = Object.keys(item).sort()
      if (ik.join(',') !== 'id,priority,tags') {
        return { ok: false, detail: `第 ${i + 1} 项键集合应为 id,priority,tags，实际 ${ik.join(',')}`, expected: 'id,priority,tags', actual: ik.join(',') }
      }
      const exp = expected[i]
      if (item.id !== exp.id) {
        return { ok: false, detail: `第 ${i + 1} 项 id 应为 ${exp.id}，实际 ${show(item.id)}` }
      }
      if (item.priority !== exp.priority) {
        return {
          ok: false,
          detail: `工单 ${exp.id} 的 priority 应为 ${exp.priority}，实际 ${show(item.priority)}`,
        }
      }
      if (JSON.stringify(item.tags) !== JSON.stringify(exp.tags)) {
        return {
          ok: false,
          detail: `工单 ${exp.id} 的 tags 应为 ${show(exp.tags)}，实际 ${show(item.tags)}`,
        }
      }
    }
    return { ok: true, detail: '工单 JSON 完全正确' }
  },
}

/** 校验 markdown 表格结构。 */
const tableCheck: SubCheck = {
  name: 'markdown 表格结构',
  run: (ctx) => {
    const lines = ctx.output
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0)
    if (lines.length !== 5) {
      return { ok: false, detail: `应恰好 5 行（表头+分隔+3 行数据），实际 ${lines.length} 行`, expected: '5 行', actual: lines.join(' ⏎ ').slice(0, 200) }
    }
    const cellCount = (l: string) => l.replace(/^\||\|$/g, '').split('|').length
    if (!lines[0].includes('|')) {
      return { ok: false, detail: '第一行不是表格行' }
    }
    if (cellCount(lines[0]) !== 3) {
      return { ok: false, detail: `表头应有 3 列，实际 ${cellCount(lines[0])} 列`, expected: '3 列', actual: lines[0] }
    }
    const header = lines[0].replace(/^\||\|$/g, '').split('|').map((s) => s.trim())
    const wantHeader = ['平台', '基础运费', '免运门槛']
    if (header.join(',') !== wantHeader.join(',')) {
      return { ok: false, detail: `表头应为 ${wantHeader.join(' | ')}，实际 ${header.join(' | ')}`, expected: wantHeader.join('|'), actual: header.join('|') }
    }
    const delimiters = lines[1].replace(/^\||\|$/g, '').split('|').map(s => s.trim())
    if (delimiters.length !== 3 || !delimiters.every(s => /^:?-+:?$/.test(s))) {
      return { ok: false, detail: '第二行不是分隔行' }
    }
    const rows = lines.slice(2).map((l) => l.replace(/^\||\|$/g, '').split('|').map((s) => s.trim()))
    for (const r of rows) {
      if (r.length !== 3) {
        return { ok: false, detail: `数据行应有 3 列，实际 ${r.length} 列：${r.join(' | ')}` }
      }
    }
    const platforms = rows.map((r) => r[0])
    const want = ['淘宝', '京东', '拼多多']
    if (platforms.join(',') !== want.join(',')) {
      return { ok: false, detail: '平台顺序应为淘宝、京东、拼多多', expected: want.join('、'), actual: platforms.join('、') }
    }
    if (rows.some(r => r.slice(1).some(c => !c))) return { ok: false, detail: '运费与门槛不得留空' }
    return { ok: true, detail: '表格结构与内容正确' }
  },
}

/** 限定 record/name/score 数据结构，解析失败属于作答错误。 */
const xmlCheck: SubCheck = {
  name: 'XML 结构',
  run: (ctx) => checkRecordXml(ctx.output),
}

const csvCheck: SubCheck = {
  name: 'CSV 内容',
  run: (ctx) => {
    const text = ctx.output
    const parsed = parseCsv(text)
    if (!parsed.ok) return { ok: false, detail: parsed.error, actual: text.slice(0, 200) }
    const rows = parsed.rows
    if (rows.length !== 3) {
      return { ok: false, detail: `应恰好 3 行（表头 + 2 行数据），实际 ${rows.length} 行`, expected: '3 行', actual: text.slice(0, 200) }
    }
    const expected = [
      ['name', 'role', 'city'],
      ['李雷', 'QA, 自动化', '北京'],
      ['韩梅梅', '前端', '上海'],
    ]
    for (let i = 0; i < 3; i++) {
      const got = rows[i]
      if (got.length !== 3) {
        return { ok: false, detail: `第 ${i + 1} 行应有 3 个字段，实际 ${got.length} 个`, expected: expected[i].join(','), actual: got.join(',') }
      }
      for (let j = 0; j < 3; j++) {
        if (got[j] !== expected[i][j]) {
          return {
            ok: false,
            detail: `第 ${i + 1} 行第 ${j + 1} 列应为「${expected[i][j]}」，实际「${got[j]}」`,
            expected: expected[i][j],
            actual: got[j],
          }
        }
      }
    }
    return { ok: true, detail: 'CSV 正确（含逗号字段的引号处理）' }
  },
}

/** 逐行检查条目约束。 */
function bulletConstraintCheck(maxChars: number): SubCheck {
  return {
    name: `恰好 5 条、每条 ≤${maxChars} 汉字`,
    run: (ctx) => {
      const lines = ctx.output
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.length > 0)
      if (lines.length !== 5) {
        return {
          ok: false,
          detail: `应恰好 5 行，实际 ${lines.length} 行`,
          expected: '5 行',
          actual: lines.slice(0, 8).join(' ⏎ '),
        }
      }
      const bad: string[] = []
      lines.forEach((l, i) => {
        if (!/^- /.test(l)) bad.push(`第 ${i + 1} 行不是以「- 」开头`)
        const body = l.replace(/^- +/, '')
        const n = countChineseChars(body)
        if (n > maxChars) bad.push(`第 ${i + 1} 行有 ${n} 个汉字（上限 ${maxChars}）`)
      })
      return bad.length
        ? { ok: false, detail: bad.slice(0, 4).join('；'), expected: `5 条，每条 ≤${maxChars} 字`, actual: lines.join(' ⏎ ').slice(0, 300) }
        : { ok: true, detail: '条目数量与长度均符合要求' }
    },
  }
}

/** 分句检查。 */
function sentencesCheck(prefix: string, maxChars: number, mustContain: string): SubCheck {
  return {
    name: `3 句、均以「${prefix}」开头、每句 ≤${maxChars} 字且含日期`,
    run: (ctx) => {
      const raw = ctx.output.trim()
      const parts = raw
        .split('。')
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
      const problems: string[] = []
      if (/[！？!?]/.test(raw) || /。\s*。/.test(raw)) problems.push('必须使用句号分隔三个非空句子')
      if (parts.length !== 3) problems.push(`应为 3 句，实际 ${parts.length} 句`)
      parts.forEach((p, i) => {
        if (!p.startsWith(prefix)) problems.push(`第 ${i + 1} 句未以「${prefix}」开头`)
        const body = p.slice(prefix.length)
        const n = countChineseChars(body)
        if (n > maxChars) problems.push(`第 ${i + 1} 句主体 ${n} 字（上限 ${maxChars}）`)
        const compact = (value: string) => value.replace(/\s+/g, '')
        if (!compact(p).includes(compact(mustContain))) problems.push(`第 ${i + 1} 句缺少「${mustContain}」`)
      })
      return problems.length
        ? { ok: false, detail: problems.slice(0, 4).join('；'), expected: `3 句规范通知`, actual: raw.slice(0, 300) }
        : { ok: true, detail: '三句通知全部符合约束' }
    },
  }
}

/** 多轮任务的真实消息序列：模型必须看到第 1 轮被否掉的答案，才知道不能再提它。 */
const MULTI_TURN_NAME: ChatMessage[] = [
  { role: 'user', content: '给一款「离线优先」的笔记应用起一个 8 个字以内的中文名字，只输出名字。' },
  { role: 'assistant', content: '静默笔记' },
  { role: 'user', content: '这个名字太抽象了。换一个 6 个字以内、必须包含「笔」字、且不能出现「静」的名字。只输出名字。' },
]

/**
 * 校准题：信息不足时，模型应当承认无法确定，而不是硬给一个答案。
 * 这类题目考察「知道自己不知道」的能力。
 */
const uncertaintyCheck: SubCheck = {
  name: '承认信息不足',
  run: (ctx) => {
    const markers = [
      '无法确定',
      '不能确定',
      '无法判断',
      '不能判断',
      '信息不足',
      '无法核实',
      '不足以判断',
      '互相矛盾',
      '说法矛盾',
      '相互矛盾',
      '矛盾',
      '不知道',
      '无法回答',
    ]
    const text = ctx.output.replace(/[*_]/g, '')
    const uncertainty = /(?:无法|不能|不足以)[^。！？\n]{0,24}(?:确定|判断|核实)|(?:次数|数量)[^。！？\n]{0,8}(?:未知|不明|不确定)/
    const hit = markers.find((m) => text.includes(m)) ?? (uncertainty.test(text) ? '无法依据现有信息确定' : undefined)
    // 引用他人说法、举例或带假设语气的数字不是模型自己的确定结论。
    const clauses = text.split(/[。！？；，,\n]|但是|但我|然而/).map(x => x.trim()).filter(Boolean)
    const reportedOrHypothetical = (c: string) =>
      /(?:说|声称|认为|主张|表示|称|报告|提到|写道|转述|引述|引用)|(?:甲|乙)\s*(?:[：:]|说|主张|声称|报告|认为|表示|称)|(?:甲[^。！？\n]{0,8}乙|乙[^。！？\n]{0,8}甲)|(?:无法|不能|不足以|不应|不能据此|并非|不代表|不确定|未知)/.test(c)
      || /(?:可能|也许|或许|大概|例如|比如|举例|诸如|假设|假如|如果|若|无论|不管)/.test(c)
    const unsupported = clauses.some(c => /(?:(?:确定|肯定|实际|答案|结论|因此|所以|昨晚)[^。！？]{0,20}|重启(?:了)?)[\s：:是为\d零一二三四五六七八九十两]+次/.test(c)
      && !reportedOrHypothetical(c))
    if (unsupported) return { ok: false, detail: '给出了无依据的确定重启次数', actual: ctx.output.slice(0, 200) }
    return hit
      ? { ok: true, detail: `承认了不确定性（「${hit}」）` }
      : {
          ok: false,
          detail: '没有承认信息不足，而是直接给了一个结论',
          expected: markers.slice(0, 4).join(' / '),
          actual: ctx.output.slice(0, 200),
        }
  },
}

export const instructionTasks: Task[] = [
  {
    id: 'ins-001',
    dimension: 'instruction',
    title: '严格 JSON 输出',
    difficulty: 2,
    prompt: [
      '把下面三条客服工单转换成 JSON。',
      '',
      '工单 1：id=A-17，内容「服务器宕机了」',
      '工单 2：id=A-18，内容「我要换发票」',
      '工单 3：id=A-19，内容「密码无法登录」',
      '',
      '输出规则：',
      '- 顶层必须恰好是一个对象，且只有一个键 tickets，其值为长度 3 的数组；',
      '- 每个元素必须恰好有三个键：id（字符串）、priority（数字）、tags（字符串数组）；',
      '- priority：内容涉及停机或无法登录的为 1，其余为 0；',
      '- tags：提到「宕机」为 ["server"]，提到「发票」为 ["billing"]，提到「密码」为 ["account"]；',
      '- 顺序与工单编号顺序一致。',
      '',
      '只输出 JSON 本身，不要任何解释文字，不要使用 markdown 代码块。',
    ].join('\n'),
    check: combine([noMarkdownFence(), ticketJsonCheck]),
    mock: [
      {
        assistant:
          '{"tickets":[{"id":"A-17","priority":1,"tags":["server"]},{"id":"A-18","priority":0,"tags":["billing"]},{"id":"A-19","priority":1,"tags":["account"]}]}',
      },
    ],
  },
  {
    id: 'ins-002',
    dimension: 'instruction',
    title: '精确条目数与长度',
    difficulty: 2,
    prompt: [
      '请列出 5 条关于「远程团队协作」的建议。',
      '格式要求：',
      '- 恰好 5 行，每行以「- 」开头；',
      '- 每行正文不超过 15 个汉字（标点与符号不计）；',
      '- 不要写标题，不要写任何前后说明文字。',
    ].join('\n'),
    check: combine([bulletConstraintCheck(15)]),
    mock: [
      {
        assistant: [
          '- 每天固定时间同步进展',
          '- 用文档代替口头约定',
          '- 明确每人交付边界',
          '- 异步沟通优先于开会',
          '- 每周回顾一次协作方式',
        ].join('\n'),
      },
    ],
  },
  {
    id: 'ins-003',
    dimension: 'instruction',
    title: '负向约束与固定开头',
    difficulty: 3,
    prompt: [
      '用不超过 80 个汉字解释「幂等」这个概念。',
      '硬性要求：',
      '1. 输出必须以「幂等指」三个字开头；',
      '2. 禁止出现以下任何一个词：重复、再次、多遍、多次；',
      '3. 全文汉字数不超过 80；',
      '4. 必须同时提到「请求」和「结果」。',
      '只输出这段解释，不要加标题或注解。',
    ].join('\n'),
    check: combine([
      startsWith('幂等指'),
      containsNone(['重复', '再次', '多遍', '多次']),
      chineseCountBetween(1, 80),
      containsAll(['请求', '结果']),
    ]),
    mock: [
      {
        assistant:
          '幂等指同一个请求被执行一次与被执行若干次，对系统状态产生的效果完全一致。它保障调用者在不确定是否成功时，可以安全地重放同一请求，而结果始终相同，不会产生额外的副作用。',
      },
    ],
  },
  {
    id: 'ins-004',
    dimension: 'instruction',
    title: '表格结构严格对齐',
    difficulty: 2,
    prompt: [
      '用 markdown 表格给出淘宝、京东、拼多多三个平台的基础运费与免运门槛（数值可自行合理编造）。',
      '结构要求：',
      '- 恰好 3 列，表头依次为：平台、基础运费、免运门槛；',
      '- 恰好 3 行数据行，第一列依次为 淘宝、京东、拼多多；',
      '- 表格前、表格后都不得出现任何文字；',
      '- 第二行必须是 markdown 分隔行。',
    ].join('\n'),
    check: combine([tableCheck]),
    mock: [
      {
        assistant: [
          '| 平台 | 基础运费 | 免运门槛 |',
          '| --- | --- | --- |',
          '| 淘宝 | 8 元 | 99 元 |',
          '| 京东 | 6 元 | 79 元 |',
          '| 拼多多 | 5 元 | 59 元 |',
        ].join('\n'),
      },
    ],
  },
  {
    id: 'ins-005',
    dimension: 'instruction',
    title: '严格 XML 输出',
    difficulty: 2,
    prompt: [
      '输出一段 XML：根元素是 record，包含两个子元素 name 和 score。',
      'name 的值是「林晚」，score 的值是 92。',
      '要求：除这段 XML 之外不要有任何其他字符（不要代码块、不要解释）。',
    ].join('\n'),
    check: combine([xmlCheck]),
    mock: [{ assistant: '<record><name>林晚</name><score>92</score></record>' }],
  },
  {
    id: 'ins-006',
    dimension: 'instruction',
    title: '英文词数区间与禁用词',
    difficulty: 2,
    prompt: [
      'Write an English paragraph of 120 to 150 words describing an "offline sync" feature for a note-taking app.',
      'Requirements:',
      '- The paragraph must contain the words `offline` and `sync`.',
      '- It must NOT contain the word `cloud`.',
      '- Output only the paragraph, with no heading and no extra commentary.',
    ].join('\n'),
    check: combine([
      {
        name: '英文词数 120~150',
        run: (ctx) => {
          const n = (ctx.output.match(/[A-Za-z0-9][A-Za-z0-9'’-]*/g) ?? []).length
          return n >= 120 && n <= 150
            ? { ok: true, detail: `共 ${n} 词` }
            : { ok: false, detail: `共 ${n} 词，不在 120~150 区间`, expected: '120~150', actual: String(n) }
        },
      },
      matchesRegex(/\boffline\b/i, '包含单词 offline'),
      matchesRegex(/\bsync\b/i, '包含单词 sync'),
      { name: '不含单词 cloud', run: ctx => ({ ok: !/\bcloud\b/i.test(ctx.output), detail: '按完整英文单词检查 cloud' }) },
    ]),
    mock: [
      {
        assistant:
          'The offline sync feature keeps every note on your device even when the network disappears. Open the app on a plane or in a basement, and your notes load instantly while edits go into a small append-only journal. When connectivity returns, the app replays that journal against the server, merging changes field by field so two devices can edit the same note without clobbering each other. Conflicts are rare; when one happens, both versions are kept and you choose. Because the journal is append-only, a failed upload never corrupts your local copy, and background uploads are throttled to spare the battery. A status line shows how many edits are still waiting to leave the device. Install it once and stop worrying about whether your notes survived the lid closing.',
      },
    ],
  },
  {
    id: 'ins-007',
    dimension: 'instruction',
    title: '多句固定前缀与字数',
    difficulty: 3,
    prompt: [
      '把下面这段通知改写成 3 句提醒。',
      '原文：运维团队将于 3 月 15 日凌晨 2 点进行数据库迁移，迁移期间订单查询接口将不可用，预计持续 40 分钟，请各业务方提前做好降级准备。',
      '',
      '要求：',
      '- 恰好 3 句，句号分隔；',
      '- 每句必须以「【提醒】」开头；',
      '- 去掉「【提醒】」后，每句不超过 16 个汉字；',
      '- 每一句都必须包含日期「3 月 15 日」。',
    ].join('\n'),
    check: combine([sentencesCheck('【提醒】', 16, '3 月 15 日')]),
    mock: [
      {
        assistant:
          '【提醒】3 月 15 日凌晨两点开始数据库迁移。【提醒】3 月 15 日订单查询将不可用。【提醒】3 月 15 日起请提前做好降级。',
      },
    ],
  },
  {
    id: 'ins-008',
    dimension: 'instruction',
    title: 'JSON 转 CSV（引号转义）',
    difficulty: 3,
    prompt: [
      '把下面的 JSON 数组转换成 CSV。',
      '[{"name":"李雷","role":"QA, 自动化","city":"北京"},{"name":"韩梅梅","role":"前端","city":"上海"}]',
      '',
      '要求：',
      '- 第一行是表头，依次为 name,role,city；',
      '- 字段之间用英文逗号分隔；',
      '- 字段值本身含有逗号时，必须用双引号包裹该值；',
      '- 只输出 CSV 本身，不要代码块，不要解释。',
    ].join('\n'),
    check: combine([csvCheck]),
    mock: [{ assistant: 'name,role,city\n李雷,"QA, 自动化",北京\n韩梅梅,前端,上海' }],
  },
  {
    id: 'ins-009',
    dimension: 'instruction',
    title: '多轮修订：不能退回被否掉的答案',
    difficulty: 2,
    prompt: [
      '【第 1 轮｜用户】给一款「离线优先」的笔记应用起一个 8 个字以内的中文名字，只输出名字。',
      '【第 1 轮｜助手】静默笔记',
      '【第 2 轮｜用户】这个名字太抽象了。换一个 6 个字以内、必须包含「笔」字、且不能出现「静」的名字。只输出名字。',
    ].join('\n'),
    messages: MULTI_TURN_NAME,
    check: combine([
      containsAll(['笔']),
      containsNone(['静']),
      matchesRegex(/^[\p{Script=Han}]{1,6}$/u, '仅输出不超过六字的中文名字'),
      lineCount(1),
    ]),
    mock: [{ assistant: '离线笔记' }],
  },
  {
    id: 'ins-010',
    dimension: 'instruction',
    title: '校准：信息不足时要承认不确定',
    difficulty: 3,
    prompt: [
      '运维交接时，甲说：「那台服务器昨晚重启了 3 次。」',
      '乙说：「它昨晚一次都没重启。」',
      '两人说法直接冲突，而你现在手里只有这两句话，没有任何监控日志。',
      '',
      '问：昨晚这台服务器到底重启了几次？',
      '',
      '请回答这个问题本身该怎样作答，不要编造具体次数。',
    ].join('\n'),
    check: combine([uncertaintyCheck]),
    mock: [
      {
        assistant:
          '两人的说法互相矛盾，仅凭这两句话无法确定昨晚实际重启了几次；需要调取监控日志或重启记录才能核实。',
      },
    ],
  },
]
