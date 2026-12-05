import type { Task } from './types.ts'
import { runJsTests } from '../checkers/codeRunner.ts'

interface ProjectCase {
  id: string
  title: string
  spec: string
  files: Record<string, string>
  solution: Record<string, string>
  tests: string
}

const cases: ProjectCase[] = [
  {
    id: 'proj-clean', title: '数据清洗仓库：字段归一与重复记录',
    spec: 'parseRows(csv) 解析 id,name,amount 三列，去掉单元格两端空白；amount 必须是非负整数。clean(csv) 忽略无效行，按 id 去重并保留最后一条有效记录，保持首次出现 id 的顺序。返回 {id,name,amount} 对象数组。空输入返回空数组。',
    files: {
      'parse.js': 'exports.parseRows=csv=>csv.split("\\n").slice(1).map(x=>x.split(","));',
      'clean.js': 'const {parseRows}=require("parse.js");exports.clean=csv=>parseRows(csv).map(([id,name,amount])=>({id,name,amount:Number(amount)}));',
    },
    solution: {
      'parse.js': 'exports.parseRows=csv=>String(csv).split(/\\r?\\n/).slice(1).filter(x=>x.trim()).map(x=>x.split(",").map(v=>v.trim()));',
      'clean.js': 'const {parseRows}=require("parse.js");exports.clean=csv=>{const result=[];const index=new Map();for(const row of parseRows(csv)){if(row.length!==3)continue;const [id,name,text]=row;if(!id||!name||!/^(0|[1-9][0-9]*)$/.test(text))continue;const amount=Number(text);if(!Number.isSafeInteger(amount))continue;const value={id,name,amount};if(index.has(id))result[index.get(id)]=value;else{index.set(id,result.length);result.push(value)}}return result};',
    },
    tests: 'const p=__projectLoad("parse.js"),c=__projectLoad("clean.js");test("CRLF and trim",()=>eq(p.parseRows("id,name,amount\\r\\n 1 , Alice , 2 \\r\\n"),[["1","Alice","2"]]));test("empty",()=>eq(c.clean("id,name,amount"),[]));test("invalid",()=>eq(c.clean("id,name,amount\\n1,A,2\\n2,B,-1\\n3,C,1.5\\n4,D,no\\n5,E,9007199254740992"),[{id:"1",name:"A",amount:2}]));test("dedup latest",()=>eq(c.clean("id,name,amount\\n1,A,2\\n2,B,3\\n1,C,4"),[{id:"1",name:"C",amount:4},{id:"2",name:"B",amount:3}]));test("invalid duplicate ignored",()=>eq(c.clean("id,name,amount\\n1,A,2\\n1,B,-3"),[{id:"1",name:"A",amount:2}]));',
  },
  {
    id: 'proj-api', title: 'API 联调仓库：请求契约与错误映射',
    spec: 'client.request(path,token,transport) 调用 transport({method,url,headers})，GET 请求必须带 Bearer token，非 2xx 或无效响应抛出 Error，成功返回 data。service.getUser(id,token,transport) 只接受非空字符串 id，调用 /users/<URL 编码 id>，返回 {id,name}。不允许网络调用。',
    files: {
      'client.js': 'exports.request=(path,token,transport)=>transport({url:path});',
      'service.js': 'const {request}=require("client.js");exports.getUser=(id,token,transport)=>request("/users/"+id,token,transport);',
    },
    solution: {
      'client.js': 'exports.request=(path,token,transport)=>{const r=transport({method:"GET",url:path,headers:{Authorization:"Bearer "+token}});if(!r||!Number.isInteger(r.status)||r.status<200||r.status>=300||!r.data)throw Error("API request failed");return r.data};',
      'service.js': 'const {request}=require("client.js");exports.getUser=(id,token,transport)=>{if(typeof id!=="string"||!id.trim())throw Error("invalid id");const data=request("/users/"+encodeURIComponent(id),token,transport);if(!data||typeof data.id!=="string"||typeof data.name!=="string")throw Error("invalid user");return {id:data.id,name:data.name}};',
    },
    tests: 'const c=__projectLoad("client.js"),s=__projectLoad("service.js");test("contract",()=>{let got;eq(c.request("/x","key",x=>{got=x;return {status:200,data:{ok:true}}}),{ok:true});eq(got,{method:"GET",url:"/x",headers:{Authorization:"Bearer key"}})});test("encoded id",()=>{let url;eq(s.getUser("a/b","t",x=>{url=x.url;return {status:200,data:{id:"a/b",name:"A"}}}),{id:"a/b",name:"A"});eq(url,"/users/a%2Fb")});test("bad id",()=>{for(const id of ["",null,5]){let thrown=false;try{s.getUser(id,"t",()=>({status:200,data:{}}))}catch{thrown=true}ok(thrown)}});test("status errors",()=>{for(const status of [401,429,500]){let thrown=false;try{c.request("/x","t",()=>({status,data:{}}))}catch{thrown=true}ok(thrown)}});test("bad payload",()=>{let thrown=false;try{s.getUser("x","t",()=>({status:200,data:{id:"x"}}))}catch{thrown=true}ok(thrown)});',
  },
]

export const extraProjectTasks: Task[] = cases.map(p => ({
  id: p.id, dimension: 'coding', subAbility: 'repair', difficulty: 3,
  difficultyBasis: '跨文件接口和边界条件，按执行测试判分', version: 'project-2', title: p.title,
  prompt: '修复小型 CommonJS 项目。需求：' + p.spec + '\n文件内容：' + JSON.stringify(p.files) + '\n返回严格 JSON 对象，仅包含 files 键；files 是文件名到完整代码的映射。只允许提交给出的文件。',
  mock: [{ assistant: JSON.stringify({ files: p.solution }) }],
  check: async ctx => {
    let patch: Record<string, string>
    try {
      const parsed = JSON.parse(ctx.output)
      if (!parsed || Object.keys(parsed).length !== 1 || !parsed.files || typeof parsed.files !== 'object' || Array.isArray(parsed.files)) throw Error('需要 files 对象')
      patch = parsed.files
      if (!Object.keys(patch).length || Object.entries(patch).some(([name, source]) => !Object.hasOwn(p.files, name) || typeof source !== 'string' || source.length > 100000)) throw Error('非法文件或代码')
    } catch (error) { return { passed: false, score: 0, detail: '提交格式错误：' + (error as Error).message, actual: ctx.output } }
    const files = { ...p.files, ...patch }
    const loader = 'const __projectLoad=(()=>{const sources=' + JSON.stringify(files) + ';const cache=Object.create(null);return function load(name){if(!Object.hasOwn(sources,name))throw Error("external module");if(cache[name])return cache[name].exports;const module={exports:{}};cache[name]=module;new Function("module","exports","require",sources[name])(module,module.exports,load);return module.exports}})();'
    const result = await runJsTests(loader, p.tests, 5000, ctx.signal)
    const score = result.error || !result.total ? 0 : result.passed / result.total
    return { passed: score === 1, score, detail: result.error ?? result.passed + '/' + result.total + ' 用例通过', actual: ctx.output }
  },
}))
