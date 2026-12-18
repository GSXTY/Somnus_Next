# Somnus team feedback plugin

Provides Feedback Overview and Feedback Issues as two pages in one preinstalled plugin. Stable legacy links remain available without a duplicate menu entry.

Uses the native authenticated API bridge and existing permission-aware UI. Private records and attachments remain protected by server authorization. Styles are retained only while a feedback page is mounted.

Build from repository root: `node company/build-plugin.mjs company/plugins-ui/somnus-feedback`


## 会话 Excel 反馈验收

1. 在原生会话选择上传 XLSX，或使用本会话已由 `present` 成功登记的受管 XLSX。请 Agent 读取并整理为反馈草稿；生成文件无需下载重传，文字中的任意路径不等于文件授权。
2. 工具结果卡点击“审核这批反馈”，在同一工作台核对文件、工作表、原始行、标题、团队可见摘要与必填字段。数字 UID、公式或原单元格错误需人工核对；公式不会执行。编辑后先保存审核，来源证据保持不变。
3. 每次选择最多20条，点击确认提交并在确认框明确确认。已提交条目锁定；部分成功仅保留未完成项。网络结果未知时先重新读取状态，再对当前未完成条目重新确认；不会自动重复提交成功项。切账号会取消旧界面操作。

自动化合成验收：`node scripts/smoke-somnus-feedback-batch.mjs`。覆盖真实工具结果卡、现工作台审核组件、官方确认框、部分成功、未知结果只读核对、同值 UID 人工确认及账号切换迟到结果隔离。

限制：该烟测使用合成接口和文件信息，不代表真实模型已完成整理或真实团队反馈已创建。XLSX解析、受管来源授权、远端幂等另由后端验收覆盖；真实环境请检查所用模型和账号权限。当前读取每批最多100行、确认提交每次最多20条，超过范围须明确选择，不静默截断。


人工反馈页面的“草稿管理”可集中查看本机当前账号的 Excel 批次，不必回会话找卡。默认显示待审核/结果待核对；“已提交历史”保留已完成批次，旧批次时间未记录时如实显示，不删除或迁移。打开沿用审核抽屉，关闭或提交后刷新状态。单条会话草稿点击后沿原审核界面打开，保留附件续传与提交核对流程。

列表独立合成验收：`node scripts/smoke-somnus-feedback-drafts.mjs`，仅模拟GET，覆盖现69条发现、历史、失败重试和账号隔离。当前运行中的旧版本需在安全结束后通过日常Build更新，开发验收不安装或重启用户程序。


统一草稿列表由服务端先合并当前账号的单条会话草稿与 Excel 批次，再排序分页；前端不拼接两份分页结果。单条记录没有已审核的公开标题/摘要时显示“待审核单条反馈”，已提交显示“已提交会话反馈”，不把私密问题描述或会话原文截为列表摘要。提交状态待核对时仍由原单条审核逻辑锁定内容；不自动新建或重复提交。Agent新增草稿后可在当前列表点击刷新。
