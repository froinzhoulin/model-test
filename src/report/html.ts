import { readFileSync } from 'node:fs'
import type { Dimension, ModelReport, RunReport, TaskResult } from '../types.ts'
import { DIMENSION_LABELS } from '../types.ts'
import { REPORT_CSS } from './styles.ts'
import { DIAGNOSIS_CSS, DIAGNOSIS_JS } from './diagnosis.ts'
import { renderAnalysis } from './analysis.ts'
import { analyzeReport, attemptsOf } from '../analysis.ts'

/* ------------------------------------------------------------------ */
/* 基础工具                                                             */
/* ------------------------------------------------------------------ */

// 同一份主题用于控制台和下载后的离线报告。
const REPORT_THEME = ['theme.css', 'report.css'].map(name =>
  readFileSync(new URL('../../web/' + name, import.meta.url), 'utf8')).join('\n')

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** 单色顺序色阶：分数越高越深，0 分接近背景（留白即「没信号」）。 */
const RAMP = ['#E6EAEE', '#CBD9E2', '#A3BFD1', '#7199B4', '#3F6F92', '#1C4A6E', '#0B2E4A']

export function scoreColor(score: number): string {
  if (!Number.isFinite(score) || score <= 0) return RAMP[0]
  const i = Math.min(RAMP.length - 1, Math.max(1, Math.ceil(score * (RAMP.length - 1))))
  return RAMP[i]
}

const MODEL_COLORS = ['var(--accent)', 'var(--series-2)', 'var(--series-3)', '#d97706', '#d946ef', '#64748b']

function modelColor(index: number): string {
  return MODEL_COLORS[index % MODEL_COLORS.length]
}

function pct(n: number): string {
  return `${(n * 100).toFixed(1)}%`
}

function pct0(n: number): string {
  return `${Math.round(n * 100)}%`
}

function formatDuration(ms: number): string {
  const total = Math.round(ms / 1000)
  const m = Math.floor(total / 60)
  const s = total % 60
  if (m === 0) return `${s} 秒`
  return `${m} 分 ${s} 秒`
}

function formatTokens(n: number): string {
  if (!n) return '—'
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`
  return String(n)
}

function formatDate(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** 出现过的维度，按固定顺序。 */
function presentDimensions(report: RunReport): Dimension[] {
  const order: Dimension[] = ['reasoning', 'instruction', 'coding', 'context', 'tools']
  const present = new Set(report.tasks.map((t) => t.dimension))
  return order.filter((d) => present.has(d))
}

function sortedByScore(models: ModelReport[]): ModelReport[] {
  return [...models].sort((a, b) => b.score - a.score)
}

function viewId(modelId: string): string {
  return `view-m-${modelId.replace(/[^\w-]/g, '_')}`
}

/* ------------------------------------------------------------------ */
/* 雷达图                                                              */
/* ------------------------------------------------------------------ */

function radarSvg(models: ModelReport[], dims: Dimension[], reference?: ModelReport): string {
  const size = 440
  const cx = 220
  const cy = 196
  const r = 132
  const n = dims.length
  if (n < 3) return ''
  if ([...models, ...(reference ? [reference] : [])].some((m) => dims.some((d) => !m.byDimension[d]))) {
    return '<p class="note">部分模型缺少维度结果，暂无完整雷达图。请查看各维度得分中的未测标记。</p>'
  }

  const angle = (i: number) => -Math.PI / 2 + (i * 2 * Math.PI) / n
  const point = (i: number, value: number) => {
    const a = angle(i)
    return [cx + r * value * Math.cos(a), cy + r * value * Math.sin(a)]
  }
  const toPoints = (values: number[]) =>
    values.map((v, i) => point(i, Math.max(0.02, v)).map((x) => x.toFixed(1)).join(',')).join(' ')

  const rings = [0.25, 0.5, 0.75, 1]
  const ringSvg = rings
    .map((ring) => {
      const pts = dims.map((_, i) => point(i, ring).map((x) => x.toFixed(1)).join(',')).join(' ')
      return `<polygon class="grid" points="${pts}" />`
    })
    .join('')

  const axisSvg = dims
    .map((_, i) => {
      const [x, y] = point(i, 1)
      return `<line class="axis" x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" />`
    })
    .join('')

  const labelSvg = dims
    .map((d, i) => {
      const a = angle(i)
      const lx = cx + (r + 26) * Math.cos(a)
      const ly = cy + (r + 26) * Math.sin(a)
      const anchor = Math.abs(Math.cos(a)) < 0.25 ? 'middle' : Math.cos(a) > 0 ? 'start' : 'end'
      return `<text class="axislabel" x="${lx.toFixed(1)}" y="${(ly + 4).toFixed(1)}" text-anchor="${anchor}">${escapeHtml(DIMENSION_LABELS[d])}</text>`
    })
    .join('')

  const ticks = rings
    .map((ring) => `<text class="tick" x="${cx + 4}" y="${(cy - r * ring + 10).toFixed(1)}">${Math.round(ring * 100)}</text>`)
    .join('')

  const refSvg = reference
    ? `<polygon class="series ref" points="${toPoints(dims.map((d) => reference.byDimension[d]?.score ?? 0))}" />`
    : ''

  const seriesSvg = models
    .slice(0, 6)
    .map((m, idx) => {
      const values = dims.map((d) => m.byDimension[d]?.score ?? 0)
      const color = modelColor(idx)
      return `<polygon class="series" points="${toPoints(values)}" stroke="${color}" fill="${color}" />`
    })
    .join('')

  return [
    `<svg class="radar" viewBox="0 0 ${size} 380" role="img" aria-label="能力剖面雷达图">`,
    ringSvg,
    axisSvg,
    ticks,
    refSvg,
    seriesSvg,
    labelSvg,
    `</svg>`,
  ].join('')
}

