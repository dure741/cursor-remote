import { homedir } from 'os';
import { getLogger } from '../utils/logger.js';
import type { AgentMode } from '../config.js';

export type IMessageResourceType = 'image' | 'file';

export interface IInboundAttachment {
  kind: IMessageResourceType;
  localPath: string;
  feishuKey?: string;
  fileName?: string;
  sizeBytes?: number;
}

export interface IParsedMessage {
  messageId: string;
  chatId: string;
  chatType: string;
  senderId: string;
  messageType: string;
  text: string;
  /** 待下载的资源（parse 阶段） */
  pendingResources: Array<{
    type: IMessageResourceType;
    fileKey: string;
    fileName?: string;
  }>;
  attachments: IInboundAttachment[];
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
    | 'ping'
    | 'project'
    | 'pwd'
    | 'unknown';
  projectPath?: string;
  prompt?: string;
  taskId?: string;
  /** cancel: current | all | task */
  cancelScope?: 'current' | 'all' | 'task';
  agentMode?: AgentMode;
  model?: string;
}

export interface IMessageEnvelope {
  messageId: string;
  chatId: string;
  chatType: string;
  senderId: string;
  messageType: string;
  text: string;
  pendingResources: IParsedMessage['pendingResources'];
  raw: unknown;
}

/** 解析飞书事件为信封（不下载资源） */
export function parseMessageEnvelope(data: Record<string, unknown>): IMessageEnvelope | null {
  const logger = getLogger();

  try {
    const message = data['message'] as Record<string, unknown> | undefined;
    const sender = data['sender'] as Record<string, unknown> | undefined;

    if (!message) {
      logger.warn({ data }, '消息事件缺少 message 字段');
      return null;
    }

    const messageType = (message['message_type'] as string) ?? 'unknown';
    const messageId = message['message_id'] as string;
    const chatId = message['chat_id'] as string;
    const chatType = message['chat_type'] as string;
    const contentStr = (message['content'] as string) ?? '';

    const senderInfo = sender?.['sender_id'] as Record<string, string> | undefined;
    const senderId = senderInfo?.['open_id'] ?? 'unknown';

    let text = '';
    const pendingResources: IMessageEnvelope['pendingResources'] = [];

    if (messageType === 'text') {
      text = parseTextContent(contentStr);
    } else if (messageType === 'image') {
      const img = parseJsonContent(contentStr);
      const key = img['image_key'] as string | undefined;
      if (key) pendingResources.push({ type: 'image', fileKey: key });
    } else if (messageType === 'file') {
      const file = parseJsonContent(contentStr);
      const key = file['file_key'] as string | undefined;
      const fileName = file['file_name'] as string | undefined;
      if (key) pendingResources.push({ type: 'file', fileKey: key, fileName });
    } else if (messageType === 'post') {
      const post = parsePostContent(contentStr, pendingResources);
      text = post.text;
    } else {
      return null;
    }

    text = text.replace(/@_user_\d+/g, '').trim();

    return {
      messageId,
      chatId,
      chatType,
      senderId,
      messageType,
      text,
      pendingResources,
      raw: data,
    };
  } catch (err) {
    logger.error({ err, data }, '解析消息事件失败');
    return null;
  }
}

export function envelopeToParsedMessage(
  envelope: IMessageEnvelope,
  attachments: IInboundAttachment[]
): IParsedMessage {
  return {
    messageId: envelope.messageId,
    chatId: envelope.chatId,
    chatType: envelope.chatType,
    senderId: envelope.senderId,
    messageType: envelope.messageType,
    text: envelope.text,
    pendingResources: [],
    attachments,
    raw: envelope.raw,
  };
}

export const DEFAULT_IMAGE_ONLY_PROMPT =
  '用户通过飞书发送了图片（无文字说明）。请查看下方附件路径中的图片，结合上下文完成用户可能的需求；若无法识别意图，请简要说明图片内容并询问下一步。';

export function buildPromptWithAttachments(
  text: string,
  attachments: IInboundAttachment[]
): string {
  const userText = text.trim();
  const paths = attachments.map((a) => a.localPath);
  const pathBlock = paths.map((p) => `- ${p}`).join('\n');

  if (!userText && attachments.length > 0) {
    return `${DEFAULT_IMAGE_ONLY_PROMPT}\n\n附件路径:\n${pathBlock}`;
  }

  if (attachments.length === 0) return userText;

  return `${userText}\n\n[飞书附件]\n${pathBlock}`;
}

