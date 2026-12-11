# campus-tokenhub

学校 AI 模型门户。面向高校的 AI 大模型统一接入与自助服务系统：**一个门户应用**（统一采买 / 成员自购双模式）+ **一个 OpenAI 协议兼容的推理网关**，一份 compose 部署。

## 组成

| 目录 | 说明 |
| --- | --- |
| `campus-tokenhub-assign/` | 门户（唯一应用）：师生用学校账号登录，自助领取 API Key、看模型与用量、在线调试；管理后台负责供应商接入与策略配置。统一采买与成员自购是同一进程内的两种模式，顶栏切换，共享一套登录、会话、管理员名单与数据库 |
| `campus-tokenhub-assign/local-stack/octafuse-gateway/` | 推理网关：多供应商路由、定价、额度与调用日志（修改版 fork，独立镜像与进程） |

对外只有 nginx 一个入口（默认 8088）：

```
/tokenhub/portal   门户页面与接口
/tokenhub/admin    网关管理后台
/tokenhub/v1       模型调用（携带 API Key）
/tokenhub/member*  旧成员站前缀，302 映射到 /tokenhub/portal
```

## 快速开始

```bash
cp campus-tokenhub-assign/.env.dual.example campus-tokenhub-assign/.env.dual
# 至少填三项：PUBLIC_BASE_URL、POSTGRES_PASSWORD、OCTAFUSE_ADMIN_API_KEY
docker compose --env-file ./campus-tokenhub-assign/.env.dual up -d --build
docker compose ps -a
```

健康检查：`curl -s http://127.0.0.1:8088/tokenhub/portal/api/health` → `{"status":"ok","gateway":true}`。

完整步骤（配置说明、验收项、排障）见 [QUICKSTART.md](QUICKSTART.md)；它同时是给 AI 助手执行的指令文件。

## 文档

| 文档 | 用途 |
| --- | --- |
| [QUICKSTART.md](QUICKSTART.md) | **部署教程**：准备 → 配置 → 启动 → 验收 |
| [campus-tokenhub-assign/README.md](campus-tokenhub-assign/README.md) | 门户参考：配置项、模型与供应商、管理后台、运维、安全清单 |
| [campus-tokenhub-assign/docs/QUICKSTART.md](campus-tokenhub-assign/docs/QUICKSTART.md) | 本地开发（混合模式，改代码热更新） |
| [campus-tokenhub-assign/docs/RUNBOOK-local.md](campus-tokenhub-assign/docs/RUNBOOK-local.md) | 本地排障速查：端口、Docker 安装、卡点表、上线前必改项 |
| [campus-tokenhub-assign/docs/campus-tokenhub-assign-部署教程.md](campus-tokenhub-assign/docs/campus-tokenhub-assign-部署教程.md) | 部署与运维手册：容量规划、上线、日常运维、二次开发 |
| [campus-tokenhub-assign/docs/campus-tokenhub-assign-使用教程-普通用户.md](campus-tokenhub-assign/docs/campus-tokenhub-assign-使用教程-普通用户.md) | 普通用户手册：学生/教师登录、Key、模型、接入、用量（另附同名 .html / .docx） |
| [campus-tokenhub-assign/docs/campus-tokenhub-assign-使用教程-管理员.md](campus-tokenhub-assign/docs/campus-tokenhub-assign-使用教程-管理员.md) | 管理员手册：设置、活动、用户/部门/导入、日志与分析（另附同名 .html / .docx） |
| [campus-tokenhub-assign/AGENTS.md](campus-tokenhub-assign/AGENTS.md) | 在本仓库工作的 AI 助手约定 |

部署完成后建议跑一遍端到端验收：`node e2e/readonly.mjs`（只读，28 例）。

## 许可证

本仓库**不是单一许可证**：

- `campus-tokenhub-assign/`（不含网关目录）：**MIT**，见 [LICENSE](LICENSE)
- `campus-tokenhub-assign/local-stack/octafuse-gateway/`：**AGPL-3.0**，衍生自 [OctaFuse Gateway](https://github.com/OctaFuse/octafuse-gateway)，修改说明见 `MODIFICATIONS.md`

完整边界与分发注意事项见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。
