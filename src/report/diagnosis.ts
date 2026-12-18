import { REVIEW_REASONS, REVIEW_CHECKS } from '../reviewGuidance.ts'

export const DIAGNOSIS_CSS = `
.diagnosis-panel,.review-panel { margin: 18px 0; padding: 16px; border: 1px solid var(--rule); border-radius: 10px; background: var(--surface-2); }
.diagnosis-panel h3,.review-panel h3 { margin: 0 0 12px; }
.diagnosis-panel .category { display: inline-block; padding: 3px 10px; border-radius: 20px; background: var(--accent-soft); color: var(--accent-ink); font-weight: 650; }
.diagnosis-panel .diag-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.diagnosis-panel .diag-grid > div { min-width: 0; }
.diagnosis-panel .diag-grid strong { display: block; margin-bottom: 6px; }
.diagnosis-panel pre { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 260px; overflow: auto; margin: 0; }
.diagnosis-panel ol { padding-left: 22px; }
.diagnosis-panel li { margin: 8px 0; overflow-wrap: anywhere; }
.review-panel label { display: block; margin: 12px 0; font-weight: 600; }
.review-panel select,.review-panel textarea,.review-panel input:not([type=hidden]) { display: block; box-sizing: border-box; width: 100%; margin-top: 5px; padding: 8px; border: 1px solid var(--rule-strong); border-radius: 5px; font: inherit; background: white; }
.review-panel button { padding: 8px 12px; margin-right: 10px; cursor: pointer; }
.review-panel [role=status] { color: var(--ink-2); }
.review-panel .review-guide { padding: 12px 14px; margin: 14px 0; background: var(--accent-soft); border-left: 3px solid var(--ink-2); line-height: 1.65; }
.review-guide ul { margin: 6px 0 0; padding-left: 20px; }
.review-panel .review-verdicts { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); gap: 8px; margin: 8px 0 16px; }
.review-panel .review-verdicts button { margin: 0; text-align: left; border: 1px solid var(--rule-strong); border-radius: 6px; background: white; color: var(--accent-ink); font: inherit; }
.review-verdicts button strong,.review-verdicts button small { display: block; }
.review-verdicts button small { margin-top: 4px; font-size: 12px; line-height: 1.5; }
.review-panel button[aria-pressed=true] { background: var(--accent-soft); border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); }
.review-panel :is(button,textarea,select,input):focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
.review-panel .review-presets { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
.review-panel .review-presets button { margin: 0; border: 1px solid var(--rule-strong); border-radius: 5px; background: white; color: var(--accent-ink); font: inherit; font-size: 13px; }
.review-panel .review-presets button[aria-pressed=true] { background: var(--accent-soft); border-color: var(--accent); }
.review-panel .review-template { margin-top: 10px; }
.review-template pre { white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; font-size: 13px; line-height: 1.7; }
.review-panel details > summary { cursor: pointer; color: var(--ink-2); }
.review-panel .review-extra { border-top: 1px solid var(--rule); padding-top: 12px; margin: 14px 0; }
.review-panel .review-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 16px; }
.review-panel .review-actions button { margin: 0; border: 1px solid var(--rule-strong); border-radius: 5px; background: white; font: inherit; }
.review-panel #review-save-next { color: white; background: var(--accent); border-color: var(--accent); }
.review-panel button:disabled { opacity: .55; cursor: wait; }
.review-panel #review-status { display: block; min-height: 1.5em; margin: 10px 0 0; }
.calibration-summary { margin: 20px 0; padding: 14px 18px; border: 1px solid var(--rule); border-radius: 10px; background: var(--surface-2); }
.calibration-summary h2 { margin: 0 0 8px; font-size: 18px; }
.calibration-summary p { margin: 0; }
.calibration-summary button { margin: 10px 10px 0 0; padding: 7px 12px; cursor: pointer; border: 1px solid var(--accent-line); border-radius: 4px; background: var(--accent-soft); color: var(--accent); font: inherit; font-size: 13px; }
.calibration-summary button:hover { border-color: var(--blue); }
.calibration-summary button:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
.calibration-summary .audit-output { margin-top: 10px; line-height: 1.7; }
.aggregate-evidence { margin-top: 18px; padding: 12px; border-top: 1px solid var(--rule); }
.aggregate-evidence > summary { cursor: pointer; font-weight: 600; }
@media (max-width: 650px) { .diagnosis-panel .diag-grid { grid-template-columns: 1fr; } .review-panel .review-verdicts button { padding: 10px 8px; } }
`