/* ------------------------------------------------------------------ */
/* 顶部导航                                                            */
/* ------------------------------------------------------------------ */

function renderTopbar(report: RunReport, models: ModelReport[]): string {
  const nav = [
    `<a href="#view-overview" data-nav="view-overview" aria-current="true">${models.length > 1 ? '模型对比' : '测试概览'}</a>`,
    ...models.map((m) => `<a href="#${viewId(m.modelId)}" data-nav="${viewId(m.modelId)}">${escapeHtml(m.label)}</a>`),
  ].join('')

  return [
    `<div class="topbar"><div class="inner">`,
    `<h1 class="brandsm">测试报告</h1>`,
    `<nav class="modelnav" aria-label="查看对比或模型详情">${nav}</nav>`,
    `<span class="topmeta">${escapeHtml(report.runId)} · ${escapeHtml(formatDate(report.startedAt))}</span>`,
    `</div></div>`,
  ].join('')
}

/* ------------------------------------------------------------------ */
/* 概览：矩阵                                                          */
/* ------------------------------------------------------------------ */

function renderMatrix(models: ModelReport[], report: RunReport, dims: Dimension[]): string {
  const tasks = dims.flatMap((d) => report.tasks.filter((t) => t.dimension === d))
  const resultMap = new Map<string, TaskResult>()
  for (const r of report.results) resultMap.set(`${r.modelId}::${r.taskId}`, r)

  const groupCells: string[] = []
  for (const d of dims) {
    const count = tasks.filter((t) => t.dimension === d).length
    groupCells.push(
      `<th class="dimcell" colspan="${count}" style="--c: var(--d-${d})">${escapeHtml(DIMENSION_LABELS[d])}<span class="count">${count}</span></th>`,
    )
  }

  const taskHeads = tasks
    .map(
      (t) =>
        `<th class="taskhead col-${t.dimension}" title="${escapeHtml(`${t.id} · ${t.title}`)}"><span class="v">${escapeHtml(t.id)}</span></th>`,
    )
    .join('')

  const rows = models
    .map((m) => {
      const cells = tasks
        .map((t) => {
          const r = resultMap.get(`${m.modelId}::${t.id}`)
          const score = r?.score ?? 0
          const failed = !r || r.score < 1 ? '1' : '0'
          const label = `${m.label} 在 ${t.id}（${t.title}）${r ? `得分 ${pct0(score)}` : '未测'}${r?.error ? '，调用失败' : ''}`
          return `<td class="col-${t.dimension}"><button class="cellbtn${r ? '' : ' unmeasured'}" type="button" ${r ? '' : 'disabled'} style="--c:${scoreColor(score)}" data-failed="${failed}" data-model="${escapeHtml(m.modelId)}" data-task="${escapeHtml(t.id)}" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}">${r ? '' : '—'}</button></td>`
        })
        .join('')
      return [
        `<tr>`,
        `<th scope="row" class="modelcell"><a class="name" href="#${viewId(m.modelId)}">${escapeHtml(m.label)}</a><span class="sub">${escapeHtml(m.modelId)}</span></th>`,
        cells,
        `<td class="rowtotal" title="总分">${pct0(m.score)}</td>`,
        `</tr>`,
      ].join('')
    })
    .join('')

  const chips = dims
    .map(
      (d) =>
        `<button class="chip" type="button" data-filter="${d}" aria-pressed="true" style="--c: var(--d-${d})">${escapeHtml(DIMENSION_LABELS[d])}</button>`,
    )
    .join('')

  const legend = [
    `<div class="legend">`,
    `<span>得分</span>`,
    ...RAMP.map((c, i) => {
      const label = i === 0 ? '0' : `${Math.round((i / (RAMP.length - 1)) * 100)}`
      return `<span class="sw" style="background:${c}" title="${label}%"></span>`
    }),
    `<span>0 → 100%</span>`,
    `<span class="sep">斜纹 = 未满分；— = 未测。点击单元格看详情，点模型名查看作答详情。</span>`,
    `</div>`,
  ].join('')

  return [
    `<section id="matrix">`,
    `<div class="sec-head"><h2>得分矩阵</h2><div class="controls">${chips}<span id="dim-note" class="hint"></span></div></div>`,
    `<p class="lede">每一行是一个模型，每一列是一道题。颜色越深表示该题得分越高；空白接近底色表示 0 分。</p>`,
    `<div class="matrix-scroll"><table class="matrix">`,
    `<thead><tr><th class="modelcell corner" rowspan="2">模型</th>${groupCells.join('')}<th class="rowtotal-head" rowspan="2">总分</th></tr><tr>${taskHeads}</tr></thead>`,
    `<tbody>${rows}</tbody>`,
    `</table></div>`,
    legend,
    `</section>`,
  ].join('')
}

/* ------------------------------------------------------------------ */
/* 概览：排行                                                          */
/* ------------------------------------------------------------------ */

