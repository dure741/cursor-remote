import { homedir } from 'os';
import { getLogger } from '../utils/logger.js';
import type { AgentMode } from '../config.js';

export interface IParsedMessage {
  messageId: string;
  chatId: string;
  chatType: string;
  senderId: string;
  text: string;
  raw: unknown;
}

export interface IParsedCommand {
  type:
    | 'run'
    | 'status'
    | 'cancel'
    | 'help'
    | 'new'
    | 'mcp_revoke'
    | 'unknown';
  projectPath?: string;
  prompt?: string;
  taskId?: string;
  agentMode?: AgentMode;
  model?: string;
}

export function parseMessageEvent(data: Record<string, unknown>): IParsedMessage | null {
  const logger = getLogger();

  try {
    const message = data['message'] as Record<string, unknown> | undefined;
    const sender = data['sender'] as Record<string, unknown> | undefined;

    if (!message) {
      logger.warn({ data }, '消息事件缺少 message 字段');
      return null;
    }

    const messageType = message['message_type'] as string;
    if (messageType !== 'text') {
      logger.debug({ messageType }, '忽略非文本消息');
      return null;
    }

    const contentStr = message['content'] as string;
    let text = '';
    try {
      const content = JSON.parse(contentStr) as Record<string, string>;
      text = content['text'] ?? '';
    } catch {
      text = contentStr ?? '';
    }

    text = text.replace(/@_user_\d+/g, '').trim();

    const senderInfo = sender?.['sender_id'] as Record<string, string> | undefined;

    return {
      messageId: message['message_id'] as string,
      chatId: message['chat_id'] as string,
      chatType: message['chat_type'] as string,
      senderId: senderInfo?.['open_id'] ?? 'unknown',
      text,
      raw: data,
    };
  } catch (err) {
    logger.error({ err, data }, '解析消息事件失败');
    return null;
  }
}

export function parseCommand(text: string): IParsedCommand {
  const trimmed = text.trim();

  if (trimmed === '/help' || trimmed === '帮助') {
    return { type: 'help' };
  }

  if (trimmed === '/new' || trimmed === '新会话' || trimmed === '重置') {
    return { type: 'new' };
  }

  if (trimmed === '/mcp-revoke' || trimmed === '/撤销扩展确认') {
    return { type: 'mcp_revoke' };
  }

  const statusMatch = trimmed.match(/^\/status\s*(task-\S+)?$/);
  if (statusMatch) {
    return { type: 'status', taskId: statusMatch[1] };
  }

  const cancelMatch = trimmed.match(/^\/cancel\s+(task-\S+)$/);
  if (cancelMatch) {
    return { type: 'cancel', taskId: cancelMatch[1] };
  }

  const modelMatch = trimmed.match(/^\/model\s+(\S+)\s+(.+)$/s);
  if (modelMatch) {
    return { type: 'run', model: modelMatch[1], prompt: modelMatch[2].trim() };
  }

  const planMatch = trimmed.match(/^\/plan\s+(.+)$/s);
  if (planMatch) {
    return { type: 'run', agentMode: 'plan', prompt: planMatch[1].trim() };
  }

  const askMatch = trimmed.match(/^\/ask\s+(.+)$/s);
  if (askMatch) {
    return { type: 'run', agentMode: 'ask', prompt: askMatch[1].trim() };
  }

  const aliasMatch = trimmed.match(/^@(\w+)\s+(.+)$/s);
  if (aliasMatch) {
    return { type: 'run', projectPath: `@${aliasMatch[1]}`, prompt: aliasMatch[2].trim() };
  }

  const runWinMatch = trimmed.match(/^\/run\s+([A-Za-z]:\\[^\s]+)\s+(.+)$/s);
  if (runWinMatch) {
    return { type: 'run', projectPath: runWinMatch[1], prompt: runWinMatch[2].trim() };
  }

  const runMatch = trimmed.match(/^\/run\s+((?:~|\.{0,2})?\/\S+)\s+(.+)$/s);
  if (runMatch) {
    const projectPath = runMatch[1].replace(/^~/, homedir());
    return { type: 'run', projectPath, prompt: runMatch[2].trim() };
  }

  const runNoPathMatch = trimmed.match(/^\/run\s+(.+)$/s);
  if (runNoPathMatch) {
    return { type: 'run', prompt: runNoPathMatch[1].trim() };
  }

  if (trimmed.length > 0) {
    return { type: 'run', prompt: trimmed };
  }

  return { type: 'unknown' };
}

export function getHelpMessage(): string {
  return [
    '🤖 Cursor Agent 飞书助手',
    '',
    '直接发消息即可对话（全能模式：可改代码、跑命令）。',
    '首次使用会请你确认是否启用扩展能力（记忆、代码图谱等）。',
    '',
    '指令:',
    '• /new — 新会话',
    '• /plan 描述 — 只规划不改文件',
    '• /ask 描述 — 只问答',
    '• /model 模型名 描述 — 指定模型',
    '• @别名 描述 — 切换项目（PROJECT_ALIASES）',
    '• /run [路径] 描述 — 指定目录',
    '• /status — 会话与任务状态',
    '• /cancel task-xxx — 取消任务',
    '• /mcp-revoke — 撤销扩展确认（下次再确认）',
    '• /help — 本帮助',
    '',
    '确认扩展: 回复「确认」或「取消」',
  ].join('\n');
}
