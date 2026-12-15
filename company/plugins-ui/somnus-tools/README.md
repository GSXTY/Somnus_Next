# Somnus 工具入口 / Business tools

工具页提供 `somnusTools` 客户端服务，既有波形、SQL 和深度分析插件通过此服务登记卡片。卡片切换到当前工作台内的插件面板；停用插件时卡片自动移除。检测结果卡片使用同一个导航服务。

The tools page provides the client `somnusTools` registry for waveform detection, SQL and deep analysis. Cards navigate within the current workbench and disappear when their owning plugin unloads. Detection result cards use the same navigation service.

验证 / Test: `node --test company/plugins-ui/somnus-tools/tools.test.mjs`

## 开发验收 / Development acceptance

日常开发启动只需一条命令：`D:\dshdev\dev.ps1 -Build`。它检查后端源码、构建资源、Python 环境和已生成产物的内容指纹；后端缺失或不一致时先重新生成，再构建插件和桌面资源，全部成功后启动。任何检查或构建失败都会停止，不会退回旧程序。运行中的开发实例需要先正常退出。仍使用原来的开发数据目录，不清理历史记录；首次构建需要可用 Python 及后端构建依赖。

Use one command for daily development: `D:\dshdev\dev.ps1 -Build`. It checks content fingerprints of backend source, build resources, the Python environment and generated output. A missing or inconsistent backend is rebuilt first, followed by plugins and desktop resources; the app starts only after every step succeeds. A failed check or build stops the workflow without falling back to an old program. Close the running development instance normally first. The existing development data directory and historical records are retained; the first build requires Python and backend build dependencies.

1. 登录后进入侧边栏「工具」，确认波形分析、数据查询和深度分析均有卡片。搜索工具，打开任一卡片，应在同一个工作台显示对应面板；停用某工具插件后，其卡片消失。 / After sign-in, open **Tools**, search and open each business tool within the same workbench. Disabling a tool removes its card.
2. 在波形工具中明确选择测试 CSV，启动检测，检查进度、正式事件、事件证据及报告导出。在聊天中明确上传同一测试 CSV，授权启动检测，再从工具结果卡片进入波形页，应读取同一个报告引用而不重新检测。未配置外部 Detector 时应明确报错，不生成演示检测结果。 / Explicitly select a test CSV, run detection and inspect progress, published events, evidence and exports. Upload a test CSV to chat, approve detection and open its result card; the waveform viewer must reuse the same report reference without a new run. Missing Detector dependencies must produce an explicit error.
3. 在账号中心退出或切换账号，确认登录界面覆盖工作台、旧聊天执行取消、旧聊天及检测工具授权撤销，重新验证后业务页面重新读取。已经提交给外部 Detector 的独立批次可能继续在后台完成，新账号不可访问；原账号重新登录可恢复自身范围内的批次。其他账号或归属未知的历史会话不能继续调用模型或工具；原始 CSV、会话、原始检测批次及报告保留，历史无归属旧目录不自动迁移。 / Sign out or switch accounts: the login gate must cover the workbench, old chat execution must be cancelled and old chat/detection tool leases revoked. Business pages refresh after verification. Already submitted external Detector batches may finish in the background; another account cannot access them, while the original account can recover batches within its own scope. Sessions belonging to another account or with unknown ownership cannot run. Original CSVs, sessions, batches and reports remain intact; legacy directories with unknown ownership are not automatically migrated.

## Detector 依赖与验证边界 / Detector dependencies and validation scope

Somnus 调用外部 Detector V31，算法不包含在本插件中。`EXPERT_DETECTOR_DIR` 指向含 `run_cli.py` 的目录；未设置时使用 `D:\VVFLY\analyze_test_data_csv\Detector_v31_release`。解释器优先使用 `EXPERT_PYTHON`，其次 Detector 的 `.venv/Scripts/python.exe`，最后系统 `python` / `python3`。模型凭据由 Detector 自身配置管理，不应复制进本插件或版本库。

Detection uses external Detector V31. Set `EXPERT_DETECTOR_DIR` to a directory containing `run_cli.py`; the fallback is `D:\VVFLY\analyze_test_data_csv\Detector_v31_release`. Interpreter resolution prefers `EXPERT_PYTHON`, then the Detector virtual environment, then system Python. Detector manages its own model credentials.

自动化验收使用合成 CSV 和替身检测后端，验证导航、账号隔离、任务及报告接口；不代表真实 Detector 算法或模型服务已经验收。实际运行可能按 Detector 配置向模型发送片段并产生费用，聊天启动检测需经过授权。

Automated checks use synthetic CSVs and a fake detection backend. They validate navigation, account isolation and report contracts, not the external algorithm or model service. Actual runs may send excerpts to a model and incur costs according to Detector settings; chat detection requires approval.


## 当前限制：历史会话展示 / Current limitation: historical session visibility

本轮账号隔离阻止旧账号或归属未知会话继续执行聊天与工具，但尚未按 Somnus 账号过滤 DSH 原生历史会话列表和读取接口。切换账号后，旧会话标题及历史内容仍可能可见、可读；不能把「禁止续跑」理解为「历史内容已隔离」。本轮不删除或自动迁移任何历史数据。

This change blocks execution of chats and tools in sessions belonging to another account or with unknown ownership. It does not yet filter the native DSH session list and history reads by Somnus account. After switching accounts, old session titles and content may remain visible and readable. Execution admission is not historical-content isolation. No historical data is deleted or automatically migrated.