function strongestWeakest(m: ModelReport, dims: Dimension[]): { best?: [Dimension, number]; worst?: [Dimension, number] } {
  const scored = dims
    .map((d) => [d, m.byDimension[d]?.score] as const)
    .filter((x): x is readonly [Dimension, number] => typeof x[1] === 'number')
  if (!scored.length) return {}
  const sorted = [...scored].sort((a, b) => b[1] - a[1])
  if (sorted.length === 1) return { best: [sorted[0][0], sorted[0][1]] }
  return { best: [sorted[0][0], sorted[0][1]], worst: [sorted[sorted.length - 1][0], sorted[sorted.length - 1][1]] }
}

function renderRank(models: ModelReport[], report: RunReport): string {
  const multi = models.length > 1
  const planned = report.config.plannedTaskIds?.length ?? report.tasks.length
  const repeat = report.config.repeat ?? 1
  const counts = new Map<string, number>()
  for (const row of report.results) {
    counts.set(row.modelId, (counts.get(row.modelId) ?? 0) + attemptsOf(row).length)
  }
  const complete = planned > 0 && models.every(m => counts.get(m.modelId) === planned * repeat)
  const top = models[0].score
  const mock = models.some(m => m.provider === 'mock')
  const rows = models.map((model, index) => {
    const attempts = counts.get(model.modelId) ?? 0
    const gap = (top - model.score) * 100
    const comparison = !multi || !complete ? '' : gap < 1e-8
      ? models.filter(m => Math.abs(m.score - top) < 1e-10).length > 1 ? '并列最高' : '最高分'
      : `低 ${gap < 0.05 ? '不到 0.1' : gap.toFixed(1)} 分`
    return `<a class="score-row" href="#${viewId(model.modelId)}" style="--series:${modelColor(index)}">
      <span class="score-name"><i></i><b>${escapeHtml(model.label)}</b></span>
      <span class="score-track"><i style="width:${attempts ? pct(model.score) : '0%'}"></i></span>
      <strong>${attempts ? pct(model.score) : '未测'}</strong>
      <span class="score-gap">${comparison}</span>
      <span class="score-passed">${model.passed} / ${planned} 题通过</span>
      <span class="score-more" aria-hidden="true">›</span></a>`
  }).join('')
  return `<section id="rank">
    <div class="score-heading"><div><h2>${multi ? '模型对比' : '本次得分'}</h2>
      <p>${models.length} 个模型 · ${planned} 道题 · 每题 ${repeat} 次${!complete ? ' · 尚未全部完成，仅展示已完成的结果' : ''}</p></div>
      ${mock ? '<span class="simulated">模拟数据 · 仅供演示</span>' : ''}</div>
    ${rows}
    <p class="score-caption">点击模型查看每道题的回答。${multi && complete ? '分差按最高平均分计算。' : ''}${repeat > 1 ? '每次回答都通过，才计为该题通过。' : ''}</p>
  </section>`
}

/* ------------------------------------------------------------------ */
/* 概览：对比图                                                        */
/* ------------------------------------------------------------------ */

function renderComparison(models: ModelReport[], report: RunReport, dims: Dimension[]): string {
  if (!dims.length) return ''
  const radar = radarSvg(models, dims)

  const legend = models
    .slice(0, 6)
    .map(
      (m, i) =>
        `<li><a href="#${viewId(m.modelId)}"><span class="dot" style="background:${modelColor(i)}"></span>${escapeHtml(m.label)}<span class="val">${pct0(m.score)}</span></a></li>`,
    )
    .join('')

  const blocks = dims
    .map((d) => {
      const rows = models
        .map((m, i) => {
          const v = m.byDimension[d]?.score
          return `<div class="row"><span class="nm">${escapeHtml(m.label)}</span><span class="barbox" style="--c:${modelColor(i)}"><i style="width:${((v ?? 0) * 100).toFixed(1)}%"></i></span><span class="pct">${v === undefined ? '—' : pct0(v)}</span></div>`
        })
        .join('')
      const best = models.reduce((acc, m) => Math.max(acc, m.byDimension[d]?.score ?? 0), 0)
      return `<div class="dimblock"><div class="dimtitle"><span style="color:var(--d-${d})">${escapeHtml(DIMENSION_LABELS[d])}</span>${models.length > 1 ? `<span>最高 ${pct0(best)}</span>` : ''}</div>${rows}</div>`
    })
    .join('')

  return [
    `<section id="charts">`,
    `<div class="sec-head"><h2>${models.length > 1 ? '各项能力对比' : '各项能力得分'}</h2></div>`,
    `<div class="chartrow${radar ? '' : ' bars-only'}">`,
    radar ? `<div class="card"><h3>能力雷达图${models.length > 6 ? '（前 6 个模型）' : ''}</h3>${radar}<ul class="legendlist">${legend}</ul></div>` : '',
    `<div class="card"><h3>各维度得分</h3><div class="dimcompare">${blocks}</div></div>`,
    `</div>`,
    `</section>`,
  ].join('')
}

/* ------------------------------------------------------------------ */
/* 题目区分度                                                          */
/* ------------------------------------------------------------------ */

interface DiscRow {
  taskId: string
  title: string
  dimension: Dimension
  /** 标注难度。 */
  declared: number
  /** 各模型得分的平均（0~1）。 */
  mean: number | null
  /** 最高分与最低分之差。 */
  spread: number
  kind: 'none' | 'all-zero' | 'mixed' | 'flat' | 'insufficient'
  /** 得分最低的模型（点开看详情用）。 */
  worstModelId: string
  scores: Array<{ modelId: string; label: string; score: number | null }>
}

