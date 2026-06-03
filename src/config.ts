import { config as dotenvConfig } from 'dotenv';
import { resolve, join } from 'path';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { homedir, platform } from 'os';
import type { FeishuMsgFormat } from './feishu/sdk-message.js';
import { parseMsgFormat } from './feishu/sdk-message.js';

const customEnvPath = process.env['DOTENV_CONFIG_PATH'];
const homeConfigPath = join(homedir(), '.cursor-remote', 'config.env');

if (customEnvPath && existsSync(customEnvPath)) {
  dotenvConfig({ path: customEnvPath });
} else if (existsSync(homeConfigPath)) {
  dotenvConfig({ path: homeConfigPath });
} else {
  dotenvConfig();
}

function requireEnv(key: string): string {
  const value = process.env[key];
  if (!value) {
    throw new Error(`缺少必要的环境变量: ${key}，请检查 .env 文件`);
  }
  return value;
}

function optionalEnv(key: string, defaultValue: string): string {
  return process.env[key] || defaultValue;
}

function optionalEnvNumber(key: string, defaultValue: number): number {
  const value = process.env[key];
  if (!value) return defaultValue;
  const parsed = Number(value);
  if (isNaN(parsed)) {
    throw new Error(`环境变量 ${key} 的值不是有效的数字: ${value}`);
  }
  return parsed;
}

function optionalEnvBool(key: string, defaultValue: boolean): boolean {
  const value = process.env[key];
  if (value === undefined || value === '') return defaultValue;
  return value === '1' || value.toLowerCase() === 'true' || value.toLowerCase() === 'yes';
}

/** 飞书应用配置 */
export interface IFeishuConfig {
  appId: string;
  appSecret: string;
  /** 入站附件保存目录 */
  inboundDir: string;
  /** 单附件最大字节 */
  maxAttachmentBytes: number;
  /** 允许的入站类型 */
  allowedInbound: Set<'image' | 'file' | 'post' | 'text'>;
  /** WS 重连最大退避毫秒 */
  wsReconnectMaxDelayMs: number;
  /** 首次连接等待超时毫秒 */
  wsConnectTimeoutMs: number;
  /** 连接健康检查间隔毫秒 */
  wsHealthCheckIntervalMs: number;
  /** 连续多少次不健康后重建连接 */
  wsUnhealthyThreshold: number;
  /** 完成态是否尝试回传 workspace 内图片 */
  replyImages: boolean;
  /** 最多回传图片张数 */
  replyImagesMax: number;
  /** 新任务策略：queue 入队 / preempt 新消息顶掉旧任务 */
  taskPolicy: 'queue' | 'preempt';
  /** 每会话排队上限（不含正在执行） */
  queueMax: number;
  /** 任务 ack 是否展示当前项目 */
  showProjectOnTask: boolean;
  /** 是否在 ack 中展示绝对路径第二行 */
  showFullProjectPath: boolean;
  /** 工作区过宽时是否拦截直接发任务 */
  blockWideDefaultProject: boolean;
}

export type AgentMode = '' | 'plan' | 'ask';

export type SandboxMode = '' | 'enabled' | 'disabled';

/** Cursor Agent 配置 */
export interface ICursorConfig {
  agentPath: string;
  defaultProjectPath: string;
  taskTimeout: number;
  /** 模型 ID，空则使用 CLI 默认 */
  model: string;
  /** 默认执行模式：空=全能改代码，plan/ask=只读 */
  agentMode: AgentMode;
  sandbox: SandboxMode;
  /** 用户确认后是否传 --approve-mcps */
  approveMcpsAfterConfirm: boolean;
  /** 跳过飞书确认（仅建议本机自用） */
  mcpSkipConfirm: boolean;
  /** 项目路径别名 alias=path,alias2=path2 */
  projectAliases: Record<string, string>;
  /** 飞书任务是否在 prompt 前注入格式提示 */
  feishuAgentHint: boolean;
  feishuAgentHintText: string;
}

/** 飞书展示与分片 */
export interface IFeishuDisplayConfig {
  /** 每张卡片正文上限（字符） */
  cardChunkChars: number;
  /** 超长时连发多张卡片 */
  cardSplit: boolean;
  /** 最多连发张数 */
  cardSplitMax: number;
  /** 调用 Agent 前注入飞书格式提示 */
  agentHint: boolean;
  /** 自定义提示前缀，空则用内置 */
  agentHintText: string;
}

