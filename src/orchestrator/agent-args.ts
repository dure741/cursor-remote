import type { AgentMode, ICursorConfig, SandboxMode } from '../config.js';
import { wrapPromptForFeishu } from '../feishu/feishu-adapt.js';
import type { ITask } from '../task/types.js';

export interface IAgentSpawnOptions {
  args: string[];
  approveMcps: boolean;
  /** 实际传给 cursor-agent 的末位 prompt（含飞书前缀） */
  agentPrompt: string;
}

export interface IBuildAgentArgsInput {
  task: ITask;
  config: ICursorConfig;
  resumeSessionId?: string;
  /** 用户已在飞书确认扩展 */
  mcpApproved: boolean;
  /** 任务级覆盖 */
  modeOverride?: AgentMode;
  modelOverride?: string;
}

export function buildAgentArgs(input: IBuildAgentArgsInput): IAgentSpawnOptions {
  const { task, config, resumeSessionId, mcpApproved, modeOverride, modelOverride } = input;

  const args = [
    '-p',
    '--output-format',
    'stream-json',
    '--stream-partial-output',
    '--force',
    '--trust',
    '--workspace',
    task.projectPath,
  ];

  if (resumeSessionId) {
    args.push('--resume', resumeSessionId);
  }

  const mode = modeOverride ?? task.agentMode ?? config.agentMode;
  if (mode === 'plan' || mode === 'ask') {
    args.push('--mode', mode);
  }

  const model = modelOverride ?? task.model ?? config.model;
  if (model) {
    args.push('--model', model);
  }

  const sandbox: SandboxMode = config.sandbox;
  if (sandbox === 'enabled' || sandbox === 'disabled') {
    args.push('--sandbox', sandbox);
  }

  const approveMcps =
    config.approveMcpsAfterConfirm && (config.mcpSkipConfirm || mcpApproved);

  if (approveMcps) {
    args.push('--approve-mcps');
  }

  const prompt = wrapPromptForFeishu(
    task.prompt,
    config.feishuAgentHint,
    config.feishuAgentHintText
  );
  args.push(prompt);

  return { args, approveMcps, agentPrompt: prompt };
}
