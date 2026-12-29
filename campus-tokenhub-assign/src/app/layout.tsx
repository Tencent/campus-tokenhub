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
  // 构建期预渲染 /_not-found 时没有运行期环境变量与数据库，读配置会失败；
  // 此时回落到默认品牌，运行期缺配置的 fail-closed 仍由 instrumentation 负责。
  let branding: ReturnType<typeof resolveBranding> | null = null;
  try {
    await ensureConfigOverlayFresh(BRANDING_TTL_MS);
    branding = resolveBranding({ config: getConfig() });
  } catch {
    // 仅构建期可达；运行期保持原样报错，不吞掉真实故障
  }
  // 校名仍是占位值时不拿它当标题，避免标签栏出现「学校」
  const title = !branding || branding.schoolName === DEFAULT_SCHOOL_NAME ? DEFAULT_TITLE : branding.schoolName;

  return {
    title,
    description: '登录后自助领取 API Key，查看可用模型与用量',
    icons: {
      // 只给一个图标：多个 `<link rel="icon">` 并存时浏览器取最后一个，
      // 混着内置图标会让学校 Logo 有时候「看不见」。内置图标放在 public 下，
      // 不走 `app/icon.svg` 文件约定，避免 Next 在客户端把这里的 link 换成它自己的。
      icon: [branding?.logoUrl ? { url: branding.logoUrl } : { url: appPath('/icon.svg'), type: 'image/svg+xml' }],
    },
  };
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
