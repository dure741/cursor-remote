import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { homedir } from 'os';
import type { ICursorConfig } from '../config.js';
import type { ITaskSource } from '../task/types.js';
import { McpApprovalStore } from './approval-store.js';

export interface IPendingRun {
  source: ITaskSource;
  projectPath: string;
  prompt: string;
  attachments?: string[];
  agentMode?: '' | 'plan' | 'ask';
  model?: string;
}

const CONFIRM_WORDS = new Set(['确认', '同意', 'yes', 'y', 'ok', '好的', '好']);
const CANCEL_WORDS = new Set(['取消', '否', 'no', 'n', '不要', '算了']);

export class McpConfirmHandler {
  private store = new McpApprovalStore();
  private pending = new Map<string, IPendingRun>();

  needsConfirm(chatId: string, config: ICursorConfig): boolean {
    if (config.mcpSkipConfirm) return false;
    return !this.store.isChatApproved(chatId);
  }

  isApproved(chatId: string, config: ICursorConfig): boolean {
    return config.mcpSkipConfirm || this.store.isChatApproved(chatId);
  }

  setPending(chatId: string, run: IPendingRun): void {
    this.pending.set(chatId, run);
  }

  takePending(chatId: string): IPendingRun | undefined {
    const run = this.pending.get(chatId);
    this.pending.delete(chatId);
    return run;
  }

  hasPending(chatId: string): boolean {
    return this.pending.has(chatId);
  }

  parseConfirmReply(text: string): 'confirm' | 'cancel' | null {
    const t = text.trim().toLowerCase();
    if (CONFIRM_WORDS.has(t)) return 'confirm';
    if (CANCEL_WORDS.has(t)) return 'cancel';
    return null;
  }

  buildConfirmPrompt(_config: ICursorConfig, projectPath: string): string {
    const servers = listMcpServerNames(projectPath);
    const list =
      servers.length > 0
        ? servers.map((s) => `• ${s}`).join('\n')
        : '• （将读取 ~/.cursor/mcp.json 与项目 .cursor/mcp.json）';

    return [
      '🔐 本次任务将启用 Cursor 扩展能力（与电脑里 Agent 相同，例如记忆、代码图谱等）。',
      '',
      '将使用的扩展：',
      list,
      '',
      `工作目录：${projectPath}`,
      '',
      '请回复 **确认** 开始执行，或 **取消** 放弃。',
      '（每个飞书会话只需确认一次；可在配置中设 MCP_SKIP_CONFIRM=true 跳过）',
    ].join('\n');
  }

  approve(chatId: string): void {
    this.store.approveChat(chatId);
  }

  revoke(chatId: string): void {
    this.store.revokeChat(chatId);
    this.pending.delete(chatId);
  }
}

function listMcpServerNames(projectPath: string): string[] {
  const names = new Set<string>();
  for (const file of [join(homedir(), '.cursor', 'mcp.json'), join(projectPath, '.cursor', 'mcp.json')]) {
    if (!existsSync(file)) continue;
    try {
      const json = JSON.parse(readFileSync(file, 'utf-8')) as {
        mcpServers?: Record<string, unknown>;
      };
      if (json.mcpServers) {
        for (const key of Object.keys(json.mcpServers)) {
          names.add(key);
        }
      }
    } catch {
      // ignore
    }
  }
  return [...names];
}
