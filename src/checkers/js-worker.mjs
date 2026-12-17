import vm from 'node:vm';
import fs from 'node:fs';
const PRELUDE = `
(function () {
  var canon = function canon(v) {
    if (Array.isArray(v)) return v.map(canon);
    if (v && typeof v === 'object') {
      var out = {};
      Object.keys(v).sort().forEach(function (k) { out[k] = canon(v[k]); });
      return out;
    }
    return v;
  };
  var render = function (v) {
    try {
      var s = JSON.stringify(v);
      return s === undefined ? String(v) : s;
    } catch (e) {
      return String(v);
    }
  };

  const __RESULTS__ = [];
  const __LOGS__ = [];
  let testing = false;
  let inTest = false;

  // 用 eval 直达全局词法环境，因此 const / class 声明也能取到
  globalThis.__probe = function (name) {
    try { return eval(name); } catch (e) { return undefined; }
  };

  globalThis.test = function (name, fn) {
    if (!testing || inTest) throw new Error("禁止被测代码调用评分入口");
    inTest = true;
    try {
      fn();
      __RESULTS__.push({ name: String(name), ok: true, message: '' });
    } catch (e) {
      __RESULTS__.push({ name: String(name), ok: false, message: String((e && e.message) || e) });
    } finally { inTest = false; }
  };

  globalThis.eq = function (actual, expected, msg) {
    var a = JSON.stringify(canon(actual));
    var b = JSON.stringify(canon(expected));
    if (a !== b) throw new Error((msg || '值不相等') + '：期望 ' + b + '，实际 ' + a);
  };

  globalThis.ok = function (cond, msg) {
    if (!cond) throw new Error(msg || '断言失败');
  };

  globalThis.near = function (actual, expected, tol, msg) {
    var limit = tol == null ? 1e-6 : tol;
    if (typeof actual !== 'number' || !isFinite(actual) || Math.abs(actual - expected) > limit) {
      throw new Error((msg || '数值偏差过大') + '：期望 ' + expected + '（±' + limit + '），实际 ' + actual);
    }
  };

  var fmt = function (args) {
    var list = Array.prototype.slice.call(args);
    return list.map(function (x) {
      if (typeof x === 'string') return x;
      return render(x);
    }).join(' ');
  };

  // 日志上限，避免被测代码在循环里刷日志把内存打满
  var log = function (prefix, args) {
    if (__LOGS__.length >= 500) return;
    __LOGS__.push(prefix + fmt(args));
  };

  globalThis.console = {
    log: function () { log('', arguments); },
    info: function () { log('', arguments); },
    warn: function () { log('', arguments); },
    error: function () { log('ERR ', arguments); },
  };
  for (const name of ['test','eq','ok','near','__probe','console']) {
    Object.defineProperty(globalThis, name, {value:globalThis[name], writable:false, configurable:false});
  }
  // Protect assertion dependencies before executing the solution.
  for (const obj of [Object, Array, String, Number, Boolean, Function, Error, TypeError, JSON, Math, Reflect, RegExp]) {
    if (obj.prototype) Object.freeze(obj.prototype);
    Object.freeze(obj);
  }
  for (const name of ['Object','Array','String','Number','Boolean','Function','Error','TypeError','JSON','Math','Reflect','RegExp','eval','isFinite']) {
    Object.defineProperty(globalThis,name,{value:globalThis[name],writable:false,configurable:false});
  }
  Object.freeze(console);
  return { start() { testing = true; }, finish() { testing = false; return JSON.stringify({raw:__RESULTS__,logs:__LOGS__}); } };
})();
`

const {code,testSource,timeoutMs,memoryMiB=128}=JSON.parse(fs.readFileSync(0,'utf8'));
const sandbox=Object.create(null);
const context=vm.createContext(sandbox,{microtaskMode:'afterEvaluate'});
const enforceMemory=()=>{ if (process.memoryUsage().rss > memoryMiB*1024*1024) throw new Error(`内存使用超过 ${memoryMiB} MiB 上限`); };
let result;
try {
 const control=vm.runInContext(PRELUDE,context,{timeout:timeoutMs});
 vm.runInContext(code,context,{filename:'solution.js',timeout:timeoutMs});
 enforceMemory();
 control.start();
 let error;
 try {vm.runInContext(testSource,context,{filename:'tests.js',timeout:timeoutMs});} catch(e){error='测试运行中断: '+e.message;}
 enforceMemory();
 const {raw,logs}=JSON.parse(control.finish());
 const failures=raw.filter(r=>!r.ok).map(r=>({name:r.name,message:r.message}));
 result={passed:raw.length-failures.length,total:raw.length,failures,logs,...(error?{error}:{})};
} catch(e) {result={passed:0,total:0,failures:[],logs:[],error:'代码执行失败: '+e.message};}
process.stdout.write(JSON.stringify(result));
