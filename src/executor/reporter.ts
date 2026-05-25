import type { FeishuMessenger } from '../feishu/message.js';
import { adaptForFeishu, splitForFeishuCards } from '../feishu/feishu-adapt.js';
import type { IStreamConfig } from '../config.js';
import type { ITask } from '../task/types.js';
import { truncateOutput } from './stream-parser.js';
import { getLogger } from '../utils/logger.js';

export class StreamReporter {
  private messenger: FeishuMessenger;
  private streamConfig: IStreamConfig;
  private timers = new Map<string, ReturnType<typeof setInterval>>();
  private lastPushedLength = new Map<string, number>();
  private updateInFlight = new Map<string, boolean>();

  constructor(messenger: FeishuMessenger, streamConfig: IStreamConfig) {
    this.messenger = messenger;
    this.streamConfig = streamConfig;
  }

  async onTaskStart(task: ITask): Promise<void> {
    const logger = getLogger();
    try {
      const replyId = await this.messenger.replyText(task.source.messageId, '🤔 思考中...');
      if (replyId) task.statusMessageId = replyId;
      this.startPeriodicPush(task);
      logger.debug({ taskId: task.taskId, replyId }, '已回复初始消息');
    } catch (err) {
      logger.error({ err, taskId: task.taskId }, '回复初始消息失败');
    }
  }

  async onOutput(_task: ITask, _chunk: string): Promise<void> {}

  async onTaskComplete(task: ITask): Promise<void> {
    const logger = getLogger();
    this.stopPeriodicPush(task.taskId);

    try {
      const finalText = this.buildFinalText(task);
      await this.deliverFinal(task, finalText);

      const duration = (task.finishedAt ?? Date.now()) - (task.startedAt ?? task.createdAt);
      logger.info(
        {
          taskId: task.taskId,
          duration: `${(duration / 1000).toFixed(1)}s`,
          format: this.streamConfig.msgFormat,
        },
        '任务完成，结果已推送'
      );
      logger.info('── Agent 输出 ──────────────────────');
      console.log(task.output || '（无输出）');
      logger.info('───────────────────────────────────');
    } catch (err) {
      logger.error({ err, taskId: task.taskId }, '推送完成结果失败');
    }
  }

  async onTaskCancelled(task: ITask): Promise<void> {
    this.stopPeriodicPush(task.taskId);
    if (task.statusMessageId) {
      const duration = (task.finishedAt ?? Date.now()) - (task.startedAt ?? task.createdAt);
      await this.messenger.updateMessage(
        task.statusMessageId,
        `⏹️ 已取消 (${(duration / 1000).toFixed(1)}s)`
      );
    }
  }

  async onTaskError(task: ITask, error: Error): Promise<void> {
    this.stopPeriodicPush(task.taskId);
    const maxLen = this.streamConfig.outputMaxLength;
    const errorText = task.output
      ? truncateOutput(adaptForFeishu(task.output), maxLen)
      : `❌ 执行失败: ${error.message}`;
    if (task.statusMessageId) {
      await this.messenger.updateMessage(task.statusMessageId, `❌ ${errorText}`);
    } else {
      await this.messenger.sendText(task.source.chatId, `❌ ${errorText}`);
    }
  }

  private async deliverFinal(task: ITask, finalText: string): Promise<void> {
    if (!this.streamConfig.useRichPost) {
      if (task.statusMessageId) {
        await this.messenger.updateMessage(task.statusMessageId, finalText);
      }
      return;
    }

    const display = this.streamConfig.feishu;
    const adapted = adaptForFeishu(finalText, {
      singleCardMaxChars: display.cardSplit ? undefined : display.cardChunkChars,
    });

    const useSplit =
      display.cardSplit &&
      adapted.length > display.cardChunkChars &&
      (this.streamConfig.msgFormat === 'sdk_card' || !!this.streamConfig.cardTemplateId);

    // sdk_card / 模板：interactive 卡片，update 不支持 → 新发（可连发）
    if (this.streamConfig.msgFormat === 'sdk_card' || this.streamConfig.cardTemplateId) {
      let cardCount = 1;
      if (useSplit) {
        const chunks = splitForFeishuCards(adapted, {
          chunkChars: display.cardChunkChars,
          maxCards: display.cardSplitMax,
        });
        const parts = chunks.map((body, i) => ({
          title: `任务结果 (${i + 1}/${chunks.length})`,
          body,
        }));
        cardCount = await this.messenger.replyAgentResultSplit(task.source.messageId, parts);
      } else {
        await this.messenger.replyAgentResult(task.source.messageId, adapted, '任务结果');
      }

      if (task.statusMessageId) {
        const hint =
          cardCount > 1
            ? `✅ 任务完成（结果见上 ${cardCount} 条卡片消息）`
            : '✅ 任务完成（结果见上一条卡片消息）';
        await this.messenger.updateMessage(task.statusMessageId, hint);
      }
      return;
    }

    // md_post：可尝试更新同一条
    if (task.statusMessageId) {
      try {
        await this.messenger.updateAgentResult(task.statusMessageId, adapted, '任务结果');
        return;
      } catch {
        getLogger().warn({ taskId: task.taskId }, 'post 更新失败，改发新消息');
      }
    }
    await this.messenger.replyAgentResult(task.source.messageId, adapted, '任务结果');
  }

  private startPeriodicPush(task: ITask): void {
    this.lastPushedLength.set(task.taskId, 0);
    const timer = setInterval(async () => {
      if (this.updateInFlight.get(task.taskId)) return;
      const lastLen = this.lastPushedLength.get(task.taskId) ?? 0;
      if (task.output.length === lastLen) return;
      this.lastPushedLength.set(task.taskId, task.output.length);
      if (!task.statusMessageId) return;

      this.updateInFlight.set(task.taskId, true);
      try {
        await this.messenger.updateStreamPreview(
          task.statusMessageId,
          task.output,
          Math.min(this.streamConfig.outputMaxLength, 1500)
        );
      } catch (err) {
        getLogger().error({ err, taskId: task.taskId }, '流式更新失败');
      } finally {
        this.updateInFlight.set(task.taskId, false);
      }
    }, this.streamConfig.pushInterval);
    this.timers.set(task.taskId, timer);
  }

  private stopPeriodicPush(taskId: string): void {
    const timer = this.timers.get(taskId);
    if (timer) clearInterval(timer);
    this.timers.delete(taskId);
    this.lastPushedLength.delete(taskId);
    this.updateInFlight.delete(taskId);
  }

  private buildFinalText(task: ITask): string {
    const output = task.output
      ? truncateOutput(task.output, this.streamConfig.outputMaxLength)
      : '（无输出）';
    const duration = (task.finishedAt ?? Date.now()) - (task.startedAt ?? task.createdAt);
    const parts = [output];
    if (task.changedFiles.length > 0) {
      parts.push(`\n📝 修改文件: ${task.changedFiles.join(', ')}`);
    }
    parts.push(`\n✅ 完成 (${(duration / 1000).toFixed(1)}s)`);
    return parts.join('');
  }

  cleanup(): void {
    for (const [, timer] of this.timers) clearInterval(timer);
    this.timers.clear();
    this.lastPushedLength.clear();
    this.updateInFlight.clear();
  }
}
