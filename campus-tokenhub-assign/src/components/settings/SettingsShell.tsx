'use client';

/**
 * 设置页外壳：四个 tab + 统一保存。
 *
 * 服务端已经把当前值算好（敏感项只有尾号），这里只负责编辑草稿并提交；
 * 保存成功后 `router.refresh()` 让服务端重新算一遍，避免前端自己拼状态。
 */

import { useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { appPath } from '@/lib/paths';
import type { SettingsPayload } from '@/lib/config/settings-view';
import { validateField } from '@/lib/config/validate-field';
import { unlimitedApplyConfirmText } from '@/lib/gateway/unlimited-confirm';
import {
  CONFIG_FIELD_NAMES,
  FIELDS,
  serializeFieldValue,
  type ConfigField,
  type SettingsGroup,
} from '@/lib/config/fields';
import { REQUIRED_PERMISSION_IDS } from '@/lib/config/parse';
import {
  ColorInput,
  FieldRow,
  ImageUpload,
  NumberInput,
  SecretInput,
  SelectInput,
  TextInput,
  Toggle,
} from './fields';
import { LoginPreview } from './LoginPreview';
import { LoginAuthTab, type LoginAuthState } from './LoginAuthTab';

type TabKey = SettingsGroup;

const STATUS_TEXT: Record<string, string> = {
  ok: '已验证',
  failed: '验证失败',
  unverified: '未验证',
};

const STATUS_CLASS: Record<string, string> = {
  ok: 'border-success/30 bg-[#E8F5EE] text-success',
  failed: 'border-rose-200 bg-rose-50 text-danger',
  unverified: 'border-line bg-cream text-ink-500',
};

const TABS: { key: TabKey; label: string }[] = [
  { key: 'school', label: '首页配置' },
  { key: 'quota', label: '额度与限流' },
  { key: 'member', label: '成员组织' },
  { key: 'auth', label: '登录认证' },
];

/** 表单内部一律用字符串草稿，字段 id 仍是类型化的；提交前交给服务端校验与转类型 */
type Draft = Partial<Record<ConfigField, string>>;

/** 普通输入框负责的字段：密钥走 `secretDraft`，Logo 走上传接口 */
const DRAFT_FIELDS: readonly ConfigField[] = CONFIG_FIELD_NAMES.filter(
  (field) => !FIELDS[field].secret && field !== 'logo'
);

const PERMISSION_LABELS: Record<number, string> = {
  1: '查看账单',
  2: '查看余额',
  3: '资金划拨',
  4: '合并出账',
  5: '开票',
  6: '优惠继承',
  7: '代付费',
  8: '成本分析',
  9: '预算管理',
  10: '信用额度设置',
};

function withClearField(prev: ConfigField[], field: ConfigField): ConfigField[] {
  return prev.includes(field) ? prev : [...prev, field];
}

/** 草稿里的权限 ID 是逗号分隔字符串；必选项（1、2）不允许取消 */
function parsePermissionIds(raw: string): number[] {
  return raw
    .split(',')
    .map((item) => Number(item.trim()))
    .filter((id) => Number.isInteger(id) && id > 0)
    .sort((a, b) => a - b);
}

function toDraft(initial: SettingsPayload): Draft {
  const draft: Draft = {};
  for (const field of DRAFT_FIELDS) {
    // 用「当前生效值」回显：只看配置表会把有默认值的项显示成空，
    // 用户一改就把默认值（例如额度周期默认「每月重置」）覆盖掉
    const value = initial.effective[field] ?? initial.values[field];
    if (value === undefined) continue;
    // 结构化字段（登录限制条件）以 JSON 文本承载，数组 join 会变成 [object Object]
    draft[field] = FIELDS[field].type === 'conditions'
      ? serializeFieldValue(field, value)
      : Array.isArray(value) ? value.join(', ') : String(value);
  }
  return draft;
}

export function SettingsShell({
  initial,
  loginState,
  callbackUrl,
}: {
  initial: SettingsPayload;
  /** 当前生效的登录方式状态（服务端算；保存后随 router.refresh() 更新） */
  loginState: LoginAuthState;
  /** 企微后台登记的回调地址，由服务端按 PUBLIC_BASE_URL 算出 */
  callbackUrl: string;
}) {
  const router = useRouter();
  const [tab, setTab] = useState<TabKey>('school');
  const [draft, setDraft] = useState<Draft>(() => toDraft(initial));
  /** 用户改过的字段：保存时只提交这些，避免把只是「回显默认值」的项写成 DB 覆盖 */
  const [dirty, setDirty] = useState<Set<ConfigField>>(() => new Set());
  const [secretDraft, setSecretDraft] = useState<Partial<Record<ConfigField, string>>>({});
  const [clearKeys, setClearKeys] = useState<ConfigField[]>([]);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [overwriteExistingUsers, setOverwriteExistingUsers] = useState(false);
  /** 「当前为不限」的存量用户计数（进入额度与限流 tab 时按需拉取） */
  const [unlimited, setUnlimited] = useState<{ scanned: number; unlimited: number } | null>(null);
  const [unlimitedLoading, setUnlimitedLoading] = useState(false);
  const [unlimitedError, setUnlimitedError] = useState<string | null>(null);
  /** 只认最后一次请求的结果：切 tab / 重复点击时旧响应不覆盖新结果 */
  const unlimitedToken = useRef(0);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<ConfigField, string>>>({});
  const [probing, setProbing] = useState(false);
  const [probe, setProbe] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  /** 服务端当前值（草稿的对比基线）：用来判断某个键是不是真被改过 */
  const baseline = useMemo(() => toDraft(initial), [initial]);
  const activeTab: TabKey = tab;
  const hasChanges =
    dirty.size > 0 ||
    clearKeys.length > 0 ||
    // 勾了「同时刷新已开户用户」也是一次待执行的动作：只勾选不改字段也要能保存
    overwriteExistingUsers ||
    Object.values(secretDraft).some((value) => value.trim().length > 0);

  const set = (field: ConfigField, value: string) => {
    setDraft((prev) => ({ ...prev, [field]: value }));
    setDirty((prev) => {
      // 改回原值时算「没改」：勾了又取消不该让保存按钮一直亮着
      const next = new Set(prev);
      if (baseline[field] !== undefined && value === baseline[field]) next.delete(field);
      else next.add(field);
      return next;
    });
    setFieldErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
    setMessage(null);
  };

  /** 失焦即时校验：把错误放在字段下方，而不是等保存 */
  const validateOnBlur = (field: ConfigField) => {
    const raw = draft[field] ?? '';
    const error = validateField(field, raw);
    setFieldErrors((prev) => {
      const next = { ...prev };
      if (error) next[field] = error.message;
      else delete next[field];
      return next;
    });
  };

  /** 财务权限多选：必选项固定勾选，其余按草稿增删 */
  const togglePermission = (id: number) => {
    if ((REQUIRED_PERMISSION_IDS as readonly number[]).includes(id)) return;
    const current = new Set(parsePermissionIds(draft['tencentPermissionIds'] ?? ''));
    if (current.has(id)) current.delete(id);
    else current.add(id);
    set('tencentPermissionIds', [...current].sort((a, b) => a - b).join(', '));
  };

  /**
   * 外部依赖探活：腾讯云 CAM 凭据。
   *
   * 只在用户点按钮时触发：结论由服务端记进分组验证状态（含时间戳），刷新后徽标同步。
   * 允许直接用未保存的草稿凭据试一次，失败不会改写已保存配置的状态。
   * 网关计费币种由网关写死 CNY（额度也按「元」展示），不再需要探测。
   */
  async function runProbe(): Promise<void> {
    setProbing(true);
    setProbe(null);
    try {
      const draftPayload: { secretId?: string; secretKey?: string } = {};
      const secretId = secretDraft.tencentSecretId?.trim();
      const secretKey = secretDraft.tencentSecretKey?.trim();
      if (secretId) draftPayload.secretId = secretId;
      if (secretKey) draftPayload.secretKey = secretKey;
      const response = await fetch(appPath('/api/portal/settings/probe'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ group: 'tencent', draft: draftPayload }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        error?: string;
        message?: string | null;
        detail?: {
          root?: { nodeId: number; name: string };
          nodeCount?: number;
          multipleRoots?: boolean;
        };
      };
      if (!response.ok) {
        setProbe({ kind: 'error', text: body.error ?? '探测失败，请稍后重试' });
        return;
      }
      const root = body.detail?.root;
      const extra = body.detail?.multipleRoots ? '（检测到多个根节点，已取编号最小者）' : '';
      setProbe({
        kind: 'ok',
        text:
          body.message ??
          (root
            ? `凭据有效：根节点「${root.name}」（ID ${root.nodeId}），共 ${body.detail?.nodeCount ?? 0} 个节点${extra}`
            : '凭据有效'),
      });
    } catch {
      setProbe({ kind: 'error', text: '网络异常，请稍后重试' });
    } finally {
      setProbing(false);
      // 徽标读的是服务端验证状态：探测后刷新，避免仍显示上一次的结论
      router.refresh();
    }
  }

  async function uploadLogo(file: File): Promise<void> {
    setMessage(null);
    try {
      const response = await fetch(appPath('/api/portal/settings/logo'), {
        method: 'POST',
        headers: { 'content-type': file.type },
        body: file,
      });
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        setMessage({ kind: 'error', text: body.error ?? '上传失败，请稍后重试' });
        return;
      }
      setMessage({ kind: 'ok', text: 'Logo 已更新' });
      router.refresh();
    } catch {
      setMessage({ kind: 'error', text: '网络异常，请稍后重试' });
    }
  }

  /**
   * 拉一次「N 个用户当前为不限」。
   *
   * 扫描要翻完所有用户页，代价与用户量成正比，所以只在进入「额度与限流」tab
   * 与写完网关之后触发，不塞进 SSR 载荷。
   */
  async function loadUnlimited(): Promise<void> {
    const token = unlimitedToken.current + 1;
    unlimitedToken.current = token;
    setUnlimitedLoading(true);
    setUnlimitedError(null);
    try {
      const response = await fetch(appPath('/api/portal/settings/unlimited-concurrency'), {
        headers: { accept: 'application/json' },
      });
      const body = (await response.json().catch(() => ({}))) as {
        scanned?: number;
        unlimited?: number;
        error?: string;
      };
      if (unlimitedToken.current !== token) return;
      if (!response.ok || typeof body.unlimited !== 'number') {
        setUnlimited(null);
        setUnlimitedError(body.error ?? '读取存量用户并发状态失败');
        return;
      }
      setUnlimited({ scanned: body.scanned ?? 0, unlimited: body.unlimited });
    } catch {
      if (unlimitedToken.current !== token) return;
      setUnlimited(null);
      setUnlimitedError('读取存量用户并发状态失败');
    } finally {
      if (unlimitedToken.current === token) setUnlimitedLoading(false);
    }
  }

  async function save(options: { applyToUnlimited?: boolean } = {}): Promise<void> {
    const applyToUnlimited = options.applyToUnlimited === true;
    setSaving(true);
    setMessage(null);
    try {
      const values: Partial<Record<ConfigField, unknown>> = {};
      const clear = new Set(clearKeys);

      for (const field of DRAFT_FIELDS) {
        // 只提交**改动过**的字段。
        // 早先这里把回显出来的全部字段都塞进 payload，导致改一个学校名称也会带上整份
        // 登录配置；后端按「本次提交里含 login 字段」触发了 SSO 完整性校验，
        // 于是缺 Client Secret 的部署连品牌文案都保存不了（报「Client Secret 不能为空」）。
        if (!dirty.has(field)) continue;
        const raw = draft[field];
        if (raw === undefined) continue;
        if (!raw.trim()) {
          // 文本框留空 = 清除该字段，回落到 env / 默认值
          clear.add(field);
          continue;
        }
        values[field] = raw;
      }

      for (const [field, raw] of Object.entries(secretDraft) as [ConfigField, string][]) {
        if (raw.trim()) values[field] = raw.trim();
      }

      const response = await fetch(appPath('/api/portal/settings'), {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        // 勾了「同时刷新已开户用户」就一并写网关：不需要再点第二个按钮
        body: JSON.stringify({
          values,
          clear: [...clear],
          overwriteExistingUsers,
          // 显式动作：把默认并发应用到「当前为不限」的用户（调用前已二次确认）
          ...(applyToUnlimited ? { applyToUnlimited: true } : {}),
        }),
      });

      const body = (await response.json().catch(() => ({}))) as {
        error?: string;
        login_closed?: boolean;
        defaults?: {
          scanned?: number;
          updated?: number;
          overwritten?: number;
          skipped?: number;
          failed?: number;
          unlimited?: number;
          gatewayRejected?: number;
          failureReasons?: string[];
        };
        defaults_error?: string;
      };
      if (!response.ok) {
        setMessage({ kind: 'error', text: body.error ?? '保存失败，请稍后重试' });
        return;
      }

      if (body.login_closed) {
        // 这次保存让 SSO 变齐全：引导期密码登录已关闭，本会话也已作废。
        // 直接整页跳到登录页，不依赖 router.refresh() 的那次请求（它可能仍在旧配置快照上渲染）。
        window.location.assign(appPath('/login?error=password_disabled'));
        return;
      }

      setSecretDraft({});
      setClearKeys([]);
      setDirty(new Set());

      if (body.defaults_error) {
        // 配置已落库，只是批量写网关没成功：保留勾选，管理员再点一次保存即可重试
        setMessage({
          kind: 'error',
          text: `配置已保存，但刷新存量用户失败：${body.defaults_error}`,
        });
        router.refresh();
        return;
      }

      setOverwriteExistingUsers(false);
      if (body.defaults) {
        const parts = [`已保存，并刷新 ${body.defaults.updated ?? 0} 个存量用户的额度与限流`];
        if (body.defaults.overwritten) parts.push(`其中覆盖 ${body.defaults.overwritten} 个已有配置`);
        if (body.defaults.skipped) parts.push(`跳过 ${body.defaults.skipped} 个`);
        if (body.defaults.failed) parts.push(`失败 ${body.defaults.failed} 个`);
        if (body.defaults.gatewayRejected) {
          // 门户先发、网关未发：未知维度会被整单拒绝，必须点明是版本不匹配
          parts.push(
            `其中 ${body.defaults.gatewayRejected} 个被网关整单拒绝（网关版本不匹配，请先发布网关）`
          );
        }
        setMessage({
          kind: body.defaults.gatewayRejected ? 'error' : 'ok',
          text: parts.join('，'),
        });
        // 计数可能已经变了（这次写入了并发），重新拉一次
        void loadUnlimited();
      } else {
        setMessage({ kind: 'ok', text: '已保存，新配置立即生效（多副本部署最迟 30 秒）' });
      }
      router.refresh();
    } catch {
      setMessage({ kind: 'error', text: '网络异常，请稍后重试' });
    } finally {
      setSaving(false);
    }
  }

  /** 显式动作：把默认并发应用到「当前为不限」的用户（收紧并发，必须二次确认） */
  function applyConcurrencyToUnlimited(): void {
    if (!unlimited || unlimited.unlimited === 0) return;
    const image = Number(draft['defaultRateLimitImageConcurrency'] ?? '');
    const audio = Number(draft['defaultRateLimitAudioConcurrency'] ?? '');
    const confirmed = window.confirm(
      unlimitedApplyConfirmText({
        unlimited: unlimited.unlimited,
        imageConcurrency: Number.isFinite(image) ? image : null,
        audioConcurrency: Number.isFinite(audio) ? audio : null,
      })
    );
    if (!confirmed) return;
    void save({ applyToUnlimited: true });
  }

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <header>
        <h1 className="text-[26px] font-semibold leading-9 tracking-tight text-ink-900">设置</h1>
        <p className="mt-1.5 text-sm leading-relaxed text-ink-500">
          这里的配置保存即生效，不需要重建镜像；列表里没有的项（构建期前缀、容器拓扑、数据库连接）属于部署参数，只能由运维改环境变量。
        </p>
        {initial.brokenFields.length > 0 ? (
          <p className="mt-3 rounded-control border border-rose-200 bg-rose-50 px-4 py-3 text-xs leading-relaxed text-rose-700">
            以下配置无法解密或解析，已回落默认值，请重新填写：{initial.brokenFields.join('、')}
          </p>
        ) : null}
      </header>

      <nav className="flex flex-wrap gap-2" aria-label="设置分组">
        {TABS.map((item) => {
          // 没有探测手段的分组（首页配置 / 登录认证）不给状态，避免永远是「未验证」误导成配置有问题
          const status = initial.groupStatus[item.key];
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => {
                setTab(item.key);
                // 上一个 tab 的保存结果/探测结果不该跟着跑到下一个 tab
                setMessage(null);
                setProbe(null);
                // 「N 个用户当前为不限」要扫网关，按需拉取：只在进入该 tab 时触发
                if (item.key === 'quota') void loadUnlimited();
              }}
              aria-current={activeTab === item.key ? 'page' : undefined}
              className={`rounded-full border px-3.5 py-1.5 text-xs transition ${
                activeTab === item.key
                  ? 'border-ink-900 bg-ink-900 text-white'
                  : 'border-line bg-white text-ink-600 hover:border-ink-300 hover:text-ink-900'
              }`}
            >
              {item.label}
              {status ? (
                <span
                  className={`ml-1.5 rounded-full border px-1.5 py-0.5 text-[10px] ${STATUS_CLASS[status]}`}
                >
                  {STATUS_TEXT[status]}
                </span>
              ) : null}
            </button>
          );
        })}
      </nav>

      <section className="space-y-5 rounded-card border border-line bg-white p-6 shadow-card">
        {activeTab === 'school' ? (
          <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
            <div className="space-y-5">
            <FieldRow label="学校名称" hint="显示在登录页、侧边栏与管理台标题；留空时才使用登录方返回的校名">
              <TextInput
                value={draft['schoolName'] ?? ''}
                onChange={(next) => set('schoolName', next)}
                onBlur={() => validateOnBlur('schoolName')}
                maxLength={60}
                error={Boolean(fieldErrors['schoolName'])}
                placeholder="某某大学"
              />
            </FieldRow>
            <FieldRow label="登录页标题">
              <TextInput
                value={draft['loginTitle'] ?? ''}
                onChange={(next) => set('loginTitle', next)}
                maxLength={60}
              />
            </FieldRow>
            <FieldRow label="登录页副标题">
              <TextInput
                value={draft['loginSubtitle'] ?? ''}
                onChange={(next) => set('loginSubtitle', next)}
                maxLength={120}
              />
            </FieldRow>
            <FieldRow label="页脚联系窗口" hint="例如「账号无法登录？联系信息化办公室 010-xxxx」">
              <TextInput
                value={draft['footerContact'] ?? ''}
                onChange={(next) => set('footerContact', next)}
                maxLength={120}
              />
            </FieldRow>
            <FieldRow label="学校 Logo" hint="显示在登录页左上角与侧边栏">
              <ImageUpload
                logoUrl={initial.logoUrl}
                disabled={saving}
                onUpload={uploadLogo}
              />
            </FieldRow>
            <FieldRow
              label="登录数据统计"
              hint="开启后才采集两站的登录与页面访问；关闭时管理台「分析 → 登录数据」入口隐藏"
            >
              <Toggle
                label="启用登录数据统计"
                checked={(draft['activityEnabled'] ?? 'false') !== 'false'}
                onChange={(next) => set('activityEnabled', String(next))}
              />
            </FieldRow>
            <FieldRow
              label="学校配额模式"
              hint="关闭后算力、模型集市等采买入口隐藏，访问对应页面会被重定向"
            >
              <Toggle
                label="启用学校配额模式"
                checked={(draft['modeAssignEnabled'] ?? 'true') !== 'false'}
                onChange={(next) => set('modeAssignEnabled', String(next))}
              />
            </FieldRow>
            <FieldRow
              label="个人自费模式"
              hint="关闭后成员账号与成员审核入口隐藏，访问对应页面会被重定向"
            >
              <Toggle
                label="启用个人自费模式"
                checked={(draft['modeMemberEnabled'] ?? 'true') !== 'false'}
                onChange={(next) => set('modeMemberEnabled', String(next))}
              />
            </FieldRow>
            <FieldRow
              label="默认模式"
              hint="未带模式偏好时落地到该模式；必须是已开启的模式，且两个模式不能同时关闭"
            >
              <SelectInput
                value={draft['modeDefault'] ?? 'assign'}
                onChange={(next) => set('modeDefault', next)}
                options={[
                  { value: 'assign', label: '学校配额' },
                  { value: 'member', label: '个人自费' },
                ]}
              />
            </FieldRow>
            <FieldRow
              label="主题色"
              hint="十六进制颜色，例如 #2557D6"
              error={fieldErrors['brandColor']}
            >
              <ColorInput
                value={draft['brandColor'] ?? ''}
                onChange={(next) => set('brandColor', next)}
                onBlur={() => validateOnBlur('brandColor')}
                error={Boolean(fieldErrors['brandColor'])}
              />
            </FieldRow>
            </div>

            <div className="lg:sticky lg:top-4 lg:self-start">
              <LoginPreview
                schoolName={draft['schoolName'] ?? ''}
                loginTitle={draft['loginTitle'] ?? ''}
                loginSubtitle={draft['loginSubtitle'] ?? ''}
                footerContact={draft['footerContact'] ?? ''}
                brandColor={draft['brandColor'] ?? ''}
                logoUrl={initial.logoUrl}
                loginMethods={draft['loginMethods'] ?? ''}
              />
            </div>
          </div>
        ) : null}

        {activeTab === 'quota' ? (
          <div className="max-w-2xl space-y-5">
            <FieldRow
              label="开户默认额度"
              hint="新用户首次登录开户时写入的周期额度，单位人民币元；门户里按 1 元 = 100 算力值展示。勾选下方「同时刷新已开户用户」后，保存时也会把存量用户刷成这个额度（已消费金额保留）"
            >
              {/* 额度是个小数值，跑满整行会让右侧的「元」离数字太远 */}
              <div className="max-w-[220px]">
                <NumberInput
                  value={draft['defaultBudgetMax'] ?? ''}
                  onChange={(next) => set('defaultBudgetMax', next)}
                  min={0}
                  suffix="元"
                />
              </div>
            </FieldRow>
            <FieldRow label="额度周期">
              <SelectInput
                value={draft['defaultBudgetPeriod'] ?? 'monthly'}
                onChange={(next) => set('defaultBudgetPeriod', next)}
                options={[
                  { value: 'daily', label: '每日重置' },
                  { value: 'monthly', label: '每月重置' },
                  { value: 'none', label: '不重置' },
                ]}
              />
            </FieldRow>
            <FieldRow
              label="开户默认 RPM"
              hint="新用户开户时写入的用户级限流（该用户所有 Key 合计）。留空表示不限；0 表示拒绝全部计次请求。只在建号那一刻写入，之后在网关管理台调整不会被下次登录覆盖"
            >
              <div className="max-w-[220px]">
                <NumberInput
                  value={draft['defaultRateLimitRpm'] ?? ''}
                  onChange={(next) => set('defaultRateLimitRpm', next)}
                  min={0}
                  suffix="次 / 分钟"
                />
              </div>
            </FieldRow>
            <FieldRow
              label="开户默认 TPM"
              hint="同一 60 秒窗口内的 token 吞吐上限。留空表示不限；0 表示拒绝全部会产生 token 消耗的请求。只作用于 Chat / Messages / Responses / Gemini 文本 / Embeddings"
            >
              <div className="max-w-[220px]">
                <NumberInput
                  value={draft['defaultRateLimitTpm'] ?? ''}
                  onChange={(next) => set('defaultRateLimitTpm', next)}
                  min={0}
                  suffix="token / 分钟"
                />
              </div>
            </FieldRow>
            <FieldRow
              label="开户默认图片并发"
              hint="新用户开户时写入的图片并发上限（该用户所有 Key 合计，与对话并发互不叠加）。留空回落默认 2；0 表示拒绝全部图片请求。已配「最大并发」的用户不会被自动回填，避免并发强度从不限静默收紧"
            >
              <div className="max-w-[220px]">
                <NumberInput
                  value={draft['defaultRateLimitImageConcurrency'] ?? ''}
                  onChange={(next) => set('defaultRateLimitImageConcurrency', next)}
                  min={0}
                  step={1}
                  suffix="路"
                />
              </div>
            </FieldRow>
            <FieldRow
              label="开户默认语音并发"
              hint="新用户开户时写入的语音并发上限（语音合成 / 语音转写，与对话、图片并发互不叠加）。留空回落默认 2；0 表示拒绝全部语音请求"
            >
              <div className="max-w-[220px]">
                <NumberInput
                  value={draft['defaultRateLimitAudioConcurrency'] ?? ''}
                  onChange={(next) => set('defaultRateLimitAudioConcurrency', next)}
                  min={0}
                  step={1}
                  suffix="路"
                />
              </div>
            </FieldRow>
            <FieldRow
              label="应用到存量用户"
              hint="勾选这一项后，点「保存」会把上面的默认额度、额度周期、默认 RPM / TPM 一起刷新到全部存量用户；不勾选时保存只改默认值，不动已开户用户"
            >
              <Toggle
                label="同时刷新已开户用户（覆盖它们的额度与限流）"
                checked={overwriteExistingUsers}
                onChange={(next) => {
                  setOverwriteExistingUsers(next);
                  setMessage(null);
                }}
              />
            </FieldRow>
            <FieldRow
              label="存量用户的图片 / 语音并发"
              hint="未配置「最大并发」的存量用户，图片与语音并发现状是「不限」；自动回填会把并发强度静默收紧，所以默认不动它们，需要显式确认后才写入"
            >
              <div className="space-y-2">
                <p className="text-sm text-ink-700">
                  {unlimitedLoading
                    ? '正在统计…'
                    : unlimitedError
                      ? unlimitedError
                      : unlimited
                        ? `${unlimited.unlimited} 个用户当前为不限（共扫描 ${unlimited.scanned} 个用户）`
                        : '尚未统计'}
                </p>
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={applyConcurrencyToUnlimited}
                    disabled={
                      saving || unlimitedLoading || !unlimited || unlimited.unlimited === 0
                    }
                    className="rounded-full border border-line px-3.5 py-1.5 text-xs text-ink-700 transition hover:border-ink-300 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    把默认并发应用到这些用户
                  </button>
                  <span className="text-xs text-ink-400">
                    点击后会二次确认，并写明「将从不限变为 N」
                  </span>
                </div>
                <p className="text-xs leading-relaxed text-ink-500">
                  密钥侧不回填：门户没有密钥限流的读写通道，已配「最大并发」的密钥如需图片 / 语音独立并发，请在网关管理台的密钥表单里补两维；未补时由网关按「最大并发」回落，并发强度不会下降。
                </p>
              </div>
            </FieldRow>
          </div>
        ) : null}

        {activeTab === 'member' ? (
          <div className="max-w-2xl space-y-5">
            <FieldRow
              label="腾讯云 CAM SecretId"
              hint="用于调用 organization 接口创建成员账号；留空表示不修改已保存的值"
            >
              <SecretInput
                value={secretDraft.tencentSecretId ?? ''}
                onChange={(next) => {
                  setSecretDraft((prev) => ({ ...prev, tencentSecretId: next }));
                  if (next.trim()) {
                    setClearKeys((prev) => prev.filter((item) => item !== 'tencentSecretId'));
                  }
                }}
                configured={initial.secrets.tencentSecretId?.configured ?? false}
                hint={initial.secrets.tencentSecretId?.hint ?? ''}
                disabled={saving}
                onClear={() => {
                  setSecretDraft((prev) => ({ ...prev, tencentSecretId: '' }));
                  setClearKeys((prev) => withClearField(prev, 'tencentSecretId'));
                }}
              />
            </FieldRow>
            <FieldRow
              label="腾讯云 CAM SecretKey"
              hint="与 SecretId 成对使用；密钥落库加密，页面只回显尾号"
            >
              <SecretInput
                value={secretDraft.tencentSecretKey ?? ''}
                onChange={(next) => {
                  setSecretDraft((prev) => ({ ...prev, tencentSecretKey: next }));
                  if (next.trim()) {
                    setClearKeys((prev) => prev.filter((item) => item !== 'tencentSecretKey'));
                  }
                }}
                configured={initial.secrets.tencentSecretKey?.configured ?? false}
                hint={initial.secrets.tencentSecretKey?.hint ?? ''}
                disabled={saving}
                onClear={() => {
                  setSecretDraft((prev) => ({ ...prev, tencentSecretKey: '' }));
                  setClearKeys((prev) => withClearField(prev, 'tencentSecretKey'));
                }}
              />
            </FieldRow>
            <FieldRow
              label="财务权限"
              hint="成员账号开通时授予的财务权限：1=查看账单、2=查看余额为必选；3、10 需在腾讯云侧开通后才能勾选"
            >
              <div className="grid gap-2 sm:grid-cols-2">
                {Object.entries(PERMISSION_LABELS).map(([rawId, label]) => {
                  const id = Number(rawId);
                  const checked = parsePermissionIds(draft['tencentPermissionIds'] ?? '').includes(id);
                  const required = (REQUIRED_PERMISSION_IDS as readonly number[]).includes(id);
                  return (
                    <label
                      key={id}
                      className="flex items-center gap-2 text-sm text-ink-800"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={saving || required}
                        onChange={() => togglePermission(id)}
                        className="h-4 w-4 rounded border-line text-brand-orange focus:ring-brand-orange disabled:opacity-60"
                      />
                      <span>
                        {id}. {label}
                        {required ? <span className="ml-1 text-xs text-ink-400">（必选）</span> : null}
                      </span>
                    </label>
                  );
                })}
              </div>
            </FieldRow>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => void runProbe()}
                disabled={probing || saving}
                className="rounded-full border border-line px-3.5 py-1.5 text-xs text-ink-700 transition hover:border-ink-300 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {probing ? '检测中…' : '检测腾讯云凭据'}
              </button>
              <span className="text-xs text-ink-400">
                用草稿里的 SecretId/SecretKey 试连一次，不必先保存；结论会记入「成员组织」徽标
              </span>
            </div>
            {probe ? (
              <p role="status" className={`text-xs ${probe.kind === 'ok' ? 'text-success' : 'text-danger'}`}>
                {probe.text}
              </p>
            ) : null}
          </div>
        ) : null}

        {activeTab === 'auth' ? (
          <LoginAuthTab
            draft={draft}
            secretDraft={secretDraft}
            fieldErrors={fieldErrors}
            secrets={initial.secrets}
            loginState={loginState}
            callbackUrl={callbackUrl}
            onChange={set}
            onSecretChange={(key, value) => {
              setSecretDraft((prev) => ({ ...prev, [key]: value }));
              // 重新填写即撤销「清除」：否则保存时会先写后删，把新密钥静默删掉
              if (value.trim()) {
                setClearKeys((prev) => prev.filter((item) => item !== key));
              }
            }}
            onBlur={validateOnBlur}
            onClearSecret={(key) => setClearKeys((prev) => withClearField(prev, key))}
          />
        ) : null}

        <div className="space-y-2 border-t border-line pt-4">
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => void save()}
              disabled={saving || !hasChanges}
              title={!hasChanges ? '没有改动' : undefined}
              className="rounded-full bg-ink-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-ink-700 disabled:cursor-not-allowed disabled:bg-ink-300"
            >
              {saving ? '保存中…' : '保存'}
            </button>
            {message ? (
              <p
                role="status"
                className={`text-xs ${message.kind === 'ok' ? 'text-success' : 'text-danger'}`}
              >
                {message.text}
              </p>
            ) : null}
          </div>
        </div>
      </section>
    </div>
  );
}

