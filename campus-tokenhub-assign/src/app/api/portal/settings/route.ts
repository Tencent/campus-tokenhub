/**
 * 运行期配置的读写接口。
 *
 * - `GET` 返回当前生效值：非敏感项给原值，敏感项只给「是否已配置 + 尾号」；
 * - `PUT` 整份校验后写入，成功后立即刷新 overlay，下一次 `getConfig()` 就是新值；
 *   带 `overwriteExistingUsers: true` 时，写配置之后再把这套开户默认值（额度 + 限流）刷到全部存量用户。
 */

import { NextResponse } from 'next/server';
import {
  ApiError,
  assertMethod,
  assertSameOrigin,
  jsonError,
  requireSession,
} from '@/lib/api/guard';
import { audit, clientIp } from '@/lib/audit';
import { requireSettingsAdmin } from '@/lib/config/settings-access';
import { loadSettingsPayload } from '@/lib/config/settings-view';
import { getConfig } from '@/lib/config';
import { mergeDraftAuth, validateAuthSectionErrors } from '@/lib/config/auth-validate';
import { validateModes } from '@/lib/config/validate';
import { isPasswordSessionAllowed } from '@/lib/auth/local-admin';
import { revokeSessionsFor } from '@/lib/auth/revocation';
import {
  ConfigStoreError,
  applyConfigChanges,
} from '@/lib/config/store';
import { invalidateConfigOverlay, refreshConfigOverlay } from '@/lib/config/overlay';
import {
  DefaultQuotaMissingError,
  applyUserDefaultsToUsers,
  type ApplyUserDefaultsResult,
} from '@/lib/gateway/user-defaults';
import {
  ConfigValueError,
  DEFAULT_MODES,
  FIELDS,
  isConfigField,
  toConfigValue,
  type ConfigField,
} from '@/lib/config/fields';

export const dynamic = 'force-dynamic';

/** 当前配置（敏感项脱敏）。 */
export async function GET(request: Request): Promise<NextResponse> {
  try {
    assertMethod(request, ['GET']);
    const session = await requireSession(request);
    await requireSettingsAdmin(session);

    const payload = await loadSettingsPayload();
    return NextResponse.json(payload, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return jsonError(error);
  }
}

type SettingsPayload = {
  values: Partial<Record<ConfigField, unknown>>;
  clear: ConfigField[];
  /**
   * 设置页勾选「同时刷新已开户用户」：保存本身把默认额度与默认限流刷到全部存量用户。
   * 默认 `false`，只有显式勾选才会写网关数据。
   */
  overwriteExistingUsers: boolean;
  /**
   * 设置页显式动作「把默认并发应用到当前为不限的用户」（前端已二次确认）。
   * 默认 `false`：未配置 `maxConcurrency` 的存量用户保持「不限」，不被自动收紧。
   */
  applyToUnlimited: boolean;
};

function parsePayload(body: unknown): SettingsPayload {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ApiError(400, '请求体不是合法 JSON', 'invalid_body');
  }

  const record = body as Record<string, unknown>;
  const rawValues = record.values;
  if (!rawValues || typeof rawValues !== 'object' || Array.isArray(rawValues)) {
    throw new ApiError(400, 'values 应为对象', 'invalid_values');
  }

  const values: Partial<Record<ConfigField, unknown>> = {};
  for (const [key, value] of Object.entries(rawValues)) {
    if (!isConfigField(key)) throw new ApiError(400, `未知的配置字段：${key}`, 'unknown_key');
    values[key] = value;
  }

  const rawClear = record.clear;
  const clear: ConfigField[] = [];
  if (Array.isArray(rawClear)) {
    for (const item of rawClear) {
      if (!isConfigField(item)) throw new ApiError(400, `未知的配置字段：${String(item)}`, 'unknown_key');
      clear.push(item);
    }
  }

  const rawOverwrite = record.overwriteExistingUsers;
  if (rawOverwrite !== undefined && typeof rawOverwrite !== 'boolean') {
    throw new ApiError(400, 'overwriteExistingUsers 应为布尔值', 'invalid_overwrite_existing_users');
  }

  const rawApplyToUnlimited = record.applyToUnlimited;
  if (rawApplyToUnlimited !== undefined && typeof rawApplyToUnlimited !== 'boolean') {
    throw new ApiError(400, 'applyToUnlimited 应为布尔值', 'invalid_apply_to_unlimited');
  }

  return {
    values,
    clear,
    overwriteExistingUsers: rawOverwrite === true,
    applyToUnlimited: rawApplyToUnlimited === true,
  };
}

