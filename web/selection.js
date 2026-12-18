(function(){var data;var ids=['ability','stability','latency','cost'];var presets={general:[45,25,15,15],coding:[60,20,10,10],agent:[40,35,15,10]};var $=id=>document.getElementById(id);var esc=v=>String(v==null?'':v).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');var pct=v=>v==null?'—':(v*100).toFixed(1)+'%';
function metric(values,value,lower){if(value==null||!Number.isFinite(value))return null;var valid=values.filter(v=>v!=null&&Number.isFinite(v));if(!valid.length)return null;var min=Math.min(...valid),max=Math.max(...valid);return max===min?1:lower?(max-value)/(max-min):(value-min)/(max-min)}
function draw(){if(!data)return;var raw=ids.map(id=>Math.max(0,Math.min(100,Number($(id).value)||0)));var total=raw.reduce((a,b)=>a+b,0);$('weight-note').textContent='综合得分中各项占比 '+ids.map((id,i)=>({ability:'能力',stability:'稳定性',latency:'速度',cost:'费用'}[id]+' '+(total?(100*raw[i]/total).toFixed(1):'0')+'%')).join(' · ');if(!total){$('rows').innerHTML='';$('notice').textContent='请至少给一项填入大于 0 的数字。';return}
var models=data.models;var currencies=[...new Set(models.map(m=>m.cost.currency).filter(Boolean))];var commonCurrency=currencies.length===1;var latencies=models.map(m=>m.coverage===1?m.latencyMedianMs:null);var costs=models.map(m=>m.coverage===1&&m.cost.coverage===1?m.cost.costPerPass:null);
var scored=models.map(m=>{var complete=m.coverage===1;var repeated=complete&&data.repeat>1&&m.repeatedTasks===m.tasks&&m.sampleCounts.length===1&&m.sampleCounts[0]===data.repeat;var metrics=[complete?m.balancedScore:null,repeated?1-m.instability:null,complete?metric(latencies,m.latencyMedianMs,true):null,complete&&commonCurrency?metric(costs,m.cost.coverage===1?m.cost.costPerPass:null,true):null];var missing=metrics.some((v,i)=>raw[i]>0&&v==null);var score=missing?null:metrics.reduce((s,v,i)=>s+(v||0)*raw[i],0)/total;return{m,score,missing}}).sort((a,b)=>(b.score??-1)-(a.score??-1));
$('rows').innerHTML=scored.map(x=>{var m=x.m,c=m.cost;return'<tr><td><b>'+esc(m.label)+'</b><br><span class="muted">'+esc(m.modelId)+'</span></td><td class="'+(x.missing?'missing':'rank')+'">'+(x.missing?'数据不足':(x.score*100).toFixed(1))+'</td><td>'+pct(m.balancedScore)+'</td><td>'+(m.repeatedTasks?pct(1-m.instability):'每题只答了一次')+'</td><td>'+(m.latencyMedianMs==null?'—':(m.latencyMedianMs/1000).toFixed(2)+'s')+'</td><td>'+(c.costPerPass==null?'未知':esc(c.currency)+' '+c.costPerPass.toFixed(6))+'</td><td class="muted">'+m.effectiveTasks+'/'+m.tasks+' 题有效 · '+m.repeatedTasks+' 题答了多次</td></tr>'}).join('');$('notice').textContent=(scored.some(x=>x.missing)?'有些模型缺少你选中的数据，暂时无法排名。 ':'')+(!commonCurrency&&raw[3]?'模型价格缺失或货币不同，暂时无法比较费用。 ':'')+(data.warnings.length?data.warnings.length+' 条注意事项可在报告里查看。':'')}
ids.forEach(id=>$(id).addEventListener('input',()=>{$('scenario').value='custom';draw()}));$('scenario').onchange=function(){var preset=presets[this.value];if(preset){ids.forEach((id,i)=>$(id).value=preset[i]);draw()}};
var selectionRequest = 0;
$('run').onchange = async function () {
  var request = ++selectionRequest, id = this.value;
  data = null; $('rows').innerHTML = ''; $('notice').textContent = '正在读取模型得分…';
  try {
    var response = await fetch('/api/runs/' + encodeURIComponent(id) + '/selection');
    if (!response.ok) throw Error('读取测试记录失败');
    var result = await response.json();
    if (request !== selectionRequest || id !== $('run').value) return;
    data = result; draw();
  } catch (e) { if (request === selectionRequest && id === $('run').value) $('notice').textContent = e.message; }
};
var picker = window.createRunPicker({ selects: ['run'], more: 'selection-runs-more', note: 'selection-runs-count',
  loaded: function(runs, previous) {
    if (!runs.length) { selectionRequest++; data = null; $('rows').innerHTML = ''; $('notice').textContent = '还没有可比较的测试记录。'; return; }
    if (!data || previous[0] !== $('run').value) $('run').dispatchEvent(new Event('change'));
  }
});
window.Admin.onView('selection', picker.refresh);
})();
