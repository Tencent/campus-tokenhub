import { describe, expect, it } from 'vitest';
import { buildWorkBuddyEntry, buildWorkBuddyPrompt } from '@/lib/guide/workbuddy';

const BASE_INPUT = {
  modelId: 'qwen3-235b-a22b',
  modelName: '通义千问3 235B',
  endpoint: 'https://api.school.edu.cn/tokenhub/v1/chat/completions',
  apiKey: 'sk-test-123',
  supportsImages: true,
  maxInputTokens: 131072,
  maxOutputTokens: 8192,
};

/** 提示词里的模型 JSON 放在 ```json 代码块里，取出来单独校验 */
function extractPromptPayload(prompt: string): unknown {
  const startMarker = '```json\n';
  const start = prompt.indexOf(startMarker);
  const end = prompt.indexOf('\n```', start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return JSON.parse(prompt.slice(start + startMarker.length, end));
}

describe('buildWorkBuddyEntry', () => {
  it('按 WorkBuddy 自定义模型的字段写，不瞎猜能力', () => {
    expect(buildWorkBuddyEntry(BASE_INPUT)).toEqual({
      id: 'qwen3-235b-a22b',
      name: '通义千问3 235B',
      vendor: 'Custom',
      url: 'https://api.school.edu.cn/tokenhub/v1/chat/completions',
      apiKey: 'sk-test-123',
      supportsToolCall: true,
      supportsImages: true,
      supportsReasoning: false,
      useCustomProtocol: false,
      maxInputTokens: 131072,
      maxOutputTokens: 8192,
    });
  });

  it('模型支持深度思考时如实写 supportsReasoning: true', () => {
    const entry = buildWorkBuddyEntry({ ...BASE_INPUT, supportsReasoning: true });
    expect(entry.supportsReasoning).toBe(true);
    expect(entry.reasoning).toBeUndefined();
    expect(entry.onlyReasoning).toBeUndefined();
  });

  it('写思考模式与默认思考级别，与本地 WorkBuddy 配置的 glm-5.4 对齐', () => {
    const entry = buildWorkBuddyEntry({
      ...BASE_INPUT,
      modelId: 'glm-5.4',
      modelName: 'GLM-5.4',
      supportsReasoning: true,
      reasoning: {
        defaultEffort: 'low',
        supportedEfforts: ['low', 'high'],
        canDisableThinking: false,
      },
    });

    expect(entry).toMatchObject({
      supportsReasoning: true,
      onlyReasoning: true,
      reasoning: {
        defaultEffort: 'low',
        supportedEfforts: ['low', 'high'],
        canDisableThinking: false,
      },
    });
    // 字段顺序也与本地配置保持一致（方便直接比对 models.json）
    expect(Object.keys(entry).slice(0, 9)).toEqual([
      'id',
      'name',
      'vendor',
      'url',
      'apiKey',
      'supportsToolCall',
      'supportsImages',
      'supportsReasoning',
      'useCustomProtocol',
    ]);
    expect(Object.keys(entry).slice(9, 11)).toEqual(['onlyReasoning', 'reasoning']);
  });

  it('可关闭思考时不写 onlyReasoning，并保留 canDisableThinking: true', () => {
    const entry = buildWorkBuddyEntry({
      ...BASE_INPUT,
      supportsReasoning: true,
      reasoning: {
        defaultEffort: 'high',
        supportedEfforts: ['high', 'max'],
        canDisableThinking: true,
      },
    });

    expect(entry.onlyReasoning).toBeUndefined();
    expect(entry.reasoning).toEqual({
      defaultEffort: 'high',
      supportedEfforts: ['high', 'max'],
      canDisableThinking: true,
    });
  });

  it('只传 reasoning 不传 supportsReasoning 也会视为支持思考', () => {
    const entry = buildWorkBuddyEntry({
      ...BASE_INPUT,
      reasoning: {
        defaultEffort: 'medium',
        supportedEfforts: ['low', 'medium', 'high'],
        canDisableThinking: true,
      },
    });
    expect(entry.supportsReasoning).toBe(true);
    expect(entry.reasoning?.defaultEffort).toBe('medium');
  });

  it('没有展示名时退回模型 ID，目录读不到长度就不写这两个字段', () => {
    const entry = buildWorkBuddyEntry({
      modelId: 'deepseek-v4-flash',
      modelName: '   ',
      endpoint: BASE_INPUT.endpoint,
      apiKey: BASE_INPUT.apiKey,
      maxInputTokens: null,
      maxOutputTokens: 0,
    });

    expect(entry.name).toBe('deepseek-v4-flash');
    expect(entry.supportsImages).toBe(false);
    expect('maxInputTokens' in entry).toBe(false);
    expect('maxOutputTokens' in entry).toBe(false);
  });
});

describe('buildWorkBuddyPrompt', () => {
  const entry = buildWorkBuddyEntry(BASE_INPUT);

  it('提示词说明目标路径、备份、原结构合并规则，且绝不触碰 availableModels', () => {
    const prompt = buildWorkBuddyPrompt([entry]);

    expect(prompt).toContain('~/.workbuddy/models.json');
    expect(prompt).toContain('%USERPROFILE%\\.workbuddy\\models.json');
    expect(prompt).toContain('models.json.bak-');
    // 禁止整体替换：数组保持数组、对象保留已有字段并只合并 models 数组
    expect(prompt).toContain('不要整体替换目标文件');
    expect(prompt).toContain('保持文件原有的顶层结构');
    expect(prompt).toContain('现有文件是 JSON 数组时');
    expect(prompt).toContain('现有文件是 JSON 对象时');
    expect(prompt).toContain('文件不存在时');
    // 提示词保持精简
    expect(prompt.length).toBeLessThan(900 + JSON.stringify(entry).length);
    expect(prompt).not.toContain('不要写成裸数组');
    expect(prompt).not.toContain('改为对象格式');
    // availableModels 与企业账号可用模型白名单同名，写进去会把企业模型全部过滤掉
    expect(prompt).not.toContain('availableModels');
    expect(prompt).not.toContain('写入（或覆盖）models');
    expect(prompt).toContain('不要写入任何可用模型白名单');
    expect(prompt).toContain(BASE_INPUT.endpoint);
    expect(prompt).toContain('按 id 覆盖已有同 id 项');
    expect(prompt).toContain('请移除');
    expect(prompt).toContain('包括企业模型');
    expect(prompt).toContain('API Key');
    // 不再出现任何需要复制执行的命令 / 脚本
    expect(prompt).not.toContain('curl ');
    expect(prompt).not.toContain('powershell');
    expect(prompt).not.toContain('| bash');
  });

  it('提示词里的模型 JSON 可以原样解析，并带上思考模式字段', () => {
    const reasoningEntry = buildWorkBuddyEntry({
      ...BASE_INPUT,
      modelId: 'glm-5.4',
      modelName: 'GLM-5.4',
      supportsReasoning: true,
      reasoning: {
        defaultEffort: 'low',
        supportedEfforts: ['low', 'high'],
        canDisableThinking: false,
      },
    });

    expect(extractPromptPayload(buildWorkBuddyPrompt([reasoningEntry]))).toEqual([reasoningEntry]);
    expect(extractPromptPayload(buildWorkBuddyPrompt([entry]))).toEqual([entry]);
  });

  it('名称/Key 里带引号、美元符号和反斜杠也能原样写进 JSON', () => {
    const tricky = buildWorkBuddyEntry({
      ...BASE_INPUT,
      modelName: `含"引号"和$VAR与\\反斜杠`,
      apiKey: `sk-'quote'-"dquote"-$HOME-\\`,
    });

    const prompt = buildWorkBuddyPrompt([tricky]);
    expect(extractPromptPayload(prompt)).toEqual([tricky]);
    // 代码围栏没被内容提前闭合
    expect(prompt).toContain('完成后告诉我写入的 id 与名称');
  });

  it('多个模型会一次全部写进提示词', () => {
    const second = buildWorkBuddyEntry({
      ...BASE_INPUT,
      modelId: 'deepseek-v4-flash',
      modelName: 'DeepSeek V4 Flash',
      supportsImages: false,
      maxInputTokens: 1024000,
      maxOutputTokens: 348000,
    });
    const entries = [entry, second];

    const prompt = buildWorkBuddyPrompt(entries);
    const payload = extractPromptPayload(prompt) as { id: string }[];
    expect(payload).toEqual(entries);
    expect(payload.map((item) => item.id)).toEqual(['qwen3-235b-a22b', 'deepseek-v4-flash']);
  });
});
