'use client';

/**
 * 登录页实时预览。
 *
 * 「首页配置」这一组改的是「首页长什么样」，只看输入框看不出效果，因此按登录页的
 * 真实结构做一个等比缩小的预览：品牌头 + 登录卡 + 页脚。
 *
 * 侧栏只有 360px 宽，硬塞桌面端的左右两栏会把中文挤成一个个字，
 * 所以这里按窄屏（手机）排版纵向堆叠，并在标题旁注明桌面端是两栏。
 *
 * 预览只吃草稿值（未保存也会变），文案为空时回落与线上一致的默认值。
 */

import {
  DEFAULT_BRAND_COLOR,
  DEFAULT_LOGIN_TITLE,
  DEFAULT_SCHOOL_NAME,
  HEX_COLOR,
} from '@/lib/config/branding-defaults';
import {
  hasPasswordMethod,
  normalizeLoginMethods,
  ssoMethodsOf,
  type SsoMethod,
} from '@/lib/auth/login-methods';

export type LoginPreviewProps = {
  schoolName: string;
  loginTitle: string;
  loginSubtitle: string;
  footerContact: string;
  brandColor: string;
  logoUrl: string;
  /** 当前草稿里的登录方式集合（逗号分隔）：多种协议与账号密码可同时预览 */
  loginMethods?: string;
};

function text(value: string): string {
  return value.trim();
}

/** 与登录页入口卡片同一套图标：盾牌 = 学校已核验身份，锁 = 口令登录 */
function ShieldGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 18 18" fill="none" aria-hidden>
      <path
        d="M9 2.2l5.6 2.1v4.3c0 3.2-2.2 5.6-5.6 6.9-3.4-1.3-5.6-3.7-5.6-6.9V4.3L9 2.2z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <path
        d="M6.6 8.9l1.7 1.7 3.1-3.4"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function LockGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 18 18" fill="none" aria-hidden>
      <rect x="3.8" y="7.8" width="10.4" height="7.4" rx="1.8" stroke="currentColor" strokeWidth="1.5" />
      <path
        d="M6.2 7.8V5.9a2.8 2.8 0 015.6 0v1.9"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** 企业微信扫码：四个定位角 + 中间一块（与登录页入口图标同一套） */
function QrGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 18 18" fill="none" aria-hidden>
      <path
        d="M3 6.4V4.6c0-.9.7-1.6 1.6-1.6h1.8M11.6 3h1.8c.9 0 1.6.7 1.6 1.6v1.8M15 11.6v1.8c0 .9-.7 1.6-1.6 1.6h-1.8M6.4 15H4.6c-.9 0-1.6-.7-1.6-1.6v-1.8"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <rect x="6.6" y="6.6" width="4.8" height="4.8" rx="1" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

type PreviewEntry = {
  key: string;
  title: string;
  hint: string;
  icon: 'shield' | 'lock' | 'qr';
};

function EntryIcon({ icon }: { icon: PreviewEntry['icon'] }) {
  if (icon === 'lock') return <LockGlyph />;
  if (icon === 'qr') return <QrGlyph />;
  return <ShieldGlyph />;
}

