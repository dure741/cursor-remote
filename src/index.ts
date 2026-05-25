import { loadConfig, saveAllowedUserId } from './config.js';
import { nanoid } from 'nanoid';
import { createLogger, getLogger } from './utils/logger.js';
import { FeishuClient } from './feishu/client.js';
import { parseCommand, getHelpMessage } from './feishu/event-handler.js';
import type { IParsedMessage } from './feishu/event-handler.js';
import { TaskManager } from './task/manager.js';
import { CursorAgentExecutor } from './executor/cursor-agent.js';
import { StreamReporter } from './executor/reporter.js';
import { SessionStore } from './session/store.js';
import { McpConfirmHandler } from './mcp/confirm-handler.js';
import { resolveProjectPath } from './orchestrator/resolve-project.js';

async function main(): Promise<void> {
  const config = loadConfig();

  createLogger(config.log.level);
  const logger = getLogger();

  logger.info('========================================');
  logger.info('  Cursor Remote 启动中...');
  logger.info('========================================');
  logger.info({ cursorAgent: config.cursor.agentPath }, 'Cursor Agent 路径');
  logger.info({ defaultProject: config.cursor.defaultProjectPath }, '默认项目路径');

  const feishuClient = new FeishuClient(config.feishu);
  const messenger = feishuClient.getMessenger({
    msgFormat: config.stream.msgFormat,
    cardTemplateId: config.stream.cardTemplateId || undefined,
    feishuDisplay: config.stream.feishu,
  });
  const reporter = new StreamReporter(messenger, config.stream);
  const sessionStore = new SessionStore();
  const mcpConfirm = new McpConfirmHandler();

  const executors = new Map<string, CursorAgentExecutor>();
  const getExecutor = (chatId: string): CursorAgentExecutor => {
    let ex = executors.get(chatId);
    if (!ex) {
      ex = new CursorAgentExecutor(config.cursor);
      executors.set(chatId, ex);
    }
    return ex;
  };

  const taskManager = new TaskManager({
    onStart: async (task) => reporter.onTaskStart(task),
    onOutput: async (task, chunk) => reporter.onOutput(task, chunk),
    onComplete: async (task) => reporter.onTaskComplete(task),
    onError: async (task, error) => {
      sessionStore.delete(task.source.chatId);
      await reporter.onTaskError(task, error);
    },
    onCancelled: async (task) => reporter.onTaskCancelled(task),
  });

  async function runTask(
    message: IParsedMessage,
    projectPath: string,
    prompt: string,
    options?: { agentMode?: '' | 'plan' | 'ask'; model?: string }
  ): Promise<void> {
    const mcpApproved = mcpConfirm.isApproved(message.chatId, config.cursor);

    const runningTaskId = taskManager.cancelChatTasks(message.chatId);
    if (runningTaskId) {
      getExecutor(message.chatId).killActive();
      logger.info({ chatId: message.chatId, cancelledTaskId: runningTaskId }, '新消息到达，已终止旧任务');
    }

    await taskManager.createTask(
      {
        messageId: message.messageId,
        chatId: message.chatId,
        chatType: message.chatType,
        senderId: message.senderId,
      },
      projectPath,
      prompt,
      {
        agentMode: options?.agentMode,
        model: options?.model,
        mcpApproved,
      }
    );
  }

  taskManager.setExecutor(async (task) => {
    const feishuChatId = task.source.chatId;
    const executor = getExecutor(feishuChatId);

    const existingSession = sessionStore.get(feishuChatId, task.projectPath);
    const resumeSessionId = existingSession?.agentSessionId;

    if (resumeSessionId) {
      logger.info(
        { feishuChatId, resumeSessionId, turns: existingSession.turns },
        '恢复已有会话'
      );
    } else {
      logger.info({ feishuChatId }, '创建新会话');
    }

    const result = await executor.execute(
      task,
      {
        onOutput: async (t, chunk) => reporter.onOutput(t, chunk),
        onComplete: async (t) => reporter.onTaskComplete(t),
        onError: async (t, err) => reporter.onTaskError(t, err),
      },
      resumeSessionId
    );

    if (result.sessionId) {
      sessionStore.set(feishuChatId, result.sessionId, task.projectPath);
      logger.debug({ feishuChatId, agentSessionId: result.sessionId }, '会话已保存');
    }
  });

  const allowedUserIds = new Set(config.security.allowedUserIds);
  let pairingCode: string | null = null;

  if (allowedUserIds.size > 0) {
    logger.info({ allowedUserIds: [...allowedUserIds] }, '已启用用户白名单');
  } else {
    pairingCode = nanoid(6).toUpperCase();
    logger.info('========================================');
    logger.info(`  配对码: ${pairingCode}`);
    logger.info('  在飞书中发送此配对码完成身份绑定');
    logger.info('========================================');
  }

  feishuClient.onMessage(async (message: IParsedMessage) => {
    logger.info(
      { senderId: message.senderId, chatId: message.chatId, text: message.text.slice(0, 100) },
      '收到消息'
    );

    if (pairingCode && message.text.trim() === pairingCode) {
      allowedUserIds.add(message.senderId);
      pairingCode = null;
      try {
        saveAllowedUserId(message.senderId);
        logger.info({ senderId: message.senderId }, '用户配对成功，已写入配置');
        await messenger.replyText(
          message.messageId,
          '✅ 配对成功！已绑定你的身份，只有你可以使用此机器人。'
        );
      } catch (err) {
        logger.error({ err }, '保存配对信息失败');
        await messenger.replyText(
          message.messageId,
          '配对成功，但写入配置文件失败，请手动配置 ALLOWED_USER_IDS'
        );
      }
      return;
    }

    if (allowedUserIds.size > 0 && !allowedUserIds.has(message.senderId)) {
      logger.warn({ senderId: message.senderId }, '未授权用户，已忽略');
      return;
    }

    if (mcpConfirm.hasPending(message.chatId)) {
      const action = mcpConfirm.parseConfirmReply(message.text);
      if (action === 'confirm') {
        mcpConfirm.approve(message.chatId);
        const pending = mcpConfirm.takePending(message.chatId);
        if (pending) {
          await messenger.replyText(message.messageId, '✅ 已确认，开始执行任务…');
          await runTask(
            { ...message, messageId: pending.source.messageId },
            pending.projectPath,
            pending.prompt,
            { agentMode: pending.agentMode, model: pending.model }
          );
        } else {
          await messenger.replyText(message.messageId, '✅ 已确认，请重新发送你的任务。');
        }
        return;
      }
      if (action === 'cancel') {
        mcpConfirm.takePending(message.chatId);
        await messenger.replyText(message.messageId, '已取消，未启用扩展能力。');
        return;
      }
    }

    if (!mcpConfirm.hasPending(message.chatId)) {
      const quickConfirm = mcpConfirm.parseConfirmReply(message.text);
      if (
        quickConfirm === 'confirm' &&
        mcpConfirm.needsConfirm(message.chatId, config.cursor)
      ) {
        mcpConfirm.approve(message.chatId);
        await messenger.replyText(
          message.messageId,
          '✅ 本会话已确认扩展能力，请发送你的任务。'
        );
        return;
      }
    }

    const command = parseCommand(message.text);

    switch (command.type) {
      case 'help': {
        await messenger.replyText(message.messageId, getHelpMessage());
        break;
      }

      case 'new': {
        const deleted = sessionStore.delete(message.chatId);
        await messenger.replyText(
          message.messageId,
          deleted ? '已开启新会话，之前的上下文已清除。' : '当前没有活跃会话，直接发消息即可开始。'
        );
        break;
      }

      case 'mcp_revoke': {
        mcpConfirm.revoke(message.chatId);
        await messenger.replyText(message.messageId, '已撤销扩展确认，下次执行任务前会再次询问。');
        break;
      }

      case 'run': {
        try {
          const resolved = resolveProjectPath(command.projectPath, config.cursor);
          const prompt = command.prompt ?? '';

          if (!prompt) {
            await messenger.replyText(message.messageId, '请输入任务描述');
            return;
          }

          if (mcpConfirm.needsConfirm(message.chatId, config.cursor)) {
            mcpConfirm.setPending(message.chatId, {
              source: {
                messageId: message.messageId,
                chatId: message.chatId,
                chatType: message.chatType,
                senderId: message.senderId,
              },
              projectPath: resolved.projectPath,
              prompt,
              agentMode: command.agentMode,
              model: command.model,
            });
            await messenger.replyText(
              message.messageId,
              mcpConfirm.buildConfirmPrompt(config.cursor, resolved.projectPath)
            );
            return;
          }

          await runTask(message, resolved.projectPath, prompt, {
            agentMode: command.agentMode,
            model: command.model,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          await messenger.replyText(message.messageId, `❌ ${msg}`);
        }
        break;
      }

      case 'status': {
        const sessionInfo = sessionStore.getInfo(message.chatId);
        const task = command.taskId
          ? taskManager.getTask(command.taskId)
          : taskManager.getRecentTask();

        const parts: string[] = [];
        parts.push(
          mcpConfirm.isApproved(message.chatId, config.cursor)
            ? '扩展能力: 已确认'
            : '扩展能力: 待确认（发任务时会提示）'
        );

        if (sessionInfo) {
          parts.push(sessionInfo);
        } else {
          parts.push('当前无活跃会话');
        }

        if (task) {
          const duration = task.finishedAt
            ? task.finishedAt - (task.startedAt ?? task.createdAt)
            : task.startedAt
              ? Date.now() - task.startedAt
              : 0;
          parts.push(
            `\n最近任务: ${task.status}${duration > 0 ? ` (${(duration / 1000).toFixed(1)}s)` : ''}`
          );
        }

        await messenger.replyText(message.messageId, parts.join('\n'));
        break;
      }

      case 'cancel': {
        if (!command.taskId) {
          await messenger.replyText(message.messageId, '用法: /cancel task-xxxx');
          return;
        }

        const cancelled = taskManager.cancelTask(command.taskId);
        if (cancelled) {
          for (const ex of executors.values()) {
            if (ex.activeTaskId === command.taskId) {
              ex.killActive();
            }
          }
        }

        await messenger.replyText(
          message.messageId,
          cancelled ? '已取消' : '无法取消（可能已完成或不存在）'
        );
        break;
      }

      default: {
        await messenger.replyText(message.messageId, '发送 /help 查看帮助');
      }
    }
  });

  await feishuClient.start();
  logger.info('Cursor Remote 已就绪，等待消息...');

  const gracefulShutdown = (signal: string) => {
    logger.info({ signal }, '收到退出信号，正在关闭...');
    reporter.cleanup();
    for (const ex of executors.values()) {
      ex.killActive();
    }
    feishuClient.stop();
    logger.info('已安全退出');
    process.exit(0);
  };

  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('uncaughtException', (err) => {
    logger.fatal({ err }, '未捕获的异常');
    gracefulShutdown('uncaughtException');
  });
  process.on('unhandledRejection', (reason) => {
    logger.error({ reason }, '未处理的 Promise 拒绝');
  });
}

main().catch((err) => {
  console.error('启动失败:', err);
  process.exit(1);
});
