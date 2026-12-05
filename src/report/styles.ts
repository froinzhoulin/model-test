/**
 * 报告样式。设计方向：实验室仪器读数 / 校准图表。
 * - 白色面板与蓝色控件和控制台一致，图表保留各自的数据色；
 * - 细分割线和紧凑的表格便于逐题查看；
 * - 标题与正文优先使用系统字体，数值以等宽数字排列；
 * - 全部本地字体栈，无任何外链，单文件离线可看。
 */
import { ANALYSIS_CSS } from './analysisStyles.ts'

export const REPORT_CSS = `
:root {
  --paper: #f4f7fb;
  --surface: #FFFFFF;
  --surface-2: #f6f9fc;
  --ink: #20324b;
  --ink-2: #435873;
  --ink-3: #5e7189;
  --rule: #e0e8f2;
  --rule-strong: #c7d4e4;
  --accent: #1964c0;
  --blue: #409eff;
  --accent-soft: #edf5ff;
  --accent-line: #c5ddfa;
  --accent-ink: #164e93;

  --d-reasoning: #1F6FB2;
  --d-instruction: #B8790A;
  --d-coding: #6B4FA8;
  --d-context: #1B7F63;
  --d-tools: #A83254;

  --m1: #0E3A5C;
  --m2: #B4551E;
  --m3: #17795E;
  --m4: #6B4FA8;
  --m5: #A32E52;
  --m6: #38626E;

  --font-display: "Segoe UI Variable Display", "Segoe UI", "Microsoft YaHei UI", sans-serif;
  --font-body: "Segoe UI", system-ui, -apple-system, "Helvetica Neue", "Microsoft YaHei", sans-serif;
  --font-mono: "Cascadia Mono", Consolas, "SF Mono", ui-monospace, monospace;

  --s1: 4px;
  --s2: 8px;
  --s3: 12px;
  --s4: 16px;
  --s5: 24px;
  --s6: 36px;
  --s7: 56px;
}

* { box-sizing: border-box; }

html { -webkit-text-size-adjust: 100%; }

body {
  margin: 0;
  background: var(--paper);
  color: var(--ink);
  font-family: var(--font-body);
  font-size: 14px;
  line-height: 1.55;
  font-variant-numeric: tabular-nums;
}

.wrap {
  max-width: 1240px;
  margin: 0 auto;
  padding: 0 var(--s5) var(--s7);
}

/* ---------- 报头 ---------- */

.masthead {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--s4);
  flex-wrap: wrap;
  padding: var(--s5) 0 var(--s3);
  border-bottom: 2px solid var(--ink);
}

.brand {
  font-family: var(--font-display);
  font-stretch: 87.5%;
  font-size: 26px;
  font-weight: 600;
  letter-spacing: 0.01em;
  margin: 0;
}

.brand small {
  font-family: var(--font-body);
  font-size: 13px;
  font-weight: 400;
  color: var(--ink-3);
  margin-left: var(--s3);
  letter-spacing: 0;
}

.runmeta {
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--ink-2);
  display: flex;
  gap: var(--s3);
  flex-wrap: wrap;
}

.runmeta b { font-weight: 600; color: var(--ink); }

/* ---------- 状态条 ---------- */

.statbar {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
  border-bottom: 1px solid var(--rule);
}

.stat {
  padding: var(--s3) var(--s4) var(--s3) 0;
  border-right: 1px solid var(--rule);
}
.stat:last-child { border-right: 0; }

.stat .k {
  display: block;
  font-size: 11.5px;
  color: var(--ink-3);
  margin-bottom: 2px;
}

.stat .v {
  font-family: var(--font-display);
  font-stretch: 87.5%;
  font-size: 22px;
  font-weight: 600;
  line-height: 1.1;
}

.stat .v small {
  font-family: var(--font-body);
  font-size: 12px;
  font-weight: 400;
  color: var(--ink-3);
  margin-left: 3px;
}

/* ---------- 区块 ---------- */

section { padding-top: var(--s6); }

.sec-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--s4);
  flex-wrap: wrap;
  margin-bottom: var(--s4);
  padding-bottom: var(--s2);
  border-bottom: 1px solid var(--ink);
}

h2 {
  font-family: var(--font-display);
  font-stretch: 87.5%;
  font-size: 19px;
  font-weight: 600;
  margin: 0;
  letter-spacing: 0.01em;
}

.lede {
  color: var(--ink-2);
  max-width: 68ch;
  margin: 0 0 var(--s4);
}

.note {
  font-size: 12px;
  color: var(--ink-3);
  margin: 0;
}

/* ---------- 控件 ---------- */

.controls {
  display: flex;
  gap: var(--s2);
  align-items: center;
  flex-wrap: wrap;
  font-size: 12.5px;
}

.chip {
  appearance: none;
  border: 1px solid var(--rule-strong);
  background: var(--surface);
  color: var(--ink-2);
  font: inherit;
  font-size: 12.5px;
  padding: 3px 10px;
  border-radius: 0;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.chip::before {
  content: "";
  width: 8px; height: 8px;
  background: var(--c, var(--rule-strong));
  display: inline-block;
}
.chip[aria-pressed="false"] { opacity: .42; }
.chip:hover { border-color: var(--blue); color: var(--accent); background: var(--accent-soft); }

.btn {
  appearance: none;
  border: 1px solid var(--rule-strong);
  background: var(--surface);
  color: var(--ink-2);
  font: inherit;
  font-size: 12.5px;
  padding: 3px 10px;
  border-radius: 0;
  cursor: pointer;
}
.btn:hover { border-color: var(--blue); color: var(--accent); background: var(--accent-soft); }
.btn[aria-pressed="true"] { background: var(--accent); color: #fff; border-color: var(--accent); }

/* ---------- 矩阵 ---------- */

.matrix-scroll {
  overflow-x: auto;
  background: var(--surface);
  border: 1px solid var(--rule);
}

table.matrix {
  border-collapse: collapse;
  width: 100%;
  font-size: 12px;
}

table.matrix th,
table.matrix td {
  border-right: 1px solid var(--surface-2);
  padding: 0;
}

.matrix thead th { background: var(--surface); }

.matrix .dimcell {
  font-size: 11.5px;
  color: var(--ink-2);
  text-align: left;
  padding: 6px var(--s2);
  border-bottom: 1px solid var(--rule);
  border-top: 3px solid var(--c, var(--rule-strong));
  white-space: nowrap;
  font-weight: 600;
}
.matrix .dimcell span.count { color: var(--ink-3); font-weight: 400; margin-left: 4px; }

.matrix .taskhead {
  height: 78px;
  width: 26px;
  vertical-align: bottom;
  border-bottom: 1px solid var(--rule-strong);
  padding-bottom: 4px;
}

.matrix .taskhead .v {
  writing-mode: vertical-rl;
  transform: rotate(180deg);
  font-family: var(--font-mono);
  font-size: 10px;
  color: var(--ink-3);
  display: block;
  margin: 0 auto;
  letter-spacing: 0;
}

.matrix .modelcell {
  text-align: left;
  padding: 6px 10px;
  border-bottom: 1px solid var(--surface-2);
  white-space: nowrap;
  min-width: 170px;
  background: var(--surface);
  position: sticky;
  left: 0;
  z-index: 2;
  border-right: 1px solid var(--rule);
}

.matrix .modelcell .name {
  font-weight: 600;
  display: block;
  font-size: 12.5px;
}
.matrix .modelcell .sub {
  font-family: var(--font-mono);
  font-size: 10px;
  color: var(--ink-3);
}

.matrix .cellbtn {
  display: block;
  width: 100%;
  height: 26px;
  border: 0;
  background: var(--c);
  cursor: pointer;
  padding: 0;
  border-radius: 0;
}
.matrix .cellbtn:hover,
.matrix .cellbtn:focus-visible { outline: 2px solid var(--ink); outline-offset: -2px; }
.matrix .cellbtn[data-failed="1"] {
  background-image: repeating-linear-gradient(45deg, rgba(255,255,255,.55) 0 2px, transparent 2px 5px);
}
.matrix td.muted-col, .matrix th.muted-col { opacity: .12; }

/* 图例 */
.legend {
  display: flex;
  align-items: center;
  gap: var(--s2);
  font-size: 11.5px;
  color: var(--ink-3);
  margin: var(--s3) 0 0;
  flex-wrap: wrap;
}
.legend .sw { width: 22px; height: 10px; display: inline-block; border: 1px solid rgba(0,0,0,.12); }

/* ---------- 排行表 ---------- */

table.rank {
  width: 100%;
  border-collapse: collapse;
  background: var(--surface);
  border: 1px solid var(--rule);
  font-size: 13px;
}

table.rank th {
  text-align: left;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--ink-3);
  padding: var(--s2) var(--s3);
  border-bottom: 1px solid var(--rule-strong);
  white-space: nowrap;
}
table.rank td {
  padding: var(--s2) var(--s3);
  border-bottom: 1px solid var(--surface-2);
  vertical-align: middle;
}
table.rank tr:last-child td { border-bottom: 0; }
table.rank td.num, table.rank th.num { text-align: right; font-family: var(--font-mono); font-size: 12px; }

.rank .rk {
  font-family: var(--font-display);
  font-stretch: 87.5%;
  font-size: 16px;
  color: var(--ink-3);
  width: 34px;
}
.rank .mname { font-weight: 600; display: block; }
.rank .msub { font-family: var(--font-mono); font-size: 10.5px; color: var(--ink-3); }

.bigscore {
  font-family: var(--font-display);
  font-stretch: 87.5%;
  font-size: 24px;
  font-weight: 600;
  line-height: 1;
}
.bigscore small { font-size: 12px; color: var(--ink-3); font-family: var(--font-body); }

.bar {
  position: relative;
  height: 6px;
  background: var(--surface-2);
  min-width: 54px;
}
.bar i {
  position: absolute;
  inset: 0 auto 0 0;
  background: var(--c, var(--accent));
  display: block;
}
.barcell { display: flex; align-items: center; gap: 8px; }
.barcell .pct { font-family: var(--font-mono); font-size: 11px; color: var(--ink-2); width: 34px; text-align: right; }

/* ---------- 图表 ---------- */

.chartrow {
  display: grid;
  grid-template-columns: minmax(0, 420px) minmax(0, 1fr);
  gap: var(--s6);
  align-items: start;
}
@media (max-width: 900px) {
  .chartrow { grid-template-columns: 1fr; gap: var(--s5); }
}

.card {
  background: var(--surface);
  border: 1px solid var(--rule);
  padding: var(--s4);
}
.card h3 {
  font-family: var(--font-display);
  font-stretch: 87.5%;
  font-size: 14px;
  font-weight: 600;
  margin: 0 0 var(--s3);
  color: var(--ink-2);
}

.radar { width: 100%; height: auto; display: block; }
.radar .grid { fill: none; stroke: var(--rule); stroke-width: 1; }
.radar .axis { stroke: var(--rule); stroke-width: 1; }
.radar .axislabel { font-family: var(--font-body); font-size: 11px; fill: var(--ink-2); }
.radar polygon.series { fill-opacity: .10; stroke-width: 1.75; }
.radar .tick { font-family: var(--font-mono); font-size: 9px; fill: var(--ink-3); }

.legendlist { list-style: none; margin: var(--s3) 0 0; padding: 0; display: grid; gap: 4px; }
.legendlist li { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--ink-2); }
.legendlist .dot { width: 10px; height: 10px; display: inline-block; flex: none; }
.legendlist .val { margin-left: auto; font-family: var(--font-mono); font-size: 11.5px; color: var(--ink); }

.dimcompare { display: grid; gap: var(--s4); }
.dimblock .dimtitle {
  display: flex;
  justify-content: space-between;
  font-size: 12px;
  margin-bottom: 4px;
  color: var(--ink-2);
}
.dimblock .row { display: flex; align-items: center; gap: 8px; margin-bottom: 3px; }
.dimblock .row .nm {
  width: 118px;
  font-size: 11.5px;
  color: var(--ink-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dimblock .row .barbox { flex: 1; height: 9px; background: var(--surface-2); position: relative; }
.dimblock .row .barbox i { position: absolute; inset: 0 auto 0 0; background: var(--c); }
.dimblock .row .pct { font-family: var(--font-mono); font-size: 11px; width: 36px; text-align: right; color: var(--ink-2); }

/* ---------- 明细 ---------- */

details.modelblock {
  background: var(--surface);
  border: 1px solid var(--rule);
  margin-bottom: var(--s3);
}
details.modelblock > summary {
  cursor: pointer;
  padding: var(--s3) var(--s4);
  display: flex;
  align-items: center;
  gap: var(--s3);
  font-weight: 600;
  list-style: none;
}
details.modelblock > summary::-webkit-details-marker { display: none; }
details.modelblock > summary::before {
  content: "▸";
  color: var(--ink-3);
  font-size: 11px;
  transition: transform .12s ease;
  display: inline-block;
}
details.modelblock[open] > summary::before { transform: rotate(90deg); }
details.modelblock > summary .scoretag { margin-left: auto; font-family: var(--font-mono); font-size: 12px; color: var(--ink-2); }

table.detail {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
  border-top: 1px solid var(--rule);
}
table.detail th {
  text-align: left;
  font-size: 11px;
  color: var(--ink-3);
  font-weight: 600;
  padding: 6px var(--s3);
  border-bottom: 1px solid var(--rule);
  background: var(--surface-2);
  white-space: nowrap;
}
table.detail td {
  padding: 6px var(--s3);
  border-bottom: 1px solid var(--surface-2);
  vertical-align: top;
}
table.detail tr:last-child td { border-bottom: 0; }
table.detail tr.row { cursor: pointer; }
table.detail tr.row:hover { background: var(--surface-2); }
table.detail .tid { font-family: var(--font-mono); font-size: 11.5px; color: var(--ink-2); white-space: nowrap; }
table.detail .detailtext { color: var(--ink-2); }
table.detail .err { color: #8C2F1F; }

.dotstate { width: 8px; height: 8px; display: inline-block; flex: none; margin-right: 6px; }
.dotstate.pass { background: #1B7F63; }
.dotstate.fail { background: #A83254; }
.dotstate.err { background: #6B4FA8; }
.dotstate.partial { background: #B8790A; }

/* ---------- 抽屉 ---------- */

.drawer {
  position: fixed;
  inset: 0 0 0 auto;
  width: min(620px, 92vw);
  background: var(--surface);
  border-left: 1px solid var(--ink);
  box-shadow: -12px 0 40px rgba(17, 24, 32, .16);
  transform: translateX(100%);
  transition: transform .18s ease;
  z-index: 50;
  display: flex;
  flex-direction: column;
}
.drawer[data-open="1"] { transform: translateX(0); }
@media (prefers-reduced-motion: reduce) {
  .drawer { transition: none; }
  details.modelblock > summary::before { transition: none; }
}

.drawer-head {
  display: flex;
  align-items: flex-start;
  gap: var(--s3);
  padding: var(--s4);
  border-bottom: 1px solid var(--ink);
}
.drawer-head h3 {
  font-family: var(--font-display);
  font-stretch: 87.5%;
  font-size: 17px;
  margin: 0;
  line-height: 1.25;
}
.drawer-head .sub { font-family: var(--font-mono); font-size: 11px; color: var(--ink-3); margin-top: 2px; }
.drawer-close {
  margin-left: auto;
  border: 1px solid var(--rule-strong);
  background: var(--surface);
  font: inherit;
  font-size: 12px;
  padding: 2px 8px;
  cursor: pointer;
  flex: none;
}
.drawer-body { padding: var(--s4); overflow: auto; flex: 1; }

.field { margin-bottom: var(--s4); }
.field .lbl {
  font-size: 11px;
  color: var(--ink-3);
  margin-bottom: 4px;
  display: block;
}
.pre {
  font-family: var(--font-mono);
  font-size: 11.5px;
  line-height: 1.6;
  background: var(--surface-2);
  border: 1px solid var(--rule);
  padding: var(--s3);
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 320px;
  overflow: auto;
}
.pre.warn { border-left: 3px solid #A83254; }

.verdict {
  display: flex;
  align-items: center;
  gap: var(--s3);
  padding: var(--s3);
  border: 1px solid var(--rule);
  margin-bottom: var(--s4);
  font-size: 12.5px;
}
.verdict .sc { font-family: var(--font-display); font-stretch: 87.5%; font-size: 22px; }

/* ---------- 页脚 ---------- */

footer {
  margin-top: var(--s7);
  padding-top: var(--s3);
  border-top: 1px solid var(--rule);
  font-size: 11.5px;
  color: var(--ink-3);
  display: flex;
  justify-content: space-between;
  gap: var(--s3);
  flex-wrap: wrap;
}

.empty {
  background: var(--surface);
  border: 1px solid var(--rule);
  padding: var(--s5);
  color: var(--ink-2);
}

/* ---------- 顶部导航（粘性） ---------- */

.topbar {
  position: sticky;
  top: 0;
  z-index: 30;
  background: var(--paper);
  border-bottom: 1px solid var(--ink);
}
.topbar .inner {
  max-width: 1240px;
  margin: 0 auto;
  padding: 6px var(--s5);
  display: flex;
  align-items: center;
  gap: var(--s5);
  flex-wrap: wrap;
}
.brandsm {
  font-family: var(--font-display);
  font-stretch: 87.5%;
  font-size: 15px;
  font-weight: 600;
  letter-spacing: 0.01em;
  white-space: nowrap;
}
.topmeta { margin-left: auto; font-family: var(--font-mono); font-size: 11px; color: var(--ink-3); }

.modelnav { display: flex; gap: var(--s4); flex-wrap: wrap; }
.modelnav a {
  color: var(--ink-2);
  text-decoration: none;
  font-size: 12.5px;
  padding: 3px 0;
  border-bottom: 2px solid transparent;
  white-space: nowrap;
}
.modelnav a:hover { color: var(--ink); }
.modelnav a[aria-current="true"] { color: var(--ink); font-weight: 600; border-bottom-color: var(--accent); }

/* ---------- 视图切换 ---------- */

.view[hidden] { display: none; }

/* ---------- 单模型页头 ---------- */

.modelhero {
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  gap: var(--s5);
  flex-wrap: wrap;
  padding: var(--s6) 0 var(--s4);
  border-bottom: 2px solid var(--ink);
}
.backlink { display: inline-block; font-size: 12px; color: var(--ink-3); text-decoration: none; margin-bottom: var(--s2); }
.backlink:hover { color: var(--accent); }
.mh-name {
  font-family: var(--font-display);
  font-stretch: 87.5%;
  font-size: 30px;
  font-weight: 600;
  margin: 0;
  line-height: 1.1;
}
.mh-sub { font-family: var(--font-mono); font-size: 11.5px; color: var(--ink-3); margin: 4px 0 0; }
.mh-meta { display: flex; gap: var(--s4); flex-wrap: wrap; font-size: 12px; color: var(--ink-2); margin-top: var(--s3); }
.mh-meta b { font-family: var(--font-mono); font-weight: 600; color: var(--ink); }
.mh-right { text-align: right; }
.mh-score {
  font-family: var(--font-display);
  font-stretch: 87.5%;
  font-size: 52px;
  font-weight: 600;
  line-height: 1;
  letter-spacing: -0.01em;
}
.mh-score small { font-size: 18px; color: var(--ink-3); font-family: var(--font-body); }
.mh-delta { font-family: var(--font-mono); font-size: 11.5px; margin-top: 2px; }

/* ---------- 结论条 ---------- */

.findings {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  border-bottom: 1px solid var(--rule);
}
.finding { padding: var(--s3) var(--s4) var(--s3) 0; border-right: 1px solid var(--rule); }
.finding:last-child { border-right: 0; }
.fk { display: block; font-size: 11.5px; color: var(--ink-3); margin-bottom: 2px; }
.fv { font-family: var(--font-display); font-stretch: 87.5%; font-size: 17px; font-weight: 600; }

/* ---------- 剖面网格 ---------- */

.profilegrid {
  display: grid;
  grid-template-columns: minmax(0, 420px) minmax(0, 1fr);
  gap: var(--s5);
  padding-top: var(--s5);
}
@media (max-width: 900px) {
  .profilegrid { grid-template-columns: 1fr; }
}

.dimtable { display: grid; gap: 2px; }
.dimhead,
.dimrow {
  display: grid;
  grid-template-columns: 92px minmax(0, 1fr) 46px 62px 44px;
  gap: var(--s2);
  align-items: center;
}
.dimhead { font-size: 11px; color: var(--ink-3); padding-bottom: 4px; border-bottom: 1px solid var(--rule); }
.dimhead span:nth-child(n + 3) { text-align: right; }
.dimrow { padding: 7px 0; border-bottom: 1px solid var(--surface-2); }
.dimrow .nm { font-size: 12.5px; font-weight: 600; }
.dimrow .bar { height: 10px; }
.dimrow .v { font-family: var(--font-mono); font-size: 11.5px; text-align: right; }
.dimrow .v.muted { color: var(--ink-3); }
.delta-pos { color: #1B7F63; }
.delta-neg { color: #A83254; }
.delta-zero { color: var(--ink-3); }

/* ---------- 任务表 ---------- */

.tasksec { padding-top: var(--s6); }

table.tasklist {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
  background: var(--surface);
  border: 1px solid var(--rule);
}
table.tasklist tr.grouprow th {
  text-align: left;
  font-size: 11.5px;
  font-weight: 600;
  padding: 7px var(--s3);
  background: var(--surface-2);
  border-top: 3px solid var(--c, var(--rule-strong));
  border-bottom: 1px solid var(--rule);
}
table.tasklist tr.grouprow th .tally {
  float: right;
  color: var(--ink-3);
  font-weight: 400;
  font-family: var(--font-mono);
}
table.tasklist tr.taskrow { cursor: pointer; }
table.tasklist tr.taskrow:hover { background: var(--surface-2); }
table.tasklist tr.taskrow:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
table.tasklist td { padding: 7px var(--s3); border-bottom: 1px solid var(--surface-2); vertical-align: top; }
table.tasklist td.num { text-align: right; font-family: var(--font-mono); font-size: 11.5px; }
table.tasklist td.state { white-space: nowrap; color: var(--ink-2); }
table.tasklist td.tid { font-family: var(--font-mono); font-size: 11.5px; color: var(--ink-2); white-space: nowrap; }
table.tasklist .detailtext { color: var(--ink-2); }
table.tasklist .err { color: #8C2F1F; }

/* ---------- 矩阵行总分 / 排行链接 ---------- */

.matrix .rowtotal,
.matrix .rowtotal-head {
  text-align: right;
  padding: 0 var(--s3);
  font-family: var(--font-mono);
  font-size: 11.5px;
  border-left: 1px solid var(--rule);
  background: var(--surface);
}
.matrix .rowtotal-head {
  font-family: var(--font-body);
  color: var(--ink-3);
  font-size: 11px;
  vertical-align: bottom;
  padding-bottom: 6px;
}
.matrix .modelcell a.name { color: inherit; text-decoration: none; }
.matrix .modelcell a.name:hover { color: var(--accent); text-decoration: underline; }

.rank .mname { color: inherit; text-decoration: none; }
.rank .mname:hover { color: var(--accent); text-decoration: underline; }
.rank .msub.mono { font-family: var(--font-mono); }

.legend .sep { margin-left: 12px; }

.wrap.single { padding-bottom: var(--s7); }

/* ---------- 题目区分度 ---------- */

.discsummary {
  display: flex;
  gap: var(--s5);
  flex-wrap: wrap;
  margin: var(--s4) 0 var(--s5);
}
.discstat { min-width: 120px; }
.discstat .k { display: block; font-size: 11.5px; color: var(--ink-3); }
.discstat .v {
  font-family: var(--font-display);
  font-stretch: 87.5%;
  font-size: 26px;
  font-weight: 600;
  line-height: 1.1;
}
.discstat .v.tone-warn { color: #B8790A; }
.discstat .v.tone-good { color: #1B7F63; }

.disctable { width: 100%; border-collapse: collapse; font-size: 12.5px; }
.disctable th {
  text-align: left;
  font-weight: 500;
  font-size: 11px;
  color: var(--ink-3);
  padding: 6px 8px;
  border-bottom: 1px solid var(--rule);
  white-space: nowrap;
}
.disctable td { padding: 6px 8px; border-bottom: 1px solid var(--surface-2); }
.disctable .num { text-align: right; font-family: var(--font-mono); font-size: 11.5px; white-space: nowrap; }
.disctable .tid { font-family: var(--font-mono); font-size: 11.5px; color: var(--ink-2); white-space: nowrap; }
.disctable .dimname { color: var(--ink-2); white-space: nowrap; }
.disctable tbody tr { cursor: pointer; }
.disctable tbody tr:hover { background: var(--surface); }
.disc-diff {
  margin-left: 6px;
  font-family: var(--font-body);
  font-size: 10.5px;
  color: #B8790A;
}
.disc-tag {
  display: inline-block;
  padding: 1px 7px;
  border-radius: 10px;
  font-size: 11px;
  white-space: nowrap;
}
.disc-tag.tag-none { background: rgba(184, 121, 10, .12); color: #8a5c07; }
.disc-tag.tag-zero { background: rgba(168, 50, 84, .12); color: #A83254; }
.disc-tag.tag-mixed { background: rgba(27, 127, 99, .12); color: #1B7F63; }
.disc-score {
  display: inline-block;
  width: 8px;
  height: 8px;
  margin-right: 6px;
  vertical-align: middle;
  border: 1px solid rgba(0, 0, 0, .08);
}

/* ---------- 打印 ---------- */

@media print {
  body { background: #fff; }
  .topbar { position: static; }
  .controls, .drawer, .matrix-scroll { overflow: visible; }
  .view[hidden] { display: none !important; }
  table.tasklist tr.taskrow { break-inside: avoid; }
  .cellbtn { border: 1px solid #ccc !important; }
}
${ANALYSIS_CSS}
`