/** 流式推送配置 */
export interface IStreamConfig {
  pushInterval: number;
  outputMaxLength: number;
  /** 完成态使用富消息（post md / 卡片） */
  useRichPost: boolean;
  /**
   * sdk_card：SDK messageCard.defaultCard（默认）
   * md_post：富文本 post + md（可 update 同条消息）
   */
  msgFormat: FeishuMsgFormat;
  /** 飞书卡片模板 ID（配置后用 replyByCard，变量 title/content） */
  cardTemplateId: string;
  feishu: IFeishuDisplayConfig;
}

export interface ILogConfig {
  level: string;
}

export interface ISecurityConfig {
  allowedUserIds: string[];
  /** 未授权用户是否回复提示 */
  replyOnUnauthorized: boolean;
}

export interface IBridgeMeta {
  version: string;
}

export interface IAppConfig {
  feishu: IFeishuConfig;
  cursor: ICursorConfig;
  stream: IStreamConfig;
  log: ILogConfig;
  security: ISecurityConfig;
  bridge: IBridgeMeta;
}

function parseAllowedInbound(raw: string): Set<'image' | 'file' | 'post' | 'text'> {
  const allowed = new Set<'image' | 'file' | 'post' | 'text'>();
  const parts = raw.split(',').map((s) => s.trim().toLowerCase());
  if (parts.length === 0 || parts.includes('all')) {
    allowed.add('text');
    allowed.add('image');
    allowed.add('file');
    allowed.add('post');
    return allowed;
  }
  for (const p of parts) {
    if (p === 'image' || p === 'file' || p === 'post' || p === 'text') {
      allowed.add(p);
    }
  }
  if (allowed.size === 0) {
    allowed.add('text');
    allowed.add('image');
    allowed.add('file');
    allowed.add('post');
  }
  return allowed;
}

function resolveCursorAgentPath(): string {
  const envPath = process.env['CURSOR_AGENT_PATH'];

  if (envPath) {
    const resolved = resolve(envPath);
    if (existsSync(resolved)) return resolved;
    throw new Error(`CURSOR_AGENT_PATH 指定的路径不存在: ${resolved}`);
  }

  if (platform() === 'win32') {
    const localAppData = process.env['LOCALAPPDATA'] ?? join(homedir(), 'AppData', 'Local');
    const winAgent = join(localAppData, 'cursor-agent', 'agent.cmd');
    if (existsSync(winAgent)) return winAgent;
  }

  const home = homedir();
  const defaultPath = resolve(home, '.local/bin/cursor-agent');
  if (existsSync(defaultPath)) return defaultPath;

  return 'cursor-agent';
}

function parseProjectAliases(raw: string): Record<string, string> {
  const aliases: Record<string, string> = {};
  if (!raw.trim()) return aliases;

  for (const part of raw.split(',')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const value = resolve(part.slice(eq + 1).trim());
    if (key && value) aliases[key] = value;
  }
  return aliases;
}

function parseTaskPolicy(raw: string): 'queue' | 'preempt' {
  return raw.trim().toLowerCase() === 'preempt' ? 'preempt' : 'queue';
}

