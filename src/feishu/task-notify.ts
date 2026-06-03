import { basename } from 'path';
import type { IInboundAttachment } from './event-handler.js';
import type { IResolvedProject } from '../orchestrator/resolve-project.js';
import type { IEffectiveWorkspace } from '../session/workspace-display.js';
import { formatWorkspaceAckLine } from '../session/workspace-display.js';

export type TaskPolicy = 'queue' | 'preempt';

export interface IChatQueueState {
  isRunning: boolean;
  pendingCount: number;
  runningTaskId?: string;
}

export interface ICancelChatResult {
  runningTaskId: string | null;
  removedPendingCount: number;
}

export interface ITaskAckInput {
  policy: TaskPolicy;
  cancel?: ICancelChatResult;
  queueState?: IChatQueueState;
  /** 入队后前面还有多少（含正在跑） */
  aheadCount?: number;
  attachments: IInboundAttachment[];
  messageType: string;
  text: string;
  resolved: IResolvedProject;
  showProject: boolean;
  showFullProjectPath: boolean;
  /** 工作区来源（已绑定 / 全局默认 / 本条单次） */
  workspace?: IEffectiveWorkspace;
  /** 单次任务时，下一条将用的工作区 */
  stickyWorkspace?: IEffectiveWorkspace;
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function buildAttachmentLine(
  attachments: IInboundAttachment[],
  messageType: string,
  text: string
): string | null {
  if (attachments.length === 0) return null;

  const hasText = text.trim().length > 0;
  const images = attachments.filter((a) => a.kind === 'image');
  const files = attachments.filter((a) => a.kind === 'file');

  if (!hasText && images.length > 0 && files.length === 0) {
    if (images.length === 1) return '🖼️ 已收到 1 张图片，开始分析…';
    return `🖼️ 已收到 ${images.length} 张图片，开始分析…`;
  }

  if (!hasText && files.length > 0 && images.length === 0) {
    const f = files[0]!;
    const name = f.fileName ?? basename(f.localPath);
    const size = f.sizeBytes ? `（${formatBytes(f.sizeBytes)}）` : '';
    if (files.length === 1) return `📎 已收到文件 ${name}${size}，开始处理…`;
    return `📎 已收到 ${files.length} 个文件，开始处理…`;
  }

  const parts: string[] = [];
  if (images.length > 0) parts.push(`${images.length} 图`);
  if (files.length > 0) parts.push(`${files.length} 文件`);
  const summary = parts.join(' + ');
  if (hasText) {
    return `📎 已收到 ${summary}，并结合你的文字说明处理`;
  }
  if (messageType === 'post') {
    return `📎 已收到富文本中的 ${summary}`;
  }
  return `📎 已收到 ${summary}`;
}

function buildProjectLine(input: ITaskAckInput): string | null {
  if (!input.showProject) return null;
  if (input.workspace) {
    return formatWorkspaceAckLine(
      input.workspace,
      input.showFullProjectPath,
      input.stickyWorkspace
    );
  }
  const resolved = input.resolved;
  const label = resolved.alias
    ? `@${resolved.alias}`
    : resolved.projectPath;
  return `📁 项目: ${label}`;
}

/** 组装任务入队/开始前的飞书 ack 文案（多行） */
export function buildTaskAckLines(input: ITaskAckInput): string[] {
  const lines: string[] = [];

  const projectLine = buildProjectLine(input);
  if (projectLine) {
    lines.push(projectLine);
  }

  if (input.policy === 'preempt' && input.cancel) {
    if (input.cancel.runningTaskId) {
      const short = input.cancel.runningTaskId.replace(/^task-/, '').slice(0, 8);
      lines.push(`⏹️ 已中断上一任务 task-${short}，开始处理本条消息`);
    }
    if (input.cancel.removedPendingCount > 0) {
      lines.push(`（另有 ${input.cancel.removedPendingCount} 条未开始的任务已取消）`);
    }
  }

  if (input.policy === 'queue' && input.aheadCount !== undefined && input.aheadCount > 0) {
    const running = input.queueState?.isRunning;
    if (running) {
      lines.push(
        `📋 已加入队列，前面还有 ${input.aheadCount} 个任务（当前 1 个执行中）`
      );
    } else {
      lines.push(`📋 已加入队列，前面还有 ${input.aheadCount} 个任务等待`);
    }
  } else if (input.policy === 'queue' && input.aheadCount === 0) {
    lines.push('▶️ 开始执行…');
  }

  const attachLine = buildAttachmentLine(
    input.attachments,
    input.messageType,
    input.text
  );
  if (attachLine) lines.push(attachLine);

  if (lines.length === 0) {
    lines.push('🤔 思考中…');
  }

  return lines;
}

export function computeAheadCount(state: IChatQueueState): number {
  return (state.isRunning ? 1 : 0) + state.pendingCount;
}
