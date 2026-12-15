/**
 * 配置校验：字段级（单值）+ 提交级（跨字段）。
 *
 * 接口与页面共用同一份规则：页面用它做失焦即时提示，接口用它做最后一道拦截。
 * 错误结构固定为 `{ key, message }`，key 是类型化字段 id。
 *
 * 与成员站的差异：学校配额站没有「SecretId/SecretKey 成对」这类跨字段校验，
 * 跨字段规则只剩模式三字段的组合约束（`validateModes`）。
 */

import { ConfigValueError, type ConfigField, type ConfigValue, type ModeConfig } from './fields';
import { validateField, type FieldError } from './validate-field';

export { validateField };
export type { FieldError };

/** 模式在界面与错误文案里的中文名 */
const MODE_LABELS: Record<ModeConfig['defaultMode'], string> = {
  assign: '学校配额',
  member: '个人自费',
};

/**
 * 模式组合校验：纯函数，无副作用。
 *
 * 三条规则收敛成两处判断：
 * 1. 至少保留一个模式——不能把站点配到「无落地页」；
 * 2. 默认模式必须是已开启的模式——否则未带偏好的请求没有可落地的页面；
 * 3. 开启成员模式必须已配置腾讯云 CAM 凭据（成员链路只对接真实接口，没有 mock）。
 *
 * 第 3 条只在保存入口传入 `memberCredentialsConfigured` 时生效：纯函数的既有调用方
 * 不关心部署环境，不应因此改变行为。
 *
 * 保存入口（`/api/portal/settings`）与设置页表单都调用它，避免前后端各写一遍规则。
 */
export type ModeValidationContext = {
  /** 是否已配置腾讯云 CAM 凭据（当前生效值 + 本次草稿）；缺省表示不做该检查 */
  memberCredentialsConfigured?: boolean;
};

export function validateModes(
  modes: ModeConfig,
  context: ModeValidationContext = {}
): void {
  const enabled: Record<ModeConfig['defaultMode'], boolean> = {
    assign: modes.assignEnabled,
    member: modes.memberEnabled,
  };

  if (!enabled.assign && !enabled.member) {
    throw new ConfigValueError('至少保留一个模式：学校配额与个人自费不能同时关闭');
  }

  if (!enabled[modes.defaultMode]) {
    throw new ConfigValueError(
      `默认模式必须已开启：「${MODE_LABELS[modes.defaultMode]}」当前已关闭，请开启该模式或改用其它默认模式`
    );
  }

  if (modes.memberEnabled && context.memberCredentialsConfigured === false) {
    throw new ConfigValueError(
      '开启个人自费前必须先配置腾讯云 CAM 凭据：请在「设置 → 成员组织」填写 SecretId 与 SecretKey'
    );
  }
}

/**
 * 整份校验：逐字段。
 *
 * `current` 预留给将来可能新增的跨字段规则（当前未使用）。
 */
export function validateSettings(
  values: Partial<Record<ConfigField, unknown>>,
  current: Partial<Record<ConfigField, ConfigValue>> = {}
): FieldError[] {
  void current;
  const errors: FieldError[] = [];

  for (const [field, raw] of Object.entries(values) as [ConfigField, unknown][]) {
    const error = validateField(field, raw);
    if (error) errors.push(error);
  }

  return errors;
}