function mapStoreError(error: ConfigStoreError): ApiError {
  const message = error.message;
  if (message.includes('只读')) return new ApiError(400, message, 'readonly_key');
  if (message.includes('未注册')) return new ApiError(400, message, 'unknown_key');
  return new ApiError(400, message, 'invalid_settings');
}

/**
 * 保存前拦截：auth 相关键按「当前生效值 + 草稿 + clear」构造最终 auth 后做专项校验。
 * 非法协议必须在此被拒，不能只依赖运行时守卫。
 */
function assertAuthSettings(payload: SettingsPayload): void {
  const touched = [...Object.keys(payload.values), ...payload.clear].some((field) =>
    FIELDS[field as ConfigField]?.section === 'login'
  );
  if (!touched) return;

  const merged = mergeDraftAuth(getConfig().auth, payload.values, payload.clear);
  const errors = validateAuthSectionErrors(merged, process.env.NODE_ENV ?? '');
  if (errors.length > 0) {
    throw new ApiError(400, errors.map((error) => error.message).join('；'), 'auth_unsafe');
  }
}

/** 模式三字段：本次保存触及任一字段时，按「当前生效值 + 草稿 + clear」合并后校验组合合法性 */
const MODE_FIELDS = ['modeAssignEnabled', 'modeMemberEnabled', 'modeDefault'] as const;
type ModeField = (typeof MODE_FIELDS)[number];

/** clear 等价于删除该列、回落默认值，与字段默认值保持同一口径 */
const MODE_DEFAULTS: Record<ModeField, unknown> = {
  modeAssignEnabled: DEFAULT_MODES.assignEnabled,
  modeMemberEnabled: DEFAULT_MODES.memberEnabled,
  modeDefault: DEFAULT_MODES.defaultMode,
};

/**
 * 成员模式的前置条件：CAM 凭据齐全（当前生效值 + 本次草稿 + clear 合并后判断）。
 *
 * 成员链路只对接真实腾讯云 organization 接口，没有 mock 可切换，所以「能否开启成员模式」
 * 就等于「凭据是否配齐」。同一次保存里填的草稿也算数，不需要先存一次再回来开模式。
 */
function memberCredentialsConfigured(payload: SettingsPayload): boolean {
  const current = getConfig().tencentCloud;
  const resolve = (field: 'tencentSecretId' | 'tencentSecretKey', fallback: string): string => {
    if (payload.clear.includes(field)) return '';
    const raw = payload.values[field];
    return typeof raw === 'string' && raw.trim() ? raw.trim() : fallback;
  };
  return Boolean(
    resolve('tencentSecretId', current.secretId) && resolve('tencentSecretKey', current.secretKey)
  );
}

function assertModeSettings(payload: SettingsPayload): void {
  const touched = [...Object.keys(payload.values), ...payload.clear].some((field) =>
    (MODE_FIELDS as readonly string[]).includes(field)
  );
  if (!touched) return;

  const current = getConfig().modes;
  const merged = {
    assignEnabled: current.assignEnabled,
    memberEnabled: current.memberEnabled,
    defaultMode: current.defaultMode,
  };

  for (const field of MODE_FIELDS) {
    if (!payload.clear.includes(field) && !(field in payload.values)) continue;
    const raw = payload.clear.includes(field) ? MODE_DEFAULTS[field] : payload.values[field];
    let value: unknown;
    try {
      value = toConfigValue(field, raw);
    } catch (error) {
      if (error instanceof ConfigValueError) throw new ApiError(400, error.message, 'invalid_modes');
      throw error;
    }
    if (field === 'modeAssignEnabled') merged.assignEnabled = Boolean(value);
    else if (field === 'modeMemberEnabled') merged.memberEnabled = Boolean(value);
    else merged.defaultMode = value as typeof merged.defaultMode;
  }

  try {
    validateModes(merged, {
      memberCredentialsConfigured: memberCredentialsConfigured(payload),
    });
  } catch (error) {
    if (error instanceof ConfigValueError) throw new ApiError(400, error.message, 'invalid_modes');
    throw error;
  }
}