export function LoginPreview({
  schoolName,
  loginTitle,
  loginSubtitle,
  footerContact,
  brandColor,
  logoUrl,
  loginMethods = '',
}: LoginPreviewProps) {
  const name = text(schoolName) || DEFAULT_SCHOOL_NAME;
  const title = text(loginTitle) || DEFAULT_LOGIN_TITLE;
  const subtitle = text(loginSubtitle);
  const footer = text(footerContact);
  const color = HEX_COLOR.test(text(brandColor)) ? text(brandColor) : DEFAULT_BRAND_COLOR;
  const methods = normalizeLoginMethods(loginMethods);
  // 草稿为空（还没读到值）时按统一认证预览，与线上的默认方式一致
  const ssoMethods: SsoMethod[] = methods.length === 0 ? ['oauth2'] : ssoMethodsOf(methods);
  const showPassword = hasPasswordMethod(methods);

  // 与登录页同一套口径：每种协议一个入口，账号密码再算一个；默认选中第一个
  const entries: PreviewEntry[] = [
    ...ssoMethods.map((method) => ({
      key: method,
      title:
        method === 'wecom'
          ? '企业微信'
          : ssoMethods.length <= 1
            ? '统一身份认证'
            : method === 'cas'
              ? '统一身份认证（CAS）'
              : '统一身份认证（OAuth2）',
      hint:
        method === 'wecom'
          ? '扫码或企微内免密'
          : method === 'cas'
            ? '跳转学校 CAS'
            : '跳转学校登录页',
      icon: method === 'wecom' ? ('qr' as const) : ('shield' as const),
    })),
    ...(showPassword
      ? [{ key: 'local', title: '账号密码', hint: '学号口令直接登录', icon: 'lock' as const }]
      : []),
  ];
  const active = entries[0];
  const showSso = active?.key !== 'local';
  const activeIsWecom = active?.key === 'wecom';

  return (
    <section
      aria-label="登录页预览"
      className="overflow-hidden rounded-card border border-line bg-white shadow-card"
    >
      <header className="border-b border-line px-4 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-semibold text-ink-900">登录页预览</h2>
          <span className="text-[11px] text-ink-400">未保存也会实时变化</span>
        </div>
        <p className="mt-1 text-[11px] leading-4 text-ink-400">
          按窄屏排版；桌面端为左侧品牌、右侧登录卡
        </p>
      </header>

      <div className="bg-cream px-4 py-5">
        <div className="mx-auto w-full max-w-[320px] space-y-5">
          {/* 品牌头：对应登录页顶部的 Logo + 字标 + 门户标签 */}
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              {logoUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={logoUrl}
                  alt=""
                  className="h-8 w-8 shrink-0 rounded-lg object-contain"
                />
              ) : (
                <span
                  aria-hidden
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-white"
                  style={{ backgroundColor: color }}
                >
                  <svg width="16" height="16" viewBox="0 0 18 18" fill="none">
                    <path
                      d="M9 2.4l6.2 3.4v6.4L9 15.6 2.8 12.2V5.8L9 2.4z"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinejoin="round"
                    />
                  </svg>
                </span>
              )}
              <span className="text-[13px] font-semibold tracking-tight text-ink-900">
                MaaS工作台
              </span>
              <span className="rounded-full bg-brand-orange-soft px-1.5 py-0.5 text-[9px] font-medium tracking-[0.06em] text-brand-link">
                TOKENHUB
              </span>
            </div>
            <p
              className="text-[11px] font-medium tracking-[0.1em]"
              style={{ color }}
            >
              MaaS工作台 · {name}
            </p>
          </div>

          {/* 登录卡：对应登录页右栏 */}
          <div className="space-y-3 rounded-card border border-line bg-white p-4 shadow-sm">
            <span
              className="inline-flex items-center gap-1.5 rounded-full border px-2 py-1 text-[10px] font-medium"
              style={{ borderColor: color, color }}
            >
              <span
                aria-hidden
                className="h-1.5 w-1.5 rounded-full"
                style={{ backgroundColor: color }}
              />
              {entries.length > 1
                ? '多种登录方式'
                : showPassword
                  ? '账号密码登录'
                  : '学校统一身份认证 SSO'}
            </span>

            <p className="text-[20px] font-semibold leading-7 tracking-tight text-ink-900">
              {title}
            </p>
            <p className="text-[12px] leading-5 text-ink-700">
              {entries.length > 1
                ? '学校提供了多种登录方式，任选一种登录即可。'
                : subtitle || '用校内账号直接登录，不用再注册一个新账号'}
            </p>

            {/* 多种方式并存：与线上一样先给入口卡片，默认选中第一个 */}
            {entries.length > 1 ? (
              <div className="grid grid-cols-2 gap-2" aria-hidden>
                {entries.map((entry, index) => (
                  <span
                    key={entry.key}
                    className={`flex items-start gap-2 rounded-control border px-2.5 py-2 ${
                      index === 0
                        ? 'border-brand-orange bg-brand-orange-soft ring-2 ring-brand-orange/25'
                        : 'border-line bg-white'
                    }`}
                  >
                    <span
                      className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-[8px] ${
                        index === 0 ? 'bg-white text-brand-link' : 'bg-cream text-ink-500'
                      }`}
                    >
                      <EntryIcon icon={entry.icon} />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-[11px] font-semibold text-ink-900">
                        {entry.title}
                      </span>
                      <span className="block text-[10px] leading-4 text-ink-500">
                        {entry.hint}
                      </span>
                    </span>
                  </span>
                ))}
              </div>
            ) : null}

            {/* 默认选中的面板：与线上「默认选中第一个入口」一致 */}
            {showSso ? (
              <>
                {activeIsWecom ? (
                  <div className="mx-auto mt-1 flex h-24 w-24 items-center justify-center rounded-control border border-dashed border-line bg-cream text-[10px] text-ink-400">
                    企微扫码
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled
                    className="mt-1 flex h-9 w-full items-center justify-center rounded-control text-[12px] font-semibold text-white"
                    style={{ backgroundColor: color }}
                  >
                    使用学校账号登录
                  </button>
                )}
                <p className="text-center text-[10px] leading-4 text-ink-500">
                  {activeIsWecom
                    ? '扫码登录，或在企微内免密进入'
                    : '将跳转至学校统一身份认证页面'}
                </p>
              </>
            ) : (
              <>
                <div className="space-y-2">
                  <div className="flex h-9 items-center rounded-control border border-line bg-white px-2.5 text-[11px] text-ink-400">
                    学号 / 工号
                  </div>
                  <div className="flex h-9 items-center rounded-control border border-line bg-white px-2.5 text-[11px] text-ink-400">
                    口令
                  </div>
                </div>
                <button
                  type="button"
                  disabled
                  className="mt-1 flex h-9 w-full items-center justify-center rounded-control text-[12px] font-semibold text-white"
                  style={{ backgroundColor: color }}
                >
                  登录
                </button>
                <p className="text-center text-[10px] leading-4 text-ink-500">
                  账号与初始口令由学校管理员开设
                </p>
              </>
            )}

            {entries.length > 1 ? (
              <p className="text-center text-[10px] leading-4 text-ink-400">
                点上方卡片切换登录方式
              </p>
            ) : null}

            <hr className="h-px border-0 bg-cream-200" />
            <p className="text-[10px] leading-4 text-ink-700">
              首次登录自动开通个人密钥空间，可在「密钥」中查看
            </p>
          </div>

          {/* 页脚：对应登录卡下方的联系窗口 */}
          <p className="text-[11px] leading-4 text-ink-700">
            {footer || '账号无法登录？联系学校信息化办公室协助开通'}
          </p>
        </div>
      </div>
    </section>
  );
}
