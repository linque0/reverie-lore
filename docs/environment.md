# Obsidian 插件工程环境勘察记录

> 勘察日期：2026-12-25
> 目标工程：`F:\deepseek workplace\obsidian-plugin\`（现已独立于 `novel-studio`；勘察时工程曾位于 `novel-studio/obsidian-plugin/`，后整体迁移至当前路径，文档中的历史相对引用仅作勘察记录）
> 勘察性质：**只读**。本次唯一写入的文件是本文件；没有执行 `npm install` / `vite build` / 测试 / 类型检查；没有启动、安装或操作 Obsidian；没有修改真实库 `E:\小小的说\obsidian笔记\linque` 中的任何笔记、`.obsidian` 配置或插件目录。
> 已确认的默认决策（来自任务说明，不是本次勘察得出的）：设定数据以 Markdown 笔记为真源，标签/权重/关系/UI 状态放插件 `data.json`；人物等跨模块对象映射为仓库任意 Markdown 笔记；交付构建产物与安装脚本，不直接改动真实 Obsidian 库；「关系星系」3D 关系图与「恍然梦」AI 不在范围内。

---

## 0. 结论速览

| 项目 | 勘察结论 | 依据形态 |
|---|---|---|
| Node / npm | Node `v24.14.0`，npm `11.9.0`；实际路径在 `E:\SillyTavern\新建文件夹\node\node.exe`（非标准安装位置） | 已执行 `node -v`、`npm -v`、`which node npm`、`cmd //c "where node"` |
| npm registry | `https://registry.npmjs.org/` 可达；`npm ping` 返回 `PONG 285ms`；`npm view` 可查询 | 已执行命令；实际下载/安装未验证 |
| 父工程现有依赖 | vue `3.5.42`、vite `6.4.3`、@vitejs/plugin-vue `5.2.4`；typescript `5.9.3` 仅存在于 `node_modules`（不在 `package.json`） | 已执行 `npm ls ... --depth=0` 与读取 `node_modules/typescript/package.json` |
| Obsidian 可执行文件 | 发现 `F:\obsidian\Obsidian.exe`（注册表 URL 协议处理程序指向），文件版本 `1.12.7`；`%APPDATA%\obsidian\obsidian.log` 显示 2026-12-24 已加载 `obsidian-1.16.2.asar` | 已只读查询注册表、文件版本与日志 |
| Obsidian CLI | `obsidian` 不在 PATH；`where obsidian`、`where.exe obsidian-cli` 均未找到；npm 全局无 Obsidian 包。安装目录存在 `F:\obsidian\Obsidian.com`（Windows 终端转发器），但未注册 | 已执行 PATH/全局包检查；**未运行** `Obsidian.com` 或任何 `obsidian` 命令 |
| Obsidian 运行状态 | 勘察时 `tasklist` 看到 4 个 `Obsidian.exe` 进程正在运行 | 已执行 `tasklist`；未连接、未关闭 |
| 真实库 | 库内 `设定/` 有 2 篇笔记（`浮世地域集.md` 102,637 字节，按换行符计 1035 行、按内容切分为 1036 行；`恋爱请在世界毁灭后.md` 708 字节、15 行）；现有 11 个启用插件，未安装 `reverie-lore` | 已只读读取目录、配置、manifest 与笔记统计 |
| 目标工程现状 | `obsidian-plugin/` 在本次勘察前不存在；没有任何源码、依赖或构建产物 | 已执行 `ls` 确认 |
| 本次最重要的缺口 | **没有 Obsidian 运行时验证，也没有执行任何构建/测试**；CLI 不可用；`obsidian-plugin` 尚待搭建 | 见第 8、11 节 |

---

## 1. 勘察边界与只读声明

### 1.1 本次实际做的事

1. 只读阅读方案文档 `docs/08-Obsidian插件_20261225/Obsidian设定插件完整方案_20261225.md`（377 行，全文读完）。
2. 只读检查父工程目录、`package.json`、`.npmrc`、`.gitignore`、`vite.config.mjs`、`vite.config.plugin.mjs`、`node_modules` 中的版本与 Vite 类型/实现片段，以及方案里列出的参考实现路径是否存在。
3. 只读检查真实库目录、`.obsidian/*.json`、`.obsidian/plugins/*/manifest.json` 以及两个设定笔记（目录列表、字节数、行数、特例行号、格式统计）。
4. 只读检查本机 Obsidian 安装位置与版本、注册表 URL 协议、`%APPDATA%\obsidian` 日志、进程列表、PATH 与 npm 全局包。
5. 执行只读网络查询：`npm ping`、`npm view`（查询包版本与 peer 依赖等元数据）。
6. 写入本文件 `obsidian-plugin/docs/environment.md`（唯一写入的文件）。

### 1.2 本次明确没有做的事

- 没有启动、安装、升级、卸载 Obsidian；没有运行 `F:\obsidian\Obsidian.exe` 或 `F:\obsidian\Obsidian.com`。
- 没有写入、重命名、删除真实库中的任何文件；没有改 `.obsidian` 下任何配置；没有安装或启用任何插件。
- 没有执行 `npm install`、`npm ci`、`vite build`、`vue-tsc`、`tsc`、`vitest`、`tsx`、任何构建或测试命令。
- 没有修改父工程任何源码、`package.json`、`package-lock.json`、`.gitignore` 或文档。
- 没有运行任何 `obsidian` CLI 命令（`obsidian vaults`、`obsidian plugin:reload`、`obsidian dev:errors` 等）。
- 没有验证 Obsidian 运行时加载插件、渲染、快捷键、IME、拖拽、DOM 或 1000+ 节点性能。

---

## 2. 主机、Node 与 npm 环境

### 2.1 主机与 Shell

- 平台：Windows（系统信息显示 `win32 10.0.26300 x64`），Shell 为 Git Bash。
- 当前工程目录为 `F:\deepseek workplace\obsidian-plugin`（含空格；其上级 `F:\deepseek workplace` 也含空格）。
- 勘察时工程位于桌面端工程 `F:\deepseek workplace\novel-studio` 内（该目录有 `.git`）；现已迁出为独立目录，勘察前后均未做任何 git 写操作。

### 2.2 Node / npm

| 检查 | 命令 | 结果 |
|---|---|---|
| Node 版本 | `node -v` | `v24.14.0` |
| npm 版本 | `npm -v` | `11.9.0` |
| Node/npm 路径（Git Bash） | `which node npm` | `/e/SillyTavern/新建文件夹/node/node`、`/e/SillyTavern/新建文件夹/node/npm` |
| Node 路径（Windows 命令解释器） | `cmd //c "where node"` | `E:\SillyTavern\新建文件夹\node\node.exe` |
| Node 路径（PowerShell） | `powershell -NoProfile -Command "Get-Command node ..."` | `E:\SillyTavern\新建文件夹\node\node.exe` |
| npm registry | `npm config get registry` | `https://registry.npmjs.org/` |
| 用户级 `.npmrc` | 读取 `~/.npmrc`（只读） | 含 `prefix=F:\claudecode`、`proxy=http://127.0.0.1:7890`、`https-proxy=http://127.0.0.1:7890`（认证类字段已忽略，未抄录） |
| 项目级 `.npmrc` | 读取 `novel-studio/.npmrc` | 仅含 `electron_mirror=...`、`electron_builder_binaries_mirror=...`（npm 11 会对这两个未知配置打印 `npm warn Unknown project config ...` 警告） |
| registry 连通性 | `npm ping` | `PING https://registry.npmjs.org/` → `PONG 285ms`（经用户级代理） |

