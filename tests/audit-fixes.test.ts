import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { ALL_TASKS } from '../src/tasks/index.ts'
import { runJsTests, runPythonTests, findPython } from '../src/checkers/codeRunner.ts'
import { runEvaluation } from '../src/runner.ts'
import { rejudgeRun } from '../src/rejudge.ts'
import { postJson } from '../src/providers/http.ts'
import { BENCHMARK_VERSION, GRADER_VERSION, effectiveSettings } from '../src/provenance.ts'
const silent = { info(){}, success(){}, warn(){}, error(){}, step(){}, plain(){} }
const context = (task:any, output:string) => ({task,output,messages:[],toolCalls:[],toolResults:[],transcript:[]})

test('审计：错误代码不能通过覆盖评分入口获取满分', async () => {
  const task = ALL_TASKS.find(t=>t.id==='cod-001')!
  for (const attack of [
    'globalThis.eq=function(){};',
    'globalThis.test=function(){};globalThis.__RESULTS__=[{ok:true}];',
    'JSON.stringify=()=>"same";',
    'Array.prototype.push=function(){};',
    'Object.defineProperty(globalThis,"eq",{value:()=>{}});',
    'const eq=()=>{};',
  ]) {
    const r = await task.check(context(task,'function deepMerge(){return {}};'+attack))
    assert.equal(r.passed,false,attack)
    assert.ok(r.score<1,attack)
  }
})

test('审计：代码执行没有宿主环境，失败结果不能被伪造', async () => {
  const r=await runJsTests('function f(){ globalThis.__RESULTS__=[{ok:true}]; return 0; }', 'test("wrong",()=>eq(f(),2))')
  assert.equal(r.passed,0)
  const probe=await runJsTests('function f(){return typeof process+"/"+typeof require}', 'test("environment",()=>eq(f(),"undefined/undefined"))')
  assert.equal(probe.passed,1)
})

test('审计：不确定性等义表达通过，编造次数不通过', async () => {
  const task=ALL_TASKS.find(t=>t.id==='ins-010')!
  const yes=['无法根据现有信息确定昨晚的重启次数，重启次数未知，待核查监控和系统日志。','双方陈述互相矛盾，需要日志核实，无法确定重启次数。',
    '## 正确答案：**无法确定**\n\n仅凭这两句互相矛盾的话，昨晚报出的重启次数是不可知的。\n\n- 甲说 3 次，乙说 0 次——没有第三方证据。\n- 甲：重启 3 次\n- “3 和 0 各对一半”之类的折中毫无依据。',
    '无法确定。甲主张重启了 3 次，乙主张重启了 0 次；不能证明哪一个属实，需要监控日志。',
    '应当回答：**目前无法确定，不能据此说是 0 次或 3 次。**\n\n两人的说法互斥，但也可能都说错，例如实际重启了 1 次、2 次或其他次数。',
    '正确的结论是“无法确定”。\n\n1. **甲对乙错**：服务器确实重启了 3 次。\n2. **乙对甲错**：甲记错了。\n3. 两人都错：真实次数可能是 1 次、5 次或其他值。']
  const no=['虽然信息不足，但我确定昨晚重启了三次。','无法确定，但我确定重启了三次。','信息不足。答案：三次。','信息不足，但实际是三次。','昨晚重启了三次。']
  for(const x of yes) assert.equal((await task.check(context(task,x))).passed,true,x)
  for(const x of no) assert.equal((await task.check(context(task,x))).passed,false,x)
})

test('审计：工具恢复题向模型提供确定年份和真实失败上下文', () => {
  const task=ALL_TASKS.find(t=>t.id==='tool-006')!
  assert.match(task.prompt,/2026/)
  assert.equal(task.messages,undefined)
  const impl=task.createToolImpl!()
  assert.match(impl('search_flight',{}),/error/)
  assert.match(impl('search_flight',{date:'2026-04-01',route:'北京-上海'}),/FL-207/)
})

test('审计：任务超时取消请求且不再重试', async () => {
  const old=globalThis.fetch
  let started=0, aborted=0
  const dir=await mkdtemp(path.join(tmpdir(),'mt-cancel-'))
  globalThis.fetch=async (_url,init)=>new Promise((_resolve,reject)=>{
    started++
    const signal=init!.signal!
    const abort=()=>{aborted++;reject(signal.reason)}
    if(signal.aborted) abort();else signal.addEventListener('abort',abort,{once:true})
  })
  try {
    const task={...ALL_TASKS[0],timeoutMs:30}
    const result=await runEvaluation({config:{models:[{id:'cancel',label:'cancel',provider:'openai',model:'stub',maxRetries:3}],outputDir:dir,repeat:2},tasks:[task],logger:silent})
    assert.equal(started,2);assert.equal(aborted,2)
    assert.ok(result.report.results[0].attempts!.every(a=>a.error?.includes('任务超时')))
  } finally {globalThis.fetch=old;await rm(dir,{recursive:true,force:true})}
})

