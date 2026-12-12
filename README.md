# Capy for DeepSeek Harness

> 另有[免构建独立版 1.0.0](standalone/README.md)及[本地安装包](standalone/dist/local-dsh-capy-1.0.0.tgz)。独立版使用 **Capy** 预设，与根目录实现共用 `@local/dsh-capy` 包名，请勿在同一配置中同时安装。下文说明根目录版本。

Capy 把一项工作交给一个可以持续追问的 **Crew**。**Captain** 留在用户对话里讨论方案、派工和验收；Crew 默认自己调查、实现和验证，只有独立子任务值得拆分时才派 **Subagent**。三者是 DSH 的不同角色预设和真实会话，不是在同一段回复里扮演三个角色。

## 安装与第一次使用

1. 使用目标 DSH 的 **插件 → 添加插件**，选择这个包含 `package.json`、`cordis.patch.yml` 和 `lib/` 的本地包。使用发行压缩包时，可先解开 `.tgz`，选择其中的 `package` 目录；保留目录内随包提供的 `node_modules/zod`。不要选择整个提示词参考目录。
2. 在插件清单中确认 `@local/dsh-capy/host` 已激活，而不只是组合包已启用。**新建空白根会话**，选择 **Capy Captain**。不用更改默认预设；不要在根会话中直接选择 Crew 或 Subagent，它们需要真实的父级委派。
3. 可以直接讨论，也可以发送 `/capy start 给示例 CLI 增加 --dry-run，并用测试覆盖`。第一次派工只初始化此根会话的 Team；以后若手动关闭 Team，需要自己重新开启。子会话在原生「子智能体」面板中：展开具名 Crew，可查看执行记录、直接追问或停止。

命令行安装也必须用**对应运行时**的 CLI。下例假设本地包在 `D:\dsh-Capy\plugin`。

已构建的目标源码版（在满足其 Node 要求的终端）：

```powershell
node 'D:\deepseek-harness\apps\cli\lib\bin.js' plugin --profile web add 'D:\dsh-Capy\plugin'
```

Windows 桌面版（先启动过一次，让它初始化自己的 `desktop` profile）：

```powershell
& 'D:\DeepSeek Harness 桌面版\resources\runtime\cli\bin\dsh.cmd' plugin --profile desktop add 'D:\dsh-Capy\plugin'
```

适配版本是源码 **0.2.3-alpha.4** 与桌面 **0.2.2-rc.5**。桌面使用随附的 Host；改变项目工作目录不会切换运行时。普通 npm 版 `dsh` 的 `web` profile 不等于桌面的 `desktop` profile。不需要替换 `app.asar`、更改模型端点或另配模型密钥。

## 操作

以下是 **Capy Captain 对话中的命令**，不是 PowerShell 命令。

| 输入 | 作用 |
|---|---|
| `/capy start <任务>` | 启动本根协作并将原文交给 Captain；普通自然语言同样可派工。 |
| `/capy status` 或 `/capy status <key>` | 查看任务归属、状态及待决事项；带 key 时展开简报、报告和原生工具证据。不唤醒子级。 |
| `/capy revisit <key> <补充要求>` | 在原 Crew 续办，而非生成一个新负责人；不能替代人的答复。 |
| `/capy stop` 或 `/capy stop <key>` | 停止本根的 Capy 工作或对应子树。保留会话、报告及工作区文件。 |
| `/capy resume` | 解除根的派工暂停，不会自动重跑任何任务；需要继续的工作再明确 revisit。 |
| `/capy export <key> [report\|handoff]` | 通过 DSH 文件沙箱导出 `.dsh/capy/reports/` 或 `handoffs/` 下的新 Markdown；已有文件绝不覆写。没有可写沙箱则只提供 status 中的报告。 |

`working` 记录进展，`needs_you` 向直属上级报告阻塞，`final` 交付本轮报告。**只有上级核对简报及原生证据并执行验收，工作项才是 `done`。** 需要真人决定时，Captain 在根会话发出 DSH 原生问答。跳过、拒绝、超时或模型声称“已经批准”均不等于同意。此插件不代用户提交、推送、发布或合并。

## 能力和边界

- 一个稳定的 `key` 对应一份简报、一个主要负责人及一个原生 Team 工作项。补充要求找原负责人。每批最多 10 份简报；返回每项接纳或拒绝原因，容量溢出不会伪称排队。默认最大绝对深度 3，运行容量由实际 DSH Host 控制。
- 不同于云机器，普通 DSH 子级继承工作目录和沙箱。只读可以并发，同一实际检出目录的 Capy 写任务串行。Captain 可用简报的 `worktree` 指定**本会话已由 DSH 创建、仍在本地注册**的分支；不接受任意 `cwd`，不复制未提交文件。`paths` 是协作提示，不是字节级访问控制。写租约仅协调同一个 Host 的 Capy 任务，不锁住外部编辑器或第二个 DSH 进程。
- 写者使用原生编辑工具；路径必须留在获准检出目录，拒绝链接、Git 元数据和嵌套仓库。前台 shell 验证要求有边界匹配的 DSH 沙箱，不为执行测试扩大权限。没有可用验证命令时要明确说明，而不能声称测试通过。只读角色没有 shell、写入或通用委派工具。
- 工作报告保留子会话 ID、日志序号、工具执行结果、产物引用和阻塞项。写任务通常需要原生修改加随后读回或成功验证；确实无须修改时可明确报告 `outcome: no-change` 并给证据。工具成功是证据，不等于每条产品需求都正确，Captain 仍须比较验收条件。
- 指定了 PR 时，验收依赖已配置的原生 Forge、派工时给定的 `targetBase` 和对应 head 的实际检查、评审及冲突状态；无凭据、快照不完整或状态过期时保持未核验。插件不安装 Forge、不触发外部评审或 CI。
- 重启只对账，不重做。原生目录或归属不清时状态为 `uncertain`；请先查看原 Crew 与工作区，避免重复执行。使用 SDK/headless 需装配同一预设、Team、可继续的子会话与持久存储；不要依赖自定义 slash 字符串会自动被 SDK 识别。

## 卸载与开发

在**当初安装的同一个 profile** 的插件页禁用或移除 Capy；若 Host 要求重启，按提示操作。已保存的 Capy 会话恢复需要相应 preset，卸载不会清空个人历史、导出文件或 Git 分支。此包不修改 DSH 源码。

从源代码构建时，在 `plugin` 目录运行：

```powershell
npm install --omit=peer --ignore-scripts --no-audit
```

```powershell
npm test
```

`npm test` 重建 ESM 并运行离线状态/权限用例。运行时的 `dsh-scope`、`dsh-tools`、`dsh-llm` 必须由同一个 DSH Host 提供，不要将它们的私人副本塞进插件。构建使用 Node 的类型剥离；目标 DSH 源码另有其自身的 Node/pnpm 要求。真实 Loader、双版本及桌面测试在源码交付的 `tests/integration/`，仅以脚本响应替代在线模型。

见 [行为映射](docs/parity.md)。