> 注意：
> - Node/npm 位于 `E:\SillyTavern\新建文件夹\node\`，路径含中文；若该目录被移动或清理，整条构建链会失效。
> - npm 查询当前依赖 `127.0.0.1:7890` 本地代理；代理未启动时 `npm install` / `npm view` 会失败（本次 `npm ping` 成功）。
> - 在父工程根目录运行 npm 命令会持续打印 `Unknown project config "electron_mirror"` 等警告；`obsidian-plugin/` 应为独立工程，不要复制父工程 `.npmrc` 里的 electron 镜像项。

### 2.3 父工程现有前端依赖版本

| 包 | `package.json` 声明 | 实际安装（`npm ls ... --depth=0` / `node_modules`） | 备注 |
|---|---|---|---|
| vue | `^3.5.13` | `3.5.42` | 父工程运行依赖 |
| vite | `^6.3.5` | `6.4.3` | 父工程 devDependency |
| @vitejs/plugin-vue | `^5.2.3` | `5.2.4` | 父工程 devDependency |
| typescript | 未声明 | `node_modules/typescript/package.json` 为 `5.9.3` | 仅作为传递依赖存在，父工程没有 `tsc`/`vue-tsc` 脚本 |
| 已安装 obsidian 包 | 未声明 | `node_modules/obsidian` 不存在 | 父工程没有引入 Obsidian API |

父工程 `vite.config.mjs:10` 有一条可直接借鉴的经验注释：

```js
root: fileURLToPath(new URL('.', import.meta.url)), // cwd 句柄失效时 npm/vite 找不到入口，显式锚定项目根
```

`obsidian-plugin` 同样处于含空格路径下，建议沿用显式锚定 `root` 的写法。

### 2.4 npm registry 上的最新版本（只读查询，未安装）

`npm view <pkg> version` 的结果（2026-12-25 查询）：

| 包 | registry `latest` / 相关版本 | 关键 metadata |
|---|---|---|
| obsidian | `1.16.0`（`dist-tags.latest` 也是 `1.16.0`，发布时间 `2026-12-03`） | `"types": "obsidian.d.ts"`、`"main": ""`（**纯类型包**）；`dependencies`: `moment 2.31.0`、`@types/codemirror 5.60.8`；`peerDependencies`: `@codemirror/view 6.43.13`、`@codemirror/state 6.7.6` |
| vue | `3.5.48`（3.5 线最新） | — |
| vite | `8.4.6`（6.x 线最新为 `6.4.6`） | 本地 `vite@6.4.3` 的 `engines.node` 为 `^18.0.0 || ^20.0.0 || >=22.0.0` |
| @vitejs/plugin-vue | `6.1.2` | `peerDependencies`: `vue: ^3.2.25 || ^3.6.0-rc.15`、`vite: ^5 || ^6 || ^7 || ^8`；本地 `5.2.4` 的 peer 为 `vue: ^3.2.25`、`vite: ^5 || ^6` |
| typescript | `7.1.2`（5.x 线最新 `5.9.3`） | — |
| vitest | `5.1.2` | `peerDependencies.vite`: `^6.4.0 || ^7.0.0 || ^8.0.0`；`peerDependencies.@types/node`: `^22.0.0 || >=24.0.0`；`engines.node`: `^22.12.0 || ^24.0.0 || >=26.0.0` |
| @types/node | `26.6.12`（24.x 线最新 `24.19.5`） | 与 Node 24 运行时对齐应选 24.x |
| vue-tsc | `3.4.4` | `peerDependencies.typescript`: `>=5.0.0` |

---

## 3. Obsidian 运行时与 CLI

### 3.1 已发现的安装位置与版本

- 注册表 `HKCU\Software\Classes\obsidian\shell\open\command` 的默认值为：
  `"F:\obsidian\Obsidian.exe" "%1"`（`HKCU\Software\Classes\obsidian` 另有 `URL Protocol = URL:obsidian`）。
- `F:\obsidian\` 存在，包含 `Obsidian.exe`（210,940,360 字节，2026-03-23）、`Obsidian.com`（22,984 字节）、`resources\app.asar`、`resources\obsidian.asar` 等。
- PowerShell 读取 `F:\obsidian\Obsidian.exe` 的 `VersionInfo`：`ProductVersion = 1.12.7.0`，`FileVersion = 1.12.7`，`ProductName = Obsidian`。这是安装壳/引导器版本。
- `%APPDATA%\obsidian\` 下存在 `obsidian-1.16.2.asar`（25,644,201 字节）与 `obsidian.json`；`%APPDATA%\obsidian\obsidian.log` 关键记录：
  - `2026-12-24 15:44:26 Latest version is 1.16.2`
  - `2026-12-24 15:44:54 Loaded updated app package C:\Users\linque\AppData\Roaming\obsidian\obsidian-1.16.2.asar`
  - 之后 `Latest version is 1.16.2` / `App is up to date.`
- `%APPDATA%\obsidian\obsidian.json` 内容（只读）：`{"vaults":{"4ea5b6a3bc5607a2":{"path":"E:\\小小的说\\obsidian笔记\\linque","ts":1785407358313,"open":true}}}`，确认本机 Obsidian 已登记真实库且为打开状态。

> 因此：**实际运行的 Obsidian 应用包按日志应为 1.16.2**（`Obsidian.exe` 文件版本仍是 1.12.7 的引导器）。本次没有打开 UI 核对，属于「日志推断」而非运行时直接确认。

### 3.2 运行状态（对安装脚本很重要）

- 勘察时 `tasklist | grep -i obsidian` 看到 4 个 `Obsidian.exe` 进程（PID 3584、48704、16884、41412）。
- 结论：当前 Obsidian 正在运行。往真实库 `.obsidian/plugins/` 复制文件或在 `community-plugins.json` 启用插件前，必须让用户先完全退出 Obsidian；否则可能出现文件被占用、插件未重载、退出时 Obsidian 回写 `community-plugins.json` / `data.json` 覆盖脚本改动等问题。安装脚本应检测进程并提示，**不得自动杀进程**（项目规则 `docs/开发流程.md:249`：「绝不擅自杀停用户本人正开启的运行实例」）。

### 3.3 obsidian CLI 检查结果

| 检查 | 命令 | 结果 |
|---|---|---|
| PATH 中的 `obsidian` | `command -v obsidian` | 无输出（未找到） |
| Windows PATH 中的 `obsidian` | `where obsidian` | `信息: 用提供的模式无法找到文件。` |
| `obsidian-cli` | `where.exe obsidian-cli` / `where.exe obsidian-cli.bat` | 均未找到 |
| npm 全局包 | `npm ls -g --depth=0`（并 grep obsidian） | 无 obsidian 相关全局包 |
| PATH 内容 | `echo "$PATH"` | 包含 `/e/SillyTavern/新建文件夹/node`、`/c/Users/linque/AppData/Roaming/npm` 等，**不含 `F:\obsidian`** |
| 安装目录中的 CLI 候选 | `ls -la F:\obsidian` | 存在 `Obsidian.com`（Windows 终端转发器），但既不在 PATH，也未确认已注册 |

关于官方 Obsidian CLI 的说明（来自本机技能文档 `C:/Users/linque/.zcode/cli/plugins/cache/zcode-plugins-official/obsidian/0.1.2/skills/setup/references/setup-preflight.md` 与 `skills/setup/SKILL.md`，属于参考资料，不是本次实测）：

- 官方 CLI 随 Obsidian 桌面应用提供（要求 1.12.7+ 安装器；本机安装器正好是 1.12.7.0）。
- Windows 注册方式：在 Obsidian 内打开 **Settings → General → Command line interface** 并完成提示，注册会把 Obsidian 加入用户 PATH，并使用紧邻 `Obsidian.exe` 的 `Obsidian.com` 终端转发器；之后需要重启终端。
- CLI 控制的是**正在运行的 Obsidian**；Obsidian 未运行时第一次命令可能启动它。
- 技能文档明确要求：**不要安装 npm 上的同名 `obsidian-cli` 包**（registry 上确有 `obsidian-cli@0.5.1`，但与本官方 CLI 无关）。
- 本次未在设置中注册、未运行 `Obsidian.com` 或任何 `obsidian` 命令（任务要求不要启动/安装 Obsidian）。

**结论：本次未发现可直接使用的 `obsidian` CLI；因此方案阶段 0/阶段 4 中提到的 `obsidian plugin:reload`、`obsidian dev:errors`、`dev:screenshot`、`dev:dom`、`eval` 等端到端验证目前不可执行，需要用户先完成 CLI 注册（或采用其他人工/测试库验证方式）。**

---

## 4. 真实库勘察（只读）

### 4.1 库识别与目录

- 路径：`E:\小小的说\obsidian笔记\linque`（由 `%APPDATA%\obsidian\obsidian.json` 确认已登记）。
- 根目录（`ls -la`）包含：`.agents`、`.claudian`、`.obsidian`、`.smart-env`、`Markdown`、`正文`、`设定` 等目录，以及 `vue.md`（0 字节）、`未命名.base`、`第一章 苦逼的学校生活.docx`。
- 内容目录（排除隐藏目录）：
  - `设定/`：`浮世地域集.md`、`恋爱请在世界毁灭后.md`
  - `Markdown/`：5 篇问答/知识类 md
  - `正文/`：`未命名.md`
  - 根目录：`vue.md`（0 字节）
- 真实库根目录**没有 `.git`**（`ls -d "E:/小小的说/obsidian笔记/linque/.git"` 报不存在）。虽然 `.obsidian/plugins/obsidian-git`（manifest 版本 2.45.0）已安装且 `community-plugins.json` 中已启用，但本次没有发现 Git 仓库目录。因此方案中「配合已有的 `obsidian-git` 双保险」**不能直接视为成立**；在真实笔记上操作前应另做快照备份（插件自身首次写入前备份 + 安装脚本备份），或先确认 obsidian-git 的实际配置/远端。另外 `nutstore-sync`（1.5.0）已启用，属于外部云同步，可能带来多端同时改写的风险（本次未读取其 `data.json`）。

### 4.2 `.obsidian` 配置与已装插件（只读）

`.obsidian/` 下有：`app.json`、`appearance.json`、`community-plugins.json`、`core-plugins.json`、`graph.json`、`webviewer.json`、`workspace.json`、`plugins/`。

- `app.json`（74 字节）：
  ```json
  {
    "showLineNumber": false,
    "foldHeading": true,
    "foldIndent": true
  }
  ```
  其中**没有 `attachmentFolderPath`**，即库级附件目录未显式配置；插件设置里需要提供附件目录项与兜底（方案拟定默认兜底 `设定/附件`，见方案第 244 行）。
- `appearance.json`：`accentColor: "#7b5cf5"`、`baseFontSize: 18`、`showRibbon: true`。
- `core-plugins.json` 中 `sync: true`、`bases: true`、`webviewer: true`、`publish: false` 等（其余核心插件大多启用）。
- `community-plugins.json`（234 字节）：
  - 内容为 11 个插件 id 的 JSON 数组：
    `obsidian-git`、`templater-obsidian`、`obsidian-kanban`、`realclaudian`、`recent-files-obsidian`、`smart-connections`、`nutstore-sync`、`dragger`、`obsidian-importer`、`obsidian-outliner`、`obsidian-mind-map`。
  - 格式实测（用 Node 只读校验）：
    - `count: 11`
    - `matches 4-space no-trailing-newline: false`
    - `matches 2-space: true`
    - `endsWith newline: false`
    - 文件以 `[` 开头（无 BOM）、LF 换行、**2 空格缩进、末尾无换行**。
  - 安装脚本 `--enable` 改写该文件时应保留原有 id 顺序、保留 2 空格缩进与无末尾换行（或自动探测原文风格），并在修改前备份。
- `.obsidian/plugins/` 下共有 13 个插件目录（比启用列表多 2 个：`obsidian-excalidraw-plugin`、`obsidian-zoom`，已安装但未启用）；**没有 `reverie-lore` 目录**。
- 现有 13 个插件 manifest 摘要（只读 `manifest.json`）：

| 插件 id | version | minAppVersion | isDesktopOnly |
|---|---|---|---|
| dragger | 2.3.1 | 1.13.0 | false |
| nutstore-sync | 1.5.0 | 1.7.2 | false |
| obsidian-excalidraw-plugin | 2.30.1 | 1.8.7 | false |
| obsidian-git | 2.45.0 | 1.13.0 | false |
| obsidian-importer | 3.2.0 | 1.13.0 | false |
| obsidian-kanban | 2.0.51 | 1.0.0 | false |
| obsidian-mind-map | 1.1.0 | **未提供该字段** | false |
| obsidian-outliner | 4.17.0 | 1.15.0 | false |
| obsidian-zoom | 1.1.2 | 1.1.16 | false |
| realclaudian | 2.3.64 | 1.13.0 | true |
| recent-files-obsidian | 1.7.10 | 0.16.3 | false |
| smart-connections | 4.7.2 | 1.8.7 | false |
| templater-obsidian | 2.27.0 | 1.13.0 | false |

- 文件布局实测：13 个插件目录全部有 `main.js` 与 `manifest.json`；除 `obsidian-mind-map` 外，其余 12 个都在插件目录根部提供 **`styles.css`**（不是 `style.css`）。其中 8 个插件目录带 `data.json`（dragger、nutstore-sync、obsidian-git、obsidian-importer、obsidian-outliner、realclaudian、recent-files-obsidian、smart-connections）。
- 现有插件 manifest 的 `minAppVersion` 最高为 `1.15.0`（obsidian-outliner），低于日志显示的运行应用包 1.16.2；可作为 `minAppVersion` 取值不超过 1.16.2 的旁证，但**本次没有实际加载验证任何插件**。

### 4.3 设定笔记（真源）结构与边界

两篇笔记均为 **UTF-8、LF 行尾、无 CR**（`file` 显示 `Unicode text, UTF-8 text`；`grep -c $'\r'` 均为 `0`）。

#### 4.3.1 `设定/浮世地域集.md`

- 大小：102,637 字节；`wc -l` = **1035**（按换行符计数）；Node `split(/\r?\n/)` = **1036** 行——因为**最后一行 `  -`（第 1036 行）没有行尾换行符**（`tail -c 12 | od -c` 显示末尾为 `... 。\n  -`）。
- 首字节为 `\n`（文件以空行开头，第 1 行为空行，第 2 行才是标题）。
- 结构统计（只读脚本统计）：
  - 非空行：1032 行
  - 列表行（`^[ \t]*-`）：1016 行；缩进列数（Tab 按 4 列计）分布：`0:17, 2:63, 4:183, 6:175, 8:198, 10:172, 12:128, 14:68, 16:12`，最大缩进 16 列（按 2 空格步进，最深约 8 层）
  - 含 Tab 的行：**8 行**（第 9、504、505、506、507、508、509、523 行）
  - 含 `**` 的行：358 行（行内粗体大量存在）
  - 标题行（`^#{1,6} `）：3 行 —— 第 2 行 `# ***现实模版***`、第 791 行 `# ***虚构国度***`、第 921 行 `# 设定`
  - 引用块行（`^[[:space:]]*>`）：4 行 —— 第 41、42、442、600 行
  - 独立图片行：9 行，均为外链 Markdown 图片 `![image-1](https://api2.mubu.com/v3/document_image/...png)`，行号 107、128、138、148、158、168、188、198、209；**没有 `![[...]]` 本地嵌入图片**
  - 行内 HTML：第 933 行有 `<span class="bold">本质：</span><span> ... $1+1=2$ ... </span>`（HTML span + `$...$` 数学写法混合在列表项内）
  - 空列表项（只有 `-` 或 `- `，可能带前导空格）：6 行 —— 第 10、629、632、659、919、1036 行（例如第 10 行 `        - ` 含 8 空格 + `- `；第 1036 行 `  -` 无末尾换行）
  - wikilink：3 处 —— 第 403 行 `[[大静默]]`；第 406 行 `讲述大静默时期的短篇：[[恋爱请在世界毁灭后]]`；第 554 行 `[[#^lingneng|【灵能】]]`（内部块引用+别名）
  - 已有块 ID：1 个 —— 第 628 行 `- 【灵能】 ^lingneng`（第 554 行的 `^lingneng` 是对它的引用）；**没有 `^rl-xxxxxx` 形式的块 ID**
- 特例原文摘录（只读 `sed`）：
  - 第 9 行（Tab+空格混用）：`\t    - 明澜市`
  - 第 504–509 行：`\t        - 长明` 等 6 行（Tab + 8 空格）
  - 第 523 行：`\t- 谋易`
  - 第 41 行（引用块+粗体）：`        > **……**`；第 42 行引用块内还有额外空格缩进
  - 第 933 行：`        - <span class="bold">本质：</span><span> 它是**“逻辑的真空”**。在这里， $1+1=2$ 不一定成立，苹果不一定落地。</span>`

#### 4.3.2 `设定/恋爱请在世界毁灭后.md`

- 大小：708 字节；`wc -l` = 14；Node `split(/\r?\n/)` = **15** 行（最后一行同样无行尾换行符）。
- 第 1 行是一级标题且内含 wikilink：`# [[恋爱请在世界毁灭后]]`。
- 第 3 行：`- [[大静默]]`；其余为列表项（第 5、7、9–15 行），**列表项之间有空行（松散列表）**，不是嵌套树；第 5 行起为多条并列内容，最后一行是长句。
- 没有任何 Tab 缩进；没有块 ID；没有 HTML；没有图片。

### 4.4 对插件实现的直接启示

1. **解析器必须覆盖的边界**（方案第 85–106、159–166、359–367 行已提到部分，本次实测确认）：
   - Tab 与空格混用缩进（8 行 Tab；Tab 在 Obsidian/Markdown 中通常按 4 列展开）；
   - `>` 引用块可出现在列表项内部且带额外缩进（4 行）；
   - 独立图片行是外链 `![alt](https://...)`（9 行），不是 Obsidian 嵌入；
   - 行内 `**粗体**`、`***粗斜体***`（H1 内）、内联 `<span>` HTML、`$...$` 数学片段；
   - 空列表项（只有 `-` 或 `- `）与**末尾无换行**（两篇笔记都没有末尾换行）；
   - 松散列表（列表项之间空行，`恋爱请在世界毁灭后.md`）；
   - 一个文件内多个 H1（3 个），「设置集标题取单独的一级标题，没有则取文件名」的规则需要明确「多个 H1」时的选取策略（本次未做决策，建议实现时按第一个 H1 或显式设置并记录）；
   - 已有块 ID `^lingneng` 必须保留，新增 `^rl-xxxxxx` 不得与之冲突，且行内 `[[#^lingneng|【灵能】]]` 必须能被解析为内部块引用。
2. **只读回归素材**：方案第 299–304 行规划了 `tests/markdown.test.mjs` 等；建议用这两篇笔记的**临时副本**（放在仓库外或测试临时目录，避免把用户作品正文提交进仓库）做解析回归：节点数、全文纯文本等价、未修改内容逐字节保留；真实库本身不得作为测试写入目标。
3. **备份**：真实库没有 `.git`；`obsidian-git` 已启用但没有仓库目录。首次对真实库操作前必须做独立快照备份。

---

## 5. obsidian-plugin 推荐依赖版本

> 以下均为**建议值**，基于本次 `npm view` 元数据与父工程实测版本；**没有执行 `npm install`，因此实际解析与兼容性未验证**。原则：与父工程同代的 Vite 6 + Vue 3 工具链保持一致，减少未知变量；不引入 Electron / 3D / AI 相关依赖。

### 5.1 运行依赖

| 包 | 建议版本 | 理由 / 依据 |
|---|---|---|
| `obsidian` | `^1.16.0` | registry 最新 `1.16.0`（2026-12-03 发布），与实际应用包 1.16.2 同代；包为**纯类型**（`"main": ""`，`"types": "obsidian.d.ts"`），运行时由 Obsidian 注入 `require('obsidian')`，构建时必须外部化。npm 11 会自动安装其 peer `@codemirror/view@6.43.13`、`@codemirror/state@6.7.6` 及依赖 `moment@2.31.0`、`@types/codemirror@5.60.8`（仅用于类型/依赖解析，不打包） |
| `vue` | `^3.5.42` | 与父工程实际安装的 `3.5.42` 对齐（registry 3.5 线最新 `3.5.48`，`^3.5.42` 可解析到 3.5.x）；与 `@vitejs/plugin-vue@5.2.4` 的 peer `vue: ^3.2.25` 兼容 |

### 5.2 开发依赖

| 包 | 建议版本 | 理由 / 依据 |
|---|---|---|
| `vite` | `^6.4.3` | 与父工程实际安装 `6.4.3` 对齐（6.x 线最新 `6.4.6`）；`engines.node` 兼容 Node 24.14；本地 `node_modules/vite` 6.4.3 已包含 `LibraryOptions.cssFileName`（`node_modules/vite/dist/node/index.d.ts:2725`）。registry 最新为 8.4.6，但本次环境未验证 Vite 8，不冒进 |
| `@vitejs/plugin-vue` | `^5.2.4` | 与父工程实际安装一致；peer `vite: ^5 || ^6` 与 Vite 6.4.3 匹配。最新 6.1.2 也支持 Vite 5–8，可后续再评估，本次先沿用 5.2.4 |
| `typescript` | `~5.9.3` | 与父工程 `node_modules/typescript` 实际版本一致；5.x 线最新即 `5.9.3`。registry `latest` 是 `7.1.2`，但 `vue-tsc@3.4.4` 仅声明 `typescript >=5.0.0`，TS 7 与 Vue 工具链的实际兼容性本次未验证，不建议直接用 `latest` |
| `vue-tsc` | `^3.4.4` | registry 最新 `3.4.4`，peer `typescript >=5.0.0`；因为工程大量使用 `.vue` 单文件组件，`tsc --noEmit` 无法检查 SFC 模板，需 `vue-tsc` 做类型检查（本次未运行） |
| `vitest` | `^5.1.2` | registry 最新 `5.1.2`；peer 要求 `vite: ^6.4.0 || ^7 || ^8`（本工程 Vite `^6.4.3` 满足）与 `@types/node: ^22 || >=24`（Node 24.14 满足）；`engines.node: ^22.12 || ^24 || >=26`（满足）。若实际安装出现兼容问题，可回退到仍支持 Vite 6 的 `vitest@3.2.7`（本次未验证） |
| `@types/node` | `^24.19.5` | 匹配本机 Node 24 运行时；24.x 线最新 `24.19.5`；不要用 registry 最新 `26.x` 以免与运行时脱节 |

### 5.3 不建议引入

- `electron`：Obsidian 运行时自带 Electron；插件只做 `electron` 外部化（如确需 `shell.openExternal`）。引入它会额外下载大体积二进制且没有必要。
- `@codemirror/*` / `@lezer/*` 显式依赖：`obsidian` 的 peer 会自动装 `@codemirror/view`、`@codemirror/state` 用于类型；运行时应外部化，不要打包进 `main.js`。
- `obsidian-cli` npm 包：与官方 Obsidian CLI 无关，技能文档明确要求不要安装。
- 父工程的 `naive-ui`、`pinia`、`echarts`、`three`、`tiptap`、`dexie` 等：属于桌面端，方案明确不跨目录复用桌面端代码/依赖；插件 UI 按方案用 Vue 3 + 原生 DOM/主题 CSS 实现。

### 5.4 建议的 `package.json` 草案（未执行）

```json
{
  "name": "reverie-lore",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "description": "空想书典 · 设定 Obsidian 插件",
  "scripts": {
    "dev": "vite build --watch --mode development",
    "typecheck": "vue-tsc --noEmit",
    "build": "vue-tsc --noEmit && vite build",
    "test": "vitest run",
    "test:watch": "vitest",
    "install:vault": "node scripts/install-to-vault.mjs"
  },
  "dependencies": {
    "obsidian": "^1.16.0",
    "vue": "^3.5.42"
  },
  "devDependencies": {
    "@types/node": "^24.19.5",
    "@vitejs/plugin-vue": "^5.2.4",
    "typescript": "~5.9.3",
    "vite": "^6.4.3",
    "vitest": "^5.1.2",
    "vue-tsc": "^3.4.4"
  }
}
```

> 说明：`obsidian` 放在 `dependencies` 或 `devDependencies` 均可（它是纯类型包，不进运行时）；为语义清晰放 `dependencies`。若后续发现 npm 安装把 `obsidian` 的 peer 拉进生产依赖，可将其移至 `devDependencies`，不影响构建。

---

## 6. Vite CJS 库构建方案

### 6.1 产物契约

最终 `obsidian-plugin/dist/` 至少应包含：

| 文件 | 要求 |
|---|---|
| `dist/main.js` | CommonJS 单文件，入口导出继承 `Plugin` 的默认类（`module.exports = class extends Plugin`）；不依赖额外 chunk；运行时不打包 `obsidian` / `electron` / CodeMirror |
| `dist/styles.css` | **文件名必须是 `styles.css`**（真实库 12 个带样式的已装插件均在根目录提供 `styles.css`）；样式全部走 Obsidian CSS 变量 |
| `dist/manifest.json` | 从工程根 `manifest.json` 拷贝；`id` 必须为 `reverie-lore`（与安装目录名一致）；含 `version`、`minAppVersion` 等 |
| 其他 | 不建议产出外部图片/字体资源（安装脚本只复制上述 3 个文件）；若确实需要资源，须同步扩展安装白名单与说明。`.map` 默认不产出 |

Obsidian 期望的插件入口与元数据字段（本次无法运行验证，基于 Obsidian 插件惯例与库内 13 个已装插件 manifest 结构）：

```json
{
  "id": "reverie-lore",
  "name": "空想书典 · 设定",
  "version": "0.1.0",
  "minAppVersion": "1.5.0",
  "description": "在 Obsidian 中复现空想书典设定工作台：节点大纲、阅读视图、层级导图、标签权重与关联关系。",
  "author": "linque",
  "isDesktopOnly": true
}
```

- `minAppVersion` 建议先从 `1.5.0` 起步；若使用了更晚引入的 API（如较新的附件/工作区 API）再按实际 API 文档上调，**不得高于实际运行应用包 1.16.2**。该值本次未通过编译/运行验证。
- `isDesktopOnly`：方案第 253 行提到外链可能用 `shell.openExternal`（需 `electron`），且本插件目标为桌面端工作台，建议先设 `true`；若最终只使用 `window.open` 且不引用 `electron`，可改为 `false`。
- 库内 `obsidian-mind-map` 的 manifest 未提供 `minAppVersion`，但规范做法应提供；不要照搬该缺省。

### 6.2 `vite.config.mjs` 建议实现

```js
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { builtinModules } from 'node:module'
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

// 与父工程一致：显式锚定项目根，避免 cwd 失效（含空格路径）时入口找不到
const root = fileURLToPath(new URL('.', import.meta.url))
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))
const manifest = JSON.parse(readFileSync(resolve(root, 'manifest.json'), 'utf8'))

// 构建结束后把根目录 manifest.json 拷贝到 dist，并做最小完整性检查
function copyManifest() {
  return {
    name: 'reverie-copy-manifest',
    apply: 'build',
    writeBundle() {
      const outDir = resolve(root, 'dist')
      mkdirSync(outDir, { recursive: true })
      copyFileSync(resolve(root, 'manifest.json'), resolve(outDir, 'manifest.json'))

      if (!existsSync(resolve(outDir, 'main.js'))) {
        this.error('dist/main.js 未生成')
      }
      if (manifest.id !== 'reverie-lore') {
        this.error(`manifest.id 必须为 reverie-lore，当前为 ${manifest.id}`)
      }
      if (manifest.version !== pkg.version) {
        this.warn(`manifest.version (${manifest.version}) 与 package.json (${pkg.version}) 不一致`)
      }
    },
  }
}

const external = [
  'obsidian',
  'electron',
  /^electron\//,
  /^@codemirror\//,
  /^@lezer\//,
  ...builtinModules,
  ...builtinModules.map((m) => `node:${m}`),
]

export default defineConfig({
  root,
  plugins: [vue(), copyManifest()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    copyPublicDir: false,
    target: 'es2020',
    sourcemap: false,
    lib: {
      entry: resolve(root, 'src/main.ts'),
      formats: ['cjs'],
      fileName: () => 'main.js',
      // 必须显式写：fileName 是函数时，若不写 cssFileName，Vite 会回退到 package name（reverie-lore.css）
      cssFileName: 'styles',
    },
    rollupOptions: {
      external,
      output: {
        exports: 'default',
        inlineDynamicImports: true,
      },
    },
  },
})
```

### 6.3 关键点与 Vite 6.4.3 源码/类型证据

1. **必须用 `build.lib` + `formats: ['cjs']`**：Obsidian 插件入口按惯例为 CommonJS，`main.js` 需要导出插件类；Vite 应用模式默认产出 ESM，不符合加载方式（本次无法在 Obsidian 内验证加载）。
2. **`fileName: () => 'main.js'`**：Vite `resolveLibFilename` 对函数返回值原样返回（`node_modules/vite/dist/node/chunks/dep-Dm0c1Wj2.js:46432-46442`），因此返回 `'main.js'` 会直接得到 `dist/main.js`；若用字符串则会被自动拼扩展名。
3. **`cssFileName: 'styles'` 不能省**：Vite 6.4.3 的 `resolveLibCssFilename`（`dep-Dm0c1Wj2.js:45388-45404`）逻辑是：有 `cssFileName` → `${cssFileName}.css`；否则有字符串 `fileName` → `${fileName}.css`；否则取 `package.json` 的 name → `${name}.css`，缺失则抛错。因为我们的 `fileName` 是函数，若不写 `cssFileName` 会得到 `reverie-lore.css`，而 Obsidian 只自动加载 `styles.css`。类型定义见 `node_modules/vite/dist/node/index.d.ts:2721-2725`（注释说明默认回落规则）。
4. **不要覆盖 `assetFileNames` 为 `assets/...`**：Vite 库模式默认 `assetFileNames: '[name].[ext]'`（`dep-Dm0c1Wj2.js:46300`），会把库 CSS 放在 `dist/` 根部得到 `dist/styles.css`。如果写成 `assets/[name][extname]`，CSS 会按目录规则落到 `assets/` 下（`getCssAssetDirname` 逻辑，`dep-Dm0c1Wj2.js:43158-43176`），Obsidian 不会加载，安装脚本也不会复制。保持默认，且不要在 CSS 中引用外部图片/字体。
5. **外部化清单**：`obsidian`、`electron`（含 `electron/...` 子路径）、`/^@codemirror\//`、`/^@lezer\//`、Node 内置模块（`builtinModules` 与 `node:` 前缀）。库模式不会自动外部化依赖（与 Vite 应用模式不同），必须显式写 `rollupOptions.external`；否则 `obsidian` 包内容会被解析/报错或把 CodeMirror 打进来。Obsidian 的 npm 包是纯类型包（`"main": ""`），运行时由宿主提供 `obsidian` 模块。
6. **`exports: 'default'`**：让 CJS 产物用 `module.exports = ...` 暴露默认导出的插件类；如果入口出现命名导出，Rollup 会报错提示，有利于保持入口干净。入口 `src/main.ts` 建议只 `export default class ReverieLorePlugin extends Plugin`。
7. **`inlineDynamicImports: true`**：防止动态 `import()` 产生额外 chunk；安装脚本只复制 `main.js` / `styles.css` / `manifest.json`，额外 chunk 不会被复制，运行时 `require` 会失败。
8. **`target: 'es2020'`**：兼容较旧的 Obsidian 1.5（Electron/Chromium 仍较新）；如只面向 1.16.2 也可用 `es2022`。本次未构建验证。
9. **`manifest.json` 拷贝时机**：用 `writeBundle`（每次写盘后触发，兼容 `vite build --watch`）或 `closeBundle`；同时校验 `manifest.id` 与 `version`。不要把 `manifest.json` 放进 `public/` 依赖 Vite 默认拷贝（`copyPublicDir: false` 已关闭，单一真源更直观）。
10. **`sourcemap: false`**：发布不产出 `.map`；开发期可自行改为 `true`，但安装脚本不会复制 `.map`。
11. **`root` 显式锚定**：借鉴父工程 `vite.config.mjs:10` 的注释与写法，避免 cwd 失效或含空格路径导致找不到入口。
12. **CSS 入口**：在 `src/main.ts` 顶部 `import './styles/main.css'`（或按实际结构），Vite 会抽取为 `dist/styles.css`；如果最终没有任何 CSS 导入则不会产出 `styles.css`，此时安装脚本应报错（Obsidian 允许无样式插件，但本插件方案必含样式，建议把缺失当错误）。
13. **Vue SFC 编译**：`@vitejs/plugin-vue` 处理 `.vue`；`vue` 会被打进 `main.js`（这是预期的，因为 Obsidian 不提供 Vue，无需外部化）。打包体积预计在数百 KB 量级，需在阶段 0 实测。

### 6.4 `tsconfig.json` / `src/env.d.ts` / `vitest.config.ts` 建议

`tsconfig.json`：

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true,
    "isolatedModules": true,
    "esModuleInterop": true,
    "resolveJsonModule": true,
    "types": ["node"]
  },
  "include": ["src/**/*.ts", "src/**/*.vue", "src/**/*.d.ts", "tests/**/*.ts"]
}
```

`src/env.d.ts`：

```ts
/// <reference types="vite/client" />

declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<Record<string, unknown>, Record<string, unknown>, unknown>
  export default component
}
```

`vitest.config.ts`：

```ts
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.{ts,mjs}'],
  },
})
```

> 方案第 299–304 行规划测试文件为 `.mjs`（`markdown.test.mjs`、`search.test.mjs`、`tree.test.mjs`、`layout.test.mjs`、`relations.test.mjs`）。Vitest 可直接运行 ESM `.mjs` 测试并导入 `src/core/*.ts`；如果初期只测纯逻辑（解析、搜索、树、布局、关系），`environment: 'node'` 足够，不需要 jsdom/happy-dom。涉及 DOM 的测试再单独评估。

### 6.5 建议的工程目录与 `.gitignore`

- 方案第 259–305 行已给出完整工程结构，按该结构落地即可；`obsidian-plugin/` 是独立 npm 工程，自带 `package.json`、`package-lock.json`、`tsconfig.json`、`vite.config.mjs`、`manifest.json`、`src/`、`tests/`、`scripts/`、`docs/`。
- 严禁从 `../src`、`../packages` 等父工程路径 import；所需算法（`parseMubuMd`、`lore-core`、`lore-move`、`lore-tree-layout`、`lore-search`、`lore-weights`、`relation-kinds` 等）按方案移植为 `obsidian-plugin/src/core/*`。
- 父工程 `.gitignore` 顶部已有 `node_modules`、`dist` 无斜杠模式，会递归忽略 `obsidian-plugin/node_modules` 与 `obsidian-plugin/dist`；如果 `obsidian-plugin` 之后成为独立仓库，需要自带 `.gitignore`。另外建议把安装备份目录（如 `.install-backup/`）加入忽略。
- 父工程 `.gitignore` 还包含 `app`（无斜杠）模式，避免在 `obsidian-plugin/` 下使用名为 `app/` 的目录，否则可能被父仓库忽略。

---

## 7. 构建、测试、类型检查命令建议

> **以下全部为建议命令，本次均未执行**（`obsidian-plugin/` 尚未搭建，且任务禁止 `npm install` / build）。执行前请先完成工程骨架与 `package.json`。

| 目的 | 建议命令（在 `obsidian-plugin/` 下） | 预期 / 说明 |
|---|---|---|
| 安装依赖 | `npm install`（首次）或 `npm ci`（有 lock 后） | 依赖 registry 已经 `npm ping` 验证可达；实际下载与 postinstall 未验证。首次会生成 `package-lock.json`，应提交 |
| 类型检查（含 Vue SFC） | `npm run typecheck` → `vue-tsc --noEmit` | 检查 `.ts` 与 `.vue` 模板；不要只用 `tsc --noEmit` 冒充全量类型检查 |
| 生产构建 | `npm run build` → `vue-tsc --noEmit && vite build` | 产出 `dist/main.js`、`dist/styles.css`、`dist/manifest.json`（若 `dist/styles.css` 缺失需排查 CSS 入口） |
| 监听构建 | `npm run dev` → `vite build --watch --mode development` | 配合 Obsidian 重载（CLI 当前不可用，见第 8 节） |
| 单元测试 | `npm test` → `vitest run` | 方案规划的 5 个测试文件；本次未创建、未运行 |
| 监听测试 | `npm run test:watch` → `vitest` | 开发期使用 |
| 产物存在性静态检查（可选） | `node -e "const fs=require('fs'); ['dist/main.js','dist/styles.css','dist/manifest.json'].forEach(f=>console.log(f, fs.existsSync(f), fs.existsSync(f)&&fs.statSync(f).size))"` | 仅检查文件存在与大小，不验证插件能否加载 |
| 产物语法检查（可选） | 将 `dist/main.js` 临时复制为 `dist/main.cjs` 后 `node --check dist/main.cjs`（或忽略该项） | 只做语法检查，不解析 `require('obsidian')`，不会触发 Obsidian 依赖；注意若 `package.json` 含 `"type": "module"`，直接 `node --check dist/main.js` 会按 ESM 解析 |
| 安装到库（仅用户确认后） | `node scripts/install-to-vault.mjs --vault "E:\小小的说\obsidian笔记\linque" --dry-run` 先预演；确认后去掉 `--dry-run`，需要启用时加 `--enable` | 详见第 9 节；本次未创建脚本、未执行 |
| 运行时重载/错误检查/截图（需 CLI 已注册且 Obsidian 运行） | `obsidian plugin:reload id=reverie-lore`；`obsidian dev:errors`；`obsidian dev:console level=error`；`obsidian dev:screenshot path=...`；`obsidian dev:dom selector=".workspace-leaf" text` | **当前不可用**：`obsidian` 不在 PATH，官方 CLI 未注册；本次未执行 |

补充建议：

- **类型检查与构建分离**：CI/验收时先 `npm run typecheck` 再 `npm run build`；`build` 脚本已串联两者。
- **测试数据的真实性边界**：真实笔记回归测试应读取**临时副本**，不直接指向真实库路径；测试脚本不得包含真实库的绝对路径作为默认值。
- **不要调用父工程的 `npm run build` / `npm run build:plugin`**：那是桌面端/DSH 插件构建，与 `obsidian-plugin` 无关，且会污染父工程产物。
- **`obsidian` 包只用于类型**：不要在源码中写 `import ... from 'obsidian'` 之外的运行时代码路径；所有 `obsidian` 导入在构建时保持 external。

---

## 8. 可验证 / 不可验证边界

### 8.1 本次实际验证通过（只读检查，已在本会话执行）

| 检查 | 命令/方法 | 结果 |
|---|---|---|
| Node/npm 存在及版本 | `node -v`、`npm -v` | `v24.14.0`、`11.9.0` |
| Node 在 Windows `cmd`/PowerShell 可见 | `cmd //c "where node"`、PowerShell `Get-Command node` | `E:\SillyTavern\新建文件夹\node\node.exe` |
| npm registry 可达 | `npm ping` | `PONG 285ms` |
| 包版本元数据可查 | `npm view ...` 多条 | 见第 2.4 节 |
| 父工程依赖版本 | `npm ls vue vite typescript @vitejs/plugin-vue --depth=0`、读 `node_modules/typescript/package.json` | 见第 2.3 节 |
| Vite 6.4.3 具备库模式 CSS 命名能力 | 读 `node_modules/vite/dist/node/index.d.ts:2725` 与 `dep-Dm0c1Wj2.js:45388-45404`、`46300`、`46432-46442` | 已确认文字与源码逻辑；**未运行构建验证** |
| 真实库结构/配置/manifest/笔记统计 | `ls`、`cat`/`Read`、`wc`、`grep`、`node -e`（只读） | 见第 4 节 |
| Obsidian 安装位置与文件版本 | 注册表查询、`ls -la F:\obsidian`、PowerShell `VersionInfo` | 见第 3.1 节 |
| Obsidian 运行状态 | `tasklist | grep -i obsidian` | 4 个进程 |
| Obsidian CLI 不在 PATH | `command -v obsidian`、`where obsidian`、`where.exe obsidian-cli`、`npm ls -g`、查看 PATH | 均未找到；未执行任何 CLI 命令 |
| `community-plugins.json` 格式 | Node 只读比较 `raw === JSON.stringify(parsed, null, 2)` | `count: 11`；2 空格匹配 `true`；4 空格 `false`；无末尾换行 |

### 8.2 本次未验证 / 当前环境无法验证

| 事项 | 状态与原因 |
|---|---|
| Obsidian 能否加载 `dist/main.js` | **未验证**。本次没有启动 Obsidian、没有安装插件、没有创建 `dist` |
| 插件 API 行为（`ItemView`、`registerView`、`vault.process`、`FileManager`、`MetadataCache` 等） | **未验证**。没有任何运行时代码；`obsidian` npm 包也未安装/读取 `.d.ts` 全文 |
| CLI 端到端验证（`plugin:reload`、`dev:errors`、`dev:console`、`dev:screenshot`、`dev:dom`、`eval`） | **不可执行**。`obsidian` 不在 PATH；官方 CLI 需用户在 Obsidian 设置中注册（Settings → General → Command line interface）并重启终端；本次按任务要求未操作 Obsidian |
| 真实库写入/安装脚本 | **未验证**。没有写任何库文件；未测试写权限、路径含中文/空格时的复制、Obsidian 占用文件时的行为、`community-plugins.json` 原子替换 |
| `npm install` 实际结果 | **未验证**。只验证 registry 元数据可达与 `npm ping`；tarball 下载、可选平台二进制、peer 解析、lockfile 均未执行 |
| 依赖实际兼容性 | **未验证**。Vue 3.5 + Vite 6.4.3 + `@vitejs/plugin-vue` 5.2.4 + TS 5.9.3 + `vue-tsc` 3.4.4 + Vitest 5.1.2 的实际组合未构建/未跑测试 |
| Vite 构建产物实际路径 | **未验证**。`cssFileName: 'styles'` 产生 `dist/styles.css` 是依据 Vite 6.4.3 源码/类型推导的预期，未跑 `vite build` 确认 |
| `main.js` 的 CJS 导出形状 | **未验证**。`exports: 'default'` + `inlineDynamicImports` 的建议未通过实际产物与 Obsidian 加载确认 |
| 真实笔记完整解析回归 | **未验证**。尚无解析器；只做了结构统计和抽样读取，未执行 `parseMubuMd` 移植版对两篇笔记的解析/往返测试 |
| Obsidian 实际应用版本 | **日志推断**为 1.16.2（`obsidian.log` 的 `Loaded updated app package ...obsidian-1.16.2.asar`）；`Obsidian.exe` 文件版本是 1.12.7；未打开 UI 核对，也未通过 CLI/API 查询 |
| 性能（1000+ 节点、导图、拖拽） | **未验证**。无实现、无运行时 |
| 移动端/多设备 | **未验证**。方案目标为桌面端；`isDesktopOnly` 需按实现确定 |
| 真实库写权限与 Obsidian Sync/Nutstore 同步影响 | **未验证**。未尝试任何写入；`core-plugins.json` 中 `sync: true`、`nutstore-sync` 已启用，真实库操作前需评估同步冲突 |

### 8.3 后续验证路径（需要运行时条件）

1. **脚手架完成后**：在 `obsidian-plugin/` 执行 `npm install` → `npm run typecheck` → `npm test`（核心纯逻辑）→ `npm run build`；用第 7 节的静态命令检查 3 个产物。这些是**本机可做**的，但仍需真实执行才有结论。
2. **Obsidian 加载验证（二选一，均需要用户配合或用户授权）**：
   - **官方 CLI 路线**：用户在 Obsidian 内 `Settings → General → Command line interface` 注册 CLI → 重启终端 → 确认 `obsidian version` / `obsidian vaults`；之后可用 `obsidian plugin:reload id=reverie-lore`、`obsidian dev:errors`、`obsidian dev:console level=error`、`obsidian dev:screenshot`、`obsidian dev:dom` 做验证。注意官方 CLI 会操作正在运行的 Obsidian，且测试时不要让真实库进入未备份状态。
   - **手动路线**：用户先备份真实库（至少复制整个库或 `设定` 与 `.obsidian`），完全退出 Obsidian，运行安装脚本复制产物（可选 `--enable`），再打开 Obsidian 查看 Community plugins 是否启用、控制台是否有错误、是否出现「空想书典 · 设定」Ribbon/命令/视图。
3. **端到端测试库建议**：在 `F:\deepseek workplace\.tmp-obsidian-vault/` 复制真实库的 `设定/` 两篇笔记与最小 `.obsidian/` 配置，用 Obsidian 打开该副本库做写入/重载/冲突测试；**不要**把真实库当测试写入目标。注意打开副本库会切换 Obsidian 当前库，需要用户知情。
4. **真实库安装**：按方案阶段 4 与第 9 节：先快照备份，再安装；`--enable` 前备份 `community-plugins.json`；安装后核对 11 个原有插件 id 未被改动。

---

## 9. Vault 安装脚本安全设计（`scripts/install-to-vault.mjs`）

> 本节是设计约束；脚本尚未编写、未运行，真实库未写入。

### 9.1 建议的命令接口

```bash
# 预演（不写任何文件）
node scripts/install-to-vault.mjs --vault "E:\小小的说\obsidian笔记\linque" --dry-run

# 仅复制 dist 三个文件到 .obsidian/plugins/reverie-lore/
node scripts/install-to-vault.mjs --vault "E:\小小的说\obsidian笔记\linque"

# 复制并在 community-plugins.json 启用（先备份）
node scripts/install-to-vault.mjs --vault "E:\小小的说\obsidian笔记\linque" --enable
```

- **必须显式传 `--vault`**：禁止在脚本里硬编码真实库默认路径；禁止不带 `--vault` 时自动猜测或"最近打开的库"。
- 支持 `--dry-run`（强烈建议默认预演，或至少要求显式确认）；`--enable` 必须是显式可选开关，默认不改 `community-plugins.json`。
- 可选 `--backup-dir <dir>`（默认 `obsidian-plugin/.install-backup/<YYYYMMDD-HHmmss>/`，放在真实库之外，避免被 Obsidian 扫描；同时列入 `.gitignore`）。
- 可选 `--force` 仅用于明确跳过"Obsidian 正在运行"的提示；默认遇到运行中进程直接中止（见 9.3）。**任何情况下脚本都不得调用 `taskkill` / `Stop-Process` 杀 Obsidian**，只能提示用户自己退出（遵循 `docs/开发流程.md:249`）。

### 9.2 硬性约束

1. **只复制 `dist/` 白名单文件**：`main.js`、`styles.css`、`manifest.json`。不要 `cp -r dist/*`，不要复制 `*.map`、`node_modules`、源码、测试、`data.json`。
2. **不得写/删 `data.json`**：插件 `data.json` 属于用户的标签/权重/关系/UI 状态，升级或重装都必须保留；如果目标目录已有 `data.json`，脚本不得修改或删除。不要从仓库模板覆盖它。
3. **不得触碰设定笔记**：脚本不读写 `设定/*.md`，不读写任何其他笔记，不改 `app.json`、`workspace.json`、`core-plugins.json`、`appearance.json`，不改其他插件的目录与 `data.json`。
4. **不得直接改真实库的 `.obsidian` 其他内容**：除 `.obsidian/plugins/reverie-lore/` 与（仅 `--enable` 时）`.obsidian/community-plugins.json` 外不写任何路径。
5. **目标路径校验**：
   - `--vault` 解析为绝对路径后，必须存在且包含 `.obsidian` 目录；否则报错退出。
   - 读取 `dist/manifest.json`，`id` 必须匹配 `^[a-z0-9-]+$` 且等于 `reverie-lore`；目标目录为 `<vault>/.obsidian/plugins/<id>`。
   - 拒绝目标目录为符号链接/重解析点；拒绝 `..` 逃逸；使用 `path.resolve`/`fs.realpathSync.native` 校验最终路径仍在 `<vault>/.obsidian/plugins` 下。
   - 使用 Node `fs` API 传路径，不用 shell 拼接字符串（真实库路径含中文与空格）。
6. **编码**：读写 JSON 一律 `utf8`；保留原换行风格；不要写 BOM。
7. **先备份后写入**：如果目标插件目录已存在，先整目录复制到备份目录；如果 `--enable` 要改 `community-plugins.json`，先复制该文件到备份目录（备份文件名带时间戳）。
8. **完整性校验**：复制后对 3 个文件逐一比较 SHA-256（源 `dist/` 与目标）或至少比较大小；任何不一致报错并提示从备份恢复。

### 9.3 建议执行流程

1. 解析参数 → 校验 `--vault` 存在 `.obsidian` → 校验 `dist/main.js`、`dist/styles.css`、`dist/manifest.json` 均存在且非空 → 读取 manifest 校验 `id === 'reverie-lore'`、`version` 非空。
2. 检测 Obsidian 是否运行：Windows 下用 `child_process.execFileSync('tasklist', ...)` 过滤 `Obsidian.exe`（或 PowerShell `Get-Process Obsidian`），非 Windows 对应 `pgrep -i obsidian`；发现运行则打印「请先完全退出 Obsidian 再重试」并退出非 0（除非 `--force`；`--force` 也要提示风险：Obsidian 退出时可能回写配置）。
3. 若 `--dry-run`：打印将要备份/创建的路径、3 个待复制文件的大小与校验和，以及 `community-plugins.json` 启用前后的 diff，然后退出 0（不做任何写操作）。
4. 创建备份目录与本次时间戳子目录；若目标插件目录已存在则复制备份；若 `--enable` 且 `community-plugins.json` 存在则复制备份。
5. 创建 `<vault>/.obsidian/plugins/reverie-lore/`（如果不存在）；逐个复制 `main.js`、`styles.css`、`manifest.json`；校验 SHA-256；保留已有 `data.json` 与其他用户文件不动。
   - 可考虑先写入同目录临时文件再 rename 替换（Windows 上 `rename` 覆盖已存在文件需注意；Obsidian 已退出时通常可行）；若实现复杂，至少保证已备份、可重试。
6. 若 `--enable`：按 9.4 修改 `community-plugins.json`；修改后重新 `JSON.parse` 校验数组有效、包含原 11 个 id 与 `reverie-lore`、无重复、无丢失；失败则从备份恢复。
7. 输出结果摘要：复制了哪些文件、备份到哪里、`community-plugins.json` 是否修改、下一步提示（重启 Obsidian，在 Community plugins 确认启用；首次写入笔记前确认插件备份目录）。
8. 任何一步失败：打印错误并以非 0 退出；不删除备份；不尝试自动启动 Obsidian。

### 9.4 `community-plugins.json` 处理细节（基于本次实测）

- 当前真实文件：`E:\小小的说\obsidian笔记\linque\.obsidian\community-plugins.json`，234 字节，11 个 id 的数组，**2 空格缩进、LF、无末尾换行、无 BOM**（Node 校验 `raw === JSON.stringify(parsed, null, 2)` 为 `true`，`endsWith('\n')` 为 `false`）。
- 步骤：
  1. 读取原文件字符串，`JSON.parse` 得到数组；若不是数组则拒绝修改（先备份并报告异常）。
  2. 若数组已包含 `reverie-lore`：视为已启用，不重复追加，不重写文件（或仅在 `--dry-run` 显示）。
  3. 否则在末尾 `push('reverie-lore')`，保持原有 11 个 id 的顺序不变。
  4. 写回时**保留探测到的格式**：优先按原文件缩进风格（探测首个缩进：本库为 2 空格；若为 4 空格则用 4 空格）与末尾换行（本库无末尾换行）序列化；不要无条件用 `JSON.stringify(..., null, 2) + '\n'` 改变格式。若原文件风格与本库不同，按探测结果处理并记录。
  5. 原子写入：先写到同目录临时文件（如 `community-plugins.json.tmp-<pid>`），`fsync` 后 `rename` 覆盖；若平台限制导致 rename 失败，回退为直接写入并再次校验。写前写后都保留备份。
  6. 注意：`.obsidian` 可能被 Nutstore Sync / Obsidian Sync 监视；建议在 Obsidian 退出时执行，并告知用户同步可能产生额外变更。
- 额外提醒：`--enable` 只是把 id 写入启用列表；Obsidian 还需要重启/重载才会加载插件；如果插件 `manifest.json` 的 `id` 与目录名不一致，Obsidian 不会加载，脚本应保证三者一致（`manifest.id` = 目录名 = `community-plugins.json` 中的 id = `reverie-lore`）。

### 9.5 失败与回滚

- 备份目录结构建议：
  ```text
  obsidian-plugin/.install-backup/<timestamp>/
    plugin/reverie-lore/        # 仅当旧插件目录存在
    community-plugins.json      # 仅当 --enable 且文件存在
  ```
- 失败时给出恢复命令/提示（把 `plugin/reverie-lore/` 复制回 `<vault>/.obsidian/plugins/reverie-lore/`；把 `community-plugins.json` 复制回 `.obsidian/`），但脚本本身不主动回滚用户其他内容。
- 安装脚本不删除 `data.json`，因此"卸载/重装"不会丢用户元数据；如需彻底清理元数据应作为明确的独立操作由用户确认。

### 9.6 安装脚本本次未验证项

- 未创建 `scripts/` 目录与脚本文件；未运行 `--dry-run`。
- 未测试真实库目录写权限（只读读取成功不代表可写；`E:` 盘路径含中文）。
- 未测试 Obsidian 进程检测命令在 Node `child_process` 中的具体输出解析。
- 未测试 Windows 上原子 `rename`/文件锁行为；Obsidian 当前正在运行，实际安装前必须关闭。
- 未测试 `community-plugins.json` 改写后 Obsidian 是否能正确识别（需要重启 Obsidian）。

---

## 10. npm 安装注意事项

1. **只在 `obsidian-plugin/` 内安装**：`cd "F:\deepseek workplace\obsidian-plugin" && npm install`。本工程已独立于 `novel-studio`，不要在 `novel-studio` 根目录执行 `npm install`，也不要修改桌面端的 `package.json` / `package-lock.json`。
2. **registry 与代理**：`npm config get registry` 为 `https://registry.npmjs.org/`；用户级 `.npmrc` 配置了 `proxy=http://127.0.0.1:7890` / `https-proxy=...`。`npm ping` 当前成功（`PONG 285ms`），但实际安装依赖该本地代理持续可用；若失败先检查代理与网络，不要盲目改全局 npm 配置。
3. **父工程 `.npmrc` 的 electron 镜像项**：仅在父工程根目录触发 `Unknown project config "electron_mirror"` 警告；`obsidian-plugin/` 不要复制这两个键，也不需要 electron 镜像（不安装 Electron）。
4. **npm 11 的 peer 行为**：`obsidian@1.16.0` 声明了 peer `@codemirror/view@6.43.13`、`@codemirror/state@6.7.6`，npm 7+ 默认自动安装 peer；再加上它的 `moment@2.31.0`、`@types/codemirror@5.60.8`，`node_modules` 会比预期多一些包，但这些都不应被打包（`obsidian` external；CodeMirror external）。不要把 `moment` 当运行时依赖直接 import，时间处理优先用 Obsidian API 或原生 `Date`。
5. **`obsidian` 包不是运行时代码**：它是类型声明包（`"main": ""`），在源码里 `import { Plugin, ItemView, Notice } from 'obsidian'` 仅用于类型与编译；构建时由 `external` 排除；运行时由 Obsidian 注入。**不要尝试在 Node 里直接 `require('obsidian')` 运行 `dist/main.js`**（会解析失败）；如需离线冒烟，应使用 stub 模块或只在 Obsidian 里加载。
6. **版本锁定**：建议第一次 `npm install` 后提交 `package-lock.json`；后续使用 `npm ci` 获得确定性安装。`typescript` 用 `~5.9.3` 而非 `latest`（registry 最新 7.1.2，与 `vue-tsc`/Vue 工具链未验证）；`vite` 用 `^6.4.3` 而非 8.x（与父工程对齐；Vitest 5 的 peer 要求 `^6.4.0 || ^7 || ^8`，6.4.3 满足）。
7. **Node 版本**：Node 24.14.0 满足 Vite 6 与 Vitest 5 的 engines；但 Node 位于 `E:\SillyTavern\新建文件夹\node\`，路径含中文且不是标准安装目录；若通过 npm scripts 执行，npm 能找到同目录的 node，但其他终端/IDE 需确认 PATH。脚本不要写死 `E:\SillyTavern\...` 路径，直接使用 `node` 命令。
8. **路径空格**：工程路径 `F:\deepseek workplace\obsidian-plugin` 含空格；npm scripts 中避免未加引号的路径拼接；Vite 配置使用 `fileURLToPath(new URL('.', import.meta.url))` 锚定（见 6.2）；安装脚本使用 `path` 模块。
9. **安装脚本与 postinstall**：不建议无条件使用 `--ignore-scripts`，Vite/esbuild 等可能需要平台二进制（可选依赖/安装脚本）；若下载失败，先检查代理和 `npm config get registry`，不要用 `--force` 掩盖错误。
10. **不要安装 `obsidian-cli`**：npm 上的 `obsidian-cli@0.5.1` 不是官方 Obsidian CLI（官方 CLI 随 Obsidian 1.12+ 桌面应用提供，通过 Obsidian 设置注册）；本次不安装任何 CLI。
11. **可复现性**：`obsidian-plugin/` 是独立工程，不引用父工程 `node_modules`（父工程的 Vite 6.4.3 仅作为版本参考，不应通过 `NODE_PATH`/相对路径复用）；所有依赖在 `obsidian-plugin/package.json` 中显式声明。
12. **构建产物不入库**：`dist/` 与 `.install-backup/` 不应提交；若 `obsidian-plugin` 独立成库，需自带 `.gitignore`（包含 `node_modules/`、`dist/`、`.install-backup/`、`.tmp-*/`）。

---

## 11. 已知缺口（knownGaps / remaining）

1. **`obsidian-plugin/` 尚未初始化**：本次只创建了 `docs/` 与本文件；没有 `package.json`、`manifest.json`、`vite.config.mjs`、`src/`、`tests/`、`scripts/`。
2. **没有 Obsidian 运行时验证**：没有启动/操作 Obsidian，没有安装或加载任何插件；插件 API 行为、视图、样式、命令、Ribbon、设置页、文件监听、撤销重做、IME、拖拽、导图、链接/反向链接、性能等全部未验证。方案第 7 节的验收项在本次均未执行。
3. **Obsidian CLI 不可用**：`obsidian` 不在 PATH，官方 CLI 未注册；未执行 `obsidian version` / `vaults` / `plugin:reload` / `dev:errors` / `dev:screenshot` / `dev:dom` / `eval`。需要用户在 Obsidian 设置中启用 Command line interface 并重启终端后才能验证；本次按任务要求不操作 Obsidian。
4. **没有执行 `npm install` / `vite build` / `vue-tsc` / `vitest`**：所有依赖版本均为建议；Vite 配置是设计草案，未验证实际产物（`dist/main.js`、`dist/styles.css`、`dist/manifest.json` 是否存在、CJS 导出形状、CSS 命名、external 是否生效、构建耗时/体积）。
5. **Obsidian 版本是日志推断**：`Obsidian.exe` 文件版本 1.12.7，`%APPDATA%\obsidian\obsidian.log` 显示 2026-12-24 15:44:54 加载 `obsidian-1.16.2.asar`；未开 UI 核对，实际运行版本以用户界面为准。`minAppVersion: 1.5.0` 是建议起点，需按实际使用的 API 版本调整。
6. **真实库未写入验证**：安装脚本未编写/未运行；写权限、进程检测、原子替换、`community-plugins.json` 格式保留、Obsidian 退出时回写行为均未测试。
7. **真实库备份前提不成立**：真实库根目录无 `.git`；`obsidian-git` 已安装启用但未发现 Git 仓库。方案提到的「obsidian-git 双保险」需要用户确认/配置，不能当作既有备份；首次操作真实笔记前必须另做快照。
8. **真实笔记只做了结构统计与抽样**：未运行解析器（尚无解析器）对 `浮世地域集.md` / `恋爱请在世界毁灭后.md` 做节点数、全文纯文本等价、逐字节保留的回归；解析器需覆盖 Tab 混用、引用块、外链图片行、内联 HTML/`$...$`、空列表项、末尾无换行、松散列表、多 H1、已有 `^lingneng` 块 ID 等边界。
9. **环境依赖的脆弱点**：Node/npm 位于 `E:\SillyTavern\新建文件夹\node`（含中文、非标准路径）；npm 依赖 `127.0.0.1:7890` 本地代理；Obsidian 安装目录为非标准的 `F:\obsidian`。任何一项变动都会影响构建或 CLI 验证。
10. **同步与多端风险**：真实库启用 Obsidian Sync（`core-plugins.json` 中 `"sync": true`）与 `nutstore-sync`；在真实库上安装/启用/写笔记可能触发同步，安装脚本与插件写入需考虑并发与备份，本次未评估其配置。
11. **测试素材隐私/尺寸**：真实笔记含用户小说正文（约 102 KB）；解析回归应使用临时副本或合成 fixture，不应把真实正文复制进仓库测试夹具（除非用户明确同意）。
12. **`isDesktopOnly` / 移动端**：按方案目标建议 `true`，但最终取决于是否实际 `import 'electron'`；未验证移动端行为。

---

## 附录 A：关键命令与输出摘录

> 以下命令均在只读范围内执行；输出为原样摘录/摘要，未改真实库。

```text
$ node -v
v24.14.0
$ npm -v
11.9.0
$ which node npm
/e/SillyTavern/新建文件夹/node/node
/e/SillyTavern/新建文件夹/node/npm
$ cmd //c "where node"
E:\SillyTavern\新建文件夹\node\node.exe
$ npm config get registry
https://registry.npmjs.org/
$ npm ping
PING https://registry.npmjs.org/
PONG 285ms
$ npm view obsidian version dist-tags --json
{
  "version": "1.16.0",
  "dist-tags": { "latest": "1.16.0" }
}
$ npm ls vue vite typescript @vitejs/plugin-vue --depth=0
# 勘察时在桌面端工程内执行（仅作为版本参考，工程现已迁至 F:\deepseek workplace\obsidian-plugin）
novel-studio@1.2.11 F:\deepseek workplace\novel-studio
├── @vitejs/plugin-vue@5.2.4
├── vite@6.4.3
└── vue@3.5.42
# 另：node_modules/typescript/package.json 的 version 为 5.9.3（typescript 不在 package.json，也不在 npm ls --depth=0 中）
```

```text
$ powershell -NoProfile -Command "(Get-Item 'F:\obsidian\Obsidian.exe').VersionInfo | Select-Object ProductVersion,FileVersion,ProductName"
ProductVersion : 1.12.7.0
FileVersion    : 1.12.7
ProductName    : Obsidian

