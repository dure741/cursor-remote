import { basename } from 'path';
import type { AgentMode } from '../config.js';
import type { ITask } from '../task/types.js';
import { truncateTail } from '../executor/stream-parser.js';
import { adaptForFeishu } from './feishu-adapt.js';
import { formatTaskWorkspaceCompactLine } from '../session/workspace-display.js';

const MODE_LABELS: Record<AgentMode | 'default', string> = {
  '': '全能',
  plan: '规划',
  ask: '问答',
  default: '全能',
};

export function formatAgentModeLabel(mode?: AgentMode): string {
  if (!mode) return MODE_LABELS.default;
  return MODE_LABELS[mode] ?? mode;
}

export function formatProjectLabel(projectPath: string): string {
  const name = basename(projectPath.replace(/[/\\]+$/, '')) || projectPath;
  return name.length > 24 ? `${name.slice(0, 21)}…` : name;
}

export function taskElapsedSeconds(task: ITask, now = Date.now()): number {
  const start = task.startedAt ?? task.createdAt;
  return Math.max(0, (now - start) / 1000);
}

/** 流式预览正文（尾部截取 + 状态头） */
export function buildStreamPreviewText(task: ITask, maxBodyChars = 1200): string {
  const elapsed = taskElapsedSeconds(task);
  const lines: string[] = [formatTaskWorkspaceCompactLine(task)];

  if (task.progressHint) {
    lines.push(task.progressHint);
  } else if (elapsed < 8) {
    lines.push('🚀 正在启动 Agent…');
  } else {
    lines.push('💬 正在生成回复…');
  }

  const meta: string[] = [`⏳ 已 ${elapsed.toFixed(0)}s`];
  if (task.changedFiles.length > 0) {
    meta.push(`📝 ${task.changedFiles.length} 个文件`);
  }
  lines.push(meta.join(' · '));

  const raw = task.output.trim();
  if (raw) {
    const body = adaptForFeishu(raw);
    const slice = truncateTail(body, maxBodyChars);
    if (slice) lines.push('', slice);
  }

  return lines.join('\n');
}

/** 完成态卡片标题 */
export function buildFinalCardTitle(task: ITask): string {
  const sec = taskElapsedSeconds(task, task.finishedAt ?? Date.now());
  const mode = formatAgentModeLabel(task.agentMode);
  const proj = formatProjectLabel(task.projectPath);
  const id = task.taskId.replace(/^task-/, '').slice(0, 8);
  return `任务结果 · ${sec.toFixed(1)}s · ${mode} · ${proj} · ${id}`;
}

/** 完成态正文前的元信息块 */
export function buildFinalMetaBlock(task: ITask): string {
  const sec = taskElapsedSeconds(task, task.finishedAt ?? Date.now());
  const mode = formatAgentModeLabel(task.agentMode);
  const proj = formatProjectLabel(task.projectPath);
  const lines = [
    `**模式** ${mode} · **项目** ${proj} · **任务** \`${task.taskId}\``,
    `**耗时** ${sec.toFixed(1)}s`,
  ];
  if (task.changedFiles.length > 0) {
    const shown = task.changedFiles.slice(0, 12);
    const more =
      task.changedFiles.length > shown.length
        ? ` 等共 ${task.changedFiles.length} 个`
        : '';
    lines.push(`**修改文件** ${shown.join(', ')}${more}`);
  }
  return lines.join('\n');
}
