/** 与控制台共用蓝白配色，图表状态保留语义色。 */
export const ANALYSIS_CSS = `
body { line-height:1.65; overflow-x:clip; }
.wrap { max-width:1400px; padding:0 32px 52px; }
.topbar { background:#fff; border-bottom:1px solid var(--rule); box-shadow:none; }
.topbar .inner { max-width:1400px; }
.brandsm { color:var(--ink); }
.modelnav a { border-radius:6px; }
.modelnav a[aria-current=true] { background:var(--accent-soft); color:var(--accent); }
.analysis-section { padding-top:30px; }
.analysis-hero { display:flex; align-items:center; justify-content:space-between; gap:32px; padding:12px 0 28px; }
.analysis-hero h2 { font-size:36px; font-weight:650; letter-spacing:-1px; margin:6px 0; }
.analysis-hero p { color:var(--ink-2); max-width:62ch; margin:8px 0 0; }
.report-label { font-size:13px; color:var(--accent); font-weight:600; }
.run-stamp { border-left:3px solid var(--blue); padding-left:20px; color:var(--ink-2); font-size:13px; line-height:1.9; flex-shrink:0; }
.evidence-notice { display:flex; gap:18px; background:var(--accent-soft); padding:14px 20px; border-radius:8px; color:var(--accent-ink); }
.evidence-notice b { white-space:nowrap; }
.quality-notes { padding:15px 0 18px; color:var(--ink-2); font-size:13px; }
.quality-notes summary,.methodology summary { cursor:pointer; font-weight:600; }
.quality-notes ul { padding-left:21px; margin:8px 0 0; display:grid; gap:4px; }
.analysis-table { width:100%; border-collapse:collapse; background:white; border-radius:12px; overflow:hidden; }
.analysis-table thead { background:var(--surface-2); }
.analysis-table th,.analysis-table td { padding:17px 18px; text-align:left; border-bottom:1px solid var(--rule); white-space:nowrap; }
.analysis-table thead th { font-size:12px; color:var(--ink-2); font-weight:600; }
.analysis-table tbody th { font-size:14px; min-width:180px; }
.analysis-table td { font-size:17px; font-variant-numeric:tabular-nums; }
.analysis-table td strong { font-size:24px; font-weight:650; }
.analysis-table small,.paired-row small { display:block; color:var(--ink-3); font-size:11.5px; font-weight:400; }
.interval-track { position:relative; width:130px; height:9px; border-radius:5px; background:#edf2f6; margin:7px 0; }
.interval-track i { display:block; position:absolute; height:9px; min-width:2px; border-radius:5px; background:#abd1fb; }
.interval-track b { position:absolute; width:4px; height:13px; top:-2px; margin-left:-2px; border-radius:2px; background:var(--accent); }
.analysis-grid { display:grid; grid-template-columns:1.4fr 1fr; gap:32px; margin-top:28px; }
.analysis-grid>div,.paired-panel { background:#fff; padding:24px; border-radius:12px; border:1px solid var(--rule); }
.analysis-grid h3,.paired-panel h3 { font-size:17px; margin:0 0 6px; }
.analysis-grid .lede,.paired-panel .lede { font-size:12px; color:var(--ink-3); }
.difficulty-model { padding-top:16px; }
.difficulty-model>b { display:block; font-size:13px; margin-bottom:7px; }
.difficulty-model>div { display:grid; grid-template-columns:100px 1fr 56px; align-items:center; gap:12px; font-size:12px; margin:9px 0; }
.difficulty-model strong { text-align:right; }
.ability-track { height:7px; background:#e9eff5; border-radius:5px; overflow:hidden; }
.ability-track i { display:block; height:100%; border-radius:5px; background:var(--blue); }
.quality-stack { display:grid; grid-template-columns:repeat(2,1fr); gap:0 24px; }
.quality-stack>div { display:flex; justify-content:space-between; align-items:center; padding:12px 0; border-bottom:1px solid var(--rule); font-size:13px; }
.quality-stack b { font-size:23px; font-weight:550; }
.quality-stack+.note { margin-top:18px; }
.paired-panel { margin-top:26px; }
.paired-row { display:grid; grid-template-columns:1fr 180px 180px; align-items:center; gap:20px; padding:16px 0; border-bottom:1px solid var(--rule); font-size:13px; }
.paired-row:last-child { border:0; }
.paired-delta { font-size:23px; font-weight:650; }
.evidence-tag { color:#74510d; background:#fff4d7; padding:5px 9px; border-radius:5px; font-size:11px; text-align:center; }
.evidence-tag.clear { color:#086258; background:#e2f2ec; }
.methodology { margin-top:22px; font-size:12px; color:var(--ink-2); padding:17px 20px; border:1px solid var(--rule); border-radius:8px; }
.methodology p { max-width:100ch; }
.sec-head { border-color:var(--rule); padding-bottom:12px; }
.btn,.chip { border-radius:6px; }
.btn:focus-visible,.chip:focus-visible,a:focus-visible,summary:focus-visible { outline:3px solid var(--blue); outline-offset:3px; }
.card { border-radius:12px; border-color:var(--rule); background:#fff; padding:24px; }
.matrix-scroll { border-radius:10px; border:1px solid var(--rule); background:#fff; }
.matrix-scroll table { margin-bottom:0; }
.cellbtn.unmeasured { background:#edf1f5; color:#61758a; cursor:default; }
.rank { background:#fff; }
.rank td,.rank th { padding-top:17px; padding-bottom:17px; }
.chartrow { gap:24px; }
.modelhero { border-bottom-color:var(--rule); }
.findings { background:transparent; }
.finding { background:#fff; border-radius:8px; border:1px solid var(--rule); padding:20px; }
.drawer { background:#fff; box-shadow:-12px 0 50px #18324d22; }
@media(max-width:900px) { .wrap{padding:0 16px 32px}.analysis-grid{grid-template-columns:1fr;gap:18px}.analysis-hero{align-items:flex-start;flex-direction:column;gap:16px}.analysis-hero h2{font-size:29px}.paired-row{grid-template-columns:1fr 120px}.evidence-tag{grid-column:1/-1;justify-self:start}.evidence-notice{flex-direction:column;gap:4px}.run-stamp{font-size:12px}.analysis-grid>div,.paired-panel{padding:18px} }
@media print { .analysis-grid>div,.paired-panel,.analysis-table{break-inside:avoid}.analysis-table{font-size:10px} }

/* 与控制台一致的阅读层级 */
body{font-family:"Segoe UI","Microsoft YaHei",sans-serif}.analysis-section{padding-top:28px}.analysis-hero h2{font-size:30px;letter-spacing:0}.analysis-hero p{font-size:14px;line-height:1.85}.run-stamp{border-left:2px solid var(--blue);font-size:12px}.evidence-notice{border-radius:5px;line-height:1.8;background:var(--accent-soft)}.quality-notes{background:#fff9ed;border-left:3px solid #bd902f;padding:16px 20px;margin:18px 0 26px}.quality-notes li{line-height:1.8}.analysis-table{border-radius:0}.analysis-table thead{background:var(--surface-2)}.analysis-table th,.analysis-table td{padding:18px 16px}.analysis-table td{text-align:right;font-size:17px}.analysis-table thead th:not(:first-child){text-align:right}.analysis-table tbody th{background:#fff;position:sticky;left:0;z-index:1;border-right:1px solid var(--rule)}.analysis-table td strong{font-size:23px}.analysis-table small{font-size:12px;line-height:1.65;margin-top:4px}.analysis-table tbody tr:hover td{background:#f4f9ff}.interval-track{margin-left:auto}.matrix-scroll{border-radius:6px}.analysis-grid>div,.paired-panel{border-radius:6px;padding:24px}.paired-panel p{max-width:80ch;line-height:1.9;font-size:13px;overflow-wrap:anywhere}.analysis-grid .lede,.paired-panel .lede{font-size:13px;line-height:1.85}.analysis-grid h3,.paired-panel h3{font-size:19px;margin-bottom:12px}.methodology{background:#fff;border-radius:5px;font-size:13px}.methodology summary{min-height:28px}.methodology p{line-height:1.9}.btn,.chip{min-height:36px;padding:7px 12px;font-size:13px}.modelnav a{padding:10px 14px}.paired-row{gap:16px}.paired-row small{line-height:1.8}.card{border-radius:6px}.btn:focus-visible,.chip:focus-visible,a:focus-visible,summary:focus-visible{outline:3px solid var(--accent);outline-offset:3px}.matrix .cellbtn{min-height:32px}.matrix .modelcell{min-width:150px}.report-label{color:var(--ink-2);font-size:12px}.analysis-table .interval-track{width:120px}
@media(max-width:650px){.analysis-hero h2{font-size:26px}.analysis-hero{padding-bottom:20px}.analysis-table th,.analysis-table td{padding:14px 12px}.analysis-table tbody th{min-width:140px;max-width:180px;white-space:normal}.analysis-table td strong{font-size:21px}.analysis-table small{font-size:11px}.analysis-grid>div,.paired-panel{padding:18px}.paired-row{grid-template-columns:1fr}.paired-row .evidence-tag{grid-column:auto}.quality-notes{padding:14px 16px}.run-stamp{flex-shrink:1;overflow-wrap:anywhere}}
@media print{.analysis-table tbody th{position:static}.quality-notes{background:white}.matrix-scroll{overflow:visible}.btn{display:none}}
`
