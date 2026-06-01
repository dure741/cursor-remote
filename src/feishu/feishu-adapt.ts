/** 飞书展示适配：Mermaid/HTML/代码引用、GFM 表格解析、分片 */

import { platform } from 'os';

/** 单行提示，避免 Windows shell 下多行 argv 被截断 */
export const DEFAULT_FEISHU_HINT =
  '[飞书回复] 简洁分段；避免 Mermaid/HTML/LaTeX；表格用标准 Markdown 表格；代码用 fenced block；约 3000 字内。';

/** 历史多行 hint 被截断后 Agent 只剩第一行 */
const HINT_ONLY_MARKERS = ['[飞书回复约束]', '[飞书回复]'] as const;

/** 将多行/含 --- 的自定义 hint 压成单行，避免 Windows argv 截断 */
export function collapseFeishuHint(hint: string): string {
  return hint
    .replace(/\r?\n/g, ' ')
    .replace(/\s*---+\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 用户任务是否为空或仅为飞书格式前缀（传参截断或误发） */
export function isHintOnlyUserPrompt(prompt: string): boolean {
  const t = prompt.trim();
  if (!t) return true;
  if (HINT_ONLY_MARKERS.some((m) => t === m)) return true;
  if (t.startsWith('[飞书回复约束]') && t.length <= 40 && !/[？?]/.test(t)) return true;
  return false;
}

export const FEISHU_HINT_ONLY_REPLY =
  '未收到你的具体任务（可能只有格式前缀）。请发 /new 清会话后，直接写要做的事，例如：列出 src 目录。若仍异常，在 config.env 设 FEISHU_AGENT_HINT=false 并重启服务。';

export const MAX_TABLES_PER_CARD = 5;
export const MAX_TABLE_COLUMNS = 50;

export type FeishuSegment =
  | { type: 'markdown'; content: string }
  | { type: 'table'; headers: string[]; rows: string[][] };

export interface IFeishuAdaptOptions {
  /** 单卡、未分片时的最大字符（头尾保留） */
  singleCardMaxChars?: number;
}

/**
 * 拼入飞书格式提示，并处理 Windows shell 传参（多行会在首行后被 cmd 截断）
 */
export function wrapPromptForFeishu(
  prompt: string,
  enabled: boolean,
  customHint?: string
): string {
  const user = prompt.trim();
  if (!enabled) return toAgentArgvPrompt(user);

  const hint = collapseFeishuHint(customHint?.trim() || DEFAULT_FEISHU_HINT);
  if (!user) return '';
  // 用户任务放前面；禁止用 " --- "（Windows shell 会拆成独立参数，触发 unknown option '---'）
  const combined = `${user}（飞书格式：${hint}）`;
  return toAgentArgvPrompt(combined);
}

/** cursor-agent 末位参数：Windows + shell 模式下禁止未转义换行 */
export function toAgentArgvPrompt(text: string): string {
  if (platform() !== 'win32') return text;
  return text.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
}

/** 发送前正文清洗（表格仍保留 GFM，供 parseMarkdownSegments 使用） */
export function adaptForFeishu(raw: string, options?: IFeishuAdaptOptions): string {
  let text = raw;
  text = replaceMermaidBlocks(text);
  text = stripHtmlBlocks(text);
  text = normalizeCursorCodeFences(text);
  text = text.replace(/\n{4,}/g, '\n\n\n');

  const max = options?.singleCardMaxChars;
  if (max && max > 0 && text.length > max) {
    text = truncateHeadTail(text, max);
  }
  return text.trim();
}

function replaceMermaidBlocks(text: string): string {
  return text.replace(/```mermaid[\s\S]*?```/gi, '\n[流程图请在电脑终端查看]\n');
}

function stripHtmlBlocks(text: string): string {
  return text
    .replace(/<details[^>]*>([\s\S]*?)<\/details>/gi, '$1')
    .replace(/<[^>]+>/g, '');
}

/** Cursor 行号引用 ```12:15:path → 标准 fenced + 路径注释 */
function normalizeCursorCodeFences(text: string): string {
  return text.replace(
    /```(\d+):(\d+):([^\n`]+)\n([\s\S]*?)```/g,
    (_m, start: string, end: string, path: string, body: string) => {
      const lang = guessLangFromPath(path);
      return `\`\`\`${lang}\n// ${path}:${start}-${end}\n${body}\`\`\``;
    }
  );
}

function guessLangFromPath(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  const map: Record<string, string> = {
    ts: 'typescript',
    tsx: 'typescript',
    js: 'javascript',
    jsx: 'javascript',
    py: 'python',
    go: 'go',
    rs: 'rust',
    java: 'java',
    md: 'markdown',
    json: 'json',
    yaml: 'yaml',
    yml: 'yaml',
    sh: 'bash',
    ps1: 'powershell',
  };
  return map[ext] ?? '';
}

function truncateHeadTail(text: string, max: number): string {
  const note = '\n\n…（中间已省略，完整内容见本机 cursor-remote 终端日志）\n\n';
  const budget = max - note.length;
  if (budget < 200) return text.slice(0, max) + '…';
  const head = Math.floor(budget * 0.55);
  const tail = budget - head;
  return text.slice(0, head) + note + text.slice(-tail);
}

/** 解析 GFM 表格为交替片段 */
export function parseMarkdownSegments(text: string): FeishuSegment[] {
  const lines = text.split('\n');
  const segments: FeishuSegment[] = [];
  let mdBuf: string[] = [];
  let i = 0;

  const flushMd = (): void => {
    const content = mdBuf.join('\n').trim();
    if (content) segments.push({ type: 'markdown', content });
    mdBuf = [];
  };

  while (i < lines.length) {
    const table = tryParseTableAt(lines, i);
    if (table) {
      flushMd();
      segments.push({ type: 'table', headers: table.headers, rows: table.rows });
      i = table.nextIndex;
      continue;
    }
    mdBuf.push(lines[i]!);
    i++;
  }
  flushMd();
  return segments.length ? segments : [{ type: 'markdown', content: text.trim() || '（无内容）' }];
}