/**
 * 勾选「同时刷新已开户用户」或显式执行「把默认并发应用到当前为不限的用户」时，
 * 保存本身就把默认额度与默认限流写到全部存量用户。
 *
 * 必须发生在 `refreshConfigOverlay()` **之后**：批量写读的是 `getConfig()` 里的默认值，
 * 拿旧快照会把过期值写进网关（多副本下别的实例最多 30 秒才看到新配置）。
 *
 * 失败不抛穿：此时配置已经落库生效，回滚没有意义，只把原因回给页面让管理员重试。
 */
async function refreshExistingUsers(options: {
  overwrite: boolean;
  applyToUnlimited: boolean;
}): Promise<{ result: ApplyUserDefaultsResult } | { error: string }> {
  try {
    return {
      result: await applyUserDefaultsToUsers({
        overwrite: options.overwrite,
        // 只在显式动作时带上：默认不传，未配置 maxConcurrency 的用户保持「不限」
        ...(options.applyToUnlimited ? { applyToUnlimited: true } : {}),
      }),
    };
  } catch (error) {
    if (error instanceof DefaultQuotaMissingError) return { error: error.message };
    return { error: '刷新存量用户失败，请稍后重试' };
  }
}

/** 覆盖写整份配置：先校验再落库，成功后立即刷新运行期配置。 */
export async function PUT(request: Request): Promise<NextResponse> {
  try {
    assertMethod(request, ['PUT']);
    assertSameOrigin(request);
    const session = await requireSession(request);
    await requireSettingsAdmin(session);

    const payload = parsePayload(await request.json().catch(() => null));
    const actor = { sub: session.sub, ip: clientIp(request.headers) };

    assertAuthSettings(payload);
    assertModeSettings(payload);

    try {
      // 同一事务里完成「写入 + 清除」：分开执行会留下半套配置（写成功、清除失败）
      await applyConfigChanges({
        values: payload.values,
        clear: payload.clear,
        ...actor,
      });
    } catch (error) {
      if (error instanceof ConfigStoreError) throw mapStoreError(error);
      throw error;
    } finally {
      // 库可能已经改了一部分（或事务已提交但刷新失败）：内存配置必须重读，
      // 否则进程会继续用旧值，页面看起来「保存失败」但实际已生效/已半生效
      invalidateConfigOverlay();
    }

    await refreshConfigOverlay();

    // 显式勾选 / 显式动作才写网关数据：一次保存 = 改默认值 + 刷新存量用户，不再让管理员点第二个按钮
    const applied =
      payload.overwriteExistingUsers || payload.applyToUnlimited
        ? await refreshExistingUsers({
            overwrite: payload.overwriteExistingUsers,
            applyToUnlimited: payload.applyToUnlimited,
          })
        : null;

    // 后门收口（第二层）：本次保存关掉了当前会话依赖的账号密码入口时，会话立即作废。
    // 请求期 gate 会在下一个请求就拦住它，这里再落一条吊销记录，跨副本与 API 路径一起生效。
    const loginClosed = Boolean(session.login_method) && !isPasswordSessionAllowed(session);
    if (loginClosed) {
      await revokeSessionsFor(session.sub).catch(() => undefined);
    }

    // 保存不再自动探测：外部系统（腾讯云 / 网关计费）的校验由用户点「验证」按钮触发，
    // 避免每次保存都打一次上游接口、并在没改凭据时把徽标状态刷成不相关的结论
    audit('config.change', {
      actor_external_id: session.sub,
      target: 'portal.settings',
      result: 'success',
      detail: [
        [...Object.keys(payload.values), ...payload.clear].join(','),
        applied
          ? 'result' in applied
            ? `defaults:overwrite updated=${applied.result.updated} ` +
              `overwritten=${applied.result.overwritten} failed=${applied.result.failed}`
            : 'defaults:overwrite failed'
          : '',
      ]
        .filter(Boolean)
        .join(' ')
        .slice(0, 200),
      ip: actor.ip,
    });

    // 只在真的有内容时多带字段：老调用方按 `{ ok: true }` 断言，保持兼容
    const body: {
      ok: true;
      login_closed?: true;
      defaults?: ApplyUserDefaultsResult;
      defaults_error?: string;
    } = { ok: true };
    if (loginClosed) body.login_closed = true;
    if (applied && 'result' in applied) body.defaults = applied.result;
    if (applied && 'error' in applied) body.defaults_error = applied.error;

    return NextResponse.json(body, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return jsonError(error);
  }
}
