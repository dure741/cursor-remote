import type { Client } from '@larksuiteoapi/node-sdk';
import { createWriteStream, existsSync, mkdirSync } from 'fs';
import { extname, join } from 'path';
import { pipeline } from 'stream/promises';
import { Readable } from 'stream';
import { getLogger } from '../utils/logger.js';
import type { IInboundAttachment, IMessageResourceType } from './event-handler.js';

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp']);
const FILE_EXT_SAFE = /^[a-zA-Z0-9._-]+$/;

function sanitizeFileName(name: string): string {
  const base = name.replace(/[/\\:*?"<>|]/g, '_').slice(0, 120);
  return FILE_EXT_SAFE.test(base) ? base : `file_${Date.now()}`;
}

function extForResource(type: IMessageResourceType, fileName?: string): string {
  if (fileName) {
    const ext = extname(fileName).toLowerCase();
    if (ext) return ext;
  }
  return type === 'image' ? '.png' : '.bin';
}

function isBufferLike(data: unknown): data is Buffer | ArrayBuffer | Uint8Array {
  return (
    Buffer.isBuffer(data) ||
    data instanceof ArrayBuffer ||
    data instanceof Uint8Array
  );
}

/** 从飞书消息资源 API 下载附件到本地 */
export class FeishuMediaDownloader {
  constructor(
    private client: Client,
    private inboundDir: string,
    private maxBytes: number
  ) {}

  async downloadAll(
    messageId: string,
    chatId: string,
    items: Array<{ type: IMessageResourceType; fileKey: string; fileName?: string }>
  ): Promise<IInboundAttachment[]> {
    const out: IInboundAttachment[] = [];
    const dir = join(this.inboundDir, chatId, messageId);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });

    for (let i = 0; i < items.length; i++) {
      const item = items[i]!;
      const ext = extForResource(item.type, item.fileName);
      const baseName = item.fileName
        ? sanitizeFileName(item.fileName)
        : `${item.type}_${i + 1}${ext}`;
      const localPath = join(dir, baseName.endsWith(ext) ? baseName : baseName + ext);

      await this.downloadOne(messageId, item.fileKey, item.type, localPath);
      const size = await this.assertSize(localPath);

      out.push({
        kind: item.type,
        localPath,
        feishuKey: item.fileKey,
        fileName: item.fileName,
        sizeBytes: size,
      });
    }
    return out;
  }

  private async downloadOne(
    messageId: string,
    fileKey: string,
    type: IMessageResourceType,
    destPath: string
  ): Promise<void> {
    const logger = getLogger();
    const res = await this.client.im.messageResource.get({
      path: { message_id: messageId, file_key: fileKey },
      params: { type },
    });

    // SDK 返回 { writeFile, getReadableStream, headers }，不是 axios 的 data buffer
    if (res && typeof res.writeFile === 'function') {
      await res.writeFile(destPath);
      logger.debug({ messageId, fileKey, destPath }, '消息资源已下载 (writeFile)');
      return;
    }

    if (res && typeof res.getReadableStream === 'function') {
      await pipeline(res.getReadableStream(), createWriteStream(destPath));
      logger.debug({ messageId, fileKey, destPath }, '消息资源流式已下载');
      return;
    }

    const raw = (res as { data?: unknown })?.data ?? res;
    if (isBufferLike(raw)) {
      const buf = Buffer.isBuffer(raw)
        ? raw
        : raw instanceof ArrayBuffer
          ? Buffer.from(new Uint8Array(raw))
          : Buffer.from(raw);
      await import('fs/promises').then((fs) => fs.writeFile(destPath, buf));
      logger.debug({ messageId, fileKey, bytes: buf.length }, '消息资源已下载');
      return;
    }

    if (raw && typeof raw === 'object' && 'pipe' in raw && typeof (raw as Readable).pipe === 'function') {
      await pipeline(raw as Readable, createWriteStream(destPath));
      logger.debug({ messageId, fileKey, destPath }, '消息资源流式已下载');
      return;
    }

    throw new Error(`无法解析飞书资源响应: message=${messageId} key=${fileKey}`);
  }

  private async assertSize(localPath: string): Promise<number> {
    const { stat } = await import('fs/promises');
    const st = await stat(localPath);
    if (st.size > this.maxBytes) {
      await import('fs/promises').then((fs) => fs.unlink(localPath));
      throw new Error(
        `附件过大 (${(st.size / 1024 / 1024).toFixed(1)}MB)，上限 ${(this.maxBytes / 1024 / 1024).toFixed(0)}MB`
      );
    }
    return st.size;
  }

  static isImagePath(path: string): boolean {
    return IMAGE_EXT.has(extname(path).toLowerCase());
  }
}

/** 上传本地图片到飞书，返回 image_key */
export async function uploadFeishuImage(
  client: Client,
  localPath: string
): Promise<string> {
  const { createReadStream } = await import('fs');
  const res = await client.im.image.create({
    data: {
      image_type: 'message',
      image: createReadStream(localPath),
    },
  });
  const key = (res as { data?: { image_key?: string } })?.data?.image_key;
  if (!key) throw new Error(`图片上传失败: ${localPath}`);
  return key;
}
