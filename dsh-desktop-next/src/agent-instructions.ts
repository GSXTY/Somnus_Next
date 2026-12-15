/**
 * Seed the product's agent instructions on first run.
 *
 * DSH loads `$DSH_HOME/AGENTS.md` as the baseline instruction message for every request
 * (`@deepseek-ai/dsh-agent-instructions`). Without it the agent has the data MCP tools but
 * nothing telling it to prefer them, so it explores the file system instead of querying the
 * business server — which is both slow and wrong.
 *
 * The file belongs to the user once written: a later edit is never overwritten.
 */
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Instruction file name DSH reads from the harness home. */
const FILE = 'AGENTS.md'

/** Product rules that keep the agent on the business server instead of the disk. */
const INSTRUCTIONS = `# Somnus 运行约定

本应用是公司内部工作台。**业务数据全部在你的 Somnus 业务服务器上，不在这台电脑本地。**

## 数据查询优先级

用户问到反馈、跟进、上报、统计、周报这类业务数据时，直接用下面的工具，不要先探索环境：

| 问题类型 | 使用工具 |
|---|---|
| 谁改了什么、字段变更历史 | \`query_app_feedback_operations\` |
| 我实际跟进/处理过哪些 | \`get_my_handled_app_feedback\` |
| 业务数据库表结构 | \`list_database_schema\` |
| 上报数据、DAU、使用时长、AHI 等 | \`execute_read_only_sql\` |
| 需要先给出一版 SQL 提案 | \`propose_sql\` |

## 明确不要做的事

- 不要通过遍历文件系统、搜索 CSV、读取本地配置文件来寻找业务数据。
- 不要用终端命令、\`load_workspace_dependencies\` 或类似的环境探测工具替代上面的查询工具。
- 拿不到数据时，先检查登录状态与诊断页，而不是去硬盘上找。

## 口径

- 时间一律按 \`Asia/Shanghai\`。
- 引用数据时说明来源表与时间范围。
- 查不到就如实说明查不到，不要用本地文件拼凑结论。
`

/**
 * Write the instruction file when the home does not have one yet.
 * @param home - the DSH home resolved for this launch.
 * @returns whether the file was created.
 */
export function seedAgentInstructions(home: string): boolean {
  const path = join(home, FILE)
  try {
    if (existsSync(path)) return false
    writeFileSync(path, INSTRUCTIONS, 'utf8')
    return true
  } catch {
    // A read-only home is not a reason to fail the launch; the app works without it.
    return false
  }
}
