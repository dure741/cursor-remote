/**
 * 桥接层单元冒烟（无需飞书凭证）
 * 用法: npm run build && node scripts/test-bridge.mjs
 */
import {
  parseMessageEnvelope,
  envelopeToParsedMessage,
  buildPromptWithAttachments,
  parseCommand,
} from '../dist/feishu/event-handler.js';
import { resolveProjectPath } from '../dist/orchestrator/resolve-project.js';
import { buildStreamPreviewText } from '../dist/feishu/stream-preview.js';
import { buildTaskAckLines, computeAheadCount } from '../dist/feishu/task-notify.js';
import { formatToolProgress } from '../dist/executor/stream-parser.js';

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

// text message
const textEv = {
  message: {
    message_id: 'om_text',
    chat_id: 'oc_test',
    chat_type: 'p2p',
    message_type: 'text',
    content: JSON.stringify({ text: 'hello @_user_1' }),
  },
  sender: { sender_id: { open_id: 'ou_test' } },
};
const textEnv = parseMessageEnvelope(textEv);
assert(textEnv?.text === 'hello', 'text parse');
const textMsg = envelopeToParsedMessage(textEnv, []);
assert(textMsg.text === 'hello', 'envelope to parsed');

// image message
const imgEv = {
  message: {
    message_id: 'om_img',
    chat_id: 'oc_test',
    chat_type: 'p2p',
    message_type: 'image',
    content: JSON.stringify({ image_key: 'img_abc' }),
  },
  sender: { sender_id: { open_id: 'ou_test' } },
};
const imgEnv = parseMessageEnvelope(imgEv);
assert(imgEnv?.pendingResources.length === 1, 'image key');
assert(imgEnv?.pendingResources[0].type === 'image', 'image type');

const imgPrompt = buildPromptWithAttachments('', [
  { kind: 'image', localPath: 'C:\\tmp\\a.png' },
]);
assert(imgPrompt.includes('C:\\tmp\\a.png'), 'image-only prompt');

// post with img
const postContent = JSON.stringify({
  title: 'T',
  content: [
    [{ tag: 'text', text: '说明' }],
    [{ tag: 'img', image_key: 'img_post' }],
  ],
});
const postEv = {
  message: {
    message_id: 'om_post',
    chat_id: 'oc_test',
    chat_type: 'p2p',
    message_type: 'post',
    content: postContent,
  },
  sender: { sender_id: { open_id: 'ou_test' } },
};
const postEnv = parseMessageEnvelope(postEv);
assert(postEnv?.text.includes('说明'), 'post text');
assert(postEnv?.pendingResources.some((r) => r.fileKey === 'img_post'), 'post img');

// commands
assert(parseCommand('/ping').type === 'ping', '/ping');
assert(parseCommand('/cancel').cancelScope === 'current', '/cancel current');
assert(parseCommand('/cancel all').cancelScope === 'all', '/cancel all');
assert(parseCommand('/cancel task-abc').taskId === 'task-abc', '/cancel task');
assert(parseCommand('/pwd').type === 'pwd', '/pwd');
assert(parseCommand('当前目录').type === 'pwd', 'pwd natural');

import { formatWorkspaceAckLine, classifyTaskWorkspace } from '../dist/session/workspace-display.js';
assert(parseCommand('/project').type === 'project', '/project list');
assert(parseCommand('/project foo').projectPath === '@foo', '/project set');
assert(parseCommand('切换到 bar').projectPath === '@bar', 'switch project');

// resolve with chat default
const cfg = {
  defaultProjectPath: process.cwd(),
  projectAliases: { demo: process.cwd() },
};
const r1 = resolveProjectPath(undefined, cfg, process.cwd());
assert(r1.projectPath === process.cwd(), 'chat default');

const r2 = resolveProjectPath('@demo', cfg);
assert(r2.alias === 'demo', 'alias resolve');

const toolHint = formatToolProgress({
  type: 'tool_use',
  name: 'Read',
  input: { path: 'src/index.ts' },
});
assert(toolHint?.includes('index.ts'), 'formatToolProgress');

const previewTask = {
  taskId: 'task-test',
  source: { messageId: 'm', chatId: 'c', chatType: 'p2p', senderId: 'u' },
  projectPath: process.cwd(),
  workspaceScope: 'session',
  workspaceAlias: 'demo',
  prompt: 'hi',
  status: 'running',
  createdAt: Date.now() - 5000,
  startedAt: Date.now() - 5000,
  output: 'hello world',
  changedFiles: ['src/a.ts'],
  progressHint: toolHint,
};
const preview = buildStreamPreviewText(previewTask, 500);
assert(preview.includes('正在读取'), 'stream preview tool hint');
assert(preview.includes('hello'), 'stream preview body');
assert(preview.startsWith('📁'), 'stream preview keeps workspace line');

const ackQueue = buildTaskAckLines({
  policy: 'queue',
  queueState: { isRunning: true, pendingCount: 1 },
  aheadCount: 2,
  attachments: [{ kind: 'image', localPath: 'C:\\tmp\\a.png' }],
  messageType: 'image',
  text: '',
  resolved: { projectPath: process.cwd(), alias: 'demo' },
  showProject: true,
  showFullProjectPath: false,
  workspace: {
    resolved: { projectPath: process.cwd(), alias: 'demo' },
    scope: 'session',
    hasSessionBinding: true,
  },
});
assert(ackQueue.some((l) => l.includes('队列')), 'queue ack');
assert(ackQueue.some((l) => l.includes('图片')), 'image ack');
assert(ackQueue.some((l) => l.includes('已绑定')), 'bound workspace ack');

assert(computeAheadCount({ isRunning: false, pendingCount: 2 }) === 2, 'ahead no run');
assert(computeAheadCount({ isRunning: true, pendingCount: 1 }) === 2, 'ahead with run');

const ackOnce = buildTaskAckLines({
  policy: 'queue',
  queueState: { isRunning: false, pendingCount: 0 },
  aheadCount: 0,
  attachments: [],
  messageType: 'text',
  text: 'hi',
  resolved: { projectPath: 'C:\\tmp\\once' },
  showProject: true,
  showFullProjectPath: false,
  workspace: {
    resolved: { projectPath: 'C:\\tmp\\once' },
    scope: 'once',
    hasSessionBinding: true,
  },
  stickyWorkspace: {
    resolved: { projectPath: process.cwd(), alias: 'demo' },
    scope: 'session',
    hasSessionBinding: true,
  },
});
assert(ackOnce.some((l) => l.includes('本条单次')), 'once workspace ack');
assert(ackOnce.some((l) => l.includes('下一条仍用')), 'sticky hint');

const wsLine = formatWorkspaceAckLine({
  resolved: { projectPath: process.cwd(), alias: 'demo' },
  scope: 'session',
  hasSessionBinding: true,
}, false);
assert(wsLine.includes('已绑定'), 'workspace line');

console.log('test-bridge: all passed');
