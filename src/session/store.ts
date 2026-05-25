import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { homedir } from 'os';
import { getLogger } from '../utils/logger.js';

export interface ISession {
  feishuChatId: string;
  agentSessionId: string;
  projectPath: string;
  createdAt: number;
  lastActiveAt: number;
  turns: number;
}

interface ISessionFile {
  sessions: Record<string, ISession>;
}

const STORE_DIR = join(homedir(), '.cursor-remote');
const STORE_FILE = join(STORE_DIR, 'sessions.json');

export class SessionStore {
  private sessions = new Map<string, ISession>();
  private expireMs: number;

  constructor(expireMs = 2 * 60 * 60 * 1000) {
    this.expireMs = expireMs;
    this.loadFromDisk();
  }

  get(feishuChatId: string, projectPath: string): ISession | null {
    const session = this.sessions.get(feishuChatId);
    if (!session) return null;

    if (Date.now() - session.lastActiveAt > this.expireMs) {
      const logger = getLogger();
      logger.debug({ feishuChatId }, '会话已过期，清除');
      this.sessions.delete(feishuChatId);
      this.persist();
      return null;
    }

    if (session.projectPath !== projectPath) {
      const logger = getLogger();
      logger.debug({ feishuChatId }, '项目路径变更，重置会话');
      this.sessions.delete(feishuChatId);
      this.persist();
      return null;
    }

    return session;
  }

  set(feishuChatId: string, agentSessionId: string, projectPath: string): ISession {
    const existing = this.sessions.get(feishuChatId);
    const session: ISession = {
      feishuChatId,
      agentSessionId,
      projectPath,
      createdAt: existing?.createdAt ?? Date.now(),
      lastActiveAt: Date.now(),
      turns: (existing?.turns ?? 0) + 1,
    };
    this.sessions.set(feishuChatId, session);
    this.persist();
    return session;
  }

  touch(feishuChatId: string): void {
    const session = this.sessions.get(feishuChatId);
    if (session) {
      session.lastActiveAt = Date.now();
      session.turns += 1;
      this.persist();
    }
  }

  delete(feishuChatId: string): boolean {
    const ok = this.sessions.delete(feishuChatId);
    if (ok) this.persist();
    return ok;
  }

  getInfo(feishuChatId: string): string | null {
    const session = this.sessions.get(feishuChatId);
    if (!session) return null;

    const age = Math.round((Date.now() - session.createdAt) / 1000 / 60);
    return `会话: ${session.agentSessionId.slice(0, 8)}...\n轮次: ${session.turns}\n项目: ${session.projectPath}\n时长: ${age}min`;
  }

  private loadFromDisk(): void {
    if (!existsSync(STORE_FILE)) return;
    try {
      const data = JSON.parse(readFileSync(STORE_FILE, 'utf-8')) as ISessionFile;
      for (const [chatId, session] of Object.entries(data.sessions ?? {})) {
        this.sessions.set(chatId, session);
      }
    } catch {
      // ignore corrupt file
    }
  }

  private persist(): void {
    try {
      if (!existsSync(STORE_DIR)) {
        mkdirSync(STORE_DIR, { recursive: true });
      }
      const obj: ISessionFile = {
        sessions: Object.fromEntries(this.sessions.entries()),
      };
      writeFileSync(STORE_FILE, JSON.stringify(obj, null, 2), 'utf-8');
    } catch (err) {
      getLogger().error({ err }, '会话持久化失败');
    }
  }
}
