/**
 * 组织接口客户端的工厂。
 *
 * 只返回真实腾讯云客户端：成员链路没有 mock 提供方，也没有 provider 开关，
 * 能不能用由 CAM 凭据决定（见 `isMemberAccountConfigured`）。
 *
 * 单测需要不碰真实云端时用 `setOrganizationClientOverride()` 注入替身，
 * 与管理员名单（`setAdminRosterRepoOverride`）、申请单仓库（`setMemberApplicationRepo`）同一套路。
 */

import { getConfig } from '@/lib/config';
import { createOrganizationClient, type OrganizationClient } from './organization';

let cached: OrganizationClient | null = null;
let cachedKey: string | null = null;
/** 单测注入的替身；生产代码不得设置 */
let override: OrganizationClient | null = null;

export function getOrganizationClient(): OrganizationClient {
  if (override) return override;

  const cfg = getConfig();
  const key = `${cfg.tencentCloud.secretId}:${cfg.tencentCloud.region}:${cfg.tencentCloud.endpoint}`;

  if (cached && cachedKey === key) return cached;

  cached = createOrganizationClient({
    secretId: cfg.tencentCloud.secretId,
    secretKey: cfg.tencentCloud.secretKey,
    region: cfg.tencentCloud.region,
    endpoint: cfg.tencentCloud.endpoint,
  });
  cachedKey = key;
  return cached;
}

/** 仅测试用：丢掉缓存，换一套配置重新创建。 */
export function resetOrganizationClientCache(): void {
  cached = null;
  cachedKey = null;
}

/** 仅测试用：注入组织客户端替身；传 null 回到真实实现。 */
export function setOrganizationClientOverride(client: OrganizationClient | null): void {
  override = client;
  cached = null;
  cachedKey = null;
}
