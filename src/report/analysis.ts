import { analyzeReport } from '../analysis.ts'
import type { RunReport } from '../types.ts'

const esc = (value: unknown) => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

const pct = (v: number | null) => v === null ? '—' : `${(v * 100).toFixed(1)}%`
const time = (v: number | null) => v === null ? '—' : `${(v / 1000).toFixed(2)}s`
const delta = (v: number | null) => v === null ? '—' : `${v >= 0 ? '+' : ''}${(v * 100).toFixed(1)}pt`

export function renderAnalysis(report: RunReport, modelId?: string): string {
  const analysis = analyzeReport(report)
  const models = modelId ? analysis.models.filter((m) => m.modelId === modelId) : analysis.models
  const csv = [
    ['模型', '逐题平均分', '维度均衡分', '单次通过率', '至少一次通过率', '不稳定题占比', '调用失败率', '已完成题数', '有效作答题数', '有效作答覆盖率', '有效响应得分', '失败分类', '估算费用币种', '已知用量费用', '缓存命中输入tokens', '用量覆盖率'],
    ...models.map((m) => [m.label, m.score, m.balancedScore, m.passAt1, m.anyPass, m.instability, m.errorRate, m.tasks, m.effectiveTasks, m.effectiveCoverage, m.responseScore, m.failures.map(f=>f.label+':'+f.count).join(';'), m.cost.currency, m.cost.reportedCost, m.cost.cachedInputTokens, m.cost.coverage]),
  ].map((row) => row.map((v) => {
    let s = String(v ?? '')
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s
    return '"' + s.replace(/"/g, '""') + '"'
  }).join(',')).join('\r\n')
  const rows = models.map((m) => `<tr>
    <th scope="row">${esc(m.label)}<small>${m.tasks}/${analysis.plannedTasks} 题 · ${m.attempts} 次采样<br>有效作答 ${m.effectiveTasks} 题（${pct(m.effectiveCoverage)}）</small></th>
    <td><strong>${pct(m.score)}</strong><div class="interval-track" aria-hidden="true"><i style="left:${(m.interval?.low ?? m.score ?? 0) * 100}%;width:${((m.interval?.high ?? m.score ?? 0) - (m.interval?.low ?? m.score ?? 0)) * 100}%"></i><b style="left:${(m.score ?? 0) * 100}%"></b></div><small>${m.interval ? `${pct(m.interval.low)}–${pct(m.interval.high)}` : '题目不足，暂无区间'}</small></td>
    <td>${pct(m.balancedScore)}</td><td>${pct(m.passAt1)}<small>至少一次 ${pct(m.anyPass)}</small></td>
    <td>${pct(m.instability)}<small>${m.repeatedTasks ? `${m.unstableTasks}/${m.repeatedTasks} 道重复题` : '需重复采样'}</small></td>
    <td>${pct(m.errorRate)}<small>有效响应得分 ${pct(m.responseScore)}</small></td>
    <td>${time(m.latencyMedianMs)}<small>P95 ${time(m.latencyP95Ms)}</small></td></tr>`).join('')
  const failureRows = models.map(m => '<p><b>'+esc(m.label)+'</b>：'+(m.failures.map(f=>esc(f.label)+' '+f.count).join(' · ') || '无失败')+(m.inferredFailures?'（'+m.inferredFailures+' 次历史文本推断）':'')+'</p>').join('')
  const budgetRows = report.config.models.filter(m=>!modelId||m.id===modelId).map(m=>{const b=m.effective;return '<p>'+esc(m.label)+'：'+(b?'请求 '+b.requestTimeoutMs/1000+' 秒；整题默认 '+b.taskTimeoutMs/1000+' 秒；重试 '+b.maxRetries+' 次；输出上限 '+esc(b.sampling.max_completion_tokens ?? b.sampling.max_tokens ?? b.sampling.num_predict ?? '未统一'):'历史预算未记录')+'</p>'}).join('')
  const seedRows=models.map(m=>m.seedResults.length?'<h4>'+esc(m.label)+'</h4>'+m.seedResults.map(s=>'<p>种子 '+s.seed+' · '+s.tasks+' 道变体 · 得分 '+pct(s.score)+' · 有效响应 '+pct(s.responseScore)+'</p>').join(''):'').join('')
  const costRows=models.map(m=>{const c=m.cost;return '<tr><th>'+esc(m.label)+'</th><td>'+esc(c.currency??'未配置')+'</td><td>'+(c.reportedCost===null?'未知':c.reportedCost.toFixed(6))+(c.cachedInputTokens?'<small>缓存命中 '+c.cachedInputTokens+' tokens</small>':'')+'</td><td>'+c.knownAttempts+'/'+c.totalAttempts+'</td><td>'+(c.costPerPass===null?'未知':c.costPerPass.toFixed(6))+'</td><td>'+time(c.latencyPerPassMs)+'</td></tr>'}).join('')
  const quality = analysis.taskQuality
  const subRows = models.flatMap(m => m.subAbilities.filter(a => a.tasks).map(a =>
    `<tr><th>${esc(m.label)}</th><td>${esc(a.label)}</td><td>${esc(a.dimension)}</td><td>${a.tasks} 题 / ${a.families} 题族 / ${a.attempts} 次采样</td><td>${pct(a.passRate)}</td><td>${a.interval ? `${pct(a.interval.low)}–${pct(a.interval.high)}` : '样本不足'}</td></tr>`)).join('')
  const qualityLabels: Record<string, string> = { ceiling: '全员满分', floor: '全员零分', mixed: '有区分度', flat: '同分', insufficient: '证据不足' }
  const qualityRows = modelId ? '' : quality.map(q => `<tr><td>${esc(q.taskId)}</td><td>${esc(q.familyId)}</td><td>${q.difficulty}/3</td><td>${esc(q.difficultyBasis ?? '历史记录未标注')}</td><td>${esc(q.version ?? '未记录')}</td><td>${esc(qualityLabels[q.kind] ?? q.kind)}</td></tr>`).join('')
  const qualityKinds = [['ceiling', '全员满分'], ['mixed', '观察到差异'], ['floor', '全员零分'], ['flat', '同分'], ['insufficient', '证据不足']]
  const comparisons = modelId ? '' : analysis.comparisons.map((c) => {
    const label = (id: string) => analysis.models.find((m) => m.modelId === id)?.label ?? id
    const uncertain = !c.interval || c.commonTasks < 5 || c.interval.low <= 0 && c.interval.high >= 0
    return `<div class="paired-row"><div><b>${esc(label(c.left))}</b><span> 对比 </span><b>${esc(label(c.right))}</b><small>${c.commonTasks} 道共同题 · 胜 / 平 / 负 ${c.wins} / ${c.ties} / ${c.losses}</small></div><div class="paired-delta">${delta(c.delta)}<small>${c.interval ? `${delta(c.interval.low)} 至 ${delta(c.interval.high)}` : '暂无区间'}</small></div><span class="evidence-tag ${uncertain ? '' : 'clear'}">${uncertain ? '差异尚不明确' : '当前题集有方向性差异'}</span></div>`
  }).join('')
  const bands = models.map((m) => `<div class="difficulty-model"><b>${esc(m.label)}</b>${m.difficulty.map((d) => `<div><span>${['', '基础', '进阶', '挑战'][d.level]} · ${d.tasks} 题</span><div class="ability-track"><i style="width:${(d.score ?? 0) * 100}%"></i></div><strong>${pct(d.score)}</strong></div>`).join('')}</div>`).join('')
  const control = report.costControl
  const budgetSummary = control
    ? `<p class="lede"><b>费用账本：</b>${esc(control.currency)} ${control.spent.toFixed(6)} / ${control.maxCost.toFixed(2)}；在途预留 ${control.reserved.toFixed(6)}。其中未知用量保守计入 ${control.unknownChargedCost.toFixed(6)}（${control.unknownUsage} 次请求），已阻止 ${control.blockedReservations} 次无法满足上限的预留。</p>`
    : ''
  return `<section class="analysis-section" aria-label="能力判断分析">
    ${modelId ? '' : `<header class="analysis-hero"><div><span class="report-label">本次评测的能力证据</span><h2>模型能力分析</h2><p>先看能力轮廓，再看差异是否稳定。每一个结论都能回到题目和模型原始回答。</p></div><div class="run-stamp">${esc(report.config.benchmarkVersion ?? '历史题集')}<br>种子 ${esc(report.config.seeds?.join(', ') ?? report.config.seed)} · 采样 ${report.config.repeat ?? 1} 次<br>${analysis.plannedTasks} 道计划题目</div></header>`}
    <div class="evidence-notice"><b>结论范围</b><span>结果描述当前题集上的表现。${report.models.some((m) => m.provider === 'mock') ? '本报告包含模拟模型，不能用于真实能力排名。' : '总分不能直接代表所有实际任务的表现。'}</span></div>
    ${analysis.warnings.length ? `<details class="quality-notes" open><summary>${analysis.warnings.length} 项需要关注的证据限制</summary><ul>${analysis.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></details>` : ''}
    <div class="sec-head"><h2>能力与可靠性</h2><a class="btn" download="能力分析.csv" href="data:text/csv;charset=utf-8,${encodeURIComponent('\uFEFF' + csv)}">导出分析 CSV</a></div>
    <div class="matrix-scroll"><table class="analysis-table"><thead><tr><th>模型 / 证据量</th><th>逐题均分 / 95% 区间</th><th>维度均衡分</th><th>单次通过率</th><th>不稳定题占比</th><th>调用失败率</th><th>采样耗时中位数</th></tr></thead><tbody>${rows}</tbody></table></div>
    ${seedRows ? '<div class="paired-panel"><h3>多种子表现</h3><p>仅包含参数化题目；固定题只测一次。分数波动反映题目变体敏感性，不等同于模型随机采样波动。</p>'+seedRows+'</div>' : ''}
    <div class="paired-panel"><h3>失败原因与执行预算</h3><p class="lede">有效覆盖表示至少有一次完成判分的题目比例。有效响应得分存在选择偏差，不能单独用于排名。旧记录的分类从错误文本推断。</p>${failureRows}${budgetRows}</div>
    <div class="paired-panel"><h3>成本与成功交付效率</h3>${budgetSummary}<p class="lede">按配置时填写的单价估算已知用量；配置缓存输入单价后，缓存命中 token 按该单价计算，未配置时按标准输入价估算。未填写单价或缺少用量时显示未知。费用不是账单：不包含税费及阶梯计价；未知用量会按该次请求的预留上限保守计入运行账本。不同币种不相加。每次成功耗时包含失败采样耗时，为累计工作量，不是并发运行墙钟时间。</p><div class="matrix-scroll"><table class="analysis-table"><thead><tr><th>模型</th><th>币种</th><th>已知用量估算费用</th><th>用量覆盖</th><th>每次成功估算费用</th><th>每次成功累计耗时</th></tr></thead><tbody>${costRows}</tbody></table></div></div>
    <div class="analysis-grid"><div><h3>不同难度下的表现</h3><p class="lede">避免大量基础题掩盖挑战题短板。</p>${bands}</div><div><h3>${modelId ? '如何解读这些数字' : '题集是否拉开了模型差距'}</h3>${modelId ? `<p class="lede">单次通过率按每题各次采样的通过比例计算；不稳定题占比统计重复作答中出现分数、通过状态或调用状态变化的题目。调用失败单独展示。</p>` : `<div class="quality-stack">${qualityKinds.map(([kind, label]) => `<div><span>${label}</span><b>${quality.filter((q) => q.kind === kind).length}</b></div>`).join('')}</div><p class="note">按有效响应计算，排除调用失败；至少有两个模型作答才能观察题目区分度。</p>`}</div></div>
    ${comparisons ? `<div class="paired-panel"><h3>同题配对比较</h3><p class="lede">只比较双方共同完成的题目，差值为左侧模型减右侧模型。区间跨过 0 时，暂不认定差异方向。</p>${comparisons}</div>` : ''}
    <details class="methodology"><summary>评分口径、区间与可复现信息</summary><p>${esc(analysis.methodology)}</p><p>运行 ${esc(report.runId)}；题集 ${esc(report.config.benchmarkVersion ?? '未记录')}；判分器 ${esc(report.config.graderVersion ?? report.config.benchmarkVersion ?? '未记录')}；种子 ${esc(report.config.seeds?.join(', ') ?? report.config.seed)}；温度 ${report.config.temperature ?? '使用模型配置'}；并发 ${report.config.concurrency}；分析版本 ${analysis.version}。难度标签是题集作者的初始标注，需要多模型实测校准。</p></details>
    <div class="paired-panel"><h3>子能力画像</h3><p class="lede">通过率使用全部采样（调用失败计为未通过），先按题目平均，再按题族等权汇总；同题重复不增加独立题族数。范围采用 95% Hoeffding 保守界，假设题族之间独立；样本少时范围较宽，不能外推为通用能力。</p><div class="matrix-scroll"><table class="analysis-table"><thead><tr><th>模型</th><th>子能力</th><th>维度</th><th>样本量</th><th>通过率</th><th>不确定范围</th></tr></thead><tbody>${subRows}</tbody></table></div></div>
    ${qualityRows ? `<details class="methodology"><summary>题库质量与版本标记</summary><div class="matrix-scroll"><table class="analysis-table"><thead><tr><th>题目</th><th>题族</th><th>难度</th><th>难度依据</th><th>版本</th><th>区分度</th></tr></thead><tbody>${qualityRows}</tbody></table></div></details>` : ''}
  </section>`
}
