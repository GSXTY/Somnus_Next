# Somnus

Somnus 是一个面向呼吸机业务的 Windows 桌面工作台，基于 DSH Next Desktop 构建，结合 AI 会话、本地文档、只读业务查询、团队反馈与波形分析。

## 从源码开始

环境：Windows、Node 24.22.3、Yarn 4（通过 corepack 启用）、Git、Python 3.13（冻结后端时需要）。

```powershell
git clone --recurse-submodules https://github.com/GSXTY/Somnus_Next.git
cd Somnus_Next
corepack yarn install

# 构建产品插件
node scripts/build-plugins.mjs

# 首次构建或后端 Python 有改动时：冻结后端（需要 Python 3.13 与 PyInstaller）
node company/backend/freeze.mjs

# 打 Windows 安装包
corepack yarn workspace dsh-desktop-next dist:win
```

产物位于 `dsh-desktop-next/dist/`。

## 下载与使用

账号和共享服务由管理员提供。个人登录、会话与文档数据保存在本机；不要把生产凭据、个人配置、原始聊天记录或反馈数据提交到仓库。

## 主要功能

- **账号与登录**：对接业务服务器完成登录、会话保持与自动验证。
- **AI 会话与工具**：数据查询、深度分析、波形检测。
- **文档库**：个人文档（导入、新建、删除）与共享文档，多格式预览。
- **反馈工作台**：原始反馈列表、AI 摘要、分类筛选、批量处理。
- **会话管理**：归档与删除会话记录。

## 会话 Excel 反馈

将 `.xlsx` 作为会话附件上传，可发送：“请把这个表格第2到30行整理为反馈草稿，先不要提交。”工具结果卡会打开当前工作台的批量审核页，核对并保存后再明确确认提交。每批最多100条，每次确认最多20条；同来源重复导入及部分成功后的重试保留原提交标识。详见 [Excel 反馈使用与验证](docs/EXCEL_FEEDBACK_IMPORT.md)。
## 目录入口

| 区域 | 源码位置 |
| --- | --- |
| Electron 桌面壳与打包 | `dsh-desktop-next/` |
| Python 后端与数据工具 | `company/backend/` |
| 产品前端插件 | `company/plugins-ui/` |
| 页面设计与共享组件 | `company/page_design/` |
| 构建与打包脚本 | `scripts/` |
| 上游 DSH Next 工作区 | `dsh-plugin-desktop*/`、`dsh-community-*`、`vendor/` |

## 许可与来源

MIT，见 [LICENSE](LICENSE)。本项目基于 DSH Desktop（MIT，Copyright (c) 2026 Anywhere Labs）修改而来，来源与归属见 [NOTICE](NOTICE)。
