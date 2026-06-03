import { generateTaskId } from '../utils/id.js';
import { getLogger } from '../utils/logger.js';
import { TaskQueue } from './queue.js';
import type { AgentMode } from '../config.js';
import type { WorkspaceScope } from '../session/workspace-display.js';
import type { ITask, ITaskSource, ITaskCallbacks, TaskStatus } from './types.js';

export interface ICreateTaskOptions {
  agentMode?: AgentMode;
  model?: string;
  mcpApproved?: boolean;
  attachments?: string[];
  /** 已发送 ack 的飞书消息 id，onTaskStart 将 update 而非新发 */
  initialStatusMessageId?: string;
  workspaceScope?: WorkspaceScope;
  workspaceAlias?: string;
}

export interface IChatQueueState {
  isRunning: boolean;
  pendingCount: number;
  runningTaskId?: string;
}

export interface ICancelChatResult {
  runningTaskId: string | null;
  removedPendingCount: number;
}

/** 任务管理器 — 按飞书 chatId 分队列 */
export class TaskManager {
  private tasks = new Map<string, ITask>();
  private chatQueues = new Map<string, TaskQueue<ITask>>();
  private executor: ((task: ITask) => Promise<void>) | null = null;
  private callbacks: ITaskCallbacks;

  constructor(callbacks: ITaskCallbacks) {
    this.callbacks = callbacks;
  }

  setExecutor(executor: (task: ITask) => Promise<void>): void {
    this.executor = executor;
  }

  private getQueue(chatId: string): TaskQueue<ITask> {
    let queue = this.chatQueues.get(chatId);
    if (!queue) {
      queue = new TaskQueue<ITask>(async (task) => {
        await this.executeTask(task);
      });
      this.chatQueues.set(chatId, queue);
    }
    return queue;
  }

  getChatQueueState(chatId: string): IChatQueueState {
    const queue = this.chatQueues.get(chatId);
    let runningTaskId: string | undefined;
    for (const task of this.tasks.values()) {
      if (task.source.chatId === chatId && task.status === 'running') {
        runningTaskId = task.taskId;
        break;
      }
    }
    return {
      isRunning: queue?.isRunning ?? false,
      pendingCount: queue?.length ?? 0,
      runningTaskId,
    };
  }

  /** 抢占模式：取消 running + 清空 pending */
  cancelChatTasks(chatId: string): ICancelChatResult {
    const logger = getLogger();
    let runningTaskId: string | null = null;

    for (const task of this.tasks.values()) {
      if (task.source.chatId === chatId && task.status === 'running') {
        task.status = 'cancelled';
        runningTaskId = task.taskId;
        logger.info({ taskId: task.taskId, chatId }, '取消正在运行的任务');
      }
    }

    let removedPendingCount = 0;
    const queue = this.chatQueues.get(chatId);
    if (queue) {
      const removed = queue.removeBy(
        (task) => task.source.chatId === chatId && task.status === 'pending'
      );
      removedPendingCount = removed.length;
      for (const task of removed) {
        task.status = 'cancelled';
        logger.info({ taskId: task.taskId, chatId }, '取消排队中的任务');
      }
    }

    return { runningTaskId, removedPendingCount };
  }

  /** 取消当前 chat 正在执行的任务 */
  cancelCurrentRunning(chatId: string): string | null {
    const logger = getLogger();
    for (const task of this.tasks.values()) {
      if (task.source.chatId === chatId && task.status === 'running') {
        task.status = 'cancelled';
        logger.info({ taskId: task.taskId, chatId }, '已取消当前运行任务');
        return task.taskId;
      }
    }
    return null;
  }

  /** 取消 running + 清空 pending 队列 */
  cancelAllChatTasks(chatId: string): { runningTaskId: string | null; clearedPending: number } {
    const runningTaskId = this.cancelCurrentRunning(chatId);
    const queue = this.chatQueues.get(chatId);
    let clearedPending = 0;
    if (queue) {
      const removed = queue.removeBy(() => true);
      clearedPending = removed.length;
      for (const task of removed) {
        if (task.status === 'pending') task.status = 'cancelled';
      }
    }
    return { runningTaskId, clearedPending };
  }

