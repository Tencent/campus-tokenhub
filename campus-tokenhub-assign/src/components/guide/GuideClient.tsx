'use client';

import { useCallback, useEffect, useState } from 'react';
import { loadActiveKey } from '@/lib/portal/key-cache';
import { DEFAULT_TIER, parseTier, tierToHash, type GuideTier } from '@/lib/guide/tabs';
import type { CapabilityGroup } from '@/lib/guide/capabilities';
import type { GuideModel } from '@/lib/guide/workbuddy';
import { CapabilitiesSection } from './CapabilitiesSection';
import { CodeSection } from './CodeSection';
import { TierTabs } from './TierTabs';
import { ToolsSection } from './ToolsSection';

/**
 * 「接入指南」容器：只负责 API Key 加载、层级状态与 hash 同步。
 *
 * 三层内容全部下沉到各自的 section 组件——这个文件从改造前的 671 行
 * 收敛到一百行以内，改某一层不会碰到另外两层。
 *
 * hash 同步用 `replaceState` 单向写入（它**不会**触发 `hashchange`），
 * 监听器只处理浏览器主动发起的变更（前进/后退、手改地址栏）。
 * 两条路径互不回头，不需要防重入标志位。
 */
export function GuideClient({
  proxyBase,
  models,
  capabilityGroups,
  portalBaseUrl,
}: {
  proxyBase: string;
  models: GuideModel[];
  capabilityGroups: CapabilityGroup[];
  /** 门户对外地址（含部署前缀），用于拼 WorkBuddy 配置里的接口地址 */
  portalBaseUrl: string;
}) {
  const [tier, setTier] = useState<GuideTier>(DEFAULT_TIER);
  const [apiKey, setApiKey] = useState<string | null>(null);
  const [keyState, setKeyState] = useState<'loading' | 'ready' | 'missing'>('loading');
  const [keyMessage, setKeyMessage] = useState<string | null>(null);

  // 首屏读一次 hash：直接访问 /guide#ai-tools 要落到对应层
  useEffect(() => {
    setTier(parseTier(window.location.hash));
  }, []);

  // 只处理浏览器主动发起的 hash 变更；点击 tab 走 replaceState，不会到这里
  useEffect(() => {
    function onHashChange(): void {
      setTier(parseTier(window.location.hash));
    }
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  // Key 只在浏览器里取，不进 SSR HTML；与调试台、模型详情共用同一份内存缓存
  useEffect(() => {
    let cancelled = false;
    loadActiveKey().then((result) => {
      if (cancelled) return;
      if (result.ok) {
        setApiKey(result.key);
        setKeyState('ready');
        return;
      }
      setKeyState('missing');
      setKeyMessage(result.error);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  /**
   * 切层：先改状态，再写 hash。
   *
   * 用 `replaceState` 而不是 `pushState`——三层是并列关系，
   * 每次切 tab 都往历史里塞一条记录，用户按一次后退只回到上一个 tab，
   * 而不是进入指南之前的页面，体验很差。
   */
  const selectTier = useCallback((next: GuideTier) => {
    setTier(next);
    const hash = tierToHash(next);
    if (window.location.hash !== hash) {
      window.history.replaceState(null, '', hash);
    }
  }, []);

  return (
    <>
      <TierTabs active={tier} onSelect={selectTier} />

      <div
        role="tabpanel"
        id={`guide-panel-${tier}`}
        aria-labelledby={`guide-tab-${tier}`}
        className="space-y-5"
      >
        {tier === 'code' ? (
          <CodeSection
            proxyBase={proxyBase}
            models={models}
            apiKey={apiKey}
            keyState={keyState}
            keyMessage={keyMessage}
          />
        ) : null}

        {tier === 'ai-tools' ? (
          <ToolsSection
            models={models}
            apiKey={apiKey}
            portalBaseUrl={portalBaseUrl}
            proxyBase={proxyBase}
          />
        ) : null}

        {tier === 'capabilities' ? (
          <CapabilitiesSection groups={capabilityGroups} apiKey={apiKey} proxyBase={proxyBase} />
        ) : null}
      </div>
    </>
  );
}