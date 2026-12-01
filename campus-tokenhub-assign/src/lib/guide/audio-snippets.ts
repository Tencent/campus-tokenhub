/**
 * 「能力接口」层的语音合成 / 语音识别示例片段。
 *
 * 为什么不复用 `lib/playground/snippets.ts`：
 * 该模块的 `sdkCall()` 只有 `chat/completions`、`images/generations`、`embeddings`
 * 三条 typed 分支，其余路径（含 `/v1/audio/*`）落到通用 `client.post`，
 * 且 `renderCurl()` 无条件写 `Content-Type: application/json`。
 * 实测产物对两个音频接口都是错的：
 *
 * | 接口 | snippets.ts 生成 | 真实后果 |
 * |---|---|---|
 * | `/v1/audio/transcriptions` | `Content-Type: application/json` + JSON body | 网关用 `parseBody()` 解析 multipart，必然 400 |
 * | `/v1/audio/speech` | `client.post(..., cast_to=dict)` | 返回二进制音频流，按 dict 解析直接报错 |
 *
 * 所以这里独自实现。转义统一引 `./quote`，不重复造轮子。
 */

import { quoteShellSingle } from './quote';

export type AudioSnippetTab = 'curl' | 'python' | 'node';

export type AudioSnippet = {
  tab: AudioSnippetTab;
  label: string;
  code: string;
};

type CommonInput = {
  /** 门户对外地址（含部署前缀），如 https://ai.school.edu.cn/tokenhub */
  baseUrl: string;
  /** 真实 Key；传 null 时用 `$PORTAL_KEY` 占位符 */
  apiKey: string | null;
  modelId: string;
};

export type TtsSnippetInput = CommonInput & {
  /** 要合成的文本，≤ 4096 字符 */
  text: string;
  /** 音色 ID */
  voice: string;
};

export type AsrSnippetInput = CommonInput & {
  /** 本地音频文件路径，如 ./audio.mp3 */
  filePath: string;
};

