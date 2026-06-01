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

  /** 启动长连接（带自动重连） */
  async start(): Promise<void> {
    this.stopped = false;
    await this.connectLoop();
  }

  private async connectLoop(): Promise<void> {
    const logger = getLogger();

    while (!this.stopped) {
      try {
        await this.startOnce();
        this.connected = true;
        this.reconnectAttempt = 0;
        logger.info('飞书 WebSocket 长连接已启动');
        return;
      } catch (err) {
        this.connected = false;
        if (this.stopped) break;

        this.reconnectAttempt += 1;
        const delay = Math.min(
          1000 * 2 ** Math.min(this.reconnectAttempt - 1, 5),
          this.config.wsReconnectMaxDelayMs
        );
        logger.error({ err, delayMs: delay, attempt: this.reconnectAttempt }, '飞书 WS 连接失败，将重试');
        await sleep(delay);
      }
    }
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
    });

    await this.wsClient.start({ eventDispatcher: dispatcher });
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
    this.wsClient = null;
    logger.info('飞书客户端已停止');
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
