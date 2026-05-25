import * as lark from '@larksuiteoapi/node-sdk';
import {
  adaptForFeishu,
  MAX_TABLE_COLUMNS,
  MAX_TABLES_PER_CARD,
  parseMarkdownSegments,
  segmentsHaveTable,
  tableToCodeBlock,
  type FeishuSegment,
} from './feishu-adapt.js';

/** 飞书富文本/卡片 content 字段长度建议上限 */
export const FEISHU_CONTENT_MAX_CHARS = 28_000;

export type FeishuMsgFormat = 'sdk_card' | 'md_post';

export function parseMsgFormat(raw: string): FeishuMsgFormat {
  return raw.trim().toLowerCase() === 'md_post' ? 'md_post' : 'sdk_card';
}

export function prepareAgentText(raw: string): string {
  return adaptForFeishu(raw, { singleCardMaxChars: FEISHU_CONTENT_MAX_CHARS });
}

/**
 * 使用官方 SDK 生成消息卡片（interactive + markdown 组件）
 * @see https://github.com/larksuite/node-sdk#消息卡片
 */
export function buildSdkCardContent(
  title: string,
  markdown: string,
  options?: { forceDefaultCard?: boolean }
): string {
  const adapted = prepareAgentText(markdown);
  if (!options?.forceDefaultCard) {
    const segments = parseMarkdownSegments(adapted);
    if (segmentsHaveTable(segments)) {
      return buildCardV2FromSegments(segments, title);
    }
  }
  return lark.messageCard.defaultCard({
    title: title.slice(0, 100) || '任务结果',
    content: adapted,
  });
}

/**
 * 富文本 post + md 标签（SDK 未封装，仅一行 JSON，对齐开放平台文档）
 */
export function buildMdPostContent(title: string, markdown: string): string {
  const text = prepareAgentText(markdown);
  return JSON.stringify({
    zh_cn: {
      title: title.slice(0, 200) || '任务结果',
      content: [[{ tag: 'md', text }]],
    },
  });
}

/** 卡片 JSON 2.0：markdown + 原生 table 混排 */
export function buildCardV2FromSegments(segments: FeishuSegment[], title: string): string {
  const elements: Record<string, unknown>[] = [];
  let tableCount = 0;

  for (const seg of segments) {
    if (seg.type === 'markdown') {
      if (seg.content.trim()) {
        elements.push({ tag: 'markdown', content: seg.content });
      }
      continue;
    }

    tableCount++;
    if (tableCount > MAX_TABLES_PER_CARD) {
      elements.push({
        tag: 'markdown',
        content: tableToCodeBlock(seg.headers, seg.rows) + `\n\n（表 ${tableCount} 见终端）`,
      });
      continue;
    }

    const el = buildTableElement(seg.headers, seg.rows, `table_${tableCount}`);
    if (el) {
      elements.push(el);
    } else {
      elements.push({
        tag: 'markdown',
        content: tableToCodeBlock(seg.headers, seg.rows) + '\n\n（表格过宽，完整见终端）',
      });
    }
  }

  if (elements.length === 0) {
    elements.push({ tag: 'markdown', content: '（无内容）' });
  }

  const card = {
    schema: '2.0',
    config: { wide_screen_mode: true },
    header: {
      title: { tag: 'plain_text', content: title.slice(0, 100) || '任务结果' },
    },
    body: { elements },
  };
  return JSON.stringify(card);
}

function buildTableElement(
  headers: string[],
  rows: string[][],
  elementId: string
): Record<string, unknown> | null {
  const colCount = Math.min(headers.length, MAX_TABLE_COLUMNS);
  if (colCount < 2) return null;

  const columns = headers.slice(0, colCount).map((h, i) => ({
    name: `col_${i}`,
    display_name: h || `列${i + 1}`,
    data_type: 'text',
    width: 'auto',
  }));

  const tableRows = rows.map((row) => {
    const obj: Record<string, string> = {};
    for (let i = 0; i < colCount; i++) {
      obj[`col_${i}`] = row[i] ?? '';
    }
    return obj;
  });

  const pageSize = Math.min(10, Math.max(1, Math.min(5, tableRows.length)));

  const el: Record<string, unknown> = {
    tag: 'table',
    element_id: elementId,
    page_size: pageSize,
    row_height: 'low',
    columns,
    rows: tableRows,
  };

  if (tableRows.length > 50) {
    return null;
  }

  return el;
}

export function buildInteractiveContent(title: string, markdown: string): string {
  return buildSdkCardContent(title, markdown);
}
