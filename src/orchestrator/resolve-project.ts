import { existsSync } from 'fs';
import { homedir } from 'os';
import { isAbsolute, resolve } from 'path';
import type { ICursorConfig } from '../config.js';

export interface IResolvedProject {
  projectPath: string;
  /** 若由 @别名 解析，则为别名 */
  alias?: string;
}

/**
 * 解析项目路径：别名、@alias、Windows 盘符路径、~/
 */
export function resolveProjectPath(
  raw: string | undefined,
  config: ICursorConfig,
  chatDefaultPath?: string
): IResolvedProject {
  const fallback = chatDefaultPath ?? config.defaultProjectPath;

  if (!raw || !raw.trim()) {
    return { projectPath: fallback };
  }

  let input = raw.trim();

  if (input.startsWith('@')) {
    const alias = input.slice(1).split(/\s+/)[0];
    const mapped = config.projectAliases[alias];
    if (mapped) {
      return { projectPath: mapped, alias };
    }
    throw new Error(`未知项目别名: @${alias}，请在 PROJECT_ALIASES 中配置`);
  }

  if (input.startsWith('~')) {
    input = input.replace(/^~/, homedir());
  }

  const projectPath = isAbsolute(input) ? input : resolve(fallback, input);

  if (!existsSync(projectPath)) {
    throw new Error(`项目路径不存在: ${projectPath}`);
  }

  return { projectPath };
}
