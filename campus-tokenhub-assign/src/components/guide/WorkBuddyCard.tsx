'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { CopyButton } from '@/components/ui/CopyButton';
import { appPath } from '@/lib/paths';
import { formatTokens } from '@/lib/portal/usage-format';
import { chatToolModels } from '@/lib/guide/ai-tools';
import {
  buildWorkBuddyDownload,
  buildWorkBuddyEntry,
  buildWorkBuddyFetchCommand,
  buildWorkBuddyScriptUrl,
  type GuideModel,
  type WorkBuddyModelEntry,
  type WorkBuddyScriptPlatform,
} from '@/lib/guide/workbuddy';

/**
 * WorkBuddy 添加模型的截图（客户端真实界面）。
 * 尺寸写死是为了首屏不抖动；点开可看原图。图注在渲染处按当前选中模型生成。
 */
const WORKBUDDY_SHOTS = [
  {
    src: '/guide/workbuddy-model-settings.png',
    width: 1080,
    height: 816,
    alt: 'WorkBuddy 设置中的「模型」页，右上角是「添加模型」按钮',
  },
  {
    src: '/guide/workbuddy-add-model.png',
    width: 1080,
    height: 1013,
    alt: 'WorkBuddy「添加模型」弹窗，接口地址、API Key、模型名称与工具调用开关',
  },
];

/** 上下文/输出上限：统一走 `lib/portal/usage-format`，避免各页面 K/M 口径不一致 */
function tokensLabel(value: number): string {
  return formatTokens(value);
}

/**
 * 把脚本当文件下载：不落服务端、不留链接，Key 只在这个浏览器的内存里。
 * macOS 下的是 zip（内含 755 的 `.command`）：浏览器没法给下载文件设可执行位，
 * 只有打包后由 Finder 解压才能还原权限，双击才直接可运行。
 */