$ reg query "HKCU\Software\Classes\obsidian\shell\open\command"
    (默认)    REG_SZ    "F:\obsidian\Obsidian.exe" "%1"

$ ls -la /f/obsidian | grep -E "Obsidian\.(exe|com)|resources"
-rwxr-xr-x ... Obsidian.com   22984 ... 2026-03-23
-rwxr-xr-x ... Obsidian.exe   210940360 ... 2026-03-23
drwxr-xr-x ... resources

$ tail -30 "$APPDATA/obsidian/obsidian.log"
...
2026-12-24 15:44:26 Latest version is 1.16.2
2026-12-24 15:44:54 Loaded updated app package C:\Users\linque\AppData\Roaming\obsidian\obsidian-1.16.2.asar
...

$ tasklist | grep -i obsidian
Obsidian.exe   3584 ...
Obsidian.exe   48704 ...
Obsidian.exe   16884 ...
Obsidian.exe   41412 ...

$ command -v obsidian
（无输出）
$ where obsidian
信息: 用提供的模式无法找到文件。
$ where.exe obsidian-cli
信息: 用提供的模式无法找到文件。
```

```text
$ wc -l -c "E:/小小的说/obsidian笔记/linque/设定/"*.md
    14    708 恋爱请在世界毁灭后.md
  1035 102637 浮世地域集.md
  1049 103345 total

