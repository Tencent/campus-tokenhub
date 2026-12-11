# 旧数据迁移脚本（已废弃）

拆分期的 `020-shared.sql` / `021-own.sql` 用来把单一 `portal` 拆到 `portal_shared` / `portal_assign` / `portal_member`。**合并后不再需要**：门户启动时会自动把这三层旧 schema 复制进单一 `portal`（见 [`src/lib/db/schema-migration.ts`](../../src/lib/db/schema-migration.ts)），旧 schema 改名 `*_backup_<日期>` 保留，失败整事务回滚。

升级到合并版只需三步：

1. 备份数据库；
2. 用 `.env.dual`（或沿用旧 `.env`）启动一次门户，等迁移日志跑完；
3. 登录核对管理员名单、登录配置、运营活动与成员申请单是否齐全。

本目录的 SQL 仅作历史留档，**不要在新部署里执行**——它们会把数据写回旧 schema。
