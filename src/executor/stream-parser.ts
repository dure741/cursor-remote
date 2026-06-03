/**
 * Cursor Agent 输出流解析器
 */

import { basename } from 'path';

export interface IParsedChunk {
  raw: string;
  isProgress: boolean;
  filePath?: string;
  isFinal: boolean;
}

export function extractChangedFiles(output: string): string[] {
  const files = new Set<string>();

  const patterns = [
    /(?:Created|Wrote|Modified|Updated|Edited|Deleted)\s+(?:file:\s*|to:\s*)?(\S+\.\w+)/gi,
    /(?:Writing|Editing|Creating|Modifying)\s+(\S+\.\w+)/gi,
    /(?:^|\s)((?:[\w.-]+\/)+[\w.-]+\.\w+)/gm,
    /(?:^|\s)([A-Za-z]:\\[^\s]+\.\w+)/gm,
  ];

  for (const pattern of patterns) {
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(output)) !== null) {
      const filePath = match[1];
      if (filePath && !filePath.startsWith('http') && !filePath.includes('node_modules')) {
        files.add(filePath);
      }
    }
  }

  return [...files];
}

/** 从 stream-json tool_use 事件提取文件路径 */
export function extractFilesFromToolEvent(event: Record<string, unknown>): string[] {
  const files: string[] = [];
  const type = event['type'] as string | undefined;
  if (type !== 'tool_use' && type !== 'tool_call') return files;

  const input = (event['input'] ?? event['arguments']) as Record<string, unknown> | undefined;
  if (!input) return files;

  for (const key of ['path', 'file_path', 'target_file', 'filePath']) {
    const v = input[key];
    if (typeof v === 'string' && v.length > 0) {
      files.push(v);
    }
  }

  return files;
}

/** 从 stream-json tool_use 事件生成飞书进度行 */
export function formatToolProgress(event: Record<string, unknown>): string | null {
  const type = event['type'] as string | undefined;
  if (type !== 'tool_use' && type !== 'tool_call') return null;

  const name = String(event['name'] ?? event['tool_name'] ?? '').trim();
  const files = extractFilesFromToolEvent(event);
  const file = files[0] ? basename(files[0]) : null;
  const tool = name.toLowerCase();

  if (file) {
    if (/read|view|cat/.test(tool)) return `📖 正在读取 ${file}`;
    if (/write|edit|strreplace|patch|apply/.test(tool)) return `✏️ 正在修改 ${file}`;
    if (/grep|search|glob|find/.test(tool)) return `🔍 正在搜索 · ${file}`;
    if (/shell|terminal|run|exec|command/.test(tool)) return `⚙️ 正在执行命令…`;
    return name ? `🔧 ${name} · ${file}` : `🔧 正在处理 ${file}`;
  }

  if (/shell|terminal|run|exec|command/.test(tool)) return `⚙️ 正在执行命令…`;
  if (/grep|search|glob|find/.test(tool)) return `🔍 正在搜索…`;
  if (name) return `🔧 正在调用 ${name}…`;
  return '🔧 正在执行…';
}

/** 保留尾部内容，适合流式预览 */
export function truncateTail(text: string, maxLength: number): string {
  if (maxLength <= 0 || text.length <= maxLength) return text;
  return `…${text.slice(-Math.max(0, maxLength - 1))}`;
}

export function stripAnsi(text: string): string {
  return text.replace(/\x1B\[[0-9;]*[A-Za-z]/g, '').replace(/\x1B\].*?\x07/g, '');
}

export function truncateOutput(output: string, maxLength: number = 3000): string {
  if (output.length <= maxLength) return output;

  const head = output.slice(0, 500);
  const tail = output.slice(-maxLength + 600);
  return `${head}\n\n... (省略 ${output.length - maxLength + 100} 字符) ...\n\n${tail}`;
}