/** 按实测平均分给出建议难度：好做=1，一般=2，难=3。 */
export function suggestDifficulty(mean: number): 1 | 2 | 3 {
  if (mean >= 0.8) return 1
  if (mean >= 0.4) return 2
  return 3
}

function computeDiscrimination(report: RunReport, models: ModelReport[]): DiscRow[] {
  const rows: DiscRow[] = []
  const quality = analyzeReport(report).taskQuality

  for (const t of report.tasks) {
    const scores = models
      .map((m) => {
        const value = quality.find((q) => q.taskId === t.id)?.scores.find((s) => s.modelId === m.modelId)?.score ?? null
        return { modelId: m.modelId, label: m.label, score: value }
      })
      .filter((s) => s.modelId)

    if (!scores.length) continue

    const observed = scores.filter((s): s is typeof s & { score: number } => s.score !== null)
    const max = observed.length ? Math.max(...observed.map((s) => s.score)) : 0
    const min = observed.length ? Math.min(...observed.map((s) => s.score)) : 0
    const mean = observed.length ? observed.reduce((s, x) => s + x.score, 0) / observed.length : null
    // 全员满分 = 这题谁都能过，信息量为 0；全员 0 分 = 谁都过不了，同样没有区分度
    const kind: DiscRow['kind'] =
      observed.length < 2 ? 'insufficient' : min >= 0.999 ? 'none' : max <= 0.001 ? 'all-zero' : max - min < 1e-9 ? 'flat' : 'mixed'
    const worst = observed.length ? observed.reduce((a, b) => (b.score < a.score ? b : a)) : scores[0]

    rows.push({
      taskId: t.id,
      title: t.title,
      dimension: t.dimension,
      declared: t.difficulty,
      mean,
      spread: max - min,
      kind,
      worstModelId: worst.modelId,
      scores,
    })
  }

  return rows
}

function renderDiscrimination(report: RunReport, models: ModelReport[]): string {
  if (!models.length) return ''
  const rows = computeDiscrimination(report, models)
  if (!rows.length) return ''

  const none = rows.filter((r) => r.kind === 'none')
  const allZero = rows.filter((r) => r.kind === 'all-zero')
  const mixed = rows.filter((r) => r.kind === 'mixed')

  const stat = (k: string, v: number, tone: string) =>
    `<div class="discstat"><span class="k">${escapeHtml(k)}</span><span class="v ${tone}">${v}</span></div>`

  const summary = [
    `<div class="discsummary">`,
    stat('区分度 0（所有模型都满分）', none.length, 'tone-warn'),
    stat('所有模型都没通过', allZero.length, 'tone-warn'),
    stat('观察到模型得分差异', mixed.length, 'tone-good'),
    stat('题目总数', rows.length, ''),
    `</div>`,
  ].join('')

  const body = rows
    .map((r) => {
      const label =
        r.kind === 'none'
          ? '<span class="disc-tag tag-none">无区分度</span>'
          : r.kind === 'all-zero'
            ? '<span class="disc-tag tag-zero">全员未通过</span>'
            : r.kind === 'mixed' ? `<span class="disc-tag tag-mixed">有区分度</span>`
              : `<span class="disc-tag tag-none">${r.kind === 'flat' ? '同分，无区分度' : '证据不足'}</span>`
      const suggestion = r.kind === 'insufficient' || r.mean === null ? null : suggestDifficulty(r.mean)
      const diffMark = suggestion === null || suggestion === r.declared ? '' : `<span class="disc-diff" title="当前参评模型平均得分给出的参考难度">参考 ${suggestion}</span>`
      const scoreCells = r.scores
        .map(
          (s) =>
            `<td class="num">${s.score === null ? '—' : `<span class="disc-score" style="background:${scoreColor(s.score)}"></span>${pct0(s.score)}`}</td>`,
        )
        .join('')
      return [
        `<tr class="disc-row" data-model="${escapeHtml(r.worstModelId)}" data-task="${escapeHtml(r.taskId)}" tabindex="0" title="点击查看得分最低模型的作答">`,
        `<td class="tid">${escapeHtml(r.taskId)}</td>`,
        `<td>${escapeHtml(r.title)}</td>`,
        `<td class="dimname">${escapeHtml(DIMENSION_LABELS[r.dimension])}</td>`,
        `<td class="num">${r.declared} ${diffMark}</td>`,
        `<td class="num">${r.mean === null ? '—' : pct0(r.mean)}</td>`,
        `<td>${label}</td>`,
        scoreCells,
        `</tr>`,
      ].join('')
    })
    .join('')

  const modelHeads = models.map((m) => `<th class="num">${escapeHtml(m.label)}</th>`).join('')

  return [
    `<section id="discrimination">`,
    `<div class="sec-head"><h2>题目区分度</h2></div>`,
    `<p class="lede">观察当前参评模型之间的得分差异。排除调用失败和未测结果；只有一个有效模型时标记为证据不足。</p>`,
    summary,
    `<div class="matrix-scroll"><table class="disctable">`,
    `<thead><tr><th>题目</th><th>标题</th><th>维度</th><th>标注难度</th><th>实测平均</th><th>区分度</th>${modelHeads}</tr></thead>`,
    `<tbody>${body}</tbody>`,
    `</table></div>`,
    `<p class="note">「实测平均」是有效响应得分的模型间平均值。参考难度仅适用于当前参评模型，需扩大模型与种子样本后再校准标签。</p>`,
    `</section>`,
  ].join('')
}

/* ------------------------------------------------------------------ */
/* 单模型视图                                                          */
/* ------------------------------------------------------------------ */

