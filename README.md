# cursor-remote

通过飞书等 IM 远程驱动**本机** Cursor Agent — 在聊天里发消息，让 AI 在你的项目目录里写代码、查问题。

> **本仓库说明**  
> 这是基于 [zhoulei-source/cursor-remote](https://github.com/zhoulei-source/cursor-remote) v1.1.2 的增强分叉，维护者：[dure741/cursor-remote](https://github.com/dure741/cursor-remote)。  
> npm 包：**[`@durui/cursor-remote`](https://www.npmjs.com/package/@durui/cursor-remote)**（本分叉）。上游无作用域包 [`cursor-remote`](https://www.npmjs.com/package/cursor-remote) 仍为 zhoulei-source 维护。  
> 分叉特性摘要见 [FORK.md](./FORK.md)。

```
你: 帮我在 cursor-remote 里加一段日志
🤖: 🤔 思考中...（同一条消息会流式更新）
🤖: ✅ 任务完成（结果见上一条卡片消息）
    [飞书卡片] 任务结果 + 修改文件列表
    终端仍打印完整 Agent 输出
```

## 特性（本分叉相对上游）

| 能力 | 说明 |
|------|------|
| 飞书官方 SDK | 长连接、`im.message` 收发；完成态用 `messageCard.defaultCard` 或 JSON 2.0 **原生表格** |
| 展示适配 | `feishu-adapt`：Mermaid/HTML/代码引用处理；超长回复最多 **3 张卡片**分片 |
| MCP | 读取本机 `~/.cursor/mcp.json` 与项目 `.cursor/mcp.json`；飞书确认后传 `--approve-mcps` |
| 会话 | 按飞书 `chatId` 持久化 Agent session；`/new` 清空 |
| 队列 | 默认 **入队**（`FEISHU_TASK_POLICY=queue`）；`/cancel` / `/cancel all` / `/cancel task-xxx` |
| 工作区 | `/pwd`、任务 ack 与流式顶行显示目录；`/project` 绑定本会话；`@别名` / `/run` 单次路径 |
| 模式 | `/plan`、`/ask`、默认全能；`/model` 指定模型 |
| 多项目 | `PROJECT_ALIASES` + `@别名 任务`；`/run 路径 任务` |
| Windows | 推荐 `CURSOR_AGENT_NODE` + `CURSOR_AGENT_INDEX` 直连，避免 `.cmd` + shell 拆坏 prompt |

## 为什么需要它

Cursor Agent 很强，但通常要坐在电脑前。本工具用 IM 平台的 **WebSocket 长连接**（无需公网 IP、无需自建服务器）把消息转到本机 `cursor-agent`，结果再推回 IM。

- 代码与 Agent 会话都在**你的电脑**上执行，不经过第三方中转仓库
- 飞书支持**编辑同一条消息**，执行中可看到流式预览（纯文本，约 1500 字内）
- 完成态为**新发的交互卡片**（`sdk_card` 模式下不可把卡片更新成最终结果）

## 支持的 IM 平台

| 平台 | 状态 |
|------|------|
| 飞书 / Lark | ✅ |
| 钉钉 / 企业微信 / Slack 等 | 🔜 上游路线图，欢迎 PR |

## 快速开始

### 前置条件

- Node.js >= 18
- 本机已安装 **Cursor**，且能使用 `cursor-agent`（或配置 `CURSOR_AGENT_PATH`）
- 飞书开放平台**企业自建应用**（机器人 + 长连接事件）

### 方式 A：从源码运行（本分叉，推荐）

```powershell
git clone https://github.com/dure741/cursor-remote.git
cd cursor-remote
npm install
cp .env.example %USERPROFILE%\.cursor-remote\config.env
# 编辑 config.env，填写 FEISHU_APP_ID、FEISHU_APP_SECRET、DEFAULT_PROJECT_PATH 等

npm run build
npm run dev
# 或: npm start
```

配置目录：`~/.cursor-remote/config.env`（Windows：`%USERPROFILE%\.cursor-remote\config.env`）。

### 方式 B：npm 全局安装（上游包）

```bash
npm i -g @durui/cursor-remote
cursor-remote init
cursor-remote start
```

功能以 npm 发布版为准，**不一定包含**本仓库的 SDK 表格、MCP 确认、Windows node 启动等改动。

### 首次身份绑定

`ALLOWED_USER_IDS` 为空时，启动终端会显示 **6 位配对码**，在飞书里发给机器人即可绑定；之后仅该用户可使用。

```
========================================
  配对码: A3X9KM
  在飞书中发送此配对码完成身份绑定
========================================
```

成功日志示例：`飞书 WebSocket 长连接已启动`、`Cursor Remote 已就绪，等待消息...`。

## 飞书应用配置

1. 打开 [飞书开放平台](https://open.feishu.cn)，创建「企业自建应用」
2. 启用「机器人」
3. **事件与回调** → 接收方式：**使用长连接接收事件**
4. 订阅事件：`im.message.receive_v1`
5. 权限（至少）：`im:message`、`im:message:send_as_bot`、`im:chat`、**`im:resource`（下载图片/文件）**；使用交互卡片时按开放平台提示开通消息相关权限
6. 发布应用，获取 **App ID** / **App Secret** 写入 `config.env`
7. 把机器人拉进需要使用的群聊或单聊

## 在飞书里怎么用

### 直接发消息（最常用）

任意中文任务，默认在 `DEFAULT_PROJECT_PATH` 下执行，并尽量保持同一会话上下文（`/new` 可重置）。支持发送**图片**、**文件**、**富文本 post**（纯图也会触发任务，附件会下载到 `~/.cursor-remote/inbound/` 并写入 Agent prompt）。

```
重构一下登录表单校验
列出 src 目录结构
（也可直接发截图或文件）
```

### 指令一览

| 输入 | 说明 |
|------|------|
| 直接发文本 | 默认项目 + 全能模式（可改代码） |
| `@别名 描述` | 使用 `PROJECT_ALIASES` 中的项目 |
| `/run C:\path\to\proj 描述` | 指定目录（Windows 盘符路径） |
| `/run ~/proj 描述` | 指定目录（Unix 风格路径） |
| `/plan 描述` | 只规划，不改文件 |
| `/ask 描述` | 只问答 |
| `/model 模型名 描述` | 指定模型 |
| `/new` | 新会话（清除 Agent 上下文） |
| `/project` | 列出项目别名；`/project 别名` 绑定当前会话默认目录 |
| `/ping` | 桥接健康检查（版本、WS、工作区、队列） |
| `/pwd` | 当前工作区（绑定 / 默认 / 别名列表） |
| `/status` | 工作区、队列、会话与最近任务 |
| `/cancel` | 取消当前执行中的任务 |
| `/cancel all` | 取消当前并清空排队 |
| `/cancel task-xxx` | 取消指定任务 |
| `/mcp-revoke` | 撤销 MCP 确认（下次任务再询问） |
| `/help` | 帮助 |
| `确认` / `取消` | MCP 扩展能力确认流程 |

### MCP 扩展能力

首次执行任务前，机器人会列出将使用的 MCP（来自 `~/.cursor/mcp.json` 与当前项目 `.cursor/mcp.json`）。回复 **确认** 后，本会话后续任务会带 `--approve-mcps`（与在本机终端跑 Agent 时启用 MCP 类似）。

- 本机自用可设 `MCP_SKIP_CONFIRM=true`
- 飞书发 `/mcp-revoke` 可撤销确认

### 完成态消息形态

| `FEISHU_MSG_FORMAT` | 行为 |
|---------------------|------|
| `sdk_card`（默认） | 交互卡片；含 Markdown 表格时用 JSON 2.0 `table` 组件 |
| `md_post` | 富文本 `post` + `md`，可尝试更新同一条消息 |

流式阶段为**文本消息**预览；完成后为**新卡片**（及「思考中」那条改为短提示）。全文始终在**启动服务的终端**里打印。

## 配置说明

文件：`~/.cursor-remote/config.env`（参考 [.env.example](./.env.example)）

| 变量 | 说明 |
|------|------|
| `FEISHU_APP_ID` / `FEISHU_APP_SECRET` | 飞书应用凭证（必填） |
| `ALLOWED_USER_IDS` | 允许使用的 open_id；留空则配对码绑定 |
| `DEFAULT_PROJECT_PATH` | 默认工作目录 |
| `PROJECT_ALIASES` | 如 `remote=C:\path\to\cursor-remote` |
| `CURSOR_AGENT_PATH` | `agent.cmd` 或二进制路径 |
| `CURSOR_AGENT_NODE` / `CURSOR_AGENT_INDEX` | **Windows 推荐**：直连 node，避免 prompt 被 cmd 截断 |
| `CURSOR_MODEL` | 模型 ID，空则 CLI 默认 |
| `CURSOR_AGENT_MODE` | 空 / `plan` / `ask` |
| `MCP_SKIP_CONFIRM` | `true` 跳过飞书 MCP 确认 |
| `FEISHU_MSG_FORMAT` | `sdk_card` / `md_post` |
| `FEISHU_USE_RICH_POST` | 是否用富消息完成态 |
| `FEISHU_CARD_CHUNK_CHARS` | 单张卡片字符上限（默认 6500） |
| `FEISHU_CARD_SPLIT` / `FEISHU_CARD_SPLIT_MAX` | 超长分片连发（默认最多 3 张） |
| `FEISHU_AGENT_HINT` | 是否在 prompt 前加飞书格式提示（Windows 建议先 `false`） |
| `OUTPUT_MAX_LENGTH` | 流式/拼包参考长度 |
| `STREAM_PUSH_INTERVAL` | 流式更新间隔（ms） |
| `TASK_TIMEOUT` | 任务超时（ms） |
| `FEISHU_TASK_POLICY` | `queue`（默认）或 `preempt`（新消息顶掉旧任务） |
| `FEISHU_QUEUE_MAX` | 每会话排队上限（默认 10） |
| `FEISHU_SHOW_PROJECT_ON_TASK` | 任务 ack 是否展示工作区（默认 true） |
| `FEISHU_SHOW_FULL_PROJECT_PATH` | 是否展示绝对路径第二行 |
| `FEISHU_BLOCK_WIDE_DEFAULT` | 默认目录过宽时拦截直接发任务（默认 true） |
| `LOG_LEVEL` | 日志级别 |

## 架构（简要）

```
飞书用户 → WebSocket 长连接 → cursor-remote (本地)
              → 任务队列 / 会话 / MCP 确认
              → cursor-agent CLI (--workspace, --resume, --approve-mcps)
              → 项目目录
              → 飞书回复（文本流式 + 卡片完成态）
```

核心代码：`src/feishu/`（SDK 封装）、`src/executor/`（Agent 子进程）、`src/orchestrator/`（参数与工作目录）、`src/mcp/`（确认）、`src/session/`（会话落盘）。

## 开发与测试

```powershell
npm run dev      # tsx watch
npm run build    # tsc + postbuild
node scripts/test-feishu-adapt.mjs   # 需先 build
```

## 常见问题

### Windows：Agent 只收到「飞书回复」、没有我的任务？

1. 在 `config.env` 配置 `CURSOR_AGENT_NODE` 与 `CURSOR_AGENT_INDEX`（见 `.env.example` 注释）
2. 保持 `FEISHU_AGENT_HINT=false` 直至确认正常
3. 飞书发 `/new` 清会话后重试
4. 看日志里 `传给 Agent 的 prompt` 是否包含你的任务全文

### cursor-agent 找不到？

```powershell
# 常见路径
dir $env:LOCALAPPDATA\cursor-agent\agent.cmd
```

或在 `config.env` 设置 `CURSOR_AGENT_PATH`。

### 飞书收不到消息 / 机器人无反应？

- 应用已发布；事件为**长连接**；已订阅 `im.message.receive_v1`
- 机器人已加入对话；`ALLOWED_USER_IDS` 与发送者一致（或重新配对）
- 本机 `npm run dev` 进程在跑，日志有「已就绪，等待消息」

### 和上游 npm 包 `cursor-remote` 的关系？

- **`cursor-remote`**（无作用域）：上游 [zhoulei-source](https://www.npmjs.com/package/cursor-remote)
- **`@durui/cursor-remote`**：本仓库发布，含多模态入站、`/project`、`/ping` 等增强

### 后台常驻

```powershell
# 示例：pm2
pm2 start npm --name cursor-remote -- run start
```

## 上游与许可

- 上游：[zhoulei-source/cursor-remote](https://github.com/zhoulei-source/cursor-remote)
- 本分叉：[dure741/cursor-remote](https://github.com/dure741/cursor-remote)
- License: MIT
