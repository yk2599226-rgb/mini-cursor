# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 项目定位

手写 Coding Agent（"mini cursor"）：用 LangChain 的 tool 抽象 + DeepSeek（OpenAI 兼容接口）驱动一个 ReAct 循环，让模型自主调用文件读写、目录列举、命令执行工具，完成"用 vite 创建 React todolist"这类端到端任务。

无构建步骤、无测试框架、无 lint 配置，`package.json` 没有 `scripts` 字段。纯 ESM（`.mjs`），Node 直跑。

## 常用命令

```bash
pnpm install             # 安装依赖（本项目用 pnpm，锁文件为 pnpm-lock.yaml）
node src/mini_cursor.mjs # 运行 Agent（必须在项目根目录启动，原因见下）
```

任务 prompt 硬编码在 [src/mini_cursor.mjs](src/mini_cursor.mjs) 的 `case1` 常量里，改需求就是改这个常量。

## 架构

两层，职责分离：

- **[src/all-tool.mjs](src/all-tool.mjs)** — 工具注册表。每个工具用 `@langchain/core/tools` 的 `tool()` 封装，schema 由 zod 提供参数校验。导出时重命名为 `ReadFileTool` / `WriteFileTool` / `ListDirectoryTool` / `executeCommandTool`。
- **[src/mini_cursor.mjs](src/mini_cursor.mjs)** — 手写 ReAct 循环：`model.bindTools(tools)` → `invoke` → 无 `tool_calls` 则返回最终回复，否则逐个 `tool.invoke(toolCall.args)`，结果以带 `tool_call_id` 的 `ToolMessage` 推回 `messages`，上限 `maxIterations=30`。

系统提示词与工具清单是两处手工维护的平行定义，改工具签名（尤其是 `execute_command` 的 `workingDirectory` 约定）时两边都要改。

## 需要知道的坑

- **路径沙箱覆盖全部四个工具**：`resolveSafePath()` 是唯一的路径入口，`read_file` / `write_file` / `list_directory` / `execute_command`（的 cwd）都过它。判断用 `path.relative` 而非 `startsWith`——后者会误放行同级的 `workspace-evil`。新增工具时务必同样走它。
- **沙箱防的是手滑，不是攻击**：`execute_command` 带 `shell: true`，模型仍可在命令里用绝对路径或 `cd ..` 绕过。别把它当成安全边界。
- **`WORK_DIR` = `process.cwd()/workspace`**，运行位置决定沙箱边界，因此必须在项目根目录启动；Agent 生成的项目落在 `workspace/` 下。
- **命令输出会回传给模型**，超长只保留尾部 `MAX_OUTPUT_CHARS`（8000）字符并附省略说明。stdin 仍是 `inherit`，交互式提问可以由人在终端回答。
- **常驻进程靠启发式判定**：命令匹配 `/(^|\s)(dev|start|serve|preview)$|vite|next dev/` 时，10 秒内不 `close` 就当作"已在后台运行"返回成功。新增 dev 类命令要同步扩这个正则。
- **`shell: true` 在 Windows 走 cmd.exe**：`case1` 里的 `echo -e "n\nn" | pnpm create vite ...` 是 bash 语法，在 cmd 下不生效，且 `pnpm create vite` 可能因交互提问而超时。改用非交互参数（如 `--template react-ts` 配合预置答案）更稳。
- 文件末尾的 `setTimeout(..., 1000000)` 让进程跑完后多存活约 16 分钟才退出。

## 环境

- `.env` 只需 `OPENAI_API_KEY`（填的是 DeepSeek 的 key）。模型名 `deepseek-v4-pro` 与 baseURL 硬编码在 [src/mini_cursor.mjs:19-26](src/mini_cursor.mjs#L19-L26)，换供应商改这里。
- 依赖：`@langchain/core`、`@langchain/openai`、`dotenv`、`zod ^3.25`（现有代码用的是 v3 风格 API，该版本虽内置 `zod/v4` 子路径但不要混用）、`chalk ^6`（仅终端着色）。
- **包管理器是 pnpm**，锁文件为 `pnpm-lock.yaml`。不要再引入 `package-lock.json`——两种锁文件并存会让不同人装出不同的依赖树。