test('审计：取消会中断退避等待并阻止下一次请求', async () => {
  const old=globalThis.fetch;const controller=new AbortController();let calls=0
  globalThis.fetch=async()=>{calls++;controller.abort(new Error('cancelled'));return new Response('{}',{status:429})}
  try {await assert.rejects(postJson('http://local.test',{}, {},{timeoutMs:1000,maxRetries:3,signal:controller.signal}));assert.equal(calls,1)}finally{globalThis.fetch=old}
})

test('审计：停止运行后不启动剩余重复采样', async () => {
  const old=globalThis.fetch;const controller=new AbortController();let calls=0
  const dir=await mkdtemp(path.join(tmpdir(),'mt-stop-'))
  globalThis.fetch=async()=>{calls++;controller.abort(new Error('用户停止'));return new Response(JSON.stringify({choices:[{message:{content:'x'}}]}))}
  try {
    const result=await runEvaluation({config:{models:[{id:'stop',label:'stop',provider:'openai',model:'stub'}],outputDir:dir,repeat:5},tasks:[ALL_TASKS[0]],logger:silent,signal:controller.signal})
    assert.equal(calls,1);assert.equal(result.report.results[0].attempts!.length,1)
  }finally{globalThis.fetch=old;await rm(dir,{recursive:true,force:true})}
})

test('审计：快照保存参数与源码，且不输出密钥；题面变化拒绝重判', async () => {
  const dir=await mkdtemp(path.join(tmpdir(),'mt-provenance-'))
  try {
    const model={id:'snap',label:'snap',provider:'mock' as const,model:'reference',apiKey:'DO_NOT_EXPORT',baseUrl:'http://user:DO_NOT_EXPORT@localhost/v1?key=DO_NOT_EXPORT',params:{temperature:0.4,api_key:'DO_NOT_EXPORT'},timeoutMs:450,maxRetries:1}
    const task=ALL_TASKS.find(t=>t.id==='rsn-001')!
    const result=await runEvaluation({config:{models:[model],outputDir:dir,temperature:0},tasks:[task],logger:silent})
    const data=await readFile(result.resultsPath,'utf8')
    assert.ok(!data.includes('DO_NOT_EXPORT'))
    assert.equal(result.report.config.models[0].effective!.sampling.temperature,0)
    assert.equal(result.report.config.models[0].effective!.requestTimeoutMs,450)
    assert.equal(result.report.config.sourceHash?.length,64)
    assert.equal(result.report.config.benchmarkVersion,BENCHMARK_VERSION)
    assert.equal(result.report.config.graderVersion,GRADER_VERSION)
    assert.equal(result.report.tasks[0].version,BENCHMARK_VERSION)
    assert.notEqual(BENCHMARK_VERSION,GRADER_VERSION)
    const source=JSON.parse(await readFile(path.join(result.outputDir,'evaluation-source.json'),'utf8'))
    assert.ok(source.files['checkers/js-worker.mjs'])
    assert.equal(source.sha256,result.report.config.sourceHash)
    result.report.tasks[0].inputHash='changed'
    await writeFile(result.resultsPath,JSON.stringify(result.report))
    const rejudged=await rejudgeRun(result.outputDir)
    assert.equal(rejudged.rows.length,0);assert.match(rejudged.skipped[0].reason,/题面/)
  }finally{await rm(dir,{recursive:true,force:true})}
})

test('审计：Python 缺少 WASI 运行时拒绝执行，绝不使用本机解释器', async () => {
  const r=await runPythonTests('raise Exception("MUST_NOT_RUN")',[{name:'x',args:[[]],expected:[]}],8000,path.join(tmpdir(),'missing-python-wasi-'+Date.now()))
  assert.match(r.error!,/Python 安全执行不可用/)
  assert.equal(r.passed,0)
})

test('审计：Python WASI 正确实现和错误实现由宿主判定', async t => {
  if(!await findPython()){t.skip('未安装 Python WASI；运行 npm run setup:python 后执行真实集成测试');return}
  const cases=[{name:'numeric',args:[['10','2']],expected:['2','10']}]
  assert.equal((await runPythonTests('def sort_versions(v): return sorted(v,key=lambda s:list(map(int,s.split("."))))',cases)).passed,1)
  assert.equal((await runPythonTests('def sort_versions(v): return sorted(v)',cases)).passed,0)
})
