import type { Metadata } from 'next';
import { getConfig } from '@/lib/config';
import { resolveBranding, DEFAULT_SCHOOL_NAME } from '@/lib/config/branding';
import { ensureConfigOverlayFresh } from '@/lib/config/overlay';
import { appPath } from '@/lib/paths';
import './globals.css';

/**
 * 标签栏标题用学校名称（校名未配置时回落到产品名），favicon 用学校 Logo。
 * 品牌值全部来自运行期配置，改完设置页刷新即可生效，不需要重新构建。
 */
const DEFAULT_TITLE = 'MaaS工作台';
/** 品牌值变更频率极低，跟随 overlay 的 30 秒 TTL，不为每次导航多读一次库 */
const BRANDING_TTL_MS = 30_000;

export async function generateMetadata(): Promise<Metadata> {
  await ensureConfigOverlayFresh(BRANDING_TTL_MS);
  const branding = resolveBranding({ config: getConfig() });
  // 校名仍是占位值时不拿它当标题，避免标签栏出现「学校」
  const title = branding.schoolName === DEFAULT_SCHOOL_NAME ? DEFAULT_TITLE : branding.schoolName;

  return {
    title,
    description: '登录后自助领取 API Key，查看可用模型与用量',
    ...(branding.logoUrl
      ? {
          icons: {
            // 学校 Logo 优先，内置图标留作不支持该格式时的兜底
            icon: [{ url: branding.logoUrl }, { url: appPath('/icon.svg'), type: 'image/svg+xml' }],
          },
        }
      : {}),
  };
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
