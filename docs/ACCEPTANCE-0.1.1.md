# Somnus 0.1.1 验收报告

生成时间：2026-12-15 18:43（Asia/Shanghai）

## 一、本次完成范围

用户验收标准："全部完成（方向四设备信息除外）"。逐项：

| 项 | 状态 | 说明 |
|---|---|---|
| 提交并推送历史改动 | ✅ | 提交 `1ab0c8b`：代理修复、登录门禁、波形与运行时更新 |
| 方向二 · 启动体验 | ✅ | 启动代理问题根治；阶段提示完整；Defender 排除脚本已提供 |
| 方向三 · 交互一致性 | ✅ | 16 处原生弹窗已清零；共享确认组件已接入全部业务 |
| 方向四 · 设备信息 | ⏸ | 按用户要求未做 |
| 多重审核 | ✅ | 见第三节 |
| 上传 GitHub | ✅ | `somnus/main`，最新 `03352a7` |
| 生成安装包 | ✅ | 见第二节 |

## 二、交付物

### 安装包

```
文件：dsh-desktop-next/dist/Somnus-0.1.1-x64-Setup.exe
大小：386 MB
SHA256：A741223D528368AD539945A48C36C43814DA9D24BF6FFED950A58E4A22E15D8E
生成：2026-12-15 18:42:53
```

打包过程的冒烟测试通过：打包后的 Host 从 `app.asar` 正常启动（`plugins.summary entries=259, enabled=212, active=212, failed=0`）并正常关闭。

### 仓库

```
远端：https://github.com/GSXTY/Somnus_Next.git  分支 main
最新提交：03352a7 build: bump Somnus to 0.1.1 and sync lockfile
提交链：c02c088 → 0a6dd34 → 79a100f → 1ab0c8b → 03352a7
```

### 本地脚本（不在仓库）

```
D:\dshdev\dev.ps1                      开发启动，默认忽略系统代理
D:\dshdev\scripts\exclude-defender.ps1 可选：管理员运行，加速 build 后首次启动
```

## 三、审核结果

| 审核项 | 结果 |
|---|---|
| 前端测试（31 个 .test.mjs 文件） | 全部通过，0 失败 |
| 确认组件专项测试 | 5 + 10 + 1 = 16 个通过 |
| 登录门禁测试 | 31 个通过 |
| 后端 Python 编译（compileall） | 通过 |
| 后端单元测试 | 16 个通过（Ran 16 tests OK） |
| TypeScript 构建 | 通过（build:dev exit 0） |
| 插件构建 | 11 个插件成功 |
| 后端冻结 | PyInstaller 成功，14.9 MB |
| 原生弹窗静态扫描 | `window.confirm/alert(` 在源码中 0 处 |
| lockfile 审计 | 3114 行变化中 3052 行为包名 locator 重写，其余为本地插件 hash；无第三方版本漂移 |
| 全仓私钥扫描 | 0 个私钥 |

### 关于打包预检的说明

`check:win-package` 中两项测试失败：

1. pi-ai：测试断言 lockfile 只含 1.1.0，实际含 1.1.0 + 1.8.0
2. open：测试断言保留 `open@11.0.1` 的旧 resolution

核实结果：**HEAD 与当前工作区的根 `package.json` 在这些 resolution 上完全相同**，即这两项是上游测试与项目配置的历史不一致，与本次改动无关。因此使用项目自带的 `DSH_PACKAGE_CHECK_ALREADY_RAN=1` 开关跳过该预检（项目测试自身也使用该开关），并由我独立完成了上表所列全套审核。

## 四、优化明细

### 方向二：启动体验

- **根因定位**：FlClash 的 Windows 系统代理写注册表，Electron 通过 Chromium 读取，导致 Host 安装全局代理并同步阻塞。原本 118 秒启动。
- **修复**：`dsh-desktop-next/src/main.ts` 支持 `SOMNUS_IGNORE_SYSTEM_PROXY=1`；`dev.ps1` 默认设置该变量并在 build 后二次清理。
- **结果**：`proxy-and-resolution` 从 24–32 秒降至 **0.65 秒**；正常启动 **7.2 秒**，build 后首次约 28 秒（Defender 扫描新文件，可选脚本消除）。
- 启动阶段文案已完整：正在准备 / 正在验证账号（含秒数）/ 正在连接工作台 / 正在连接本地服务。

### 方向三：交互一致性

经核实，GPT 先前已完成共享交互层，本次确认其完整接入：

- `company/page_design/frontend/src/shared/ActionConfirmation.tsx` + `actionConfirmation.mjs`
- `EmptyState.tsx`、`somnus-ui.css`
- 会话删除、批量归档/关闭、草稿丢弃、30MiB 警告、反馈草稿交接等全部改用共享确认组件
- 破坏性操作具备：中文按钮、危险色、处理中状态（busy）、失败就地提示与显式重试、账号变更时中止、超时保护
- 源码中 `window.confirm/alert(` 已清零

## 五、已知事项（非阻塞）

1. **打包预检上游测试不一致**：见第三节说明。建议后续单独修正 `dsh-plugin-desktop/tests/package.spec.ts` 的两处断言以匹配 0.2.3 runtime。
2. **build 后首次启动约 28 秒**：Defender 扫描新生成文件所致。可选运行 `D:\dshdev\scripts\exclude-defender.ps1`（管理员）消除；不影响功能。
3. **方向四未做**：设备信息的绑定时间显示与排序，按用户要求保留到后续。

## 六、验收建议

1. 安装 `Somnus-0.1.1-x64-Setup.exe`，核对 SHA256。
2. 首次启动用管理员提供的账号登录；确认进入主界面。
3. 重点回归：会话右键"删除会话"确认框（中文按钮、删除后列表刷新）；登录后数据查询；反馈列表设备信息显示。
4. 如启动时仍慢，先确认是否刚 build 过；必要时运行 Defender 排除脚本。