export function loadConfig(): IAppConfig {
  const agentModeRaw = optionalEnv('CURSOR_AGENT_MODE', '').toLowerCase();
  const agentMode: AgentMode =
    agentModeRaw === 'plan' || agentModeRaw === 'ask' ? agentModeRaw : '';

  const sandboxRaw = optionalEnv('CURSOR_SANDBOX', '').toLowerCase();
  const sandbox: SandboxMode =
    sandboxRaw === 'enabled' || sandboxRaw === 'disabled' ? sandboxRaw : '';

  const maxMb = optionalEnvNumber('FEISHU_MAX_ATTACHMENT_MB', 10);

  const config: IAppConfig = {
    feishu: {
      appId: requireEnv('FEISHU_APP_ID'),
      appSecret: requireEnv('FEISHU_APP_SECRET'),
      inboundDir: optionalEnv('FEISHU_INBOUND_DIR', join(homedir(), '.cursor-remote', 'inbound')),
      maxAttachmentBytes: maxMb * 1024 * 1024,
      allowedInbound: parseAllowedInbound(optionalEnv('FEISHU_ALLOWED_INBOUND', 'image,file,post,text')),
      wsReconnectMaxDelayMs: optionalEnvNumber('WS_RECONNECT_MAX_DELAY_MS', 30_000),
      wsConnectTimeoutMs: optionalEnvNumber('WS_CONNECT_TIMEOUT_MS', 60_000),
      wsHealthCheckIntervalMs: optionalEnvNumber('WS_HEALTH_CHECK_INTERVAL_MS', 10_000),
      wsUnhealthyThreshold: optionalEnvNumber('WS_UNHEALTHY_THRESHOLD', 3),
      replyImages: optionalEnvBool('FEISHU_REPLY_IMAGES', false),
      replyImagesMax: optionalEnvNumber('FEISHU_REPLY_IMAGES_MAX', 3),
      taskPolicy: parseTaskPolicy(optionalEnv('FEISHU_TASK_POLICY', 'queue')),
      queueMax: optionalEnvNumber('FEISHU_QUEUE_MAX', 10),
      showProjectOnTask: optionalEnvBool('FEISHU_SHOW_PROJECT_ON_TASK', true),
      showFullProjectPath: optionalEnvBool('FEISHU_SHOW_FULL_PROJECT_PATH', false),
      blockWideDefaultProject: optionalEnvBool('FEISHU_BLOCK_WIDE_DEFAULT', true),
    },
    cursor: {
      agentPath: resolveCursorAgentPath(),
      defaultProjectPath: optionalEnv('DEFAULT_PROJECT_PATH', homedir()),
      taskTimeout: optionalEnvNumber('TASK_TIMEOUT', 600_000),
      model: optionalEnv('CURSOR_MODEL', ''),
      agentMode,
      sandbox,
      approveMcpsAfterConfirm: true,
      mcpSkipConfirm: optionalEnvBool('MCP_SKIP_CONFIRM', false),
      projectAliases: parseProjectAliases(optionalEnv('PROJECT_ALIASES', '')),
      feishuAgentHint: optionalEnvBool('FEISHU_AGENT_HINT', false),
      feishuAgentHintText: optionalEnv('FEISHU_AGENT_HINT_TEXT', ''),
    },
    stream: {
      pushInterval: optionalEnvNumber('STREAM_PUSH_INTERVAL', 3000),
      outputMaxLength: optionalEnvNumber('OUTPUT_MAX_LENGTH', 3000),
      useRichPost: optionalEnvBool('FEISHU_USE_RICH_POST', true),
      msgFormat: parseMsgFormat(optionalEnv('FEISHU_MSG_FORMAT', 'sdk_card')),
      cardTemplateId: optionalEnv('FEISHU_CARD_TEMPLATE_ID', ''),
      feishu: {
        cardChunkChars: optionalEnvNumber('FEISHU_CARD_CHUNK_CHARS', 6500),
        cardSplit: optionalEnvBool('FEISHU_CARD_SPLIT', true),
        cardSplitMax: optionalEnvNumber('FEISHU_CARD_SPLIT_MAX', 3),
        agentHint: optionalEnvBool('FEISHU_AGENT_HINT', true),
        agentHintText: optionalEnv('FEISHU_AGENT_HINT_TEXT', ''),
      },
    },
    log: {
      level: optionalEnv('LOG_LEVEL', 'info'),
    },
    security: {
      allowedUserIds: optionalEnv('ALLOWED_USER_IDS', '')
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean),
      replyOnUnauthorized: optionalEnvBool('REPLY_ON_UNAUTHORIZED', false),
    },
    bridge: {
      version: '1.2.0-bridge',
    },
  };

  if (!existsSync(config.cursor.defaultProjectPath)) {
    throw new Error(`DEFAULT_PROJECT_PATH 不存在: ${config.cursor.defaultProjectPath}`);
  }

  return config;
}

export function saveAllowedUserId(userId: string): void {
  const configPath =
    process.env['DOTENV_CONFIG_PATH'] || join(homedir(), '.cursor-remote', 'config.env');

  if (!existsSync(configPath)) return;

  let content = readFileSync(configPath, 'utf-8');

  if (/^ALLOWED_USER_IDS=/m.test(content)) {
    content = content.replace(/^ALLOWED_USER_IDS=.*$/m, `ALLOWED_USER_IDS=${userId}`);
  } else {
    content += `\nALLOWED_USER_IDS=${userId}\n`;
  }

  writeFileSync(configPath, content, 'utf-8');
}
