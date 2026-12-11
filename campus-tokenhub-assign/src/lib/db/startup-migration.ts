/**
 * 启动期数据库就绪 + schema 迁移编排。
 *
 * 与 `instrumentation.ts` 解耦的可测实现：把「等库 / 迁移 / 退出」收在这里，
 * 依赖全部注入，单测可用假实现覆盖三条分支（无需真的 `process.exit`）。
 *
 * 语义（design D6）：
 * - 数据库 60 秒内不可达 → 退出（部署配置错误，不是迁移失败）
 * - 迁移失败 → 退出；**禁止在请求处理里退出**
 * - 未配置数据库 → 跳过，保持本地纯前端调试可用
 */

export type StartupDeps = {
  /** `PORTAL_DATABASE_URL` 是否配置 */
  isConfigured: () => boolean;
  /** 建立连接并执行一次探活；失败抛错 */
  probe: () => Promise<void>;
  /** 建表 + 迁移（内部自带事务） */
  migrate: () => Promise<void>;
  exit: (code: number) => void;
  log: (message: string) => void;
  error: (message: string) => void;
  /** 总等待时长，默认 60 秒 */
  timeoutMs?: number;
  /** 重试间隔，默认 2 秒 */
  intervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
};

export type StartupResult = 'skipped' | 'ok' | 'exited';

const sleepDefault = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function runStartupMigration(deps: StartupDeps): Promise<StartupResult> {
  if (!deps.isConfigured()) {
    deps.log('[portal] 未配置 PORTAL_DATABASE_URL，跳过 schema 初始化与迁移');
    return 'skipped';
  }

  const timeoutMs = deps.timeoutMs ?? 60_000;
  const intervalMs = deps.intervalMs ?? 2_000;
  const sleep = deps.sleep ?? sleepDefault;
  const deadline = Date.now() + timeoutMs;
  let connected = false;
  let lastError: unknown = null;

  while (Date.now() < deadline) {
    try {
      await deps.probe();
      connected = true;
      break;
    } catch (error) {
      lastError = error;
      await sleep(intervalMs);
    }
  }

  if (!connected) {
    deps.error(
      `[portal] 数据库 ${Math.round(timeoutMs / 1000)} 秒内不可达，启动终止：${
        lastError instanceof Error ? lastError.message : String(lastError)
      }`
    );
    deps.exit(1);
    return 'exited';
  }

  try {
    await deps.migrate();
    return 'ok';
  } catch (error) {
    deps.error(
      `[portal] schema 初始化/迁移失败，启动终止（旧 schema 只做改名备份，未删除，可修复后重启）：${
        error instanceof Error ? error.message : String(error)
      }`
    );
    deps.exit(1);
    return 'exited';
  }
}
