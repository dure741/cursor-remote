import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { homedir } from 'os';

interface IApprovalData {
  /** 已在飞书确认过的 chatId */
  approvedChats: string[];
  updatedAt: number;
}

const STORE_DIR = join(homedir(), '.cursor-remote');
const STORE_FILE = join(STORE_DIR, 'mcp-approvals.json');

function load(): IApprovalData {
  if (!existsSync(STORE_FILE)) {
    return { approvedChats: [], updatedAt: Date.now() };
  }
  try {
    return JSON.parse(readFileSync(STORE_FILE, 'utf-8')) as IApprovalData;
  } catch {
    return { approvedChats: [], updatedAt: Date.now() };
  }
}

function save(data: IApprovalData): void {
  if (!existsSync(STORE_DIR)) {
    mkdirSync(STORE_DIR, { recursive: true });
  }
  data.updatedAt = Date.now();
  writeFileSync(STORE_FILE, JSON.stringify(data, null, 2), 'utf-8');
}

export class McpApprovalStore {
  isChatApproved(chatId: string): boolean {
    return load().approvedChats.includes(chatId);
  }

  approveChat(chatId: string): void {
    const data = load();
    if (!data.approvedChats.includes(chatId)) {
      data.approvedChats.push(chatId);
      save(data);
    }
  }

  revokeChat(chatId: string): void {
    const data = load();
    data.approvedChats = data.approvedChats.filter((id) => id !== chatId);
    save(data);
  }
}