function stateOf(r: TaskResult): { cls: string; text: string } {
  if (r.error) return { cls: 'err', text: '调用失败' }
  if (r.passed) return { cls: 'pass', text: '通过' }
  if (r.score > 0) return { cls: 'partial', text: '部分' }
  return { cls: 'fail', text: '未通过' }
}

function renderModelView(
  report: RunReport,
  model: ModelReport,
  allModels: ModelReport[],
  dims: Dimension[],
  opts: { hidden: boolean; showNav: boolean },
): string {
  const rank = allModels.findIndex((m) => m.modelId === model.modelId) + 1
  const top = allModels[0]
  const delta = model.score - top.score

  const dimRows = dims
    .map((d) => {
      const s = model.byDimension[d]
      if (!s) return ''
      const best = allModels.reduce((acc, m) => Math.max(acc, m.byDimension[d]?.score ?? 0), 0)
      const diff = s.score - best
      const diffCls = Math.abs(diff) < 0.005 ? 'delta-zero' : diff > 0 ? 'delta-pos' : 'delta-neg'
      const diffText = allModels.length === 1 ? '—' : Math.abs(diff) < 0.005 ? '本场最佳' : `${diff > 0 ? '+' : ''}${Math.round(diff * 100)}pt`
      return [
        `<div class="dimrow">`,
        `<span class="nm" style="color:var(--d-${d})">${escapeHtml(DIMENSION_LABELS[d])}</span>`,
        `<span class="bar" style="--c:var(--d-${d})"><i style="width:${(s.score * 100).toFixed(1)}%"></i></span>`,
        `<span class="v">${pct0(s.score)}</span>`,
        `<span class="v ${diffCls}">${diffText}</span>`,
        `<span class="v muted">${s.passed}/${s.total}</span>`,
        `</div>`,
      ].join('')
    })
    .join('')

  const { best, worst } = strongestWeakest(model, dims)

  const mine = report.results.filter((r) => r.modelId === model.modelId)
  const failedCount = mine.filter((r) => !r.passed).length

  const groups = dims
    .map((d) => {
      const rows = mine.filter((r) => r.dimension === d)
      if (!rows.length) return ''
      const ok = rows.filter((r) => r.passed).length
      const body = rows
        .map((r) => {
          const st = stateOf(r)
          return [
            `<tr class="taskrow" data-failed="${r.passed ? '0' : '1'}" data-model="${escapeHtml(r.modelId)}" data-task="${escapeHtml(r.taskId)}" tabindex="0">`,
            `<td class="state"><span class="dotstate ${st.cls}"></span>${escapeHtml(st.text)}</td>`,
            `<td class="tid">${escapeHtml(r.taskId)}</td>`,
            `<td>${escapeHtml(r.title)}</td>`,
            `<td class="num">${pct0(r.score)}</td>`,
            `<td class="num">${escapeHtml((r.latencyMs / 1000).toFixed(1))}s</td>`,
            `<td class="detailtext ${r.error ? 'err' : ''}">${escapeHtml((r.error ?? r.detail).slice(0, 180))}</td>`,
            `</tr>`,
          ].join('')
        })
        .join('')
      return [
        `<tr class="grouprow"><th colspan="6" style="--c:var(--d-${d})">`,
        `<span>${escapeHtml(DIMENSION_LABELS[d])}</span>`,
        `<span class="tally">${ok} / ${rows.length} 通过</span>`,
        `</th></tr>`,
        body,
      ].join('')
    })
    .join('')

  const radar = radarSvg([model], dims, top.modelId === model.modelId ? undefined : top)

  return [
    `<div class="view" id="${viewId(model.modelId)}"${opts.hidden ? ' hidden' : ''}>`,
    `<header class="modelhero">`,
    `<div class="mh-main">`,
    opts.showNav ? `<a class="backlink" href="#view-overview">← 返回概览</a>` : '',
    `<h2 class="mh-name">${escapeHtml(model.label)}</h2>`,
    `<p class="mh-sub">${escapeHtml(model.provider)} · ${escapeHtml(model.model)}${allModels.length > 1 ? ` · 排名 ${rank} / ${allModels.length}` : ''}</p>`,
    `<div class="mh-meta">`,
    `<span><b>${model.passed}</b> / ${model.total} 通过</span>`,
    `<span>令牌 <b>${escapeHtml(formatTokens(model.totalTokens))}</b></span>`,
    `<span>耗时 <b>${escapeHtml(formatDuration(model.totalLatencyMs))}</b></span>`,
    `<span>未通过 <b>${failedCount}</b></span>`,
    `<span>调用失败 <b>${model.errorCount}</b></span>`,
    `</div>`,
    `</div>`,
    `<div class="mh-right">`,
    `<div class="mh-score">${pct(model.score).replace('%', '')}<small>%</small></div>`,
    `<div class="mh-delta ${delta >= 0 ? 'delta-pos' : 'delta-neg'}">${
      allModels.length === 1 ? '平均得分' : Math.abs(delta) < 1e-10 ? '本场最高' : `较最高 ${delta > 0 ? '+' : ''}${(delta * 100).toFixed(1)}pt`
    }</div>`,
    `</div>`,
    `</header>`,

    renderAnalysis(report, model.modelId),

    best
      ? `<div class="findings">` +
        `<div class="finding"><span class="fk">最强维度</span><span class="fv" style="color:var(--d-${best[0]})">${escapeHtml(DIMENSION_LABELS[best[0]])} ${pct0(best[1])}</span></div>` +
        (worst
          ? `<div class="finding"><span class="fk">最弱维度</span><span class="fv" style="color:var(--d-${worst[0]})">${escapeHtml(DIMENSION_LABELS[worst[0]])} ${pct0(worst[1])}</span></div>`
          : '') +
        `<div class="finding"><span class="fk">维度落差</span><span class="fv">${worst ? Math.round((best[1] - worst[1]) * 100) + 'pt' : '—'}</span></div>` +
        `</div>`
      : '',

    `<div class="profilegrid">`,
    `<div class="card"><h3>能力剖面${top.modelId === model.modelId ? '' : '（虚线为本场最佳）'}</h3>${radar}</div>`,
    `<div class="card"><h3>各维度得分</h3>`,
    `<div class="dimtable">`,
    `<div class="dimhead"><span>维度</span><span></span><span>得分</span><span>差距</span><span>通过</span></div>`,
    dimRows,
    `</div>`,
    `</div>`,
    `</div>`,

    `<section class="tasksec">`,
    `<div class="sec-head"><h2>逐题明细</h2><div class="controls"><button class="btn" type="button" data-toggle-failed aria-pressed="false">只看未通过</button></div></div>`,
    `<p class="note">点击任意一行查看完整提示词、期望答案与模型实际输出。</p>`,
    `<table class="tasklist"><tbody>${groups}</tbody></table>`,
    `</section>`,
    `</div>`,
  ].join('')
}

