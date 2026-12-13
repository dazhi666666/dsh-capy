# Capy for DeepSeek Harness · 0.2.0

<p align="center">
  <a href="https://linux.do" alt="LINUX DO">
    <img src="https://img.shields.io/badge/LINUX-DO-FFB003.svg?logo=data:image/svg%2bxml;base64,DQo8c3ZnIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyIgd2lkdGg9IjEwMCIgaGVpZ2h0PSIxMDAiPjxwYXRoIGQ9Ik00Ni44Mi0uMDU1aDYuMjVxMjMuOTY5IDIuMDYyIDM4IDIxLjQyNmM1LjI1OCA3LjY3NiA4LjIxNSAxNi4xNTYgOC44NzUgMjUuNDV2Ni4yNXEtMi4wNjQgMjMuOTY4LTIxLjQzIDM4LTExLjUxMiA3Ljg4NS0yNS40NDUgOC44NzRoLTYuMjVxLTIzLjk3LTIuMDY0LTM4LjAwNC0yMS40M1EuOTcxIDY3LjA1Ni0uMDU0IDUzLjE4di02LjQ3M0MxLjM2MiAzMC43ODEgOC41MDMgMTguMTQ4IDIxLjM3IDguODE3IDI5LjA0NyAzLjU2MiAzNy41MjcuNjA0IDQ2LjgyMS0uMDU2IiBzdHlsZT0ic3Ryb2tlOm5vbmU7ZmlsbC1ydWxlOmV2ZW5vZGQ7ZmlsbDojZWNlY2VjO2ZpbGwtb3BhY2l0eToxIi8+PHBhdGggZD0iTTQ3LjI2NiAyLjk1N3EyMi41My0uNjUgMzcuNzc3IDE1LjczOGE0OS43IDQ5LjcgMCAwIDEgNi44NjcgMTAuMTU3cS00MS45NjQuMjIyLTgzLjkzIDAgOS43NS0xOC42MTYgMzAuMDI0LTI0LjM4N2E2MSA2MSAwIDAgMSA5LjI2Mi0xLjUwOCIgc3R5bGU9InN0cm9rZTpub25lO2ZpbGwtcnVsZTpldmVub2RkO2ZpbGw6IzE5MTkxOTtmaWxsLW9wYWNpdHk6MSIvPjxwYXRoIGQ9Ik03Ljk4IDcwLjkyNmMyNy45NzctLjAzNSA1NS45NTQgMCA4My45My4xMTNRODMuNDI2IDg3LjQ3MyA2Ni4xMyA5NC4wODZxLTE4LjgxIDYuNTQ0LTM2LjgzMi0xLjg5OC0xNC4yMDMtNy4wOS0yMS4zMTctMjEuMjYyIiBzdHlsZT0ic3Ryb2tlOm5vbmU7ZmlsbC1ydWxlOmV2ZW5vZGQ7ZmlsbDojZjlhZjAwO2ZpbGwtb3BhY2l0eToxIi8+PC9zdmc+" />
  </a>
</p>

[English](README.md) | **中文**

