import type { Client } from '@larksuiteoapi/node-sdk';
import type { IFeishuDisplayConfig } from '../config.js';
import { getLogger } from '../utils/logger.js';
import { adaptForFeishu } from './feishu-adapt.js';
import {
  buildMdPostContent,
  buildSdkCardContent,
  prepareAgentText,
  type FeishuMsgFormat,
} from './sdk-message.js';

export interface IFeishuMessengerOptions {
  /**
   * sdk_card：SDK messageCard.defaultCard（默认）
   * md_post：富文本 post + md 标签（可 update 同一条消息）
   */
  msgFormat?: FeishuMsgFormat;
  /** 若配置，完成态用 createByCard + 模板变量 */
  cardTemplateId?: string;
  feishuDisplay?: IFeishuDisplayConfig;
}

const CARD_SPLIT_DELAY_MS = 400;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 飞书 IM — 发送/更新均走官方 SDK，本模块只做薄封装 */
export class FeishuMessenger {
  private client: Client;
  private msgFormat: FeishuMsgFormat;
  private cardTemplateId?: string;
  private feishuDisplay: IFeishuDisplayConfig;

  constructor(client: Client, options?: IFeishuMessengerOptions) {
    this.client = client;
    this.msgFormat = options?.msgFormat ?? 'sdk_card';
    this.cardTemplateId = options?.cardTemplateId;
    this.feishuDisplay = options?.feishuDisplay ?? {
      cardChunkChars: 6500,
      cardSplit: true,
      cardSplitMax: 3,
      agentHint: true,
      agentHintText: '',
    };
  }

  async sendText(chatId: string, text: string): Promise<string | undefined> {
    return this.create(chatId, 'text', JSON.stringify({ text }));
  }

  async replyText(messageId: string, text: string): Promise<string | undefined> {
    return this.reply(messageId, 'text', JSON.stringify({ text }));
  }

  async replyImage(messageId: string, imageKey: string): Promise<string | undefined> {
    return this.reply(messageId, 'image', JSON.stringify({ image_key: imageKey }));
  }

  /** 流式：text 消息（走 adapt，仍可能含管道符表格） */
  async updateStreamPreview(messageId: string, markdown: string, maxLen: number): Promise<void> {
    const body = adaptForFeishu(markdown);
    const slice = body.length > maxLen ? body.slice(0, maxLen) + '…' : body;
    await this.patch(messageId, 'text', JSON.stringify({ text: `${slice}\n\n⏳ 执行中…` }));
  }

  /** 任务完成：SDK 卡片或 post+md（单条） */
  async replyAgentResult(
    messageId: string,
    markdown: string,
    title = '任务结果'
  ): Promise<string | undefined> {
    if (this.cardTemplateId) {
      return this.replyByTemplate(messageId, markdown, title);
    }

    if (this.msgFormat === 'md_post') {
      const content = buildMdPostContent(title, markdown);
      return this.reply(messageId, 'post', content);
    }

    const content = buildSdkCardContent(title, markdown);
    try {
      return await this.reply(messageId, 'interactive', content);
    } catch (err) {
      const logger = getLogger();
      logger.warn({ err, title }, 'interactive 卡片发送失败，回退 defaultCard');
      const fallback = buildSdkCardContent(title, markdown, { forceDefaultCard: true });
      return this.reply(messageId, 'interactive', fallback);
    }
  }

  /**
   * 超长分片：连发最多 N 张卡片；返回发送条数
   * @param replyToMessageId 首条 reply 的目标；后续 reply 链接到上一张卡片
   */
  async replyAgentResultSplit(
    replyToMessageId: string,
    parts: Array<{ title: string; body: string }>
  ): Promise<number> {
    if (parts.length === 0) return 0;

    let targetId = replyToMessageId;
    let sent = 0;

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      let replyId: string | undefined;
      try {
        replyId = await this.replyAgentResult(targetId, part.body, part.title);
      } catch (err) {
        getLogger().error({ err, part: i + 1 }, '分片卡片发送失败');
        throw err;
      }
      sent++;
      if (replyId) targetId = replyId;
      if (i < parts.length - 1) await sleep(CARD_SPLIT_DELAY_MS);
    }
    return sent;
  }

  /**
   * 尝试更新同一条消息为最终结果（仅 md_post 可靠；sdk_card 请用 replyAgentResult）
   */
  async updateAgentResult(messageId: string, markdown: string, title = '任务结果'): Promise<void> {
    if (this.msgFormat !== 'md_post') {
      throw new Error('sdk_card 不支持 update，请使用 replyAgentResult');
    }
    const content = buildMdPostContent(title, markdown);
    await this.patch(messageId, 'post', content);
  }

  async updateMessage(messageId: string, text: string): Promise<void> {
    await this.patch(messageId, 'text', JSON.stringify({ text }));
  }

  getFeishuDisplay(): IFeishuDisplayConfig {
    return this.feishuDisplay;
  }

  private async replyByTemplate(
    messageId: string,
    markdown: string,
    title: string
  ): Promise<string | undefined> {
    const logger = getLogger();
    const res = await this.client.im.message.replyByCard({
      path: { message_id: messageId },
      data: {
        template_id: this.cardTemplateId!,
        template_variable: {
          title,
          content: prepareAgentText(markdown),
        },
      },
    });
    const replyId = (res?.data?.message_id as string) ?? undefined;
    logger.debug({ messageId, replyId, templateId: this.cardTemplateId }, 'SDK 模板卡片回复');
    return replyId;
  }

  private async create(
    chatId: string,
    msgType: string,
    content: string
  ): Promise<string | undefined> {
    const res = await this.client.im.message.create({
      params: { receive_id_type: 'chat_id' },
      data: { receive_id: chatId, msg_type: msgType, content },
    });
    return (res?.data?.message_id as string) ?? undefined;
  }

  private async reply(
    messageId: string,
    msgType: string,
    content: string
  ): Promise<string | undefined> {
    const logger = getLogger();
    try {
      const res = await this.client.im.message.reply({
        path: { message_id: messageId },
        data: { msg_type: msgType, content },
      });
      const replyId = (res?.data?.message_id as string) ?? undefined;
      logger.debug({ messageId, replyId, msgType }, 'SDK 回复成功');
      return replyId;
    } catch (err) {
      logger.error({ err, messageId, msgType, contentLen: content.length }, 'SDK 回复失败');
      throw err;
    }
  }

  private async patch(messageId: string, msgType: string, content: string): Promise<void> {
    const logger = getLogger();
    try {
      await this.client.im.message.update({
        path: { message_id: messageId },
        data: { msg_type: msgType, content },
      });
      logger.debug({ messageId, msgType }, 'SDK 更新成功');
    } catch (err) {
      logger.error({ err, messageId, msgType }, 'SDK 更新失败');
      throw err;
    }
  }
}