/* ------------------------------------------------------------------ */
/* 概览视图                                                            */
/* ------------------------------------------------------------------ */

function renderOverview(report: RunReport, models: ModelReport[], dims: Dimension[], hidden: boolean): string {
  return [
    `<div class="view" id="view-overview"${hidden ? ' hidden' : ''}>`,
    renderRank(models, report),
    renderComparison(models, report, dims),
    renderMatrix(models, report, dims),
    models.length > 1 ? renderDiscrimination(report, models) : '',
    renderAnalysis(report),
    '<section id="calibration-summary" class="calibration-summary"></section>',
    `</div>`,
  ].join('')
}

/* ------------------------------------------------------------------ */
/* 交互脚本                                                            */
/* ------------------------------------------------------------------ */

const REPORT_JS = `
(function () {
  var dataEl = document.getElementById('report-data');
  if (!dataEl) return;
  var DATA;
  try { DATA = JSON.parse(dataEl.textContent); } catch (e) { return; }

  try {
    var root = document.documentElement;
    var theme = localStorage.getItem('model-test-theme');
    var accent = localStorage.getItem('model-test-accent');
    if (theme === 'light' || theme === 'dark') root.dataset.theme = theme;
    if (['indigo', 'emerald', 'violet'].includes(accent)) root.dataset.accent = accent;
    if (window.parent !== window) root.dataset.embedded = 'true';
  } catch (_) { /* 单文件离线查看可能禁用存储。 */ }

  var byKey = {};
  DATA.results.forEach(function (r) { byKey[r.modelId + '::' + r.taskId] = r; });
  var tasksById = {};
  DATA.tasks.forEach(function (t) { tasksById[t.id] = t; });
  var modelsById = {};
  DATA.models.forEach(function (m) { modelsById[m.modelId] = m; });

  var drawer = document.getElementById('drawer');
  var head = document.getElementById('drawer-head');
  var body = document.getElementById('drawer-body');
  var lastFocus = null;

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function pct(n) { return Math.round((n || 0) * 100) + '%'; }

  function closeDrawer() {
    drawer.setAttribute('data-open', '0');
    document.body.style.overflow = '';
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }

  function openDetail(modelId, taskId, trigger) {
    var r = byKey[modelId + '::' + taskId];
    var t = tasksById[taskId];
    var m = modelsById[modelId];
    if (!r || !t) return;
    lastFocus = trigger || null;

    head.innerHTML =
      '<div><h3>' + esc(t.title) + '</h3>' +
      '<div class="sub">' + esc(t.id) + ' · ' + esc(t.dimension) + ' · ' + esc(m ? m.label : modelId) + '</div></div>' +
      '<button class="drawer-close" type="button" id="drawer-x">关闭</button>';

    var parts = [];
    parts.push(
      '<div class="verdict">' +
        '<span class="sc" style="color:' + (r.passed ? '#1B7F63' : r.score > 0 ? '#B8790A' : '#A83254') + '">' + pct(r.score) + '</span>' +
        '<span>' + esc(r.error ? r.error : r.detail) + '</span>' +
      '</div>'
    );

    if (r.expected) {
      parts.push('<div class="field"><span class="lbl">期望</span><div class="pre">' + esc(r.expected) + '</div></div>');
    }

    parts.push('<div class="field"><span class="lbl">题目提示词</span><div class="pre">' + esc(t.prompt) + '</div></div>');

    if (r.actual) {
      parts.push(
        '<div class="field"><span class="lbl">模型输出</span><div class="pre' + (r.passed ? '' : ' warn') + '">' + esc(r.actual) + '</div></div>'
      );
    }

    if (r.transcript && r.transcript.length && (r.transcript.length > 1 || r.transcript[0].content !== r.actual || r.transcript[0].reasoningContent)) {
      var steps = r.transcript.map(function (s, i) {
        var label = '第 ' + (i + 1) + ' 步 · ' + s.role;
        var text = (s.reasoningContent ? '[接口返回的推理说明]\\n' + s.reasoningContent + '\\n\\n[模型输出]\\n' : '') + (s.content || '');
        if (s.toolCalls && s.toolCalls.length) {
          text += '\\n[工具调用] ' + s.toolCalls.map(function (c) { return c.name + '(' + JSON.stringify(c.arguments) + ')'; }).join(', ');
        }
        if (s.toolName) label += ' (' + s.toolName + ')';
        return '<div class="field"><span class="lbl">' + esc(label) + '</span><div class="pre">' + esc(text) + '</div></div>';
      }).join('');
      parts.push('<div class="field"><span class="lbl">完整往返</span>' + steps + '</div>');
    }

    if (r.attempts && r.attempts.length) {
      parts.push('<h3>逐次采样证据</h3>' + r.attempts.map(function (a, i) {
        var transcript = (a.transcript || []).map(function (entry) {
          var calls = (entry.toolCalls || []).map(function (c) { return c.name + '(' + JSON.stringify(c.arguments) + ')'; }).join(', ');
          return '<div class="field"><span class="lbl">' + esc(entry.role + (entry.toolName ? ' / ' + entry.toolName : '')) + '</span><div class="pre">' + esc((entry.reasoningContent ? '[接口返回的推理说明]\\n' + entry.reasoningContent + '\\n\\n[模型输出]\\n' : '') + (entry.content || '') + (calls ? '\\n' + calls : '')) + '</div></div>';
        }).join('');
        return '<details class="methodology"><summary>第 ' + esc(a.sampleNumber || i + 1) + ' 次 · ' + pct(a.score) + ' · ' + (a.incomplete ? '已中止' : a.error ? '调用失败' : a.passed ? '通过' : '未通过') + '</summary><p>' + esc(a.error || a.detail) + '</p>' +
          (a.expected ? '<p>期望：' + esc(a.expected) + '</p>' : '') + (transcript || '<div class="pre">' + esc(a.actual || '未记录输出') + '</div>') + '</details>';
      }).join(''));
    }

    var meta = [];
    meta.push('耗时 ' + (r.latencyMs / 1000).toFixed(2) + 's');
    if (r.tokens && (r.tokens.totalTokens || r.tokens.promptTokens)) {
      meta.push('令牌 ' + (r.tokens.totalTokens || ((r.tokens.promptTokens || 0) + (r.tokens.completionTokens || 0))));
    }
    meta.push('难度 ' + t.difficulty + '/3');
    parts.push('<p class="note">' + esc(meta.join(' · ')) + '</p>');

    body.innerHTML = parts.join('');
    drawer.setAttribute('data-open', '1');
    document.body.style.overflow = 'hidden';
    var x = document.getElementById('drawer-x');
    if (x) x.focus();
  }

  /* ---- 视图路由：同一份报告切换不同模型 ---- */
  var views = Array.prototype.slice.call(document.querySelectorAll('.view'));

  function targetView() {
    var hash = String((window.location && window.location.hash) || '').replace(/^#/, '');
    var el = hash ? document.getElementById(hash) : null;
    if (el && el.classList && el.classList.contains('view')) return el;
    for (var i = 0; i < views.length; i++) {
      if (views[i].getAttribute('id') === 'view-overview') return views[i];
    }
    return views[0] || null;
  }

  function route() {
    var target = targetView();
    views.forEach(function (v) { v.hidden = v !== target; });
    document.querySelectorAll('[data-nav]').forEach(function (a) {
      a.setAttribute('aria-current', target && a.getAttribute('data-nav') === target.id ? 'true' : 'false');
    });
    if (target) window.scrollTo(0, 0);
  }

  window.openReportDetail = openDetail;
  window.addEventListener('hashchange', route);
  route();

  /* ---- 抽屉 ---- */
  document.addEventListener('click', function (ev) {
    var el = ev.target;
    if (!(el instanceof Element)) return;
    if (el.closest('#drawer-x')) { closeDrawer(); return; }
    var cell = el.closest('[data-model][data-task]');
    if (cell && !el.closest('.drawer')) {
      openDetail(cell.getAttribute('data-model'), cell.getAttribute('data-task'), cell);
    }
  });

  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape' && drawer.getAttribute('data-open') === '1') closeDrawer();
    if (ev.key === 'Enter' || ev.key === ' ') {
      var el = document.activeElement;
      if (el && el.matches && el.matches('tr.taskrow[data-task]')) {
        ev.preventDefault();
        openDetail(el.getAttribute('data-model'), el.getAttribute('data-task'), el);
      }
    }
  });

  /* ---- 维度筛选 ---- */
  var chips = Array.prototype.slice.call(document.querySelectorAll('[data-filter]'));
  function applyFilters() {
    var on = chips
      .filter(function (c) { return c.getAttribute('aria-pressed') === 'true'; })
      .map(function (c) { return c.getAttribute('data-filter'); });
    var showAll = on.length === 0 || on.length === chips.length;
    document.querySelectorAll('.col-reasoning, .col-instruction, .col-coding, .col-context, .col-tools')
      .forEach(function (el) {
        var dim = null;
        ['reasoning', 'instruction', 'coding', 'context', 'tools'].forEach(function (d) {
          if (el.classList.contains('col-' + d)) dim = d;
        });
        el.classList.toggle('muted-col', !showAll && on.indexOf(dim) === -1);
      });
    var note = document.getElementById('dim-note');
    if (note) note.textContent = showAll ? '' : '已淡化 ' + (chips.length - on.length) + ' 个维度';
  }

  chips.forEach(function (c) {
    c.addEventListener('click', function () {
      var pressed = c.getAttribute('aria-pressed') === 'true';
      c.setAttribute('aria-pressed', pressed ? 'false' : 'true');
      applyFilters();
    });
  });

  /* ---- 只看未通过 ---- */
  var failedOnly = false;
  function applyFailed() {
    document.querySelectorAll('tr.taskrow').forEach(function (tr) {
      var isFailed = tr.getAttribute('data-failed') === '1';
      tr.style.display = failedOnly && !isFailed ? 'none' : '';
    });
    document.querySelectorAll('[data-toggle-failed]').forEach(function (b) {
      b.setAttribute('aria-pressed', failedOnly ? 'true' : 'false');
    });
  }

  document.querySelectorAll('[data-toggle-failed]').forEach(function (b) {
    b.addEventListener('click', function () {
      failedOnly = !failedOnly;
      applyFailed();
    });
  });
})();
`;

