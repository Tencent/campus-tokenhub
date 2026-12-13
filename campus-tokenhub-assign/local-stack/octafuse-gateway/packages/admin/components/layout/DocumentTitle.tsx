'use client';

/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-13.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 客户端导航时立刻把标签写成「页面功能 · 应用名」。
 * Next.js 若再用根布局默认 title 覆盖，这里会写回，避免标签栏闪回。
 *
 * 应用名与 favicon 优先用门户配置的品牌（学校名称 / 学校 Logo）：
 * 管理台是 SPA，HTML 是构建产物，只有浏览器侧才能改，所以这里拉一次 `/api/branding`。
 * 读不到（未共库 / 未配置 / 登录前接口不可达）就沿用产品名与内置图标。
 */
import { useEffect, useLayoutEffect, useState } from 'react';
import { usePathname } from '@/ui/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { adminApiPath } from '@/lib/admin-browser-path';
import { formatAdminDocumentTitle, matchAdminNavRoute } from '@/lib/admin-nav';

type PortalBranding = { schoolName?: string | null; logoUrl?: string | null };

const FAVICON_SELECTOR = 'link[rel~="icon"]';

/** 标签栏图标换成学校 Logo；页面里没有现成的 icon link 时补一个。 */
function applyFavicon(href: string): void {
	let link = document.head.querySelector<HTMLLinkElement>(FAVICON_SELECTOR);
	if (!link) {
		link = document.createElement('link');
		link.rel = 'icon';
		document.head.appendChild(link);
	}
	if (link.getAttribute('href') !== href) link.setAttribute('href', href);
	// 真实类型由服务端 content-type 决定，不写死，免得 PNG Logo 被标成 svg
	link.removeAttribute('type');
}

export default function DocumentTitle() {
	const pathname = usePathname();
	const locale = useLocale();
	const tMeta = useTranslations('metadata');
	const tSidebar = useTranslations('sidebar');
	const [brandName, setBrandName] = useState<string | null>(null);

	// 先挂内置图标：没配学校 Logo 时标签栏也不能是空白（SPA 的 index.html 里没有 icon link）
	useEffect(() => {
		applyFavicon(adminApiPath('/icon.svg'));
	}, []);

	useEffect(() => {
		if (typeof fetch !== 'function') return;
		let cancelled = false;
		void (async () => {
			try {
				const response = await fetch(adminApiPath('/api/branding'), { cache: 'no-store' });
				if (!response.ok) return;
				const data = (await response.json()) as PortalBranding;
				if (cancelled) return;
				const name = typeof data.schoolName === 'string' ? data.schoolName.trim() : '';
				setBrandName(name || null);
				// 配了学校 Logo 就用它覆盖内置图标；没配保持内置图标
				if (typeof data.logoUrl === 'string' && data.logoUrl) {
					applyFavicon(adminApiPath(data.logoUrl));
				}
			} catch {
				// 品牌读不到就用产品名与内置图标，不影响使用
			}
		})();
		return () => {
			cancelled = true;
		};
	}, []);

	useLayoutEffect(() => {
		const app = brandName ?? tMeta('title');
		const match = matchAdminNavRoute(pathname ?? '');
		const page = match ? tSidebar(`nav.${match.nameKey}`) : null;
		const desired = formatAdminDocumentTitle(page, app);

		const apply = () => {
			if (document.title !== desired) {
				document.title = desired;
			}
		};

		apply();

		const titleEl = document.querySelector('title');
		if (!titleEl) {
			return;
		}

		const observer = new MutationObserver(apply);
		observer.observe(titleEl, { subtree: true, childList: true, characterData: true });
		return () => observer.disconnect();
	}, [brandName, locale, pathname, tMeta, tSidebar]);

	return null;
}
