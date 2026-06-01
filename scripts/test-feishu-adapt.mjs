import {
  adaptForFeishu,
  collapseFeishuHint,
  isHintOnlyUserPrompt,
  parseMarkdownSegments,
  segmentsHaveTable,
  splitForFeishuCards,
  wrapPromptForFeishu,
} from '../dist/feishu/feishu-adapt.js';

const tableMd = `
简介

| 列A | 列B |
| --- | --- |
| 1 | 2 |
| 3 | 4 |
`;

const segments = parseMarkdownSegments(adaptForFeishu(tableMd));
if (!segmentsHaveTable(segments)) throw new Error('table not parsed');
if (segments.find((s) => s.type === 'table')?.rows.length !== 2) {
  throw new Error('table rows wrong');
}

const mermaid = adaptForFeishu('```mermaid\ngraph TD\nA-->B\n```');
if (!mermaid.includes('流程图请在电脑终端查看')) throw new Error('mermaid adapt failed');

const chunks = splitForFeishuCards('a\n\n'.repeat(4000), { chunkChars: 100, maxCards: 3 });
if (chunks.length < 2 || chunks.length > 3) throw new Error('split count wrong');

const multiHint = `[飞书回复约束]
- 分段
---
`;
if (collapseFeishuHint(multiHint).includes('\n')) throw new Error('collapse hint failed');
if (!isHintOnlyUserPrompt('[飞书回复约束]')) throw new Error('hint-only detect failed');
if (isHintOnlyUserPrompt('列出 src 目录')) throw new Error('false positive hint-only');
const wrapped = wrapPromptForFeishu('列出目录', true);
if (!wrapped.includes('列出目录') || !wrapped.includes('飞书格式')) {
  throw new Error('wrap prompt failed');
}
if (wrapPromptForFeishu('', true) !== '') throw new Error('empty user should not return hint only');

console.log('feishu-adapt tests OK');