> 本项目已链接认可 [LINUX DO](https://linux.do) 社区。

## 桌面版快速安装

**[下载 Capy 0.2.0 安装包（local-dsh-capy-0.2.0.tgz）](https://github.com/dazhi666666/dsh-capy/releases/download/v0.2.0/local-dsh-capy-0.2.0.tgz)**

直接使用 `.tgz` 文件，不用解压、编译或另装依赖。Capy 沿用 DeepSeek Harness（DSH）的模型配置，无需另配 API Key，也不会更改默认智能体。

### 1. 安装并启用

1. 打开 DeepSeek Harness 桌面版，进入 **插件 → 添加插件**。如果提示选择添加方式，选 **安装第三方插件**。
2. 在 **包名或地址** 中粘贴已下载文件的**本机绝对路径**，不是下载网址。例如：`D:\Downloads\local-dsh-capy-0.2.0.tgz`。请按实际保存位置填写。
3. 点击 **安装 → 立即启用**。从界面安装前无需退出应用。若提示重启，请完全退出桌面版后重新打开。请保留安装包以便恢复。

### 2. 选择 Capy Captain

新建空白会话，在发送第一条消息前，从 Agent 预设中选择 **Capy Captain**。另外两个预设 **Capy Crew** 和 **Capy Subagent** 由上级自动调用，不需要手动选择。

### 3. 验证安装

在 **Capy Captain 对话框**中输入（不是在终端中运行）：

```text
/capy status
```

能返回任务状态就说明插件已加载。首次使用时任务列表可以为空。如果看不到预设或命令，请在插件列表中确认 `@local/dsh-capy/host` 已激活，再新建会话。

## 第一次派工

**Captain** 留在用户对话里讨论方案、派工和验收。**Crew** 负责调查、实现和验证，只有独立子任务值得拆分时才派 **Subagent**。三者是不同的 DSH 预设，各自运行在独立会话中。

可以直接描述任务，也可以发送 `/capy start 给示例 CLI 增加 --dry-run，并用测试覆盖`。第一次派工只初始化此根会话的 Team；以后若手动关闭 Team，需要自己重新开启。在原生「子智能体」面板中展开具名 Crew，可查看执行记录、直接追问或停止。

## 命令行安装（可选）

命令行方式请使用**对应运行时**的 CLI。以下示例在本仓库根目录执行，按实际安装位置修改命令。Windows 桌面版需先启动过一次、初始化 `desktop` 配置并完全退出：

```powershell
& 'D:\DeepSeek Harness 桌面版\resources\runtime\cli\bin\dsh.cmd' plugin --profile desktop add "file:$((Resolve-Path .\dist\local-dsh-capy-0.2.0.tgz).Path)" --offline --ignore-scripts
```

使用目标 Web 版 CLI 时：

```powershell
node 'D:\deepseek-harness\apps\cli\lib\bin.js' plugin --profile web add "file:$((Resolve-Path .\dist\local-dsh-capy-0.2.0.tgz).Path)" --offline --ignore-scripts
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

## 0.2.0 的协作方式

在 **Capy Captain** 里可以直接说：「本轮统一用中文写文档，记为团队约定。并行让两个 Crew 分别改 `docs/web/`、`docs/api/`，改完各自读回；等双方结束后再统一验证。」不用手动调用以下模型工具。

- `capy_notes`：省略 `note` 读取；传入文本整体替换，空字符串清除，最多 6000 字符。默认 `scope: "captain"` 为个人笔记；`scope: "crew"` 为团队约定，随之后的派工及续接发送给下级。只有 Captain 可操作，笔记随根会话保存，既不跨根共享，也不代表审批。清空不会擦除历史消息，勿保存密钥。
- `capy_wait`：有直属任务在运行时，等下一条输入或子级结束，默认 120 秒（可选 `seconds` 为 1–3600 的整数）。没有进行中的任务立即返回。插话、停止、取消、卸载都会结束等待；不吞消息，也不自动重派或验收。
- `capy_dispatch`：`mode: "write"` 的简报可传 `write_scopes: ["docs/web"]`。只用相对于任务工作目录的文件或目录名（1–24 项），不支持绝对路径、通配符、`..` 和 `.git`。只读任务用 `mode: "read"`，省略 `write_scopes`；空数组不会获得写权限。

当多个写者明确划分了不重叠的范围，才可在同一检出目录并行。执行时检查 `write`、`edit` 和补丁的每个目标（含移动目标）；限定范围时禁用 shell，修改后用 `read` 读回。允许继续委派的限定写者可以把范围内的一部分交给有明确范围的下级，在下级通过验收或被停止前，上级不可写该部分。需要命令验证时，等并行写者结束后派不限定范围的独占任务。不允许用后续无关的成功命令掩盖验证失败。

## 能力和边界

- 一个稳定的 `key` 对应一份简报、一个主要负责人及一个原生 Team 工作项。补充要求找原负责人。每批最多 10 份简报；返回每项接纳或拒绝原因，容量溢出不会伪称排队。默认最大绝对深度 3，运行容量由实际 DSH Host 控制。
- 不同于云机器，普通 DSH 子级继承工作目录和沙箱。只读可以并发。未设置 `write_scopes` 的写任务仍独占实际检出目录；不同根会话之间同样检查冲突。Captain 可用简报的 `worktree` 指定**本会话已由 DSH 创建、仍在本地注册**的分支；不接受任意 `cwd`，不复制未提交文件。`paths` 是协作提示，不是字节级访问控制。写租约仅协调同一个 Host 的 Capy 任务，不锁住外部编辑器或第二个 DSH 进程。
- 写者使用原生编辑工具；路径必须留在获准检出目录，拒绝链接、Git 元数据和嵌套仓库。前台 shell 验证要求有边界匹配的 DSH 沙箱，不为执行测试扩大权限。没有可用验证命令时要明确说明，而不能声称测试通过。只读角色没有 shell、写入或通用委派工具。
- 工作报告保留子会话 ID、日志序号、工具执行结果、产物引用和阻塞项。写任务通常需要原生修改加随后读回或成功验证；确实无须修改时可明确报告 `outcome: no-change` 并给证据。工具成功是证据，不等于每条产品需求都正确，Captain 仍须比较验收条件。
- 指定了 PR 时，验收依赖已配置的原生 Forge、派工时给定的 `targetBase` 和对应 head 的实际检查、评审及冲突状态；无凭据、快照不完整或状态过期时保持未核验。插件不安装 Forge、不触发外部评审或 CI。
- 重启只对账，不重做。原生目录或归属不清时状态为 `uncertain`；请先查看原 Crew 与工作区，避免重复执行。使用 SDK/headless 需装配同一预设、Team、可继续的子会话与持久存储；不要依赖自定义 slash 字符串会自动被 SDK 识别。

## 卸载与开发

在**当初安装的同一个 profile** 的插件页禁用或移除 Capy；若 Host 要求重启，按提示操作。已保存的 Capy 会话恢复需要相应 preset，卸载不会清空个人历史、导出文件或 Git 分支。此包不修改 DSH 源码。

开发者使用 Node.js 24，在仓库根目录运行。普通安装无需这些步骤。

```powershell
npm install --legacy-peer-deps --no-package-lock --ignore-scripts --no-audit
```

```powershell
npm run package
```

`npm run package` 先执行 `npm test`，成功后生成 `dist/local-dsh-capy-0.2.0.tgz`，并输出 SHA-256。下面的验证使用独立临时配置；第一条通过桌面 CLI 离线安装、加载入口再卸载，第二条把安装包交给真实宿主测试协作和导出。

```powershell
node tests/integration/install.mjs 'D:\DeepSeek Harness 桌面版' .\dist\local-dsh-capy-0.2.0.tgz
```

```powershell
node tests/integration/run.mjs --desktop 'D:\DeepSeek Harness 桌面版' --package .\dist\local-dsh-capy-0.2.0.tgz --check-export
```

`npm test` 重建 ESM 并运行离线状态/权限用例。运行时的 `dsh-scope`、`dsh-tools`、`dsh-llm` 必须由同一个 DSH Host 提供，不要将它们的私人副本塞进插件。构建使用 Node 的类型剥离；目标 DSH 源码另有其自身的 Node/pnpm 要求。真实 Loader、双版本及桌面测试在源码交付的 `tests/integration/`，仅以脚本响应替代在线模型。

见 [行为映射](docs/parity.md)。