/** 拼 URL：先去掉 baseUrl 尾部斜杠，保证前缀恰好出现一次。 */
function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, '')}${path}`;
}

/** 无 Key 时用占位符，避免生成 `Bearer ` 这种必然 401 的片段。 */
const KEY_PLACEHOLDER = '$PORTAL_KEY';

const TABS: { tab: AudioSnippetTab; label: string }[] = [
  { tab: 'curl', label: 'cURL' },
  { tab: 'python', label: 'Python' },
  { tab: 'node', label: 'Node.js' },
];

function buildTtsCurl(url: string, apiKey: string | null, input: TtsSnippetInput): string {
  const key = apiKey ? `Bearer ${apiKey}` : `Bearer ${KEY_PLACEHOLDER}`;
  const body = JSON.stringify({ model: input.modelId, input: input.text, voice: input.voice });
  return [
    `curl -X POST ${quoteShellSingle(url)} \\`,
    // Key 走 Authorization 头：用单引号包裹，Key 里的 ' 已在 quoteShellSingle 里转义
    `  -H ${quoteShellSingle(`Authorization: ${key}`)} \\`,
    `  -H 'Content-Type: application/json' \\`,
    // -o 把二进制音频落盘；不重定向会把 MP3 字节直接刷到终端
    `  -o out.mp3 \\`,
    `  -d ${quoteShellSingle(body)}`,
  ].join('\n');
}

function buildTtsPython(url: string, apiKey: string | null, input: TtsSnippetInput): string {
  const key = apiKey ? JSON.stringify(apiKey) : `os.environ.get("PORTAL_KEY", "")`;
  const baseUrl = url.replace(/\/v1\/audio\/speech$/, '/v1');
  return [
    'import os',
    'from openai import OpenAI',
    '',
    `client = OpenAI(base_url=${JSON.stringify(baseUrl)}, api_key=${key})`,
    '',
    'response = client.audio.speech.create(',
    `    model=${JSON.stringify(input.modelId)},`,
    `    voice=${JSON.stringify(input.voice)},`,
    `    input=${JSON.stringify(input.text)},`,
    ')',
    '# 语音接口返回二进制音频流，必须写文件；print 出来只会得到乱码',
    `response.write_to_file("out.mp3")`,
  ].join('\n');
}

function buildTtsNode(url: string, apiKey: string | null, input: TtsSnippetInput): string {
  const key = apiKey ? JSON.stringify(apiKey) : 'process.env.PORTAL_KEY';
  const baseUrl = url.replace(/\/v1\/audio\/speech$/, '/v1');
  return [
    "import OpenAI from 'openai';",
    "import { writeFile } from 'node:fs/promises';",
    '',
    `const client = new OpenAI({ baseURL: ${JSON.stringify(baseUrl)}, apiKey: ${key} });`,
    '',
    'const response = await client.audio.speech.create({',
    `  model: ${JSON.stringify(input.modelId)},`,
    `  voice: ${JSON.stringify(input.voice)},`,
    `  input: ${JSON.stringify(input.text)},`,
    '});',
    '',
    'await writeFile("out.mp3", Buffer.from(await response.arrayBuffer()));',
  ].join('\n');
}

function buildAsrCurl(url: string, apiKey: string | null, input: AsrSnippetInput): string {
  const key = apiKey ? `Bearer ${apiKey}` : `Bearer ${KEY_PLACEHOLDER}`;
  // 刻意不写 Content-Type：curl 的 -F 会自动生成 multipart 的 boundary，
  // 手写 application/json 会让网关按 JSON 解析而 400
  return [
    `curl -X POST ${quoteShellSingle(url)} \\`,
    `  -H ${quoteShellSingle(`Authorization: ${key}`)} \\`,
    `  -F ${quoteShellSingle(`file=@${input.filePath}`)} \\`,
    `  -F ${quoteShellSingle(`model=${input.modelId}`)}`,
  ].join('\n');
}

function buildAsrPython(url: string, apiKey: string | null, input: AsrSnippetInput): string {
  const key = apiKey ? JSON.stringify(apiKey) : `os.environ.get("PORTAL_KEY", "")`;
  return [
    'import os',
    'import requests',
    '',
    `api_key = ${key}`,
    '',
    `with open(${JSON.stringify(input.filePath)}, "rb") as audio:`,
    '    # 语音识别是 multipart 表单，不是 JSON body',
    '    resp = requests.post(',
    `        ${JSON.stringify(url)},`,
    '        headers={"Authorization": f"Bearer {api_key}"},',
    `        files={"file": audio},`,
    `        data={"model": ${JSON.stringify(input.modelId)}},`,
    '        timeout=60,',
    '    )',
    'resp.raise_for_status()',
    'print(resp.json())',
  ].join('\n');
}

function buildAsrNode(url: string, apiKey: string | null, input: AsrSnippetInput): string {
  const key = apiKey ? JSON.stringify(apiKey) : 'process.env.PORTAL_KEY';
  return [
    "import { readFile } from 'node:fs/promises';",
    '',
    `const apiKey = ${key};`,
    'const form = new FormData();',
    `form.append('file', new Blob([await readFile(${JSON.stringify(input.filePath)})]));`,
    `form.append('model', ${JSON.stringify(input.modelId)});`,
    '',
    `const resp = await fetch(${JSON.stringify(url)}, {`,
    '  method: "POST",',
    '  headers: { Authorization: `Bearer ${apiKey}` },',
    '  body: form,',
    '});',
    'console.log(await resp.json());',
  ].join('\n');
}

/**
 * 生成语音合成 / 语音识别的三语言片段。
 *
 * 两份接口的请求形态完全不同（TTS 是 JSON + 二进制响应，ASR 是 multipart 表单），
 * 所以按 group 分派，不复用同一个 builder。
 */
export function buildAudioSnippets(
  group: 'tts',
  input: TtsSnippetInput
): AudioSnippet[];
export function buildAudioSnippets(
  group: 'asr',
  input: AsrSnippetInput
): AudioSnippet[];
export function buildAudioSnippets(
  group: 'tts' | 'asr',
  input: TtsSnippetInput | AsrSnippetInput
): AudioSnippet[] {
  if (group === 'tts') {
    const tts = input as TtsSnippetInput;
    const url = joinUrl(tts.baseUrl, '/v1/audio/speech');
    const builders: Record<AudioSnippetTab, (u: string, k: string | null) => string> = {
      curl: (u, k) => buildTtsCurl(u, k, tts),
      python: (u, k) => buildTtsPython(u, k, tts),
      node: (u, k) => buildTtsNode(u, k, tts),
    };
    return TABS.map(({ tab, label }) => ({ tab, label, code: builders[tab](url, tts.apiKey) }));
  }

  const asr = input as AsrSnippetInput;
  const url = joinUrl(asr.baseUrl, '/v1/audio/transcriptions');
  const builders: Record<AudioSnippetTab, (u: string, k: string | null) => string> = {
    curl: (u, k) => buildAsrCurl(u, k, asr),
    python: (u, k) => buildAsrPython(u, k, asr),
    node: (u, k) => buildAsrNode(u, k, asr),
  };
  return TABS.map(({ tab, label }) => ({ tab, label, code: builders[tab](url, asr.apiKey) }));
}
