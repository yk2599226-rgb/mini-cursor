# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 项目定位

手写 Coding Agent（"mini cursor"）：用 LangChain 的 tool 抽象 + DeepSeek（OpenAI 兼容接口）驱动一个 ReAct 循环，让模型自主调用文件读写、目录列举、命令执行工具，完成"用 vite 创建 React todolist"这类端到端任务。

无构建步骤、无测试框架、无 lint 配置，`package.json` 没有 `scripts` 字段。纯 ESM（`.mjs`），Node 直跑。

## 常用命令

```bash
npm install              # 安装依赖
node src/mini_cursor.mjs # 运行 Agent（必须在项目根目录启动，原因见下）
```

任务 prompt 硬编码在 [src/mini_cursor.mjs](src/mini_cursor.mjs) 的 `case1` 常量里，改需求就是改这个常量。

## 架构

两层，职责分离：

- **[src/all-tool.mjs](src/all-tool.mjs)** — 工具注册表。每个工具用 `@langchain/core/tools` 的 `tool()` 封装，schema 由 zod 提供参数校验。导出时重命名为 `ReadFileTool` / `WriteFileTool` / `ListDirectoryTool` / `executeCommandTool`。
- **[src/mini_cursor.mjs](src/mini_cursor.mjs)** — 手写 ReAct 循环：`model.bindTools(tools)` → `invoke` → 无 `tool_calls` 则返回最终回复，否则逐个 `tool.invoke(toolCall.args)`，结果以带 `tool_call_id` 的 `ToolMessage` 推回 `messages`，上限 `maxIterations=30`。

系统提示词与工具清单是两处手工维护的平行定义，改工具签名（尤其是 `execute_command` 的 `workingDirectory` 约定）时两边都要改。

## 需要知道的坑

- **越界防护只覆盖一半**：`WORK_DIR` / `resolveSafePath()` 仅被 `read_file` 使用。`write_file`、`list_directory`、`execute_command` 用的是原始路径或 `process.cwd()`，不受 `workspace/` 约束。别假设沙箱是全局的。
- **`WORK_DIR` = `process.cwd()/workspace`**，运行位置决定沙箱边界，因此必须在项目根目录启动。
- **命令输出不回传给模型**：`execute_command` 用 `stdio: 'inherit'`，输出只进终端；工具返回值里只有成功/失败与退出码。模型看不到 `pnpm install` 的真实输出，排错时得自己看终端。
- **常驻进程靠启发式判定**：命令匹配 `/(^|\s)(dev|start|serve|preview)$|vite|next dev/` 时，10 秒内不 `close` 就当作"已在后台运行"返回成功。新增 dev 类命令要同步扩这个正则。
- **系统提示词里的工具名和实际对不上**：提示词写 `listDirectory_file`，真实工具名是 `list_directory`。
- `list_directory` 对 `fs.readdir` 的字符串数组取 `file.name`，结果恒为 `undefined`。
- 文件末尾的 `setTimeout(..., 1000000)` 让进程跑完后多存活约 16 分钟才退出。

## 环境

- `.env` 只需 `OPENAI_API_KEY`（填的是 DeepSeek 的 key）。模型名 `deepseek-v4-pro` 与 baseURL 硬编码在 [src/mini_cursor.mjs:19-26](src/mini_cursor.mjs#L19-L26)，换供应商改这里。
- 依赖：`@langchain/core`、`@langchain/openai`、`dotenv`、`zod ^3.25`（现有代码用的是 v3 风格 API，该版本虽内置 `zod/v4` 子路径但不要混用）。
- 当前目录**不是 git 仓库**，需要版本管理得先 `git init`。