/* ------------------------------------------------------------------ */
/* 入口                                                                */
/* ------------------------------------------------------------------ */

export interface RenderOptions {
  /** 供直接调用渲染器时筛选内容，测试流程始终生成完整报告。 */
  singleModelId?: string
}

export function renderReport(report: RunReport, options: RenderOptions = {}): string {
  const stopNotice = report.stopReason ? `<div class="empty" role="alert">${escapeHtml(report.stopReason)}</div>` : ''
  const dims = presentDimensions(report)
  const allModels = sortedByScore(report.models)
  const calls = report.results.reduce((n, r) => n + attemptsOf(r).length, 0)

  // ---- 单模型报告 ----
  if (options.singleModelId) {
    const model = allModels.find((m) => m.modelId === options.singleModelId)
    if (!model) {
      return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>模型不存在</title></head><body><p>没有找到模型 ${escapeHtml(options.singleModelId)} 的结果。</p></body></html>`
    }
    // 只内联这个模型的结果，否则单模型文件会和全量报告一样大
    const json = toInlineJson({
      runId: report.runId,
      scoringVersion: report.config.graderVersion ?? report.config.benchmarkVersion ?? report.toolVersion,
      models: [model],
      tasks: report.tasks,
      results: report.results.filter((r) => r.modelId === model.modelId),
    })
    const body = [
      `<div class="wrap single">`,
      stopNotice,
      `<header class="masthead"><h1 class="brand">模型能力评测台<small>${escapeHtml(model.label)}</small></h1>`,
      `<div class="runmeta"><span>run <b>${escapeHtml(report.runId)}</b></span><span>${escapeHtml(formatDate(report.startedAt))}</span><span>v${escapeHtml(report.toolVersion)}</span></div></header>`,
      renderModelView(report, model, allModels, dims, { hidden: false, showNav: false }),
      `<footer><span>模型能力评测台 v${escapeHtml(report.toolVersion)} · 单模型报告 · ${escapeHtml(model.label)}</span><span>全量对比见同目录 report.html</span></footer>`,
      `</div>`,
      drawerMarkup(),
      `<script id="report-data" type="application/json">${json}</script>`,
      `<script>${REPORT_JS}</script>`,
      `<script>${DIAGNOSIS_JS}</script>`,
      `</body></html>`,
    ].join('\n')

    return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(model.label)} · 模型能力评测台</title>
<style>${REPORT_CSS}${DIAGNOSIS_CSS}</style>
<style data-report-theme>${REPORT_THEME}</style>
</head>
<body>
${body}
`
  }

  // ---- 全量报告 ----
  const models = allModels
  const json = toInlineJson({
    runId: report.runId,
    scoringVersion: report.config.graderVersion ?? report.config.benchmarkVersion ?? report.toolVersion,
    models: report.models,
    tasks: report.tasks,
    results: report.results,
  })
  const body =
    models.length === 0
      ? `<div class="wrap"><div class="empty">这次运行没有产生任何结果，请检查配置与网络。</div></div>`
      : [
          `<div class="wrap">`,
          stopNotice,
          renderOverview(report, models, dims, false),
          ...models.map((m, i) => renderModelView(report, m, models, dims, { hidden: true, showNav: true })),
          `<footer>`,
          `<span>模型能力评测台 v${escapeHtml(report.toolVersion)} · 运行 ${escapeHtml(report.runId)}</span>`,
            `<span>${escapeHtml(formatDate(report.startedAt))} 起 · 共 ${calls} 次题目采样 · 离线自包含报告</span>`,
          `</footer>`,
          `</div>`,
          drawerMarkup(),
        ].join('\n')

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>测试报告 · ${escapeHtml(report.runId)} · 模型测试系统</title>
<style>${REPORT_CSS}${DIAGNOSIS_CSS}</style>
<style data-report-theme>${REPORT_THEME}</style>
</head>
<body>
${renderTopbar(report, models)}
${body}
<script id="report-data" type="application/json">${json}</script>
<script>${REPORT_JS}</script>
<script>${DIAGNOSIS_JS}</script>
</body>
</html>`
}

function drawerMarkup(): string {
  return [
    `<div class="drawer" id="drawer" data-open="0" role="dialog" aria-modal="true" aria-label="题目详情">`,
    `<div class="drawer-head" id="drawer-head"></div>`,
    `<div class="drawer-body" id="drawer-body"></div>`,
    `</div>`,
  ].join('')
}

/** 序列化内联数据，转义 `</script>` 与行分隔符。 */
function toInlineJson(payload: unknown): string {
  return JSON.stringify(payload)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}
