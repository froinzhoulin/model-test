(function(){var data;var $=function(id){return document.getElementById(id)};var esc=function(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')};var pct=function(n){return n==null?'暂无可比数据':(n*100).toFixed(1)+'%'};var delta=function(n){return n==null?'暂无可比数据':(n>0?'+':'')+(n*100).toFixed(1)+' 分'};
function draw(){if(!data)return;$('result').innerHTML=(data.gate?'<section><h2>回归检测：'+({pass:'通过',fail:'发现退步',inconclusive:'条件不足，无法判定'}[data.gate.status])+'</h2><p>'+esc(data.gate.policy)+'</p></section>':'')+(data.warnings.length?'<div class="notice"><b>可比性限制</b><ul>'+data.warnings.map(function(w){return '<li>'+esc(w)+'</li>'}).join('')+'</ul></div>':'')+'<p class="muted">'+esc(data.methodology)+'</p>'+data.models.map(function(m){var rows=m.details.filter(function(d){return !$('changed').checked||Math.abs(d.delta)>1e-9||d.beforeErrors!==d.afterErrors});return '<section><h2>'+esc(m.label)+'</h2><div class="metric">'+delta(m.delta)+'</div><p>'+m.commonTasks+' 道共同题，'+m.families+' 个题族；改善 '+m.improved+' 题，退步 '+m.regressed+' 题。'+(m.interval?'95% 区间 '+delta(m.interval.low)+' 至 '+delta(m.interval.high)+'。':'')+'</p><div class="scroll"><table><thead><tr><th>题目</th><th>基线</th><th>新运行</th><th>变化</th><th>执行失败 / 采样数</th></tr></thead><tbody>'+rows.map(function(d){return '<tr><td>'+esc(d.taskId)+'<small>'+esc(d.title)+'</small></td><td>'+pct(d.before)+'</td><td>'+pct(d.after)+'</td><td class="'+(d.delta>0?'up':d.delta<0?'down':'')+'">'+(d.delta>0?'改善 ':d.delta<0?'退步 ':'持平 ')+delta(d.delta)+'</td><td>'+d.beforeErrors+'/'+d.beforeAttempts+' → '+d.afterErrors+'/'+d.afterAttempts+'</td></tr>'}).join('')+'</tbody></table></div>'+(!rows.length?'<p>没有符合条件的共同题目。</p>':'')+'</section>'}).join('')}
var compareRequest = 0, comparing = false;
function clearComparison() {
  compareRequest++; comparing = false; data = null;
  $('result').innerHTML = ''; $('export').hidden = true;
  $('compare').disabled = !$('before').value || !$('after').value || $('before').value === $('after').value;
  $('status').textContent = '请选择两次不同的运行，然后比较结果。';
}
$('before').onchange = $('after').onchange = clearComparison;
$('changed').onchange = draw;
$('compare').onclick = async function () {
  var request = ++compareRequest;
  var before = $('before').value, after = $('after').value;
  comparing = true; this.disabled = true; data = null; $('result').innerHTML = ''; $('export').hidden = true;
  $('status').textContent = '正在比较…';
  try {
    var r = await fetch('/api/compare?before=' + encodeURIComponent(before) + '&after=' + encodeURIComponent(after));
    var result = await r.json();
    if (!r.ok) throw Error(result.error);
    if (request !== compareRequest || before !== $('before').value || after !== $('after').value) return;
    data = result; draw(); $('status').textContent = '比较完成。差值均为新运行减基线。'; $('export').hidden = false;
  } catch (e) { if (request === compareRequest) $('status').textContent = e.message; }
  finally { if (request === compareRequest) { comparing = false; this.disabled = false; } }
};
$('export').onclick=function(){var url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));var a=document.createElement('a');a.href=url;a.download='评测比较.json';a.click();setTimeout(function(){URL.revokeObjectURL(url)},1000)};
var picker = window.createRunPicker({ selects: ['before', 'after'], defaults: [1, 0], more: 'compare-runs-more', note: 'compare-runs-count',
  loaded: function(runs, previous) {
    if (previous[0] !== $('before').value || previous[1] !== $('after').value) {
      clearComparison();
    }
    $('compare').disabled = comparing || runs.length < 2 || $('before').value === $('after').value;
    if (!data && !comparing) $('status').textContent = runs.length < 2 ? '至少需要两次评测结果。请先完成评测。' : '请选择两次不同的运行；可加载更早记录作为基线。';
  }
});
window.Admin.onView('compare', picker.refresh);
})();