  async createTask(
    source: ITaskSource,
    projectPath: string,
    prompt: string,
    options?: ICreateTaskOptions
  ): Promise<ITask> {
    const logger = getLogger();
    const taskId = generateTaskId();

    const task: ITask = {
      taskId,
      source,
      projectPath,
      prompt,
      status: 'pending',
      createdAt: Date.now(),
      output: '',
      changedFiles: [],
      agentMode: options?.agentMode,
      model: options?.model,
      mcpApproved: options?.mcpApproved,
      attachments: options?.attachments,
      statusMessageId: options?.initialStatusMessageId,
      workspaceScope: options?.workspaceScope,
      workspaceAlias: options?.workspaceAlias,
    };

    this.tasks.set(taskId, task);

    logger.info({ taskId, projectPath, prompt: prompt.slice(0, 100) }, '任务已创建');

    this.getQueue(source.chatId)
      .enqueue(task)
      .catch((err) => {
        logger.error({ err, taskId }, '任务队列执行异常');
      });

    return task;
  }

  getTask(taskId: string): ITask | undefined {
    return this.tasks.get(taskId);
  }

  getRecentTask(): ITask | undefined {
    let latest: ITask | undefined;
    for (const task of this.tasks.values()) {
      if (!latest || task.createdAt > latest.createdAt) {
        latest = task;
      }
    }
    return latest;
  }

  getRecentTaskForChat(chatId: string): ITask | undefined {
    let latest: ITask | undefined;
    for (const task of this.tasks.values()) {
      if (task.source.chatId !== chatId) continue;
      if (!latest || task.createdAt > latest.createdAt) {
        latest = task;
      }
    }
    return latest;
  }

  cancelTask(taskId: string): boolean {
    const task = this.tasks.get(taskId);
    if (!task) return false;

    if (task.status === 'pending') {
      task.status = 'cancelled';
      const queue = this.chatQueues.get(task.source.chatId);
      queue?.removeBy((t) => t.taskId === taskId);
      return true;
    }

    if (task.status === 'running') {
      task.status = 'cancelled';
      return true;
    }

    return false;
  }

  updateStatus(taskId: string, status: TaskStatus): void {
    const task = this.tasks.get(taskId);
    if (task) {
      task.status = status;
    }
  }

  appendOutput(taskId: string, chunk: string): void {
    const task = this.tasks.get(taskId);
    if (task) {
      task.output += chunk;
    }
  }

  setChangedFiles(taskId: string, files: string[]): void {
    const task = this.tasks.get(taskId);
    if (task) {
      task.changedFiles = files;
    }
  }

  get queueLength(): number {
    let total = 0;
    for (const q of this.chatQueues.values()) {
      total += q.length;
    }
    return total;
  }

  getChatPendingCount(chatId: string): number {
    return this.chatQueues.get(chatId)?.length ?? 0;
  }

  cleanup(): void {
    const logger = getLogger();
    if (this.tasks.size <= 50) return;

    const sorted = [...this.tasks.entries()].sort(([, a], [, b]) => b.createdAt - a.createdAt);
    const toRemove = sorted.slice(50);
    for (const [taskId] of toRemove) {
      this.tasks.delete(taskId);
    }

    logger.debug({ removed: toRemove.length }, '清理过期任务');
  }

  private async executeTask(task: ITask): Promise<void> {
    const logger = getLogger();

    if (task.status === 'cancelled') {
      logger.info({ taskId: task.taskId }, '任务已取消，跳过执行');
      return;
    }

    if (!this.executor) {
      throw new Error('未注册任务执行器');
    }

    task.status = 'running';
    task.startedAt = Date.now();

    try {
      await this.callbacks.onStart(task);
      await this.executor(task);

      if ((task.status as TaskStatus) === 'cancelled') {
        logger.info({ taskId: task.taskId }, '任务执行期间被取消');
        task.finishedAt = Date.now();
        await this.callbacks.onCancelled(task);
        return;
      }

      task.status = 'success';
      task.finishedAt = Date.now();
      await this.callbacks.onComplete(task);
    } catch (err) {
      task.status = 'failed';
      task.finishedAt = Date.now();
      task.error = err instanceof Error ? err.message : String(err);
      logger.error({ err, taskId: task.taskId }, '任务执行失败');
      await this.callbacks.onError(task, err instanceof Error ? err : new Error(String(err)));
    }

    this.cleanup();
  }
}
