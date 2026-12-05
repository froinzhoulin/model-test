# 第一轮：可信评测（2026-11-01）

> 2026-11-02 更新：Python 运行环境已切换为 WASI，参见 [当前安装与验收说明](python-wasi.md)。下文为本轮历史记录。

已实现：
- 结构化失败分类：答案未通过、环境、网络、限流、协议、认证、服务端、请求/整题超时、取消、截断、工具轮数耗尽和判定器异常。
- 报告和 CSV 显示有效作答题数、覆盖率、有效响应得分和失败分类。历史分类为文本推断，不改变原始结果。有效响应分数受成功返回样本的选择偏差影响，不能独立排名。
- 全局 requestTimeoutMs、taskTimeoutMs、maxRetries、maxTokens；全局明确值覆盖模型级值，预算记录进入报告。整题超时包括工具往返和重试；同步判定器另有自身执行时限。
- 控制台默认请求 60 秒、整题 180 秒、重试 1 次、输出 8192 tokens；这些是可调整的客户端预算，并非保证各服务端采用相同内部计算量。每题不同轮数仍有不同总 token 消耗。
- /api/preflight 检查预算和 Python 容器条件，不调用模型。环境缺失会提示并跳过该题模型请求，原始总分保留失败，能力分析提供有效覆盖。
- OpenAI 兼容工具对话保留服务端 reasoning_content 字段。字段仅用于后续协议消息，不写入报告。参考 https://api-docs.deepseek.com/guides/thinking_mode/
- tool-006 从真实工具调用触发一次暂时失败；每次采样重置，要求失败后的成功结果和正确答案。题集版本升级为 2026.11-v4，旧题输出不强行按新输入重判。
- 模型按题交错排队，避免一个模型全部先跑；不保证完全消除服务端负载波动。

## 验证

npm test：本地自动化回归。npm run verify:sandbox：严格容器验收，无 Docker 时必须失败，不能把跳过当通过。CI 流程安装镜像后执行严格验收与完整测试；尚未在远端运行。

本机缺少 Docker/可用 WSL 环境，Python 真实容器验收尚未完成。请完成 Docker Desktop/WSL 安装并启动容器服务，执行 docker pull python:3.13-slim 后运行 npm run verify:sandbox。Windows 安装条件见 https://docs.docker.com/desktop/setup/install/windows-install/ 。系统组件安装可能需要管理员和重启，本轮未更改系统组件。

JavaScript 使用受限子进程与执行时限，仍不是完整 OS 沙箱；Python 镜像目前使用标签，尚未锁定 digest。当前不应对外宣称已完成恶意代码生产级隔离认证。此次没有发送付费模型 API 请求；协议修复通过模拟 HTTP 回归验证，仍需用户下一轮真实运行验证服务兼容性。
