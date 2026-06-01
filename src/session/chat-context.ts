import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { homedir } from 'os';
import { getLogger } from '../utils/logger.js';

export interface IChatProjectContext {
  projectPath: string;
  alias?: string;
  updatedAt: number;
}

interface IChatContextFile {
  chats: Record<string, IChatProjectContext>;
}

const STORE_DIR = join(homedir(), '.cursor-remote');
const STORE_FILE = join(STORE_DIR, 'chat-context.json');

export class ChatContextStore {
  private chats = new Map<string, IChatProjectContext>();

  constructor() {
    this.load();
  }

  get(chatId: string): IChatProjectContext | null {
    return this.chats.get(chatId) ?? null;
  }

  set(chatId: string, projectPath: string, alias?: string): void {
    this.chats.set(chatId, {
      projectPath,
      alias,
      updatedAt: Date.now(),
    });
    this.persist();
  }

  clear(chatId: string): boolean {
    const ok = this.chats.delete(chatId);
    if (ok) this.persist();
    return ok;
  }

  private load(): void {
    if (!existsSync(STORE_FILE)) return;
    try {
      const data = JSON.parse(readFileSync(STORE_FILE, 'utf-8')) as IChatContextFile;
      for (const [id, ctx] of Object.entries(data.chats ?? {})) {
        this.chats.set(id, ctx);
      }
    } catch {
      getLogger().warn('chat-context.json 损坏，已忽略');
    }
  }

  private persist(): void {
    if (!existsSync(STORE_DIR)) mkdirSync(STORE_DIR, { recursive: true });
    const obj: IChatContextFile = { chats: Object.fromEntries(this.chats) };
    writeFileSync(STORE_FILE, JSON.stringify(obj, null, 2), 'utf-8');
  }
}