function downloadWorkBuddyFile(platform: WorkBuddyScriptPlatform, entries: WorkBuddyModelEntry[]): void {
  const { fileName, mimeType, bytes } = buildWorkBuddyDownload(platform, entries);
  const blob = new Blob([bytes], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * WorkBuddy 接入卡片：全站唯一提供「一键写入」的客户端。
 *
 * 本组件是从原 `GuideClient` 原样迁出的，行为零改动——
 * `tests/guide/workbuddy.test.ts` 的 318 行测试锁死了脚本生成逻辑，
 * 搬家时保持 `buildWorkBuddyEntry` / `buildWorkBuddyFetchCommand` /
 * `buildWorkBuddyDownload` 的调用参数逐字一致。
 */
export function WorkBuddyCard({
  models,
  apiKey,
  portalBaseUrl,
}: {
  models: GuideModel[];
  apiKey: string | null;
  /** 门户对外地址（含部署前缀），用于拼「方式一」命令里的脚本下载 URL */
  portalBaseUrl: string;
}) {
  // 列表里只放能接入 WorkBuddy 的对话模型：嵌入 / 生图 / 生视频 / 语音类客户端调不动，
  // 列出来选中也必然失败，一律不出现（这类模型去「能力接口」层用）。
  const selectableModels = chatToolModels(models);
  const selectableIds = selectableModels.map((model) => model.id);

  // WorkBuddy 脚本默认把可接入的模型都写进去，用户可以在下面逐个勾掉
  const [scriptModelIds, setScriptModelIds] = useState<string[]>(() => selectableIds);
  // 「手动接入」参数表按这一项给出图片输入 / 上下文等具体值（与脚本勾选相互独立）
  const [manualModelId, setManualModelId] = useState<string>(() => selectableIds[0] ?? '');

  // 完整请求地址：给 WorkBuddy 这类「接口地址」要求填完整 URL 的客户端用
  const chatEndpoint = `${portalBaseUrl.replace(/\/+$/, '')}/v1/chat/completions`;
  const effectiveModelId = manualModelId || selectableIds[0] || 'your-model-id';
  // 只有真拿到 Key 才能拼出可直接执行的命令；否则命令里的 $PORTAL_KEY 是空的，执行必然 401
  const hasKey = Boolean(apiKey);
  // 手动接入要按「接入信息」里选中的这个模型给出图片输入 / 上下文等参数
  const manualModel = models.find((model) => model.id === effectiveModelId) ?? null;

  // 脚本里要带上勾选的模型 + 真实 Key；缺任意一个都不给下载，避免下下来跑不通
  const workBuddyEntries = useMemo(() => {
    if (!apiKey) return [];
    return models
      .filter((model) => scriptModelIds.includes(model.id))
      .map((model) =>
        buildWorkBuddyEntry({
          modelId: model.id,
          modelName: model.name,
          endpoint: chatEndpoint,
          apiKey,
          supportsImages: model.supportsImages,
          supportsReasoning: model.supportsReasoning,
          maxInputTokens: model.maxInputTokens,
          maxOutputTokens: model.maxOutputTokens,
        })
      );
  }, [apiKey, chatEndpoint, models, scriptModelIds]);

  // 默认全选时不带 models 参数（服务端按「全部可接入模型」处理），命令能短一截
  const scriptModelParam = useMemo(
    () => (scriptModelIds.length === selectableIds.length ? [] : scriptModelIds),
    [scriptModelIds, selectableIds.length]
  );

  // 方式一：直接从门户拉脚本执行，本地不需要预先下载包
  const workBuddyCommands = useMemo(() => {
    const key = apiKey ?? '$PORTAL_KEY';
    return (['mac', 'windows'] as const).map((platform) => ({
      platform,
      command: buildWorkBuddyFetchCommand(
        platform,
        buildWorkBuddyScriptUrl(portalBaseUrl, platform, scriptModelParam),
        key
      ),
    }));
  }, [apiKey, portalBaseUrl, scriptModelParam]);

  function toggleScriptModel(id: string): void {
    setScriptModelIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  }

  return (
    <>
      <section className="rounded-card border border-line bg-white p-6 shadow-card">
        <h2 className="text-sm font-semibold text-ink-900">一键接入 WorkBuddy</h2>

        <div className="mt-3 rounded-control border border-line">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2">
            <span className="text-[11px] font-medium text-ink-700">选择写入的模型</span>
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-ink-500">
                已选 {scriptModelIds.length} / {selectableIds.length}
              </span>
              <button
                type="button"
                onClick={() => setScriptModelIds([...selectableIds])}
                className="rounded-full border border-line bg-white px-2.5 py-0.5 text-[11px] text-ink-700 transition hover:border-ink-300 hover:text-ink-900"
              >
                全选
              </button>
              <button
                type="button"
                onClick={() => setScriptModelIds([])}
                className="rounded-full border border-line bg-white px-2.5 py-0.5 text-[11px] text-ink-700 transition hover:border-ink-300 hover:text-ink-900"
              >
                清空
              </button>
            </div>
          </div>
          {selectableModels.length === 0 ? (
            <p className="px-3 py-3 text-[11px] text-ink-500">当前目录暂无可用对话模型。</p>
          ) : (
            <>
              <ul className="max-h-56 divide-y divide-line overflow-auto">
                {selectableModels.map((model) => (
                  <li key={model.id} className="h-7">
                    <label className="flex h-full cursor-pointer items-center gap-2.5 px-3 transition hover:bg-cream/60">
                      <input
                        type="checkbox"
                        checked={scriptModelIds.includes(model.id)}
                        onChange={() => toggleScriptModel(model.id)}
                        className="h-3.5 w-3.5 shrink-0 accent-ink-900"
                      />
                      <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-ink-900">
                        {model.id}
                      </span>
                      {model.name !== model.id ? (
                        <span className="max-w-[45%] shrink-0 truncate text-[11px] text-ink-500">
                          {model.name}
                        </span>
                      ) : null}
                    </label>
                  </li>
                ))}
              </ul>
              <p className="border-t border-line px-3 py-1.5 text-[11px] leading-relaxed text-ink-500">
                列表只保留输出文本的对话模型；向量嵌入、文生图 / 文生视频、语音类模型请改用「能力接口」。
              </p>
              <p className="border-t border-line px-3 py-1.5 text-[11px] leading-relaxed text-ink-500">
                重新执行会按当前勾选同步：未勾选的门户模型会从 WorkBuddy 移除，其它来源的模型不受影响。
              </p>
            </>
          )}
        </div>

        <div className="mt-4 rounded-control border border-line bg-cream/60 p-3">
          <div className="text-xs font-medium text-ink-900">方式一 · 复制命令执行</div>
          <p className="mt-0.5 text-[11px] leading-relaxed text-ink-500">
            在终端粘贴执行，脚本自动从门户获取，不需要预先下载，也不会触发系统拦截。
          </p>
          {hasKey ? null : (
            <p className="mt-1 text-[11px] leading-relaxed text-ink-500">
              命令里的密钥取自你的 API Key，还没有的话请先
              <Link href="/overview" className="mx-0.5 font-medium text-brand-link hover:underline">
                去「我的算力」创建
              </Link>
              ，否则执行会返回 401。
            </p>
          )}
          <div className="mt-2 space-y-2">
            {workBuddyCommands.map(({ platform, command }) => (
              <div key={platform}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-ink-700">
                    {platform === 'mac' ? 'macOS / Linux' : 'Windows'}
                  </span>
                  <CopyButton value={command} label="复制命令" disabled={!hasKey} />
                </div>
                <code className="mt-1 block whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-ink-900">
                  {command}
                </code>
              </div>
            ))}
          </div>
        </div>

        <div className="mt-2.5 rounded-control border border-line bg-cream/60 p-3">
          <div className="text-xs font-medium text-ink-900">方式二 · 双击运行</div>
          <p className="mt-0.5 text-[11px] leading-relaxed text-ink-500">
            下载脚本到本地后双击执行；首次运行会被系统拦截一次，需按下方说明手动解除。
          </p>
          <div className="mt-2 space-y-2">
            {(['mac', 'windows'] as const).map((platform) => (
              <div
                key={platform}
                className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2 first:border-0 first:pt-0"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-[11px] font-medium text-ink-700">
                    {platform === 'mac' ? 'macOS' : 'Windows'}
                  </div>
                  <div className="text-[11px] leading-relaxed text-ink-500">
                    {platform === 'mac'
                      ? '下载为 zip，解压后双击 workbuddy-connect.command；被拦截时前往「系统设置 → 隐私与安全性」选择「仍要打开」。'
                      : '下载后右键「使用 PowerShell 运行」；被拦截时右键文件 → 属性 → 勾选「解除锁定」。'}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={workBuddyEntries.length === 0}
                  onClick={() => workBuddyEntries.length > 0 && downloadWorkBuddyFile(platform, workBuddyEntries)}
                  className="shrink-0 rounded-full bg-ink-900 px-3 py-1 text-xs font-medium text-white shadow-card transition hover:bg-ink-700 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  下载脚本
                </button>
              </div>
            ))}
          </div>
        </div>

        <p className="mt-2 text-[11px] leading-relaxed text-ink-500">
          {apiKey && workBuddyEntries.length > 0
            ? `已包含当前 Key 与 ${workBuddyEntries.length} 个模型，请勿转交他人使用。`
            : apiKey
              ? '请至少选择一个模型。'
              : '暂未获取到可用 Key，请先在「我的算力」创建。'}
        </p>

        <ol className="mt-4 space-y-2 text-xs leading-relaxed text-ink-600">
          <li>
            <span className="font-medium text-ink-900">1. 等待约 1 分钟：</span>
            WorkBuddy 会监听配置文件并自动加载，通常不需要重启；若「设置 → 模型」里仍未出现，
            macOS 用 ⌘Q、Windows 连同托盘图标完全退出后重新打开。
          </li>
          <li>
            <span className="font-medium text-ink-900">2. 执行上方任一方式：</span>
            方式一在终端粘贴命令；方式二下载后按对应说明双击运行并解除安全拦截。
          </li>
          <li>
            <span className="font-medium text-ink-900">3. 在「设置 → 模型」里选中新模型：</span>
            脚本写入的模型会出现在列表中，发送一条消息，收到回复即表示接入成功。
          </li>
        </ol>
      </section>

      <section className="rounded-card border border-line bg-white p-6 shadow-card">
        <h2 className="text-sm font-semibold text-ink-900">手动接入 WorkBuddy</h2>
        <p className="mt-1 text-[11px] leading-relaxed text-ink-500">
          不使用脚本时，可在客户端中自行添加：接口地址与 API Key 取上方「接入信息」，模型名称须与模型 ID 完全一致。
        </p>

        <ol className="mt-3 space-y-4 text-xs leading-relaxed text-ink-600">
          <li>
            <span className="font-medium text-ink-900">1. 打开「设置 → 模型」，点击右上角「添加模型」。</span>
            <figure className="mt-2">
              <a
                href={appPath(WORKBUDDY_SHOTS[0].src)}
                target="_blank"
                rel="noreferrer"
                className="block overflow-hidden rounded-control border border-line transition hover:border-ink-300"
              >
                {/* 截图是本地静态图，点击可看原图；不用 next/image：standalone 镜像里没装 sharp，
                    走图片优化接口会在运行时 500，这里直接由 public/ 静态托管 */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={appPath(WORKBUDDY_SHOTS[0].src)}
                  alt={WORKBUDDY_SHOTS[0].alt}
                  width={WORKBUDDY_SHOTS[0].width}
                  height={WORKBUDDY_SHOTS[0].height}
                  loading="lazy"
                  className="h-auto w-full"
                />
              </a>
            </figure>
          </li>
          <li>
            <span className="font-medium text-ink-900">2. 按下列参数填写并保存：</span>
            <dl className="mt-2 space-y-1.5 rounded-control bg-cream/60 p-3 text-[11px] leading-relaxed">
              <div className="flex gap-2">
                <dt className="w-[7.5rem] shrink-0 text-ink-500">接口地址</dt>
                <dd className="min-w-0 flex-1 text-ink-900">上方的「请求地址」</dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-[7.5rem] shrink-0 text-ink-500">API Key</dt>
                <dd className="min-w-0 flex-1 text-ink-900">上方的 Key，可先点「测试连接」验证</dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-[7.5rem] shrink-0 text-ink-500">模型名称</dt>
                <dd className="min-w-0 flex-1">
                  {selectableIds.length > 1 ? (
                    <select
                      value={manualModelId}
                      onChange={(event) => setManualModelId(event.target.value)}
                      aria-label="手动接入的模型 ID"
                      className="max-w-full rounded border border-line bg-white px-1.5 py-0.5 font-mono text-[11px] text-ink-900"
                    >
                      {selectableModels.map((model) => (
                        <option key={model.id} value={model.id}>
                          {model.id}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <code className="rounded bg-cream-100 px-1 font-mono text-[11px] text-ink-900">
                      {effectiveModelId}
                    </code>
                  )}
                  <span className="ml-1 text-ink-500">（须与模型 ID 完全一致）</span>
                </dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-[7.5rem] shrink-0 text-ink-500">工具调用</dt>
                <dd className="min-w-0 flex-1 text-ink-900">勾选</dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-[7.5rem] shrink-0 text-ink-500">图片输入</dt>
                <dd className="min-w-0 flex-1 text-ink-900">
                  {manualModel?.supportsImages
                    ? '勾选（目录显示该模型支持图片输入）'
                    : '不勾选（目录未显示支持图片输入）'}
                </dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-[7.5rem] shrink-0 text-ink-500">思考模式</dt>
                <dd className="min-w-0 flex-1 text-ink-900">
                  {manualModel?.supportsReasoning
                    ? '勾选（官方标注该模型支持深度思考）'
                    : '不勾选（官方未标注深度思考）'}
                </dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-[7.5rem] shrink-0 text-ink-500">自定义协议</dt>
                <dd className="min-w-0 flex-1 text-ink-900">不勾选</dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-[7.5rem] shrink-0 text-ink-500">输入（上下文）</dt>
                <dd className="min-w-0 flex-1 text-ink-900">
                  {manualModel?.maxInputTokens
                    ? `${manualModel.maxInputTokens}（约 ${tokensLabel(manualModel.maxInputTokens)}）`
                    : '目录未提供该值，可留空使用提供商默认值'}
                </dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-[7.5rem] shrink-0 text-ink-500">输出（单次上限）</dt>
                <dd className="min-w-0 flex-1 text-ink-900">
                  {manualModel?.maxOutputTokens
                    ? `${manualModel.maxOutputTokens}（约 ${tokensLabel(manualModel.maxOutputTokens)}）`
                    : '目录未提供该值，可留空使用提供商默认值'}
                </dd>
              </div>
            </dl>
            <figure className="mt-2">
              <a
                href={appPath(WORKBUDDY_SHOTS[1].src)}
                target="_blank"
                rel="noreferrer"
                className="block overflow-hidden rounded-control border border-line transition hover:border-ink-300"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={appPath(WORKBUDDY_SHOTS[1].src)}
                  alt={WORKBUDDY_SHOTS[1].alt}
                  width={WORKBUDDY_SHOTS[1].width}
                  height={WORKBUDDY_SHOTS[1].height}
                  loading="lazy"
                  className="h-auto w-full"
                />
              </a>
            </figure>
          </li>
          <li>
            <span className="font-medium text-ink-900">3. 验证：</span>回到对话页选择该模型，发送一条消息，收到回复即表示接入成功。
          </li>
        </ol>
      </section>
    </>
  );
}