$ node -e "const s=require('fs').readFileSync('浮世地域集.md','utf8'); console.log(s.split(/\r?\n/).length, s.endsWith('\n'))"
1036 false
$ node -e "const s=require('fs').readFileSync('恋爱请在世界毁灭后.md','utf8'); console.log(s.split(/\r?\n/).length, s.endsWith('\n'))"
15 false

# 结构统计：Tab 行 8、引用块 4、独立图片行 9、含 ** 行 358、标题 3、列表行 1016（按 ^[ \t]*-）、wikilink 3、块 ID 定义 1（^lingneng）
```

```text
$ node -e "...community-plugins.json..."
count: 11
matches 4-space no-trailing-newline: false
matches 2-space: true
endsWith newline: false
ids: obsidian-git, templater-obsidian, obsidian-kanban, realclaudian, recent-files-obsidian, smart-connections, nutstore-sync, dragger, obsidian-importer, obsidian-outliner, obsidian-mind-map
```

```text
# Vite 6.4.3 本地证据（只读 grep）
node_modules/vite/dist/node/index.d.ts:2725:    cssFileName?: string;
node_modules/vite/dist/node/chunks/dep-Dm0c1Wj2.js:45388: function resolveLibCssFilename(...) {
... 45389: if (typeof libOptions.cssFileName === "string") return `${libOptions.cssFileName}.css`;
... 45391: else if (typeof libOptions.fileName === "string") return `${libOptions.fileName}.css`;
... 45396-45403: package name fallback / error if missing
node_modules/vite/dist/node/chunks/dep-Dm0c1Wj2.js:46300: assetFileNames: libOptions ? `[name].[ext]` : ...
node_modules/vite/dist/node/chunks/dep-Dm0c1Wj2.js:46432: function resolveLibFilename(...) { if (typeof libOptions.fileName === "function") return libOptions.fileName(format, entryName); ... }
```

---

## 附录 B：参考文件与引用位置

| 内容 | 文件/位置 |
|---|---|
| 方案全文（目标、数据映射、工程结构、阶段、风险、决策） | `docs/08-Obsidian插件_20261225/Obsidian设定插件完整方案_20261225.md:1-377`（数据映射 `:89-106`；示例 `data.json` `:108-155`；写入安全 `:159-166`；工程结构 `:259-305`；阶段 `:311-341`；风险 `:359-367`；待确认决策 `:371-377`） |
| 父工程 Vite 配置（root 锚定注释、Vue 插件、build 基线） | `vite.config.mjs:1-21`（root 锚定 `:10`；build outDir `:19-20`） |
| 父工程 DSH 插件构建配置（仅参考，不用于 Obsidian） | `vite.config.plugin.mjs:1-14` |
| 参考实现路径（均为父工程桌面端代码，插件不可跨目录 import，只能移植） | `src/components/skins/latent/lore/`（15 个文件 + `planets/`）、`src/components/skins/latent/settings/`、`src/services/lore-{core,editor-dom,entries,move,nav-tree,search,tree-layout,weights}.js`、`src/services/relation-kinds.js`、`src/components/MubuTagPanel.vue`、`src/components/LoreRelationPanel.vue`、`src/services/importers.js:399`（`parseMubuMd`） |
| 项目运行纪律（不得杀用户运行实例） | `docs/开发流程.md:249` |
| 真实库登记信息 | `%APPDATA%\obsidian\obsidian.json`（只读）；`E:\小小的说\obsidian笔记\linque\.obsidian\community-plugins.json`；`.obsidian/plugins/*/manifest.json` |
| 真实设定笔记（只读回归素材） | `E:\小小的说\obsidian笔记\linque\设定\浮世地域集.md`；`E:\小小的说\obsidian笔记\linque\设定\恋爱请在世界毁灭后.md` |
| Obsidian CLI 说明（参考技能文档，不是本次实测） | `C:/Users/linque/.zcode/cli/plugins/cache/zcode-plugins-official/obsidian/0.1.2/skills/setup/references/setup-preflight.md`；`.../skills/setup/SKILL.md:59-60` |
| Vite 6.4.3 库模式实现 | `node_modules/vite/dist/node/index.d.ts:2721-2725`；`node_modules/vite/dist/node/chunks/dep-Dm0c1Wj2.js:45388-45404`、`:46300`、`:46432-46442` |
