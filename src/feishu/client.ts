import { Client, EventDispatcher, WSClient } from '@larksuiteoapi/node-sdk';
import type { IFeishuConfig, IFeishuDisplayConfig } from '../config.js';
import type { FeishuMsgFormat } from './sdk-message.js';
import { getLogger } from '../utils/logger.js';
import { FeishuMessenger } from './message.js';
import {
  envelopeToParsedMessage,
  parseMessageEnvelope,
  type IInboundAttachment,
  type IParsedMessage,
} from './event-handler.js';
import { FeishuMediaDownloader } from './media.js';

export type MessageHandler = (message: IParsedMessage) => Promise<void>;

/** SDK WSClient 未导出实例类型，仅用于健康检查 */
interface IWSClientRuntime {
  wsConfig: { getWSInstance: () => { readyState: number } | null | undefined };
  isConnecting: boolean;
  getReconnectInfo: () => { lastConnectTime: number; nextConnectTime: number };
  close: (params?: { force?: boolean }) => void;
}

const WS_OPEN = 1;

/** 飞书长连接客户端 */
export class FeishuClient {
  private config: IFeishuConfig;
  private client: Client;
  private wsClient: WSClient | null = null;
  private messenger: FeishuMessenger;
  private media: FeishuMediaDownloader;
  private messageHandler: MessageHandler | null = null;
  private stopped = false;
  private connected = false;
  private reconnectAttempt = 0;
  private firstConnectResolve: (() => void) | null = null;

  constructor(config: IFeishuConfig) {
    this.config = config;
    this.client = new Client({
      appId: config.appId,
      appSecret: config.appSecret,
    });
    this.messenger = new FeishuMessenger(this.client);
    this.media = new FeishuMediaDownloader(
      this.client,
      config.inboundDir,
      config.maxAttachmentBytes
    );
  }

  getClient(): Client {
    return this.client;
  }

  isConnected(): boolean {
    return this.connected;
  }

  /** 获取消息发送器（可按渲染模式创建新实例） */
  getMessenger(options?: {
    msgFormat?: FeishuMsgFormat;
    cardTemplateId?: string;
    feishuDisplay?: IFeishuDisplayConfig;
  }): FeishuMessenger {
    if (options) {
      return new FeishuMessenger(this.client, options);
    }
    return this.messenger;
  }

  /** 注册消息处理回调 */
  onMessage(handler: MessageHandler): void {
    this.messageHandler = handler;
  }

  /**
   * 启动长连接：等待首次连上后返回；后台持续监控，断线或 SDK 放弃重连时整实例重建。
   */
  async start(): Promise<void> {
    this.stopped = false;
    const firstReady = new Promise<void>((resolve) => {
      this.firstConnectResolve = resolve;
    });

    void this.connectLoop();

    await firstReady;
  }

  private async connectLoop(): Promise<void> {
    const logger = getLogger();

    while (!this.stopped) {
      try {
        await this.startOnce();
        await this.waitForWsOpen(this.config.wsConnectTimeoutMs);
        this.connected = true;
        this.reconnectAttempt = 0;
        logger.info('飞书 WebSocket 长连接已启动');

        if (this.firstConnectResolve) {
          this.firstConnectResolve();
          this.firstConnectResolve = null;
        }

        await this.monitorConnection();
      } catch (err) {
        this.connected = false;
        if (this.stopped) break;

        this.reconnectAttempt += 1;
        const delay = this.reconnectDelayMs();
        logger.error(
          { err, delayMs: delay, attempt: this.reconnectAttempt },
          '飞书 WS 会话结束或连接失败，将重建连接'
        );
        await sleep(delay);
      } finally {
        this.connected = false;
        this.teardownWs();
      }
    }
  }

  private reconnectDelayMs(): number {
    return Math.min(
      1000 * 2 ** Math.min(Math.max(this.reconnectAttempt - 1, 0), 5),
      this.config.wsReconnectMaxDelayMs
    );
  }

  private async startOnce(): Promise<void> {
    const logger = getLogger();

    const dispatcher = new EventDispatcher({}).register({
      'im.message.receive_v1': async (data: unknown) => {
        logger.debug({ data }, '收到飞书消息事件');
        await this.handleIncoming(data as Record<string, unknown>);
      },
    });

    this.wsClient = new WSClient({
      appId: this.config.appId,
      appSecret: this.config.appSecret,
      loggerLevel: 2,
      autoReconnect: true,
    });

    await this.wsClient.start({ eventDispatcher: dispatcher });
  }

