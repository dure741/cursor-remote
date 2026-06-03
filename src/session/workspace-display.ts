import { homedir } from 'os';
import type { ICursorConfig } from '../config.js';
import type { IResolvedProject } from '../orchestrator/resolve-project.js';
import { formatProjectLabel } from '../feishu/stream-preview.js';
import type { ChatContextStore, IChatProjectContext } from './chat-context.js';

/** 本条任务实际使用的工作目录来源 */
export type WorkspaceScope = 'session' | 'default' | 'once';

export interface IEffectiveWorkspace {
  resolved: IResolvedProject;
  scope: WorkspaceScope;
  /** 本会话是否显式绑定过（chat-context） */
  hasSessionBinding: boolean;
}

function formatPathLine(resolved: IResolvedProject, showFull: boolean): string {
  const label = resolved.alias
    ? `@${resolved.alias}（${formatProjectLabel(resolved.projectPath)}）`
    : formatProjectLabel(resolved.projectPath);
  if (showFull) {
    return `${label}\n${resolved.projectPath}`;
  }
  return label;
}

/** 下一条「直接发消息」将用的工作区（不含本条单次 /run） */
export function getStickyWorkspace(
  chatId: string,
  config: ICursorConfig,
  chatContext: ChatContextStore
): IEffectiveWorkspace {
  const bound = chatContext.get(chatId);
  if (bound) {
    return {
      resolved: { projectPath: bound.projectPath, alias: bound.alias },
      scope: 'session',
      hasSessionBinding: true,
    };
  }
  return {
    resolved: { projectPath: config.defaultProjectPath },
    scope: 'default',
    hasSessionBinding: false,
  };
}

/** 分类本条任务的目录来源 */
export function classifyTaskWorkspace(
  chatId: string,
  config: ICursorConfig,
  chatContext: ChatContextStore,
  commandProjectPath: string | undefined,
  resolved: IResolvedProject
): IEffectiveWorkspace {
  if (commandProjectPath?.startsWith('@')) {
    return {
      resolved,
      scope: 'session',
      hasSessionBinding: true,
    };
  }

  if (commandProjectPath && commandProjectPath.trim()) {
    return {
      resolved,
      scope: 'once',
      hasSessionBinding: chatContext.get(chatId) != null,
    };
  }

  return getStickyWorkspace(chatId, config, chatContext);
}

const SCOPE_LABELS: Record<WorkspaceScope, string> = {
  session: '已绑定',
  default: '全局默认',
  once: '本条单次',
};

/** 任务 ack / 状态行里的工作区说明 */
export function formatWorkspaceAckLine(
  ws: IEffectiveWorkspace,
  showFull: boolean,
  sticky?: IEffectiveWorkspace
): string {
  const head = SCOPE_LABELS[ws.scope];
  const body = formatPathLine(ws.resolved, showFull);

  if (ws.scope === 'once' && sticky) {
    const next = formatPathLine(sticky.resolved, false);
    return `📁 工作区（${head}）: ${body}\n↩️ 下一条仍用: ${next}`;
  }

  if (ws.scope === 'default' && !ws.hasSessionBinding) {
    return `📁 工作区（${head}）: ${body}\n💡 绑定: /project 别名  或  @别名 任务…`;
  }

  return `📁 工作区（${head}）: ${body}`;
}

/** 状态消息/流式预览顶行的紧凑工作区（全程保留） */
export function formatTaskWorkspaceCompactLine(task: {
  projectPath: string;
  workspaceAlias?: string;
  workspaceScope?: WorkspaceScope;
}): string {
  const folder = formatProjectLabel(task.projectPath);
  const who = task.workspaceAlias ? `@${task.workspaceAlias}` : folder;
  if (task.workspaceScope === 'once') {
    return `📁 单次 · ${who}${task.workspaceAlias ? `（${folder}）` : ''}`;
  }
  if (task.workspaceScope === 'default') {
    return `📁 默认 · ${who}`;
  }
  if (task.workspaceScope === 'session') {
    return `📁 ${who}${task.workspaceAlias ? `（${folder}）` : ''}`;
  }
  return `📁 ${who}`;
}

/** /pwd 完整回复 */
export function formatPwdMessage(
  chatId: string,
  config: ICursorConfig,
  chatContext: ChatContextStore,
  showFull: boolean
): string {
  const sticky = getStickyWorkspace(chatId, config, chatContext);
  const lines: string[] = ['📁 工作区状态', ''];

  if (sticky.hasSessionBinding) {
    lines.push(`当前绑定（下一条默认在此）:`);
    lines.push(formatPathLine(sticky.resolved, showFull));
  } else {
    lines.push(`当前绑定: （未设置）`);
    lines.push('');
    lines.push(`下一条将使用全局默认:`);
    lines.push(formatPathLine(sticky.resolved, showFull));
    lines.push('');
    lines.push('💡 /project 别名  或  @别名 任务…  可绑定本会话');
  }

  const aliases = Object.entries(config.projectAliases);
  if (aliases.length > 0) {
    lines.push('');
    lines.push('已配置别名:');
    for (const [name, path] of aliases) {
      const mark =
        sticky.resolved.alias === name ? ' ← 当前' : '';
      lines.push(`• @${name} → ${formatProjectLabel(path)}${mark}`);
    }
  }

  lines.push('');
  lines.push('单次指定: /run C:\\path 任务…（不改变绑定）');

  return lines.join('\n');
}

/** /project 列表：突出当前绑定 */
export function formatProjectListMessage(
  chatId: string,
  config: ICursorConfig,
  chatContext: ChatContextStore,
  showFull: boolean
): string {
  const sticky = getStickyWorkspace(chatId, config, chatContext);
  const lines: string[] = ['📁 项目与别名', ''];

  if (sticky.hasSessionBinding) {
    lines.push('★ 当前绑定:');
    lines.push(formatPathLine(sticky.resolved, showFull));
  } else {
    lines.push('★ 当前: 未绑定，使用全局默认');
    lines.push(formatPathLine(sticky.resolved, showFull));
  }

  const aliases = Object.entries(config.projectAliases);
  if (aliases.length > 0) {
    lines.push('');
    lines.push('别名列表:');
    for (const [name, path] of aliases) {
      lines.push(`• @${name} → ${path}`);
    }
    lines.push('');
    lines.push('切换: /project 别名  或  切换到 别名');
  } else {
    lines.push('');
    lines.push('（未配置 PROJECT_ALIASES）');
  }

  return lines.join('\n');
}

export function formatProjectSwitchMessage(
  resolved: IResolvedProject,
  showFull: boolean,
  prev?: IChatProjectContext | null
): string {
  const lines: string[] = ['✅ 已切换本会话工作区', '', formatPathLine(resolved, showFull)];

  if (prev && prev.projectPath !== resolved.projectPath) {
    lines.push('');
    lines.push('ℹ️ Agent 对话上下文将随新目录重新开始（同 /new 对该目录的效果）');
  }

  lines.push('');
  lines.push('查看: /pwd');

  return lines.join('\n');
}

/** 是否过宽的全局默认目录（home / 进程 cwd） */
export function isWideDefaultPath(projectPath: string): boolean {
  return projectPath === homedir() || projectPath === process.cwd();
}