function parseTextContent(contentStr: string): string {
  try {
    const content = JSON.parse(contentStr) as Record<string, string>;
    return content['text'] ?? '';
  } catch {
    return contentStr ?? '';
  }
}

function parseJsonContent(contentStr: string): Record<string, unknown> {
  try {
    return JSON.parse(contentStr) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function parsePostContent(
  contentStr: string,
  pendingResources: IMessageEnvelope['pendingResources']
): { text: string } {
  const parts: string[] = [];
  try {
    const post = JSON.parse(contentStr) as {
      title?: string;
      content?: Array<Array<Record<string, unknown>>>;
    };
    if (post.title) parts.push(post.title);

    for (const row of post.content ?? []) {
      for (const el of row) {
        const tag = el['tag'] as string | undefined;
        if (tag === 'text') {
          const t = el['text'] as string | undefined;
          if (t) parts.push(t);
        } else if (tag === 'a') {
          const t = el['text'] as string | undefined;
          const href = el['href'] as string | undefined;
          if (t) parts.push(href ? `${t} (${href})` : t);
        } else if (tag === 'img') {
          const key = el['image_key'] as string | undefined;
          if (key) pendingResources.push({ type: 'image', fileKey: key });
        }
      }
    }
  } catch {
    return { text: contentStr };
  }
  return { text: parts.join('\n').trim() };
}

export function parseCommand(text: string): IParsedCommand {
  const trimmed = text.trim();

  if (trimmed === '/help' || trimmed === '帮助') {
    return { type: 'help' };
  }

  if (trimmed === '/ping') {
    return { type: 'ping' };
  }

  if (trimmed === '/new' || trimmed === '新会话' || trimmed === '重置') {
    return { type: 'new' };
  }

  if (trimmed === '/mcp-revoke' || trimmed === '/撤销扩展确认') {
    return { type: 'mcp_revoke' };
  }

  const projectListMatch = trimmed.match(/^\/(?:project|项目)\s*$/);
  if (projectListMatch) {
    return { type: 'project' };
  }

  if (
    /^\/(?:pwd|where|cwd)$/i.test(trimmed) ||
    /^(?:当前目录|工作目录|在哪|现在在哪个目录)$/.test(trimmed)
  ) {
    return { type: 'pwd' };
  }

  const projectSetMatch = trimmed.match(/^\/(?:project|项目)\s+(\w+)\s*$/);
  if (projectSetMatch) {
    return { type: 'project', projectPath: `@${projectSetMatch[1]}` };
  }

  const switchMatch = trimmed.match(/^(?:切换到|切换|用)\s*(\w+)\s*(?:项目)?\s*$/);
  if (switchMatch) {
    return { type: 'project', projectPath: `@${switchMatch[1]}` };
  }

  const statusMatch = trimmed.match(/^\/status\s*(task-\S+)?$/);
  if (statusMatch) {
    return { type: 'status', taskId: statusMatch[1] };
  }

  const cancelAllMatch = trimmed.match(/^\/cancel\s+all$/i);
  if (cancelAllMatch) {
    return { type: 'cancel', cancelScope: 'all' };
  }

  if (trimmed === '/cancel' || trimmed === '取消') {
    return { type: 'cancel', cancelScope: 'current' };
  }

  const cancelMatch = trimmed.match(/^\/cancel\s+(task-\S+)$/);
  if (cancelMatch) {
    return { type: 'cancel', cancelScope: 'task', taskId: cancelMatch[1] };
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
    '支持发送图片、文件、富文本 post；纯图也会触发任务。',
    '首次使用会请你确认是否启用扩展能力（记忆、代码图谱等）。',
    '',
    '指令:',
    '• /new — 新会话',
    '• /plan 描述 — 只规划不改文件',
    '• /ask 描述 — 只问答',
    '• /model 模型名 描述 — 指定模型',
    '• @别名 描述 — 切换项目（PROJECT_ALIASES）',
    '• /project — 列出别名；/project 别名 — 绑定当前会话项目',
    '• /pwd — 查看当前工作区（下一条任务将在哪执行）',
    '• /run [路径] 描述 — 指定目录',
    '• /status — 会话与任务状态',
    '• /ping — 桥接健康检查',
    '• /cancel — 取消当前执行中的任务',
    '• /cancel all — 取消当前任务并清空排队',
    '• /cancel task-xxx — 取消指定任务',
    '• /mcp-revoke — 撤销扩展确认（下次再确认）',
    '• /help — 本帮助',
    '',
    '确认扩展: 回复「确认」或「取消」',
  ].join('\n');
}