export const DIAGNOSIS_JS = `
(function () {
  if (typeof location === 'undefined') return;
  var dataEl = document.getElementById('report-data');
  if (!dataEl) return;
  var data = JSON.parse(dataEl.textContent);
  var drawer = document.getElementById('drawer');
  var body = document.getElementById('drawer-body');
  var current = null;
  var reviews = {};
  var drafts = {};
  var saving = {};
  var reasonOptions = ${JSON.stringify(REVIEW_REASONS)};
  var checklists = ${JSON.stringify(REVIEW_CHECKS)};
  var activeTemplate = '';
  var storageKey = 'model-test-reviews::' + data.runId;
  var online = /^https?:$/.test(location.protocol);
  var api = '/api/runs/' + encodeURIComponent(data.runId) + '/reviews';
  function esc(v) { return String(v == null ? '' : v).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;'); }
  function key(m,t,a) { return m + '::' + t + '::' + a; }
  function rememberDraft() {
    if (!current) return;
    var verdict=document.getElementById('review-verdict'),reason=document.getElementById('review-reason');
    var answer=document.getElementById('review-answer'),version=document.getElementById('review-version');
    if (verdict&&reason&&answer&&version) drafts[key(current.modelId,current.taskId,current.attempt)]={
      verdict:verdict.value,reason:reason.value,referenceAnswer:answer.value,scoringVersion:version.value,
      reasonCode:(document.getElementById('review-reason-code')||{}).value||'',templateReason:activeTemplate};
  }
  function reviewContext() {
    if (!current) return null;
    var result=data.results.find(function(r){return r.modelId===current.modelId&&r.taskId===current.taskId});
    var task=data.tasks.find(function(t){return t.id===current.taskId});
    var attempt=result.attempts&&result.attempts.length?result.attempts[current.attempt]:result;
    var state=attempt.failureKind==='grader'?'grader':attempt.error||attempt.failureKind&&attempt.failureKind!=='answer_incorrect'?'execution':attempt.passed?'passed':'failed';
    return {task:task,attempt:attempt,state:state};
  }
  function availableReasons(verdict,context) {
    return reasonOptions.filter(function(option){return option.verdict===verdict&&
      (option.state==='any'||option.state===context.state||option.state==='answer'&&(context.state==='passed'||context.state==='failed'))&&
      (!option.dimension||option.dimension===context.task.dimension)});
  }
  function templateText(option,context) {
    var detail=context.attempt.error||context.attempt.detail||'未记录具体依据，请核对原文。';
    if(detail.length>500)detail=detail.slice(0,500)+'…';
    return option.template.replace('{{detail}}',function(){return detail});
  }
  function renderChoices() {
    var context=reviewContext(); if(!context)return;
    var verdict=document.getElementById('review-verdict').value;
    var code=document.getElementById('review-reason-code').value;
    ['correct','misjudged','disputed'].forEach(function(v){document.getElementById('review-'+v).setAttribute('aria-pressed',String(verdict===v))});
    var options=availableReasons(verdict,context);
    document.getElementById('review-presets').innerHTML=verdict?options.map(function(option){return '<button type="button" id="review-preset-'+option.id+'" data-review-reason="'+option.id+'" aria-pressed="'+(option.id===code)+'">'+esc(option.label)+'</button>'}).join('')+
      '<button type="button" id="review-preset-custom" data-review-reason="" aria-pressed="'+(!code)+'">自行填写</button>':'<p class="note">先选择复核结论，再选择常用原因。</p>';
    var selected=options.find(function(option){return option.id===code});
    document.getElementById('review-template').innerHTML=selected?'<details><summary>查看所选理由模板</summary><pre>'+esc(templateText(selected,context))+'</pre><button type="button" id="review-insert-template">追加模板到理由</button></details>':'';
  }
  function chooseVerdict(verdict) {
    var input=document.getElementById('review-verdict'); if(!input||input.value===verdict)return;
    var reason=document.getElementById('review-reason');
    var generated=reason.value===activeTemplate;
    input.value=verdict; document.getElementById('review-reason-code').value='';
    if(generated)reason.value='';
    activeTemplate=''; renderChoices(); rememberDraft();
    document.getElementById('review-status').textContent=reason.value?'结论已切换，手写理由已保留，请核对是否仍适用。':'请选择常用原因，或直接填写理由。';
  }
  function chooseReason(code,append) {
    var context=reviewContext(); if(!context)return;
    var verdict=document.getElementById('review-verdict').value;
    var option=availableReasons(verdict,context).find(function(option){return option.id===code});
    if(code&&!option)return;
    var reason=document.getElementById('review-reason'), status=document.getElementById('review-status');
    document.getElementById('review-reason-code').value=code;
    if(option){
      var next=templateText(option,context);
      if(append){
        if(reason.value.includes(next)){status.textContent='理由中已包含此模板。';return;}
        if(reason.value.length+next.length+2>4000){status.textContent='追加后超过 4000 字，请先精简理由。';return;}
        reason.value=reason.value?reason.value+'\\n\\n'+next:next; activeTemplate='';
        status.textContent='已追加模板，请核对并补充其中的关键证据。';
      } else if(!reason.value.trim()||reason.value===activeTemplate){
        reason.value=next; activeTemplate=next;
        status.textContent=next.includes('【待补充：')?'已填入模板，请补充标出的关键证据后保存。':'已填入理由；确认与实际情况一致后即可保存。';
      } else {activeTemplate='';status.textContent='已保留手写理由；如需模板，可展开下方模板并追加。';}
    } else {activeTemplate='';status.textContent='可直接编辑理由，已有内容已保留。';}
    renderChoices(); rememberDraft();
    document.getElementById('review-preset-'+(code||'custom')).focus();
  }
  function nextPending(startFromBeginning) {
    var targets=[];
    data.results.forEach(function(r){var count=r.attempts&&r.attempts.length?r.attempts.length:1;
      for(var i=0;i<count;i++)targets.push({modelId:r.modelId,taskId:r.taskId,attempt:i});});
    var position=!startFromBeginning&&current?targets.findIndex(function(x){return x.modelId===current.modelId&&x.taskId===current.taskId&&x.attempt===current.attempt}):-1;
    for(var step=1;step<=targets.length;step++){
      var item=targets[(position+step)%targets.length];
      if(!reviews[key(item.modelId,item.taskId,item.attempt)]){
        window.openReportDetail(item.modelId,item.taskId,null); show(item.modelId,item.taskId,item.attempt); return true;
      }
    }
    return false;
  }
  function put(list, replace) { if (replace) reviews={}; (list || []).forEach(function (v) { reviews[key(v.modelId,v.taskId,v.attempt)] = v; }); renderCalibration(); }
  function renderCalibration() {
    var overview=document.getElementById('view-overview'); if (!overview) return;
    var entries=Object.keys(reviews).map(function(k){return reviews[k];});
    var strict=0,loose=0,disputed=0,agreed=0;
    var disputedByTask={};
    entries.forEach(function(v){
      var result=data.results.find(function(r){return r.modelId===v.modelId && r.taskId===v.taskId;});
      if (!result) return;
      var attempt=result.attempts && result.attempts.length ? result.attempts[v.attempt] : result;
      if (!attempt) return;
      if (v.verdict==='misjudged') { if (attempt.passed) loose++; else strict++; }
      if (v.verdict==='disputed') { disputed++; disputedByTask[v.taskId]=(disputedByTask[v.taskId]||0)+1; }
      if (v.verdict==='correct') agreed++;
    });
    var box=document.getElementById('calibration-summary');
    if (!box) { box=document.createElement('section'); box.id='calibration-summary'; box.className='calibration-summary'; overview.insertBefore(box,overview.firstChild); }
    var hotspots=Object.keys(disputedByTask).sort(function(a,b){return disputedByTask[b]-disputedByTask[a]}).slice(0,5);
    var total=data.results.reduce(function(n,r){return n+(r.attempts&&r.attempts.length?r.attempts.length:1)},0);
    box.innerHTML='<h2>人工复核与判分校准</h2><p>已复核 '+entries.length+'/'+total+' 次采样 · 判对 '+agreed+' · 疑似过严 '+strict+' · 疑似过松 '+loose+' · 有争议 '+disputed+'</p>'+
      (hotspots.length?'<p>争议较多的题：'+hotspots.map(function(id){return esc(id)+'（'+disputedByTask[id]+' 条）'}).join('、')+'</p>':'')+
      '<button type="button" id="review-start">从待复核样本开始</button>'+
      (online?'<button type="button" id="audit-run">检查当前判分器</button>':'')+
      '<div class="audit-output" id="audit-result" role="status"></div>';
  }
  try { put(JSON.parse(localStorage.getItem(storageKey) || '[]')); } catch (e) {}
  renderCalibration();
  if (online) fetch(api).then(function (r) { if (!r.ok) throw Error(); return r.json(); }).then(function (v) { put(v.reviews,true); try { localStorage.setItem(storageKey,JSON.stringify(v.reviews)); } catch (e) {} if (current) show(current.modelId,current.taskId,current.attempt); }).catch(function () { online=false; renderCalibration(); if (current) show(current.modelId,current.taskId,current.attempt); });
  function category(a) {
    var kind = a.failureKind || (a.error ? 'unknown' : a.passed ? '' : 'answer_incorrect');
    if (kind === 'grader') return '判分异常';
    if (kind === 'answer_incorrect') return /格式|JSON|字数|字符|输出要求|format/i.test(a.detail || '') ? '格式违规' : '答案错误';
    return kind ? '接口或执行失败' : '通过';
  }
  function timeline(entries, trace) {
    var timings = '';
    if (trace && trace.length) {
      var labels={model:'模型响应',http:'接口请求',tool:'工具执行',grader:'判分'};
      timings = '<ol>' + trace.map(function (step,i) { return {step:step,index:i}; }).sort(function(a,b){return Date.parse(a.step.startedAt)-Date.parse(b.step.startedAt)||a.index-b.index}).map(function(item){
        var s=item.step, extra=[s.round?'第 '+s.round+' 轮':'',s.retry===undefined?'':'第 '+(s.retry+1)+' 次请求',s.name||'',s.status?'HTTP '+s.status:''].filter(Boolean).join(' · ');
        var time=new Date(s.startedAt); var stamp=Number.isNaN(time.getTime())?s.startedAt:time.toLocaleString('zh-CN',{hour12:false});
        return '<li><b>'+esc(labels[s.phase]||s.phase)+'</b> '+esc(extra)+'<br><time>'+esc(stamp)+'</time> · '+esc(s.durationMs)+' ms'+(s.error?'<pre>'+esc(s.error)+'</pre>':'')+'</li>';
      }).join('')+'</ol>';
    }
    if (!entries || !entries.length) return timings + '<p>没有记录模型与工具往返内容。</p>';
    return timings + '<h4>模型与工具往返</h4><ol>' + entries.map(function (s,i) {
      var calls = (s.toolCalls || []).map(function (c) { return c.name + (c.id ? ' [' + c.id + ']' : '') + '\\n' + JSON.stringify(c.arguments,null,2); }).join('\\n');
      var label = (s.round ? '第 ' + s.round + ' 轮 · ' : '') + (s.role === 'tool' ? s.error ? '工具返回错误' : '工具返回' : '模型响应') + (s.toolName ? ' / ' + s.toolName : '');
      return '<li><b>' + esc((i+1) + '. ' + label) + '</b>' +
        (s.reasoningContent ? '<p>接口返回的推理说明</p><pre>' + esc(s.reasoningContent) + '</pre>' : s.role === 'assistant' ? '<p class="note">未记录可读推理说明。</p>' : '') +
        (calls ? '<p>工具调用参数</p><pre>' + esc(calls) + '</pre>' : '') +
        (s.content ? '<p>' + (s.role === 'tool' ? '工具返回结果' : '模型输出') + '</p><pre>' + esc(s.content) + '</pre>' : '') + '</li>';
    }).join('') + '</ol><p class="note">推理说明来自接口返回；未返回时不会推测或补写。</p>';
  }
  function show(modelId,taskId,attemptIndex) {
    var r = data.results.find(function (x) { return x.modelId === modelId && x.taskId === taskId; });
    var t = data.tasks.find(function (x) { return x.id === taskId; });
    if (!r || !t || drawer.getAttribute('data-open') !== '1') return;
    var attempts = r.attempts && r.attempts.length ? r.attempts : [r];
    if (attemptIndex === undefined || attemptIndex === null) {
      attemptIndex = attempts.findIndex(function(sample){return !sample.passed || sample.error});
    }
    if (!Number.isInteger(attemptIndex) || attemptIndex < 0 || attemptIndex >= attempts.length) attemptIndex = 0;
    current = {modelId:modelId,taskId:taskId,attempt:attemptIndex};
    var a = attempts[attemptIndex] || attempts[0];
    var evidence = a.passed ? '本次采样无扣分' : (a.error || a.detail);
    var review = drafts[key(modelId,taskId,attemptIndex)] || reviews[key(modelId,taskId,attemptIndex)] || {};
    var context=reviewContext();
    var checks=checklists[context.state]||checklists[t.dimension]||checklists.general;
    var expected=a.expected===undefined?r.expected:a.expected;
    var output=a.actual;
    if(output===undefined&&a.transcript){var messages=a.transcript.filter(function(entry){return entry.role==='assistant'});if(messages.length)output=messages[messages.length-1].content;}
    activeTemplate=review.templateReason||'';
    var aggregate=document.getElementById('aggregate-evidence');
    if (!aggregate) {
      aggregate=document.createElement('details'); aggregate.id='aggregate-evidence'; aggregate.className='aggregate-evidence';
      aggregate.innerHTML='<summary>整题汇总与全部采样（平均得分 '+Math.round(r.score*100)+'%）</summary>'+body.innerHTML;
      body.innerHTML=''; body.appendChild(aggregate);
    }
    var panel = document.getElementById('diagnosis-panel'); if (panel) panel.remove();
    panel = document.createElement('section'); panel.id = 'diagnosis-panel'; panel.className = 'diagnosis-panel';
    panel.innerHTML = '<h3>本次结果与证据</h3><span class="category">' + esc(category(a)) + '</span>' +
      ((r.plannedSamples || attempts.length)>1?'<p class="note">当前查看第 '+esc(a.sampleNumber || attemptIndex+1)+' / '+esc(r.plannedSamples || attempts.length)+' 次采样；整题平均得分 '+Math.round(r.score*100)+'%。</p>':'')+
      '<p><b>本次采样评分：</b>' + Math.round(a.score*100) + '% <b>具体扣分项：</b></p><pre>' + esc(evidence) + '</pre>' +
      '<div class="diag-grid"><div><strong>题目要求</strong><pre>' + esc(t.prompt) + '</pre></div><div><strong>模型原文</strong><pre>' + esc(output===undefined?'未记录输出':output||'（空输出）') + '</pre></div></div>' +
      (expected!==undefined?'<details class="review-extra"><summary>查看判分器参考值</summary><p class="note">这是原判分器记录的参考值，复核仍以题目要求为准。</p><pre>'+esc(expected)+'</pre></details>':'')+
      '<details class="review-extra"><summary>查看执行时间线</summary>' + timeline(a.transcript, a.trace)+'</details>';
    body.insertBefore(panel,body.firstChild);
    var old = document.getElementById('review-panel'); if (old) old.remove();
    var form = document.createElement('section'); form.id = 'review-panel'; form.className = 'review-panel';
    var execution=context.state==='execution'||context.state==='grader';
    var decisions=[{id:'correct',title:'判对',help:execution?'认可失败记录':'认可'+(a.passed?'通过':'未通过')},
      {id:'misjudged',title:'误判',help:execution?'失败记录有误':'应判'+(a.passed?'未通过':'通过')},
      {id:'disputed',title:'有争议',help:'待进一步确认'}];
    form.innerHTML = '<h3>人工复核</h3><p class="note">核对证据 → 选择结论与常用原因 → 保存。复核记录独立保存。</p>' +
      (attempts.length > 1 ? '<label>采样次数<select id="review-attempt">' + attempts.map(function (sample,i) { return '<option value="' + i + '"' + (i===attemptIndex?' selected':'') + '>第 ' + esc(sample.sampleNumber || i+1) + ' 次</option>'; }).join('') + '</select></label>' : '') +
      '<aside class="review-guide" aria-label="复核提示"><strong>这类样本先核对什么</strong><ul>'+checks.map(function(check){return '<li>'+esc(check)+'</li>'}).join('')+'</ul></aside>'+
      '<p id="review-verdict-label"><b>复核结论</b><span class="note"> · “判对”指自动判分正确</span></p><input type="hidden" id="review-verdict" value="'+esc(review.verdict||'')+'">'+
      '<div class="review-verdicts" role="group" aria-labelledby="review-verdict-label">'+decisions.map(function(choice){return '<button type="button" id="review-'+choice.id+'" data-review-verdict="'+choice.id+'" aria-pressed="'+(review.verdict===choice.id)+'"><strong>'+choice.title+'</strong><small>'+choice.help+'</small></button>'}).join('')+'</div>'+
      '<b id="review-presets-label">常用原因</b><input type="hidden" id="review-reason-code" value="'+esc(review.reasonCode||'')+'"><div class="review-presets" id="review-presets" role="group" aria-labelledby="review-presets-label"></div>'+
      '<div class="review-template" id="review-template"></div>'+
      '<label>复核理由<textarea id="review-reason" maxlength="4000" rows="4" placeholder="选择常用原因可自动填入模板，也可直接写下判断依据。">' + esc(review.reason || '') + '</textarea></label>' +
      '<details class="review-extra"'+(review.referenceAnswer?' open':'')+'><summary>补充标准答案与评分版本（可选）</summary><label>人工标准答案<textarea id="review-answer" maxlength="20000" rows="4">' + esc(review.referenceAnswer || '') + '</textarea></label>' +
      '<label>评分版本（已自动填写）<input id="review-version" maxlength="200" value="' + esc(review.scoringVersion || data.scoringVersion || '') + '"></label></details>' +
      '<div class="review-actions"><button type="button" id="review-save"'+(saving[key(modelId,taskId,attemptIndex)]?' disabled':'')+'>保存复核</button><button type="button" id="review-save-next"'+(saving[key(modelId,taskId,attemptIndex)]?' disabled':'')+'>保存并查看下一条</button><small class="note">Ctrl / ⌘ + Enter</small></div><span role="status" id="review-status">' + (review.reviewedAt ? '已保存 · ' + esc(review.reviewedAt) : '') + '</span>' +
      (online ? '' : '<p><button type="button" id="review-export">导出复核 JSON</button>本地打开的报告保存在此浏览器，导出文件可长期留存。</p>');
    body.insertBefore(form,aggregate);
    renderChoices();
  }
  document.addEventListener('click',function (event) {
    var target = event.target;
    if (!(target instanceof Element)) return;
    var verdictButton=target.closest('[data-review-verdict]');
    if(verdictButton&&current){chooseVerdict(verdictButton.getAttribute('data-review-verdict'));return;}
    var reasonButton=target.closest('[data-review-reason]');
    if(reasonButton&&current){chooseReason(reasonButton.getAttribute('data-review-reason'),false);return;}
    if(target.closest('#review-insert-template')&&current){chooseReason(document.getElementById('review-reason-code').value,true);return;}
    if (target.closest('#review-start')) {
      if (!nextPending(true)) document.getElementById('audit-result').textContent='所有样本已有复核标记。';
      return;
    }
    if (target.closest('#audit-run')) {
      var auditButton=target.closest('#audit-run'), auditStatus=document.getElementById('audit-result');
      auditButton.disabled=true; auditStatus.textContent='正在回放人工标准样本…';
      fetch('/api/runs/'+encodeURIComponent(data.runId)+'/review-audit').then(function(r){return r.json().then(function(j){if(!r.ok)throw Error(j.error||'校准检查失败');return j})})
        .then(function(result){var s=result.summary; auditStatus.innerHTML='<b>当前评分版本 '+esc(result.currentScoringVersion)+'</b>：可比较 '+s.comparable+'/'+s.reviewed+' 条；旧判分符合 '+s.oldAgreement+' 条，当前判分符合 '+s.newAgreement+' 条；修复 '+s.fixed+' 条，新回归 '+s.regressions+' 条，未解决 '+s.unresolved+' 条，跳过 '+s.skipped+' 条。'+
          (s.referenceRejected?'人工标准答案仍被拒绝 '+s.referenceRejected+' 条。':'')+
          (result.rows.filter(function(row){return row.result==='regression'||row.result==='unresolved'}).length?'<details><summary>查看需要处理的样本</summary><ul>'+result.rows.filter(function(row){return row.result==='regression'||row.result==='unresolved'}).map(function(row){return '<li>'+esc(row.modelId+' / '+row.taskId+' / 第 '+(row.attempt+1)+' 次：'+row.result+'；'+row.detail)+'</li>'}).join('')+'</ul></details>':'');})
        .catch(function(error){auditStatus.textContent=error.message}).finally(function(){auditButton.disabled=false});
      return;
    }
    var advance=Boolean(target.closest('#review-save-next'));
    if (target.closest('#review-save') || advance) {
      if (!current) return;
      var v = {modelId:current.modelId,taskId:current.taskId,attempt:current.attempt,verdict:document.getElementById('review-verdict').value,
        reason:document.getElementById('review-reason').value.trim(),referenceAnswer:document.getElementById('review-answer').value.trim(),scoringVersion:document.getElementById('review-version').value.trim()};
      var reasonCode=document.getElementById('review-reason-code').value;if(reasonCode)v.reasonCode=reasonCode;
      var status = document.getElementById('review-status');
      if (!v.verdict || !v.reason || !v.scoringVersion) { status.textContent='请选择复核结论并填写理由；评分版本不能为空。'; return; }
      if (/【待补充：[\\s\\S]*?】/.test(v.reason)) { status.textContent='请先补充模板中标出的关键证据。'; document.getElementById('review-reason').focus(); return; }
      if(v.reason.length>4000){status.textContent='理由不能超过 4000 字。';return;}
      var saveKey=key(v.modelId,v.taskId,v.attempt);if(saving[saveKey])return;
      rememberDraft();var savedDraft=JSON.stringify(drafts[saveKey]);saving[saveKey]=true;
      document.getElementById('review-save').disabled=true;document.getElementById('review-save-next').disabled=true; status.textContent='保存中…';
      var save = online ? fetch(api,{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify(v)}).then(function (r) { return r.json().then(function (j) { if (!r.ok) throw Error(j.error || '保存失败'); return j.reviews; }); })
        : Promise.resolve([Object.assign({},v,{reviewedAt:new Date().toISOString()})]);
      save.then(function (list) { put(list,online); delete saving[saveKey];var changed=JSON.stringify(drafts[saveKey])!==savedDraft;if(!changed)delete drafts[saveKey]; var localOk=true; try { localStorage.setItem(storageKey,JSON.stringify(Object.keys(reviews).map(function (k) { return reviews[k]; }))); } catch (e) { localOk=false; } if(current && current.modelId===v.modelId && current.taskId===v.taskId && current.attempt===v.attempt){show(v.modelId,v.taskId,v.attempt); if(!online&&!localOk) document.getElementById('review-status').textContent='仅保存在当前页面，请导出 JSON'; if(changed)document.getElementById('review-status').textContent='先前内容已保存；新修改已保留，请再次保存。';else if(advance&&!nextPending())document.getElementById('review-status').textContent='已保存，所有样本均已复核';} })
        .catch(function (e) { delete saving[saveKey];if(current&&key(current.modelId,current.taskId,current.attempt)===saveKey){document.getElementById('review-status').textContent=e.message;document.getElementById('review-save').disabled=false;document.getElementById('review-save-next').disabled=false;} });
      return;
    }
    if (target.closest('#review-export')) {
      var blob=new Blob([JSON.stringify(Object.keys(reviews).map(function(k){return reviews[k];}),null,2)],{type:'application/json;charset=utf-8'});
      var url=URL.createObjectURL(blob); var link=document.createElement('a'); link.href=url; link.download='human-reviews-'+data.runId+'.json'; link.click(); setTimeout(function(){URL.revokeObjectURL(url)},1000); return;
    }
    var cell=target.closest('[data-model][data-task]');
    if (cell && !target.closest('.drawer')) { rememberDraft(); show(cell.getAttribute('data-model'),cell.getAttribute('data-task')); }
  });
  document.addEventListener('input',function(event){if(event.target&&/^(review-verdict|review-reason|review-answer|review-version)$/.test(event.target.id))rememberDraft()});
  document.addEventListener('change',function (event) {
    if (event.target && event.target.id === 'review-attempt' && current) { rememberDraft(); show(current.modelId,current.taskId,Number(event.target.value)); }
    else if(event.target && event.target.id === 'review-verdict')rememberDraft();
  });
  document.addEventListener('keydown',function (event) {
    if((event.ctrlKey||event.metaKey)&&event.key==='Enter'&&event.target instanceof Element&&event.target.closest('#review-panel')){
      event.preventDefault();document.getElementById('review-save-next').click();return;
    }
    if ((event.key==='Enter'||event.key===' ') && document.activeElement && document.activeElement.matches('tr.taskrow[data-task]')) {
      var cell=document.activeElement; setTimeout(function () { show(cell.getAttribute('data-model'),cell.getAttribute('data-task')); },0);
    }
  });
})();
`
