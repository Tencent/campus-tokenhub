import { describe, expect, it } from 'vitest';
import {
  AI_TOOL_LIST,
  CUSTOM_MODEL_OPTION,
  buildToolSnippets,
  chatToolModels,
  resolveSelectedModelId,
} from '@/lib/guide/ai-tools';
import type { GuideModel } from '@/lib/guide/workbuddy';

const BASE = {
  baseUrl: 'https://ai.school.edu.cn/tokenhub',
  apiKey: 'sk-test-123',
  modelId: 'deepseek-v3',
};

function guideModel(id: string, blocked: string | null = null): GuideModel {
  return {
    id,
    name: id,
    supportsImages: false,
    supportsReasoning: false,
    reasoning: null,
    maxInputTokens: null,
    maxOutputTokens: null,
    workbuddyBlockedReason: blocked,
  };
}

const MODELS: GuideModel[] = [
  guideModel('deepseek-v3'),
  guideModel('text-embedding-3-large', '向量嵌入模型（输出向量）'),
  guideModel('qwen-max'),
  guideModel('wanx-v1', '文生图模型（输出图片）'),
];

describe('AI_TOOL_LIST', () => {
  it('五个工具按展示顺序排列，WorkBuddy 在首位', () => {
    expect(AI_TOOL_LIST.map((tool) => tool.key)).toEqual([
      'workbuddy',
      'claude-code',
      'codex',
      'openclaw',
      'hermes',
    ]);
  });

  it('不包含 QoderWork（Base URL 由客户端内置，无法自定义）', () => {
    expect(AI_TOOL_LIST.map((tool) => tool.key)).not.toContain('qoderwork');
  });

  it('每个工具都声明协议与是否支持一键写入', () => {
    for (const tool of AI_TOOL_LIST) {
      expect(tool.label).toBeTruthy();
      expect(tool.protocol).toBeTruthy();
      expect(typeof tool.oneClick).toBe('boolean');
    }
    // 全站只有 WorkBuddy 提供一键写入
    expect(AI_TOOL_LIST.filter((tool) => tool.oneClick).map((tool) => tool.key)).toEqual(['workbuddy']);
  });
});

describe('chatToolModels', () => {
  it('只保留能接入对话客户端的模型，非对话模型一个都不留', () => {
    expect(chatToolModels(MODELS).map((model) => model.id)).toEqual(['deepseek-v3', 'qwen-max']);
  });

  it('空目录返回空数组，不抛错', () => {
    expect(chatToolModels([])).toEqual([]);
  });
});

describe('resolveSelectedModelId', () => {
  it('下拉选中的模型原样返回', () => {
    expect(resolveSelectedModelId({ selected: 'qwen-max', custom: 'ignored' }, MODELS)).toBe('qwen-max');
  });

  it('选「自定义」时取手填值并去掉首尾空格', () => {
    expect(
      resolveSelectedModelId({ selected: CUSTOM_MODEL_OPTION, custom: '  my-private-model ' }, MODELS)
    ).toBe('my-private-model');
  });

  it('选「自定义」但没填时返回空串，交给调用方决定占位符', () => {
    expect(resolveSelectedModelId({ selected: CUSTOM_MODEL_OPTION, custom: '   ' }, MODELS)).toBe('');
  });

  it('还没选时兜底到第一个可接入模型，跳过非对话模型', () => {
    expect(resolveSelectedModelId({ selected: '', custom: '' }, MODELS)).toBe('deepseek-v3');
  });

  it('目录只有非对话模型时兜底为空串', () => {
    const embedOnly = [guideModel('text-embedding-3-large', '向量嵌入模型（输出向量）')];
    expect(resolveSelectedModelId({ selected: '', custom: '' }, embedOnly)).toBe('');
  });
});

describe('buildToolSnippets / workbuddy', () => {
  it('WorkBuddy 不生成片段（由 WorkBuddyCard 组件承载完整流程）', () => {
    expect(buildToolSnippets('workbuddy', BASE)).toEqual([]);
  });
});

