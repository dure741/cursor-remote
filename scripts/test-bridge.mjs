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

console.log('test-bridge: all passed');
