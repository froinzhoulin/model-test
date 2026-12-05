import assert from 'node:assert/strict'
import { runPythonTests } from '../src/checkers/codeRunner.ts'
import { inspectPython } from '../src/checkers/python-wasi.ts'
const { runtime, error } = await inspectPython()
assert.ok(runtime,'先运行 npm run setup:python 安装项目内 Python WASI；本检查不允许跳过。' + error)
const cases=[{name:'sort',args:[['10','2']],expected:['2','10']}]
assert.equal((await runPythonTests('def sort_versions(v): return sorted(v,key=int)',cases,30000)).passed,1)
assert.equal((await runPythonTests('def sort_versions(v): return sorted(v)',cases,30000)).passed,0)
for(const [name,code] of [
  ['宿主文件写入', 'def sort_versions(v):\n open("/tmp/probe","w").write("x")\n return v'],
  ['标准库读权限撤销', 'def sort_versions(v):\n open("/usr/local/lib/python315.zip","rb").read(1)\n return v'],
  ['标准库写权限撤销', 'def sort_versions(v):\n open("/usr/local/lib/probe","w").write("x")\n return v'],
  ['网络', 'def sort_versions(v):\n import socket\n socket.create_connection(("127.0.0.1",9),timeout=1)\n return v'],
  ['子进程', 'def sort_versions(v):\n import os\n os.system("echo probe")\n return v'],
  ['内存上限', 'def sort_versions(v):\n return [0] * 100000000'],
  ['死循环', 'def sort_versions(v):\n while True: pass'],
  ['输出上限', 'def sort_versions(v):\n print("x" * 2000000)\n return v'],
]) { assert.ok((await runPythonTests(code,cases,3000)).error, name + ' 应受限'); console.log(name + '：受限') }
const imported=await runPythonTests('import fractions, statistics\ndef sort_versions(v): return [str(fractions.Fraction(1,2)),statistics.mean([2,4])]',[{name:'标准库',args:[[]],expected:['1/2',3]}])
assert.equal(imported.passed,1, imported.error)
console.log(`Python ${runtime.pythonVersion} / Wasmtime ${runtime.engineVersion}：正反例、内存标准库、文件与网络隔离、进程限制、内存、输出和超时检查通过`)
