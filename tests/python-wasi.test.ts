import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findPython, runPythonTests } from '../src/checkers/codeRunner.ts'
import { runEvaluation } from '../src/runner.ts'
import { selectTasks } from '../src/tasks/index.ts'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

test('Python WASI：关闭目录能力后可延迟导入标准库，案例之间状态独立', async t => {
  if (!await findPython()) { t.skip('先运行 npm run setup:python'); return }
  const result = await runPythonTests('import fractions, statistics\ncalls=0\ndef sort_versions(v):\n global calls\n calls+=1\n return [str(fractions.Fraction(1,2)), statistics.mean([2,4]), calls]',
    [1,2].map(i => ({ name: 'sample'+i, args: [[]], expected: ['1/2',3,1] })))
  assert.equal(result.passed, 2, result.error)
})

test('Python WASI：无法读写宿主、重开标准库、启动进程或建立网络连接', async t => {
  if (!await findPython()) { t.skip('先运行 npm run setup:python'); return }
  const cases = [{ name: 'isolation', args: [[]], expected: [] }]
  for (const statement of [
    'open("/usr/local/lib/python315.zip", "rb").read(1)',
    'open("/usr/local/lib/probe", "w").write("x")',
    'open("README.md").read()',
    'open("/tmp/probe", "w").write("x")',
    '__import__("socket").create_connection(("127.0.0.1",9), timeout=1)',
    '__import__("os").system("echo probe")',
  ]) {
    const result = await runPythonTests('def sort_versions(v):\n ' + statement + '\n return v', cases)
    assert.ok(result.error, statement + ' must fail')
  }
})

test('Python WASI：不继承父进程的秘密环境变量', async t => {
  if (!await findPython()) { t.skip('先运行 npm run setup:python'); return }
  const previous = process.env.MODEL_TEST_SANDBOX_SENTINEL
  process.env.MODEL_TEST_SANDBOX_SENTINEL = 'test-only-secret'
  try {
    const result = await runPythonTests('import os\ndef sort_versions(v): return os.environ.get("MODEL_TEST_SANDBOX_SENTINEL")',
      [{ name: 'env', args: [[]], expected: null }])
    assert.equal(result.passed, 1, result.error)
  } finally {
    if (previous === undefined) delete process.env.MODEL_TEST_SANDBOX_SENTINEL
    else process.env.MODEL_TEST_SANDBOX_SENTINEL = previous
  }
})

test('Python WASI：死循环、超额内存和超额输出都被终止', async t => {
  if (!await findPython()) { t.skip('先运行 npm run setup:python'); return }
  for (const [statement, timeout, expectedError] of [
    ['while True: pass', 2000, /ETIMEDOUT|deadline|timed out|执行超时/i],
    ['return [0] * 100000000', 8000, /MemoryError/],
    ['print("x" * 2000000)', 8000, /ENOBUFS/],
  ] as const) {
    const started = Date.now()
    const result = await runPythonTests('def sort_versions(v):\n ' + statement, [{ name: 'limits', args: [[]], expected: [] }], timeout)
    assert.match(result.error ?? '', expectedError, 'must fail for the intended resource limit')
    assert.ok(Date.now() - started < timeout + 5000, 'sandbox should terminate promptly')
  }
})

test('Python WASI：真实题目执行成功，报告记录准确运行时及 bootstrap 源码', async t => {
  const runtime = await findPython()
  if (!runtime) { t.skip('先运行 npm run setup:python'); return }
  const root = await mkdtemp(path.join(tmpdir(), 'model-test-wasi-'))
  try {
    const logger = { info() {}, warn() {}, error() {}, success() {}, step() {}, plain() {} }
    const result = await runEvaluation({ tasks: selectTasks({taskIds:['cod-009']}), logger,
      config: { models:[{id:'m',label:'m',provider:'mock',model:'reference'}],outputDir:root } })
    assert.equal(result.report.results[0].passed, true, result.report.results[0].detail)
    assert.equal(result.report.config.runtime?.python?.backend, 'wasmtime-wasi')
    assert.equal(result.report.config.runtime?.python?.moduleSha256, runtime.moduleSha256)
    assert.equal(result.report.config.runtime?.pythonImageId, undefined)
    const { sourceSnapshot } = await import('../src/provenance.ts')
    assert.ok(sourceSnapshot().files['checkers/python-wasi-bootstrap.py'])
  } finally {
    const relative = path.relative(tmpdir(), root)
    assert.ok(relative.startsWith('model-test-wasi-') && !relative.includes(path.sep))
    await rm(root, {recursive:true,force:true})
  }
})
