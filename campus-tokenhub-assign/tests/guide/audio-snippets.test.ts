import { describe, expect, it } from 'vitest';
import { buildAudioSnippets } from '@/lib/guide/audio-snippets';

const BASE = {
  baseUrl: 'https://ai.school.edu.cn/tokenhub',
  apiKey: 'sk-test-123',
  modelId: 'cosyvoice-v2',
};

describe('buildAudioSnippets / tts', () => {
  const snippets = buildAudioSnippets('tts', {
    ...BASE,
    text: '你好，世界',
    voice: 'longxiaochun',
  });

  it('产出 cURL / Python / Node 三份', () => {
    expect(snippets.map((item) => item.tab)).toEqual(['curl', 'python', 'node']);
  });

  it('cURL 用 -o 把二进制音频写到文件，而不是打印到终端', () => {
    const curl = snippets.find((item) => item.tab === 'curl')!.code;
    expect(curl).toContain('/v1/audio/speech');
    expect(curl).toContain('-o out.mp3');
    expect(curl).toContain('"input":"你好，世界"');
    expect(curl).toContain('"voice":"longxiaochun"');
  });

  it('Python 用 audio.speech.create，不能出现 cast_to=dict', () => {
    const py = snippets.find((item) => item.tab === 'python')!.code;
    expect(py).toContain('client.audio.speech.create');
    expect(py).toContain('response.write_to_file');
    // 回归：snippets.ts 的通用 post 会生成 cast_to=dict，对二进制响应必然报错
    expect(py).not.toContain('cast_to=dict');
  });

  it('Node 用 audio.speech.create 并把响应写成二进制文件', () => {
    const node = snippets.find((item) => item.tab === 'node')!.code;
    expect(node).toContain('client.audio.speech.create');
    expect(node).toContain('arrayBuffer');
    expect(node).toContain('writeFile');
  });

  it('三份都带真实 Key', () => {
    for (const item of snippets) {
      expect(item.code).toContain('sk-test-123');
    }
  });
});

describe('buildAudioSnippets / asr', () => {
  const snippets = buildAudioSnippets('asr', {
    ...BASE,
    modelId: 'paraformer-v2',
    filePath: './audio.mp3',
  });

  it('cURL 用 -F 传 multipart 表单，且不得出现 JSON 的 Content-Type', () => {
    const curl = snippets.find((item) => item.tab === 'curl')!.code;
    expect(curl).toContain('/v1/audio/transcriptions');
    // -F 与参数分开两个 token，参数整体单引号包裹（shell 会剥掉引号）
    expect(curl).toContain(`-F 'file=@./audio.mp3'`);
    expect(curl).toContain(`-F 'model=paraformer-v2'`);
    // 回归：snippets.ts 的 renderCurl 无条件写 application/json，对 ASR 必然 400
    expect(curl).not.toContain('Content-Type: application/json');
  });

  it('Python 用 files= 传 multipart', () => {
    const py = snippets.find((item) => item.tab === 'python')!.code;
    expect(py).toContain('/v1/audio/transcriptions');
    expect(py).toContain('files=');
    expect(py).toContain('"model": "paraformer-v2"');
    expect(py).not.toContain('cast_to=dict');
  });

  it('Node 用 FormData 传 multipart', () => {
    const node = snippets.find((item) => item.tab === 'node')!.code;
    expect(node).toContain('FormData');
    expect(node).toContain('FormData');
    expect(node).toContain('/v1/audio/transcriptions');
  });
});

describe('buildAudioSnippets / 转义', () => {
  it('Key 含单引号时 shell 转义正确，不会跳出引号', () => {
    const snippets = buildAudioSnippets('tts', {
      baseUrl: 'https://ai.school.edu.cn/tokenhub',
      apiKey: "sk-a'b",
      modelId: 'cosyvoice-v2',
      text: 'hi',
      voice: 'alloy',
    });
    const curl = snippets.find((item) => item.tab === 'curl')!.code;
    // 整个 Authorization 头被单引号包裹，Key 里的 ' 转义为 '\''
    expect(curl).toContain(`'Authorization: Bearer sk-a'\\''b'`);
    // 绝不能出现未转义的裸 Key（那会跳出引号执行任意命令）
    expect(curl).not.toContain("Bearer sk-a'b'");
  });

  it('Base URL 尾部斜杠不重复拼接', () => {
    const snippets = buildAudioSnippets('tts', {
      baseUrl: 'https://ai.school.edu.cn/tokenhub///',
      apiKey: 'sk-1',
      modelId: 'm',
      text: 'hi',
      voice: 'alloy',
    });
    expect(snippets[0].code).toContain('https://ai.school.edu.cn/tokenhub/v1/audio/speech');
    expect(snippets[0].code).not.toContain('tokenhub///v1');
  });

  it('无 Key 时用占位符', () => {
    const snippets = buildAudioSnippets('tts', {
      baseUrl: 'https://ai.school.edu.cn/tokenhub',
      apiKey: null,
      modelId: 'm',
      text: 'hi',
      voice: 'alloy',
    });
    expect(snippets[0].code).toContain('$PORTAL_KEY');
  });
});
