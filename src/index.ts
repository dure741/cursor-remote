import { loadConfig, saveAllowedUserId } from './config.js';
import { nanoid } from 'nanoid';
import { createLogger, getLogger } from './utils/logger.js';
import { FeishuClient } from './feishu/client.js';
import {
  parseCommand,
  getHelpMessage,
  buildPromptWithAttachments,
} from './feishu/event-handler.js';
import type { IParsedMessage } from './feishu/event-handler.js';
import { TaskManager } from './task/manager.js';
import { CursorAgentExecutor } from './executor/cursor-agent.js';
import { StreamReporter } from './executor/reporter.js';
import { SessionStore } from './session/store.js';
import { ChatContextStore } from './session/chat-context.js';
import { McpConfirmHandler } from './mcp/confirm-handler.js';
import { resolveProjectPath } from './orchestrator/resolve-project.js';
import { FEISHU_HINT_ONLY_REPLY, isHintOnlyUserPrompt } from './feishu/feishu-adapt.js';
import { buildTaskAckLines, computeAheadCount } from './feishu/task-notify.js';
import type { IResolvedProject } from './orchestrator/resolve-project.js';
import {
  classifyTaskWorkspace,
  formatPwdMessage,
  formatProjectListMessage,
  formatProjectSwitchMessage,
  getStickyWorkspace,
  isWideDefaultPath,
  formatWorkspaceAckLine,
} from './session/workspace-display.js';
import type { IEffectiveWorkspace } from './session/workspace-display.js';
import { runStartupChecks } from './health/startup-check.js';

