import { existsSync } from 'fs';
import { homedir, platform } from 'os';
import type { IAppConfig } from '../config.js';
import { getLogger } from '../utils/logger.js';

export interface IStartupCheckResult {
  warnings: string[];
  errors: string[];
}

export function runStartupChecks(config: IAppConfig): IStartupCheckResult {
  const warnings: string[] = [];
  const errors: string[] = [];

  if (!config.feishu.appId || !config.feishu.appSecret) {
    errors.push('缺少 FEISHU_APP_ID / FEISHU_APP_SECRET');
  }

  if (!existsSync(config.cursor.defaultProjectPath)) {
    errors.push(`DEFAULT_PROJECT_PATH 不存在: ${config.cursor.defaultProjectPath}`);
  } else {
    const home = homedir();
    const def = config.cursor.defaultProjectPath;
    if (def === home || def === process.cwd()) {
      warnings.push(
        'DEFAULT_PROJECT_PATH 指向过宽目录，建议改为单个仓库路径，或使用 @别名 / /project'
      );
    }
  }

  if (!existsSync(config.cursor.agentPath)) {
    warnings.push(`cursor-agent 路径不存在: ${config.cursor.agentPath}`);
  }

  if (platform() === 'win32') {
    const node = process.env['CURSOR_AGENT_NODE'];
    const index = process.env['CURSOR_AGENT_INDEX'];
    if (!node || !index) {
      warnings.push(
        'Windows 建议配置 CURSOR_AGENT_NODE 与 CURSOR_AGENT_INDEX，避免 agent.cmd 拆坏 prompt'
      );
    } else if (!existsSync(node) || !existsSync(index)) {
      warnings.push('CURSOR_AGENT_NODE 或 CURSOR_AGENT_INDEX 路径不存在');
    }
  }

  const logger = getLogger();
  for (const w of warnings) logger.warn({ check: w }, '启动自检');
  for (const e of errors) logger.error({ check: e }, '启动自检失败');

  return { warnings, errors };
}