function tryParseTableAt(
  lines: string[],
  start: number
): { headers: string[]; rows: string[][]; nextIndex: number } | null {
  if (start + 1 >= lines.length) return null;
  const headerLine = lines[start]!;
  const sepLine = lines[start + 1]!;
  if (!isTableRow(headerLine) || !isSeparatorRow(sepLine)) return null;

  const headers = parseTableCells(headerLine);
  if (headers.length < 2) return null;

  const rows: string[][] = [];
  let j = start + 2;
  while (j < lines.length && isTableRow(lines[j]!)) {
    rows.push(parseTableCells(lines[j]!));
    j++;
  }
  if (rows.length === 0) return null;
  return { headers, rows, nextIndex: j };
}

function isTableRow(line: string): boolean {
  const t = line.trim();
  return t.includes('|') && (t.match(/\|/g)?.length ?? 0) >= 2;
}

function isSeparatorRow(line: string): boolean {
  const t = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells = t.split('|').map((c) => c.trim());
  return cells.length >= 2 && cells.every((c) => /^:?-{3,}:?$/.test(c));
}

function parseTableCells(line: string): string[] {
  let t = line.trim();
  if (t.startsWith('|')) t = t.slice(1);
  if (t.endsWith('|')) t = t.slice(0, -1);
  return t.split('|').map((c) => c.trim());
}

export function segmentsHaveTable(segments: FeishuSegment[]): boolean {
  return segments.some((s) => s.type === 'table');
}

export function tableToCodeBlock(headers: string[], rows: string[][]): string {
  const widths = headers.map((h, i) =>
    Math.max(h.length, ...rows.map((r) => (r[i] ?? '').length))
  );
  const pad = (s: string, w: number) => s.padEnd(w);
  const headerLine = headers.map((h, i) => pad(h, widths[i]!)).join(' | ');
  const sep = widths.map((w) => '-'.repeat(w)).join('-|-');
  const body = rows.map((r) => headers.map((_, i) => pad(r[i] ?? '', widths[i]!)).join(' | '));
  return ['```', headerLine, sep, ...body, '```'].join('\n');
}

export interface ISplitForFeishuCardsOptions {
  chunkChars: number;
  maxCards: number;
}

/** 在段落边界分片，不切断表格块与 fenced 代码块 */
export function splitForFeishuCards(
  text: string,
  options: ISplitForFeishuCardsOptions
): string[] {
  const { chunkChars, maxCards } = options;
  if (!text || text.length <= chunkChars) return [text];

  const protectedRanges = findProtectedRanges(text);
  const parts: string[] = [];
  let start = 0;

  while (start < text.length) {
    let end = Math.min(start + chunkChars, text.length);
    if (end < text.length) {
      end = findSplitPoint(text, start, end, protectedRanges);
    }
    const chunk = text.slice(start, end).trim();
    if (chunk) parts.push(chunk);
    start = end;
    while (start < text.length && /\s/.test(text[start]!)) start++;
  }

  if (parts.length <= maxCards) return parts;

  const kept = parts.slice(0, maxCards - 1);
  const merged = parts.slice(maxCards - 1).join('\n\n');
  const note =
    '\n\n…（后续内容已合并至本卡，更早部分见上一卡 / 完整见终端）\n\n';
  const lastBudget = chunkChars - note.length;
  kept.push(
    merged.length > lastBudget && lastBudget > 200
      ? truncateHeadTail(merged, lastBudget) + note
      : merged + note
  );
  return kept;
}

function findProtectedRanges(text: string): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  const lines = text.split('\n');
  let offset = 0;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const table = tryParseTableAt(lines, i);
    if (table) {
      let endOff = offset;
      for (let k = i; k < table.nextIndex; k++) {
        endOff += lines[k]!.length + 1;
      }
      ranges.push({ start: offset, end: endOff });
      offset = endOff;
      i = table.nextIndex;
      continue;
    }
    if (line.trim().startsWith('```')) {
      const fenceStart = offset;
      let j = i + 1;
      while (j < lines.length && !lines[j]!.trim().startsWith('```')) j++;
      if (j < lines.length) j++;
      let endOff = offset;
      for (let k = i; k < j; k++) endOff += lines[k]!.length + 1;
      ranges.push({ start: fenceStart, end: endOff });
      offset = endOff;
      i = j;
      continue;
    }
    offset += line.length + 1;
    i++;
  }
  return ranges;
}

function inProtected(pos: number, ranges: Array<{ start: number; end: number }>): boolean {
  return ranges.some((r) => pos > r.start && pos < r.end);
}

function findSplitPoint(
  text: string,
  start: number,
  preferredEnd: number,
  protectedRanges: Array<{ start: number; end: number }>
): number {
  const min = start + Math.floor((preferredEnd - start) * 0.5);
  for (let p = preferredEnd; p >= min; p--) {
    if (inProtected(p, protectedRanges)) continue;
    if (text.slice(p - 2, p) === '\n\n') return p;
    if (text[p - 1] === '\n' && !inProtected(p, protectedRanges)) return p;
  }
  if (!inProtected(preferredEnd, protectedRanges)) return preferredEnd;
  for (let p = preferredEnd; p > start; p--) {
    if (!inProtected(p, protectedRanges)) return p;
  }
  return preferredEnd;
}