describe('buildToolSnippets / claude-code', () => {
  const snippets = buildToolSnippets('claude-code', BASE);

  it('产出 macOS/Linux 与 Windows 两份', () => {
    expect(snippets.map((item) => item.platform)).toEqual(['unix', 'windows']);
  });

  it('走 Anthropic Messages 协议，Base URL 不带 /v1', () => {
    const unix = snippets.find((item) => item.platform === 'unix')!.code;
    // Claude Code 的 ANTHROPIC_BASE_URL 是 origin，SDK 自己拼 /v1/messages
    expect(unix).toContain('ANTHROPIC_BASE_URL="https://ai.school.edu.cn/tokenhub"');
    expect(unix).toContain('ANTHROPIC_AUTH_TOKEN="sk-test-123"');
    expect(unix).toContain('ANTHROPIC_MODEL="deepseek-v3"');
  });

  it('Windows 用 $env: 语法', () => {
    const win = snippets.find((item) => item.platform === 'windows')!.code;
    expect(win).toContain('$env:ANTHROPIC_BASE_URL');
    expect(win).toContain('$env:ANTHROPIC_AUTH_TOKEN');
  });
});

describe('buildToolSnippets / codex', () => {
  const snippets = buildToolSnippets('codex', BASE);

  it('产出 TOML 配置', () => {
    const code = snippets[0].code;
    expect(code).toContain('model = "deepseek-v3"');
    expect(code).toContain('model_provider = "tokenplan"');
    expect(code).toContain('wire_api = "responses"');
    // Base URL 必须带 /v1（Codex 的 base_url 是完整前缀）
    expect(code).toContain('base_url = "https://ai.school.edu.cn/tokenhub/v1"');
  });

  it('Codex 的已知限制写进说明（previous_response_id 409）', () => {
    const tool = AI_TOOL_LIST.find((item) => item.key === 'codex')!;
    expect(tool.limitation).toContain('previous_response_id');
    expect(tool.limitation).toContain('409');
  });
});

describe('buildToolSnippets / openclaw', () => {
  const snippets = buildToolSnippets('openclaw', BASE);

  it('产出 JSON 配置，供应商 ID 为 tokenplan-intern', () => {
    const code = snippets[0].code;
    expect(code).toContain('"tokenplan-intern"');
    expect(code).toContain('"baseUrl": "https://ai.school.edu.cn/tokenhub/v1"');
    expect(code).toContain('"api": "openai-completions"');
    expect(code).toContain('"id": "deepseek-v3"');
  });

  it('产出的是合法 JSON', () => {
    expect(() => JSON.parse(snippets[0].code)).not.toThrow();
  });
});

describe('buildToolSnippets / hermes', () => {
  const snippets = buildToolSnippets('hermes', BASE);

  it('产出 YAML 配置', () => {
    const code = snippets[0].code;
    expect(code).toContain('default: deepseek-v3');
    expect(code).toContain('provider: custom');
    expect(code).toContain('base_url: https://ai.school.edu.cn/tokenhub/v1');
    expect(code).toContain('api_key: sk-test-123');
  });
});

describe('buildToolSnippets / 转义', () => {
  it('Key 含单引号时 shell 转义正确', () => {
    const snippets = buildToolSnippets('claude-code', { ...BASE, apiKey: "sk-a'b" });
    const unix = snippets.find((item) => item.platform === 'unix')!.code;
    // 双引号内 ' 是字面量，不需要转义；只要不跳出双引号即可
    expect(unix).toContain(`ANTHROPIC_AUTH_TOKEN="sk-a'b"`);
  });

  it('Key 含双引号时被正确转义，不会截断赋值', () => {
    const snippets = buildToolSnippets('claude-code', { ...BASE, apiKey: 'sk-a"b' });
    const unix = snippets.find((item) => item.platform === 'unix')!.code;
    expect(unix).toContain(`ANTHROPIC_AUTH_TOKEN="sk-a\\"b"`);
  });

  it('Key 含反斜杠与 $ 时在双引号内被转义', () => {
    const snippets = buildToolSnippets('claude-code', { ...BASE, apiKey: 'sk-a\\b$c' });
    const unix = snippets.find((item) => item.platform === 'unix')!.code;
    // $ 不转义会被 shell 展开成空串
    expect(unix).toContain('sk-a\\\\b\\$c');
  });

  it('Base URL 尾部斜杠不重复拼接', () => {
    const snippets = buildToolSnippets('codex', { ...BASE, baseUrl: 'https://x/tokenhub///' });
    expect(snippets[0].code).toContain('base_url = "https://x/tokenhub/v1"');
    expect(snippets[0].code).not.toContain('tokenhub///v1');
  });

  it('无 Key 时用占位符', () => {
    const snippets = buildToolSnippets('claude-code', { ...BASE, apiKey: null });
    const unix = snippets.find((item) => item.platform === 'unix')!.code;
    expect(unix).toContain('$PORTAL_KEY');
  });
});