  /** 等待底层 WebSocket 进入 OPEN（SDK start 为异步，不 await 内层连接） */
  private async waitForWsOpen(timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (this.stopped) throw new Error('客户端已停止');
      if (this.getWsReadyState() === WS_OPEN) return;
      await sleep(250);
    }
    throw new Error('飞书 WebSocket 连接超时');
  }

  /**
   * 监控连接健康：SDK 内置 reConnect 处理单次 close；
   * 若长时间非 OPEN 且 SDK 未在连接，则退出由外层 connectLoop 整实例重建。
   */
  private async monitorConnection(): Promise<void> {
    const logger = getLogger();
    let unhealthyStreak = 0;
    const interval = this.config.wsHealthCheckIntervalMs;
    const threshold = this.config.wsUnhealthyThreshold;

    while (!this.stopped) {
      await sleep(interval);
      if (this.stopped) return;

      const readyState = this.getWsReadyState();
      const runtime = this.getWsRuntime();

      if (readyState === WS_OPEN) {
        if (!this.connected) {
          logger.info('飞书 WebSocket 已恢复');
        }
        unhealthyStreak = 0;
        this.connected = true;
        continue;
      }

      if (runtime?.isConnecting) {
        unhealthyStreak = 0;
        this.connected = false;
        logger.debug({ readyState }, '飞书 WS 重连中（SDK）');
        continue;
      }

      unhealthyStreak += 1;
      this.connected = false;
      logger.warn(
        { readyState, unhealthyStreak, threshold },
        '飞书 WS 未就绪'
      );

      if (unhealthyStreak >= threshold) {
        logger.error('飞书 WS 长时间不可用，将重建连接');
        return;
      }
    }
  }

  private getWsRuntime(): IWSClientRuntime | null {
    return (this.wsClient as unknown as IWSClientRuntime) ?? null;
  }

  private getWsReadyState(): number | undefined {
    return this.getWsRuntime()?.wsConfig.getWSInstance()?.readyState;
  }

  private teardownWs(): void {
    const logger = getLogger();
    if (!this.wsClient) return;
    try {
      this.getWsRuntime()?.close({ force: true });
    } catch (err) {
      logger.debug({ err }, '关闭 WS 时异常（可忽略）');
    }
    this.wsClient = null;
  }

  private async handleIncoming(data: Record<string, unknown>): Promise<void> {
    const logger = getLogger();
    const envelope = parseMessageEnvelope(data);
    if (!envelope) {
      const msg = data['message'] as Record<string, unknown> | undefined;
      const mid = msg?.['message_id'] as string | undefined;
      if (mid) {
        await this.messenger.replyText(
          mid,
          '暂不支持该消息类型。请发送文字、图片、文件或富文本 post，或输入 /help。'
        );
      }
      return;
    }

    const typeKey = envelope.messageType as 'text' | 'image' | 'file' | 'post';
    if (!this.config.allowedInbound.has(typeKey)) {
      logger.debug({ messageType: envelope.messageType }, '入站类型被配置禁用');
      await this.messenger.replyText(
        envelope.messageId,
        `当前配置未启用「${envelope.messageType}」类型入站消息。`
      );
      return;
    }

    let attachments: IInboundAttachment[] = [];
    if (envelope.pendingResources.length > 0) {
      try {
        attachments = await this.media.downloadAll(
          envelope.messageId,
          envelope.chatId,
          envelope.pendingResources
        );
      } catch (err) {
        logger.error({ err, messageId: envelope.messageId }, '附件下载失败');
        await this.messenger.replyText(
          envelope.messageId,
          `附件下载失败: ${err instanceof Error ? err.message : String(err)}`
        );
        return;
      }
    }

    const parsed = envelopeToParsedMessage(envelope, attachments);

    logger.info(
      {
        messageId: parsed.messageId,
        chatId: parsed.chatId,
        messageType: parsed.messageType,
        text: parsed.text.slice(0, 100),
        attachments: parsed.attachments.length,
      },
      '解析消息成功'
    );

    if (this.messageHandler) {
      try {
        await this.messageHandler(parsed);
      } catch (err) {
        logger.error({ err, messageId: parsed.messageId }, '消息处理异常');
      }
    }
  }

  /** 停止连接 */
  stop(): void {
    const logger = getLogger();
    this.stopped = true;
    this.connected = false;
    this.firstConnectResolve = null;
    this.teardownWs();
    logger.info('飞书客户端已停止');
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
