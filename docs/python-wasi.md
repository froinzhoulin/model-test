# Python 编码题：无需 Docker

当前执行器使用 Wasmtime 运行 CPython 的 WASI 构建。安装和运行均限于项目目录，不修改 PATH、注册表或系统组件，不需要 Docker、WSL 或宿主 Python。安装脚本支持 Windows x64、Linux x64/arm64 与 macOS x64/arm64。

## 使用

在项目根目录执行：

```powershell
npm run setup:python
npm run verify:sandbox
node src/cli.ts doctor
node src/cli.ts run -c config/models.mock.json --tasks cod-009
```

首次安装从 GitHub 下载约 29 MB。之后可离线执行；重新安装会复用 SHA-256 校验通过的下载文件。文件写入 `.runtimes/python-wasi/`，该目录不纳入版本控制。已运行的网页控制台需要重启后加载新执行器。

运行时缺失、文件校验失败或启动探针失败时，Python 题记录为环境失败，不发送该题模型请求，也不尝试宿主 Python。安装脚本和严格验收会输出启动失败的具体原因。旧报告保留原始运行环境记录，重新运行的报告使用新环境。

## 固定版本与来源

| 组件 | 版本 | 来源 |
| --- | --- | --- |
| Wasmtime | 50.0.1，Windows x64 / Linux x64·arm64 / macOS x64·arm64 | [Bytecode Alliance 官方发行](https://github.com/bytecodealliance/wasmtime/releases/tag/v50.0.1) |
| CPython WASI | 3.15.2，WASI SDK 33 | [Brett Cannon 的非官方 WASI 构建](https://github.com/brettcannon/cpython-wasi-build/releases/tag/v3.15.2)，并非 python.org 提供的二进制 |

安装脚本固定下载 URL 与归档 SHA-256。安装后生成 `manifest.json`，记录执行器、WASM 模块和标准库的 SHA-256；每次可用性检查重新校验这些文件，首次使用还会实际执行版本探针。评测结果的 `config.runtime.python` 保存相同元数据；判分源码快照包含 Python 启动程序。

标准库打包成固定时间戳、不压缩的 ZIP，避免 Windows 路径分隔符和缺少 `zlib` 导致启动失败。相同标准库文件生成相同归档。安装脚本内置纯 Node 的 ZIP 解压器，不依赖 PowerShell 或系统 `unzip`；Unix 上解压 Wasmtime `.tar.xz` 归档需要系统自带的 `tar`。

## 隔离方式

- 只有可信启动程序可以读取标准库目录。它将标准库加载到内存，关闭并检查非标准输入输出的文件描述符，然后才执行模型代码。代码执行时没有可用的宿主目录权限。
- Wasmtime 关闭网络、名称解析、环境继承与线程；模型代码没有宿主进程启动能力。父进程的配置、密钥和环境变量不传入 Python。
- 每个测试用例单独启动执行器。预期答案只保存在 Node 父进程，Python 只收到代码和参数，由父进程比对返回值。
- 限制 WASM 线性内存为 128 MiB，输出约 1 MiB；默认一组测试共享 8 秒执行预算，同时使用 Wasmtime 超时和宿主进程超时。首次环境探针有独立的 10 秒预算。
- 这些是能力和资源限制，不是完整操作系统虚拟化；128 MiB 不包含 Wasmtime 编译器及宿主开销。[Wasmtime 安全模型](https://docs.wasmtime.dev/security.html)说明了 WASM 和 WASI 的隔离边界。

## 兼容范围与验收

适用于当前 `sort_versions` 等纯函数算法题。常用纯 Python 标准库可从内存延迟导入；WASI 不提供完整桌面 Python 能力。当前构建不包含 `zlib`，不支持宿主原生扩展包、网络、子进程或文件读写。需要 pandas、NumPy、数据库或系统依赖的题目，应先准备对应的独立执行环境，不能直接当作现有 WASI 题运行。[CPython WASI 平台说明](https://github.com/python/cpython/blob/main/Platforms/WASI/README.md)列出了平台背景。

`npm run verify:sandbox` 实际执行正确与错误答案，并验证内存标准库导入、目录权限撤销、网络与进程限制、内存、输出和死循环限制。`npm test` 另外验证案例之间状态隔离、秘密环境变量不继承，以及真实题目和报告元数据。CI 在 Windows、Ubuntu 与 macOS runner 上安装运行时后执行严格验收和完整回归；本地当前 Windows 机器通过不代表远端其他平台 CI 已运行。

2026-11-02 本机验收（Windows x64 / Node 24.21.0）：严格隔离检查通过；完整回归 315 项通过，0 失败、0 跳过。离线参考实现的 `cod-009` 实际执行 4/4 个用例通过，报告为 `reports/20261102-191740/`；未调用外部模型 API。
