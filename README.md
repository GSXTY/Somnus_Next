# Somnus

Somnus 是一个基于 [DSH Desktop](https://github.com/anywhere-labs/deepseek-harness-desktop) 构建的 Windows 桌面工作台，面向呼吸机相关的业务流程。

> 本项目基于 DSH Desktop（MIT，Copyright (c) 2026 Anywhere Labs）修改而来。原始版权声明与 MIT 许可文本保留在 [LICENSE](LICENSE) 中，来源与归属见 [NOTICE](NOTICE)。

## 功能

- **账号与登录**：对接业务服务器完成登录、会话保持与自动验证。
- **会话与 AI 工具**：接入数据查询、深度分析、波形检测等工具。
- **文档库**：个人文档（可导入、新建、删除）与共享文档，支持多格式预览。
- **反馈工作台**：原始反馈列表、AI 摘要、分类筛选、批量处理。
- **会话管理**：归档、删除会话记录。

## 目录结构

| 路径 | 说明 |
| --- | --- |
| `company/backend/` | Python 后端（FastAPI）与数据工具 |
| `company/plugins-ui/` | 产品前端插件（登录、账号、文档、反馈、诊断、会话删除等） |
| `company/page_design/` | 页面设计与共享 React 组件 |
| `dsh-desktop-next/` | Electron 桌面壳与打包配置 |
| `dsh-plugin-desktop/`、`dsh-plugin-desktop-beta/` | 上游桌面插件 |
| `dsh-community-market/`、`dsh-community-fabric/` | 上游社区市场 |
| `scripts/` | 构建与打包脚本 |
| `docs/` | 项目文档 |

## 构建

需要 Windows、Node 24.22.3 与 Yarn 4。

```powershell
corepack yarn install

# 构建产品插件（公司自有插件）
node scripts/build-plugins.mjs

# 仅当后端 Python 有改动时：冻结后端
node company/backend/freeze.mjs

# 打 Windows 安装包
corepack yarn workspace dsh-desktop-next dist:win
```

产物位于 `dsh-desktop-next/dist/`。

## 许可

MIT，见 [LICENSE](LICENSE)。上游版权与来源见 [NOTICE](NOTICE)。
