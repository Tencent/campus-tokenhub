import { describe, expect, it, vi } from 'vitest';
import { runStartupMigration, type StartupDeps } from '@/lib/db/startup-migration';

function deps(overrides: Partial<StartupDeps> = {}): StartupDeps {
  return {
    isConfigured: () => true,
    probe: async () => undefined,
    migrate: async () => undefined,
    exit: vi.fn(),
    log: vi.fn(),
    error: vi.fn(),
    timeoutMs: 20,
    intervalMs: 1,
    sleep: async () => undefined,
    ...overrides,
  };
}

describe('启动迁移编排', () => {
  it('未配置数据库时跳过，不退出', async () => {
    const d = deps({ isConfigured: () => false });
    expect(await runStartupMigration(d)).toBe('skipped');
    expect(d.exit).not.toHaveBeenCalled();
  });

  it('库可达时执行迁移', async () => {
    const migrate = vi.fn(async () => undefined);
    const d = deps({ migrate });
    expect(await runStartupMigration(d)).toBe('ok');
    expect(migrate).toHaveBeenCalledOnce();
    expect(d.exit).not.toHaveBeenCalled();
  });

  it('库在超时内不可达时退出', async () => {
    const d = deps({ probe: async () => { throw new Error('ECONNREFUSED'); } });
    expect(await runStartupMigration(d)).toBe('exited');
    expect(d.exit).toHaveBeenCalledWith(1);
    expect(d.error).toHaveBeenCalledWith(expect.stringContaining('不可达'));
  });

  it('迁移失败时退出（不在请求里退出）', async () => {
    const d = deps({ migrate: async () => { throw new Error('column mismatch'); } });
    expect(await runStartupMigration(d)).toBe('exited');
    expect(d.exit).toHaveBeenCalledWith(1);
    expect(d.error).toHaveBeenCalledWith(expect.stringContaining('column mismatch'));
  });
});
