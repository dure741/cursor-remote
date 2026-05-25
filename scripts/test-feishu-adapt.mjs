import {
  adaptForFeishu,
  parseMarkdownSegments,
  segmentsHaveTable,
  splitForFeishuCards,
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

console.log('feishu-adapt tests OK');
