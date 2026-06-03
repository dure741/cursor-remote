# cursor-remote（本机分叉说明）

基于 [zhoulei-source/cursor-remote](https://github.com/zhoulei-source/cursor-remote) v1.1.2。

## 架构原则：飞书交给 SDK，我们只写业务

| 层 | 负责方 |
|----|--------|
| 长连接、鉴权、`im.message.*` | **`@larksuiteoapi/node-sdk`**（已依赖） |
| 消息卡片 JSON | **`lark.messageCard.defaultCard`**、**JSON 2.0 `table`** 或 **`replyByCard`** |
| Agent、MCP、会话、队列、飞书指令 | **本仓库** [`src/`](src/) |

不再维护自研 Markdown 解析器（已删除 `src/renderer/`）。展示适配见 [`src/feishu/feishu-adapt.ts`](src/feishu/feishu-adapt.ts)。

## 飞书消息（SDK）

| 配置 | 行为 |
|------|------|
| `FEISHU_MSG_FORMAT=sdk_card`（默认） | 无表格：`defaultCard`；有 GFM 表格：JSON 2.0 原生 `table` 组件 |
| `FEISHU_MSG_FORMAT=md_post` | 富文本 `post` + `md` 标签（约 10 行 JSON，因 SDK 未封装） |
| `FEISHU_CARD_TEMPLATE_ID` | `im.message.replyByCard` + `template_variable: { title, content }` |

| 展示优化 | 配置 |
|----------|------|
| 发送前适配 | Mermaid→说明、HTML 剥离、Cursor 行号代码块规范化 |
| 超长分片 | `FEISHU_CARD_SPLIT=true`，最多 `FEISHU_CARD_SPLIT_MAX` 张（默认 3） |
| Agent 格式提示 | `FEISHU_AGENT_HINT=true`，可选 `FEISHU_AGENT_HINT_TEXT` |

参考：[node-sdk README](https://github.com/larksuite/node-sdk)、[表格组件](https://open.feishu.cn/document/feishu-cards/card-json-v2-components/content-components/table)

## 残留限制

- 流式预览仍为纯文本（表格可能显示为管道符）；**完成态**才渲染原生表格。
- 单卡最多 5 个 table、每表分页约 5 行/页、最多 50 列；更大见终端。
- Mermaid / LaTeX 无法在飞书卡片内渲染。

## 其它能力

- Windows、`agent.cmd`、`--approve-mcps`、飞书扩展确认
- 多 `chatId` 队列（默认入队、可配置 preempt）、任务 ack、流式预览与工具进度
- 工作区：`/pwd`、会话绑定、`@别名` / `/run` 单次路径、执行中顶行目录
- `/plan`、`/ask`、`@别名`、`/project`、`/ping`、`/cancel` 等
- 入站图片/文件/post（`im.messageResource` 下载 → prompt）
- WS：SDK 内置 close→重连 + 桥接层健康检查（长时间不可用则整实例重建）；`npm test` 冒烟

## 自测

```powershell
npm test
```

## 启动

```powershell
npm run dev
```

配置：`%USERPROFILE%\.cursor-remote\config.env`

```env
FEISHU_MSG_FORMAT=sdk_card
FEISHU_USE_RICH_POST=true
FEISHU_AGENT_HINT=true
FEISHU_CARD_SPLIT=true
```