async function main(): Promise<void> {
  const config = loadConfig();

  createLogger(config.log.level);
  const logger = getLogger();

  const startup = runStartupChecks(config);
  if (startup.errors.length > 0) {
    throw new Error(`启动自检失败: ${startup.errors.join('; ')}`);
  }

  logger.info('========================================');
  logger.info('  Cursor Remote 启动中...');
  logger.info(`  版本: ${config.bridge.version}`);
  logger.info('========================================');
  logger.info({ cursorAgent: config.cursor.agentPath }, 'Cursor Agent 路径');
  logger.info({ defaultProject: config.cursor.defaultProjectPath }, '默认项目路径');

  const feishuClient = new FeishuClient(config.feishu);
  const messenger = feishuClient.getMessenger({
    msgFormat: config.stream.msgFormat,
    cardTemplateId: config.stream.cardTemplateId || undefined,
    feishuDisplay: config.stream.feishu,
  });
  const reporter = new StreamReporter(messenger, config.stream, {
    replyImages: config.feishu.replyImages,
    replyImagesMax: config.feishu.replyImagesMax,
    feishuClient: feishuClient.getClient(),
  });
  const sessionStore = new SessionStore();
  const chatContext = new ChatContextStore();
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

  function chatDefaultPath(chatId: string): string | undefined {
    return chatContext.get(chatId)?.projectPath;
  }

  async function runTask(
    message: IParsedMessage,
    projectPath: string,
    prompt: string,
    options?: {
      agentMode?: '' | 'plan' | 'ask';
      model?: string;
      resolved?: IResolvedProject;
      workspace?: IEffectiveWorkspace;
      stickyWorkspace?: IEffectiveWorkspace;
    }
  ): Promise<void> {
    const mcpApproved = mcpConfirm.isApproved(message.chatId, config.cursor);
    const resolved: IResolvedProject =
      options?.resolved ?? {
        projectPath,
        alias: chatContext.get(message.chatId)?.alias,
      };

    const sticky =
      options?.stickyWorkspace ??
      getStickyWorkspace(message.chatId, config.cursor, chatContext);
    const workspace =
      options?.workspace ??
      classifyTaskWorkspace(
        message.chatId,
        config.cursor,
        chatContext,
        undefined,
        resolved
      );

    const policy = config.feishu.taskPolicy;
    let cancelResult: ReturnType<typeof taskManager.cancelChatTasks> | undefined;

    if (policy === 'preempt') {
      cancelResult = taskManager.cancelChatTasks(message.chatId);
      if (cancelResult.runningTaskId) {
        getExecutor(message.chatId).killActive();
        logger.info(
          { chatId: message.chatId, cancelledTaskId: cancelResult.runningTaskId },
          '新消息到达，已终止旧任务'
        );
      }
    } else {
      const pending = taskManager.getChatPendingCount(message.chatId);
      if (pending >= config.feishu.queueMax) {
        await messenger.replyText(
          message.messageId,
          `📋 队列已满（最多 ${config.feishu.queueMax} 条待执行），请稍后再试或使用 /cancel all 清空`
        );
        return;
      }
    }

    const queueState = taskManager.getChatQueueState(message.chatId);
    const aheadCount = policy === 'queue' ? computeAheadCount(queueState) : undefined;

    const ackLines = buildTaskAckLines({
      policy,
      cancel: cancelResult,
      queueState,
      aheadCount,
      attachments: message.attachments,
      messageType: message.messageType,
      text: message.text,
      resolved,
      showProject: config.feishu.showProjectOnTask,
      showFullProjectPath: config.feishu.showFullProjectPath,
      workspace,
      stickyWorkspace: workspace.scope === 'once' ? sticky : undefined,
    });

    const statusMessageId = await messenger.replyText(message.messageId, ackLines.join('\n'));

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
        attachments: message.attachments.map((a) => a.localPath),
        initialStatusMessageId: statusMessageId || undefined,
        workspaceScope: workspace.scope,
        workspaceAlias: workspace.resolved.alias,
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
      {
        senderId: message.senderId,
        chatId: message.chatId,
        messageType: message.messageType,
        text: message.text.slice(0, 100),
      },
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
      if (config.security.replyOnUnauthorized) {
        await messenger.replyText(message.messageId, '未授权：请联系管理员将你的 open_id 加入白名单。');
      }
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
    const attachmentPaths = message.attachments.map((a) => a.localPath);

    switch (command.type) {
      case 'help': {
        await messenger.replyText(message.messageId, getHelpMessage());
        break;
      }

      case 'ping': {
        const sticky = getStickyWorkspace(message.chatId, config.cursor, chatContext);
        const q = taskManager.getChatQueueState(message.chatId);
        const wsLine = formatWorkspaceAckLine(
          sticky,
          config.feishu.showFullProjectPath
        );
        const lines = [
          `cursor-remote ${config.bridge.version}`,
          wsLine,
          `飞书 WS: ${feishuClient.isConnected() ? '已连接' : '未连接/重连中'}`,
          `任务策略: ${config.feishu.taskPolicy}`,
          q.isRunning
            ? `本会话队列: 1 个执行中${q.pendingCount > 0 ? `，${q.pendingCount} 个排队` : ''}`
            : q.pendingCount > 0
              ? `本会话队列: ${q.pendingCount} 个排队`
              : '本会话队列: 空闲',
          `全局待执行: ${taskManager.queueLength}`,
        ];
        await messenger.replyText(message.messageId, lines.join('\n'));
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

      case 'pwd': {
        await messenger.replyText(
          message.messageId,
          formatPwdMessage(
            message.chatId,
            config.cursor,
            chatContext,
            config.feishu.showFullProjectPath
          )
        );
        break;
      }

      case 'project': {
        if (!command.projectPath) {
          await messenger.replyText(
            message.messageId,
            formatProjectListMessage(
              message.chatId,
              config.cursor,
              chatContext,
              config.feishu.showFullProjectPath
            )
          );
          break;
        }
        try {
          const prev = chatContext.get(message.chatId);
          const resolved = resolveProjectPath(command.projectPath, config.cursor);
          chatContext.set(message.chatId, resolved.projectPath, resolved.alias);
          await messenger.replyText(
            message.messageId,
            formatProjectSwitchMessage(
              resolved,
              config.feishu.showFullProjectPath,
              prev
            )
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          await messenger.replyText(message.messageId, `❌ ${msg}`);
        }
        break;
      }

      case 'run': {
        try {
          const resolved = resolveProjectPath(
            command.projectPath,
            config.cursor,
            chatDefaultPath(message.chatId)
          );
          const sticky = getStickyWorkspace(message.chatId, config.cursor, chatContext);
          const workspace = classifyTaskWorkspace(
            message.chatId,
            config.cursor,
            chatContext,
            command.projectPath,
            resolved
          );

          if (command.projectPath?.startsWith('@') && resolved.alias) {
            chatContext.set(message.chatId, resolved.projectPath, resolved.alias);
          }

          const prompt = buildPromptWithAttachments(
            command.prompt ?? '',
            message.attachments
          );

          if (
            (!prompt || isHintOnlyUserPrompt(prompt)) &&
            attachmentPaths.length === 0
          ) {
            await messenger.replyText(
              message.messageId,
              command.prompt ? FEISHU_HINT_ONLY_REPLY : '请输入任务描述或发送图片/文件'
            );
            return;
          }

          if (
            config.feishu.blockWideDefaultProject &&
            !command.projectPath &&
            workspace.scope === 'default' &&
            isWideDefaultPath(workspace.resolved.projectPath)
          ) {
            await messenger.replyText(
              message.messageId,
              [
                '⚠️ 当前使用全局默认目录，范围过大（用户主目录或进程 cwd），未执行任务。',
                '',
                formatPwdMessage(
                  message.chatId,
                  config.cursor,
                  chatContext,
                  config.feishu.showFullProjectPath
                ),
              ].join('\n')
            );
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
            resolved,
            workspace,
            stickyWorkspace: sticky,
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
          : taskManager.getRecentTaskForChat(message.chatId);
        const ctx = chatContext.get(message.chatId);
        const sticky = getStickyWorkspace(message.chatId, config.cursor, chatContext);
        const q = taskManager.getChatQueueState(message.chatId);

        const parts: string[] = [];
        parts.push(formatWorkspaceAckLine(sticky, config.feishu.showFullProjectPath));
        parts.push(`任务策略: ${config.feishu.taskPolicy}`);
        if (q.isRunning || q.pendingCount > 0) {
          parts.push(
            q.isRunning
              ? `队列: 1 个执行中${q.pendingCount > 0 ? `，${q.pendingCount} 个排队` : ''}`
              : `队列: ${q.pendingCount} 个排队`
          );
        } else {
          parts.push('队列: 空闲');
        }
        parts.push(
          mcpConfirm.isApproved(message.chatId, config.cursor)
            ? '扩展能力: 已确认'
            : '扩展能力: 待确认（发任务时会提示）'
        );
        if (ctx) {
          parts.push(`绑定记录: ${ctx.alias ? `@${ctx.alias} ` : ''}${ctx.projectPath}`);
        }

        if (sessionInfo) {
          parts.push(sessionInfo);
        } else {
          parts.push('当前无活跃 Agent 会话');
        }

        if (task) {
          const duration = task.finishedAt
            ? task.finishedAt - (task.startedAt ?? task.createdAt)
            : task.startedAt
              ? Date.now() - task.startedAt
              : 0;
          parts.push(
            `\n本会话最近任务: ${task.taskId} ${task.status}${duration > 0 ? ` (${(duration / 1000).toFixed(1)}s)` : ''}`
          );
        }

        await messenger.replyText(message.messageId, parts.join('\n'));
        break;
      }

      case 'cancel': {
        const scope = command.cancelScope ?? 'task';

        if (scope === 'current') {
          const runningId = taskManager.cancelCurrentRunning(message.chatId);
          if (runningId) {
            getExecutor(message.chatId).killActive();
            await messenger.replyText(message.messageId, '已取消当前执行中的任务');
          } else {
            await messenger.replyText(message.messageId, '当前没有正在执行的任务');
          }
          break;
        }

        if (scope === 'all') {
          const { runningTaskId, clearedPending } = taskManager.cancelAllChatTasks(
            message.chatId
          );
          if (runningTaskId) {
            getExecutor(message.chatId).killActive();
          }
          if (runningTaskId || clearedPending > 0) {
            const parts: string[] = [];
            if (runningTaskId) parts.push('已取消当前任务');
            if (clearedPending > 0) parts.push(`已清空 ${clearedPending} 条排队`);
            await messenger.replyText(message.messageId, parts.join('，'));
          } else {
            await messenger.replyText(message.messageId, '没有可取消的任务');
          }
          break;
        }

        if (!command.taskId) {
          await messenger.replyText(
            message.messageId,
            '用法: /cancel | /cancel all | /cancel task-xxxx'
          );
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
        if (message.messageType !== 'text' && attachmentPaths.length > 0) {
          const resolved = resolveProjectPath(
            undefined,
            config.cursor,
            chatDefaultPath(message.chatId)
          );
          const sticky = getStickyWorkspace(message.chatId, config.cursor, chatContext);
          const workspace = classifyTaskWorkspace(
            message.chatId,
            config.cursor,
            chatContext,
            undefined,
            resolved
          );
          const prompt = buildPromptWithAttachments('', message.attachments);
          await runTask(message, resolved.projectPath, prompt, {
            resolved,
            workspace,
            stickyWorkspace: sticky,
          });
          break;
        }
        await messenger.replyText(
          message.messageId,
          '发送 /help 查看帮助；查看工作区: /pwd'
        );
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
