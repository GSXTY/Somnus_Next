# Somnus 页面 UI/UX 本地验收包

状态：实现与自动验证结果交项目负责人、用户验收；本文件不代表用户已验收。不修改 `ux-review.md`。本轮未提交、未打包、未操作真实账号/CSV/会话/反馈。

## 范围与设计约定

- 继续采用 Somnus 绿色风格，产品语义变量集中在 `company/page_design/frontend/src/shared/somnus-ui.css`；背景、文字和边框沿官方主题，正文成功/警告色单独保证可读性。
- 正文使用官方 `--dsh-content-font-size`；标题、区块、辅助文字按用途分层，以绝对 `calc()` 派生，避免嵌套 em 复合缩放。控件/卡片/面板圆角为 10/16/24px，圆形图标和标签保留圆形写法。
- 账号中心只保留一个身份头，合并重复样式；登录的服务器状态明确写「已配置/未配置」，不冒充连通性；密码规则与 6–128 字符验证一致。
- 工具页保留 registry 动态登记、晚登记、注销、搜索及原工作台导航。前置条件标签不声称工具已经连接/就绪。
- 文档库保留个人/共享、目录、新建、导入、删除、详情、只读预览和下载。统一空态/错误态，改善辅助文本对比，隔离行内按钮的键盘事件。
- 诊断按服务连接、账号授权、本机环境分组；状态同时使用图标和文字。复制/导出失败留在原位可重试，导出成功仅提示「已发起下载」，不声称文件已保存。未知状态不伪报未配置/未登录，数据目录不再写死旧项目路径。
- 检测页仅进行共享 tokens、布局、空态及科学控件呈现调整；算法、接口、缓存生命周期和科学色标由原责任模块保持。

## 代表截图与证据

截图全部使用合成数据。当前机器外置产物根目录：

`C:/Users/Administrator/.codex/visualizations/2026/12/14/01a27239-507e-7f80-87ce-6d259673766f/`

| 页面 | 桌面代表图 | 窄窗 / 大字 / 错误 |
|---|---|---|
| 账号中心 | `ux-pages/account-1280-ready.png` | `account-620-ready.png`、`account-1000-ready-dark-large.png`、`account-620-error.png` |
| 登录 | `ux-pages/login-1280-ready.png` | `login-620-ready.png`、`login-1000-ready-dark-large.png`、`login-620-error.png` |
| 工具 | `ux-pages/tools-1280-ready.png` | `tools-620-ready.png`、`tools-1000-ready-dark-large.png` |
| 文档 | `ux-pages/documents-1280-ready.png` | `documents-620-ready.png`、`documents-1280-empty.png`、`documents-620-error.png` |
| 诊断 | `ux-pages/diagnostics-1280-ready.png` | `diagnostics-620-ready.png`、`diagnostics-1000-ready-dark-large.png`、`diagnostics-620-error.png` |
| 波形与证据 | `ux-waveform-acceptance/` | 检测责任 agent 的 11 张图及 metrics |

`ux-pages/summary.json` 记录实际 viewport、字体、页面真实 ready 状态、测量对象及对比度；`ux-pages/interactions.json` 记录独立关键交互结果。正文/辅助说明/验证 badge 的当前抽样最低值：账号 5.16:1，登录/工具一般状态 5.8:1，文档错误态 4.83:1；深色大字抽样均超过 7.85:1。测量按实际 computed foreground 与叠加后的背景计算，禁用控件不作为普通正文。

项目负责人独立复验：账号真实组合 **6 项通过**，证据 `ux-account-acceptance/checks.json`；检测真实组件独立 smoke **通过**，证据 `ux-waveform-acceptance/` 的 11 张图与 metrics。窄文档栏最终真实键盘短复验通过：关闭时 inert/不可聚焦，Enter 展开后焦点进入，Escape 关闭并回触发器；`ux-pages/interactions.json` 同时记录搜索/清除/导航、密码帮助、行内文件预览与诊断失败反馈。

## 可复跑自动验证

使用项目要求的 Node 24.22.3+（Node 24 系列）与根 Yarn/Corepack。全部命令从源码根目录执行。

- `corepack yarn test:somnus`：默认无 GUI 门禁，包含账号呈现 reducer、诊断导出、文档 scope/失败不伪造内容、共享语义空错态及此前门禁/检测/删除回归；本轮完整 exit0：backend 28 / frontend 71 / detection 21 / deletion 18 / startup 15；Python 16 + 2，共 171 项。
- `node scripts/smoke-somnus-pages.mjs`：真实五页组件、真实 Ant Design/官方主题、真实文档预览实现及合成接口；宽 1280、窄 620、深色大字 1000、错误与空态。
- `node scripts/smoke-somnus-pages.mjs --build-only`：只编译，不启动 Electron。`--capture-only` 使用已编译 fixture；设置 `SOMNUS_UI_INTERACTIONS_ONLY=1` 可只验证关键交互，结果另存 `interactions.json`。
- `node company/plugins-ui/somnus-account/smoke/run.mjs`：真实 AccountSection + BusinessServerConnection + mutation bridge，覆盖自身保存失败、未知结果、密码秘密清理、同 scope 代次刷新保留普通输入、新 scope 清旧身份/成员。
- `node scripts/smoke-somnus-waveform.mjs`：检测责任模块的真实组件合成验收；不调用真实 Detector 或模型。

可用 `SOMNUS_SMOKE_OUTPUT` 指定外置目录。所有 GUI 验证显式调用、隐藏窗口、每轮唯一 profile、本地协议、超时退出；没有加入默认 headless 门禁。截图捕获遇到测试环境 `UnknownVizError` 最多重取一次，不重试产品 mutation。

## 用户验收操作路径

1. 正常启动仍只需 `D:\dshdev\dev.ps1 -Build`。本轮不宣称改善实际冷启动耗时，也不重新引入整页恢复刷新。
2. 设置 → 账号中心：检查身份头、账号安全/团队成员/业务连接入口；验证窄窗换行、普通未保存地址在同账号恢复后保留；换账号旧身份立即隐藏。
3. 登录界面：检查已配置服务器地址、密码帮助、最近账号与服务器设置，使用键盘访问；配置不等同连接成功。
4. 工具页：搜索、清除搜索、打开任一分析工具；扩展插件晚登记/注销后列表同步更新。
5. 文档库：切换个人/共享，搜索、新建/导入入口、目录展开、行内详情、文本预览。窄窗侧栏关闭后不应再被 Tab 聚焦，Escape 关闭侧栏返回触发器。
6. 设置 → 运行诊断：刷新、复制、导出；失败应在本页保留且可重试，成功导出仅说明发起下载。
7. 波形工具：按导入 → 检测配置 → 波形 → 证据/正式事件的层级检查；工程候选、未知与正式结果的原有边界保留。

## 限制与待用户验收

- 自动截图使用合成账号、目录、文件、CSV 与检测包，不验证真实服务器、真实患者数据、外部 Detector、付费模型或真实日志下载。
- 普通页面大字验证为官方字体设置 14→22px；检测额外使用 14→28px。不是全应用浏览器 zoom 验证，科学 canvas 坐标轴字号不机械跟随正文放大。
- 日期由当前运行环境本地化，fixture 截图中的日期格式不作为生产中文日期格式验收证据。
- 代表截图与交互回归替代不了用户在自己的常用窗口、目录和账号权限下最终确认。真实导入/删除/提交应由用户明确选择数据后验收，本轮未替用户执行。
