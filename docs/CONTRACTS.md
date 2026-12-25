# 空想书典 · 设定 —— 工程契约（CONTRACTS）

> 版本：v1.0（2026-12-25）｜维护者：架构师｜状态：**冻结**（并行开发以此为准）
> 适用工程：`obsidian-plugin/`（独立 Obsidian 插件工程；不修改 Electron 桌面端，不从父项目跨目录 import）
> 方案依据：`docs/08-Obsidian插件_20261225/Obsidian设定插件完整方案_20261225.md`；勘察依据：`obsidian-plugin/docs/reuse-map.md`、`obsidian-plugin/docs/environment.md`
> 已确认默认决策：设定数据以 Markdown 笔记为真源；标签/权重/关系/UI 状态放插件 `data.json`；人物等跨模块对象映射为仓库任意 Markdown 笔记；交付构建产物与安装脚本，不直接改动真实 Obsidian 库；原版「关系星系」3D 关系图与「恍然梦」AI 不在范围内。

**阅读方式**

- 类型定义看 `src/core/types.ts`；服务接口看 `src/core/contracts.ts`；常量看 `src/core/constants.ts`。本文档解释**语义与边界**，类型签名三处必须一致。
- 第 ② 节是各模块实现者的接口清单；第 ③ 节是 store 与 view 的接口清单；第 ④ 节是文件所有权；第 ⑦ 节是持久化安全红线；第 ⑧ 节是验收命令与验证边界。
- 本文件与 `types.ts` / `contracts.ts` / `constants.ts` / `hash.ts` 为**架构师冻结文件**。实现中若发现契约不可落地，不要私自改签名或语义：在交付说明中写明「契约缺口 + 建议 + 影响面」，由架构师统一修订并在文末变更记录登记。

---

## 〇、速览与关键裁决

### 0.1 关键裁决（reuse-map / environment 中未决项的最终结论）

| 议题 | 裁决 | 说明 |
|---|---|---|
| 设定集与多 H1 | **笔记 = 文档容器；顶层节点可为多个 H1 分区**；H1 是否作标题由**持久化的 `titleMode`** 决定（首次 auto 探测后固化） | `浮世地域集.md` → `titleMode:'none'`（3 个 H1 为根 heading 节点）；`恋爱请在世界毁灭后.md` → `titleMode:'lone-h1'`（首 H1 为标题行，不入节点树）；编辑不会隐式翻转（见 1.4.2） |
| 可表达树不变式 | 所有结构动作必须满足 **I1–I5**（标题父级/标题后缀/标题兄弟层级不增/图片叶子/无环连通）**与 I6**（empty↔bullet、text/quote/heading/image 行分类往返），候选树校验失败则拒绝且不修改 | 防止「outdent heading 子节点 / 在 heading 后 addRoot / heading 缩进到 bullet 下」以及「清空 empty/quote/text 丢内容、`# x` 变标题、`- x` 变列表」在重开后静默变化（见 1.4.6） |
| 导入/粘贴含 heading | `parseLoreImport` 固定 `titleMode:'none'`；落点按「保留 heading → 递归降级为 bullet + `heading=min(3,rawLevel)` → 仍不合法返回 []」 | 复制/粘贴/导入 `# H\n- a`、`## 小节`、`# ` 开头纯文本不再吞标题或整次失败，也绝不静默丢行（见 3.3） |
| 外链与清洗 | 渲染 `a.rl-external-link`（`target="_blank" rel="noopener noreferrer"`）；`http://file/...` 等渲染为无 `href` 的 `span.rl-link.is-unsupported`；所有 v-html 容器绑定 `handleLoreHtmlClick`，外链只经 `openExternalUrl`（`window.open`） | 统一 1.4.3/7.9 对 `http://file/` 的规则；避免 Electron 默认导航；清洗白名单显式保留 `rl-link` 原子的 `data-*` 与 `contenteditable`（见 1.4.3、5.1、7.9） |
| 重复块 ID | 同文档内首个出现保留 `b:<blockId>`，后续重复节点降级为 `n#` + `blockId=null`（原行保留）并写 `warnings`；`ensureBlockId` 对该类节点改写为规范行并替换旧 ID | 原生编辑器复制含 `^id` 的行不再导致 uid 冲突/meta 共用/索引合并（见 1.3 规则 9） |
| 文档级动作与折叠 | **所有节点动作显式带 `docPath`**；导航动作为同步；大纲折叠（`ui.folded`/`foldedByDoc`）与导航树折叠（`ui.navFold`/`navFoldKeys`）是两套独立状态与动作 | 目录树是跨笔记多文档森林，uid 仅文档内唯一；避免跨文档操作落到同名 uid（见 3.1–3.3） |
| `![[...]]` 嵌入解析 | 由 **store** 维护 embed URL 缓存并提供 `resolveEmbed(target, docPath)` / `refreshEmbeds()`；解析/更新节点时经 `inlineOptions` 写入 `node.html` 的 `src` | 组件不持有 adapter；`CreateLoreStoreOptions.embedResolver` 可注入以便 MemoryVaultAdapter 测试（见 3.3、5.1） |
| 新建文档路径 | `createDocument` 必须走 `doc-path.ts::resolveDocumentCreatePath`：标题清洗为安全文件名、folder 仅允许设定文件夹下相对子目录（拒绝绝对路径/`..`/非法字符） | 防止标题含 `../`、`/`、`:` 时写到设定文件夹外或成为孤儿文件（见 2.2 `doc-path.ts`、7.9） |
| 缩进 Tab 宽度 | **固定按 4 列（tab stop 算法）**，可配置 `settings.tabSize`（默认 4） | 真实笔记实证：Tab=4 才得到 `明澜市→东部经济特区`、`长明等→恒常席位`、`谋易→势力` 的正确父子关系 |
| 空列表项 | **保留**为 `blockType:'empty'` 节点（`settings.keepEmptyItems` 默认 true） | 无损往返：`浮世地域集.md` 的 6 个空列表项不被静默丢弃 |
| 独立图片行 | **解析为 `blockType:'image'` 的普通子节点**（挂到按缩进匹配的父节点，保留兄弟顺序） | 比「塞进父节点 html」更利于行序保留、移动/删除、Raw 行复用；与 reuse-map 建议的两种方案之一一致。代价：导图中图片节点自身成为卡片，父卡片不再因图片加宽（见 1.2 说明） |
| 引用行 | 同缩进连续 `>` 行合并为一个 `quote` 节点，`markdown` 用 `\n` 连接 | `浮世地域集.md` 41-42 合并、442 与 600 各自成节点；未修改时保留原始行（含第二行的前导空格） |
| 块 ID | `^rl-xxxxxx` 懒生成；已有 ID（如 `^lingneng`）**复用**；一行绝不追加第二个 ID | 触发时机见 1.3；普通节点保持干净 |
| 标题级别真源 | **Markdown 为真源**（bullet 的 `### ` 前缀、heading 的 `#` 行）；`meta.nodes[..].heading` 仅兼容缓存 | 避免 Obsidian 原生编辑与 `data.json` 分叉 |
| 折叠持久化 | `ui.folded[docPath]` 存 **UI 键**：有块 ID 用 `b:<blockId>`，否则弱键 `w:<hash>` | 不给折叠而强迫生成块 ID；弱键未命中则丢弃（可接受） |
| 服务对象映射 | 人物等跨模块对象 = 仓库任意 Markdown 笔记（`note` 端点）；不限定文件夹 | 关系端点三类：`node` / `set` / `note` |
| 数据存储 | `data.json`（插件目录）放 `{ version, settings, meta, ui }`；首次写入前备份到插件目录 `backups/` | 不写仓库隐藏文件；不改 `.obsidian` 其它配置 |
| `isDesktopOnly` | **false**；不 `import 'electron'`；外链只用 `window.open(..., '_blank', 'noopener,noreferrer')` | 移动端兼容；`http://file/...` 不当作外链打开 |
| 关系级联与恢复 | 插件删除节点：级联移除关系与 meta，**历史快照可整体撤销**；文件被外部删除：移入 `meta.orphans` | 外部删除节点后留下的 dangling meta 不自动清理，`cleanupOrphanData()` 提供入口 |
| 复制 / 剪切 | 复制剥离块 ID 与元数据（纯 Markdown）；剪切保留（同文档粘贴原样恢复）；跨文档粘贴降级为复制 | 避免重复块 ID 与关系错乱 |
| 测试夹具 | 合成 fixture 入库；**真实笔记正文不复制进仓库**，真笔记回归通过环境变量 `LORE_TEST_NOTES_DIR` 指向**临时副本**只读执行 | 环境勘察建议；真实库绝不作为测试写入目标 |
| 安装脚本 | `scripts/install-to-vault.mjs` 只交付、不自动运行；必须显式 `--vault`；绝不杀 Obsidian | 设计约束见 environment.md 第 9 节 |

### 0.2 数据流

```text
                 ┌─────────────────────────────── Obsidian Vault（真源）───────────────────────────────┐
                 │ 设定/**/*.md（Markdown）  附件目录（图片）  .obsidian/plugins/reverie-lore/backups/* │
                 └───────────────┬──────────────────────────────────────────────▲──────────────────────┘
                                 │ read / process (hash 校验)                    │ 防抖写回（350ms）+ 备份
                     ┌───────────▼───────────┐                       ┌──────────┴──────────┐
                     │ VaultAdapter（宿主抽象）│◄──── vault 事件 ──────│ store/vault-io.ts   │
                     └───────────┬───────────┘                       └──────────▲──────────┘
                                 │                                                │
  Markdown ──parseLoreMarkdown──┴──► LoreDocument + LoreNodeIndex ──hydrate meta──► LoreStore（reactive）
                                          │                                            │ state / actions
                                          ├── tree/move/history/search/layout/...       ▼
                                          └── wikilinks/relations ──► 派生视图 ──► Vue 组件（useLoreStore）
   data.json {version,settings,meta,ui} ──normalizePluginData──► LoreMeta / LoreUiState ──┘
```

---

## ① 数据模型与 `data.json` 结构

### 1.1 三层分离

| 层 | 载体 | 内容 | 规则 |
|---|---|---|---|
| 真源（磁盘） | `设定/**/*.md` 原始文本 | 树结构、正文、标题级别、缩进、引用、图片行、块 ID | 未修改节点原样保留；仅当节点 `source.dirty=true` 或整篇规范化时按规范格式重写该节点 |
| 真源（元数据） | `data.json` → `meta` | `nodes`（标签/显式权重/分类/图片 UI）、`tagMeta`、`relations`、`orphans` | 只存无法由 Markdown 唯一表达的信息；节点键 `${docPath}#${blockId}` |
| 派生视图 | 内存 | `LoreDocument`、`LoreNodeIndex`、`effectiveWeight`、`kindOf`、`LoreSearchResult`、`LoreRelationView`、`LoreBacklinkIndex`、`LoreTreeLayoutResult` | 每次解析/结构编辑/元数据变化后重建；不持久化 |

### 1.2 `LoreNode` 字段

| 字段 | 类型 | 语义 |
|---|---|---|
| `uid` | `string` | 运行时唯一 ID（文档内唯一，不持久化）。见 1.3 |
| `blockId` | `string \| null` | 持久块 ID（不含 `^`）；已有 ID（`lingneng`）或插件生成的 `rl-xxxxxx` |
| `docPath` | `string` | 所属文档仓库相对 POSIX 路径（`设定/浮世地域集.md`） |
| `parentId` | `string \| null` | 父节点 **uid**；根为 `null` |
| `sortOrder` | `number` | 同级排序（升序；解析与结构操作后统一为 `index * 1000`） |
| `depth` | `number` | 树深度（根 0）。由 `parentId` 链计算 |
| `blockType` | `'bullet' \| 'quote' \| 'heading' \| 'image' \| 'empty' \| 'text'` | Markdown 行形态（**结构类型**） |
| `markdown` | `string` | 行内 Markdown 正文：不含缩进/列表标记/`### ` 标题前缀/块 ID；quote 多行用 `\n`；image 为图片写法 |
| `text` | `string` | 由 `markdown` 派生的纯文本（检索/摘要/标题用） |
| `html` | `string` | 由 `markdown` 派生的清洗后 HTML（展示用；空节点 `''`） |
| `heading` | `0 \| 1 \| 2 \| 3` | UI 标题级别：bullet 来自正文 `### ` 前缀；heading 为 `min(3, rawLevel)` |
| `rawLevel` | `number \| null` | 独立 heading 行的原始 `#` 数量（1-6）；其它节点 `null` |
| `images` | `LoreImageRef[]` | 本节点涉及的图片（image 节点为 `[该图]`；行内图片也收录） |
| `tags` | `string[]` | 从 `meta.nodes[key].tags` 水合的绑定标签（只读派生） |
| `weight` | `EntryWeight \| null` | 从 meta 水合的**显式**权重；`null` = 跟随标签推导（`resolveEntryWeight`） |
| `kind` | `LoreKindId \| null` | 从 meta 水合的**领域分类覆盖**；`null` = 启发式（`kindOf`） |
| `source` | `LoreNodeSource` | 行级增量写回信息：`lineStart`/`lineEnd`（0-based，`-1` = 新建）、`rawLines`、`blankBefore`、`dirty` |

> **`blockType` vs `kind`**：`blockType` 是 Markdown 行形态；`kind` 是空想书典领域分类（`faction`/`place`…），与 `lore-kinds.ts` 及 `data.json` 示例的 `"kind": "faction"` 一致。不要混用。
>
> **图片节点说明**：独立图片行成为 `blockType:'image'` 节点后，在树中与列表项一样参与排序/移动/删除/折叠；`markdown` 即图片写法，`images[0]` 为其引用；`text` = alt（无 alt 时取附件文件名，再退 `'图片'`）。导图布局的 `entry.imageWidth` 只按节点自身的 `images` 计算（`nodeImageWidth`）；图片节点自身会成为卡片。此取舍是为保证行序与增量写回可预测。

`LoreNodeSource` 不变量：

- 解析出的节点：`lineStart >= 0`、`lineEnd > lineStart`、`rawLines.length === lineEnd - lineStart`、`dirty=false`。
- 新建节点：`lineStart=-1`、`lineEnd=-1`、`rawLines=[]`、`blankBefore=0`、`dirty=true`。
- 任何修改 `markdown`/`heading`/`rawLevel`/`blockId`（非原地追加）或使**规范缩进列**变化的操作，必须置 `dirty=true`；序列化对 `!dirty && rawLines.length>0` 的节点原样输出 `rawLines`。
- 仅「在原地追加块 ID」可保持 `dirty=false`：见 7.6。

### 1.3 `uid` 与 `blockId`（最关键的稳定性约定）

| | `uid` | `blockId` |
|---|---|---|
| 是否持久化 | 否 | 是（写在 Markdown 行尾 `^id`） |
| 作用域 | 单篇文档内唯一 | 全仓库唯一（文档内唯一是 Obsidian 的硬要求；store 生成时保证跨文档不重复更佳） |
| 何时产生 | 每次解析/新建时 | 需要元数据/关系/链接/折叠以外（折叠用弱键）时懒生成 |
| 用途 | Vue `:key`、选中、折叠集合、`planLoreMove`、组件传参、`LoreNodeTarget` | `meta.nodes` 键、关系端点、双链块引用、跨会话定位 |

**规则**

1. 解析时：有 `blockId` 且该 ID 在**本文档内首次出现**的节点 `uid = 'b:' + blockId`；无 `blockId` 的节点（含重复块 ID 被降级的节点，见规则 9）按 DFS 顺序分配 `n1`、`n2`…（计数器只对无块 ID 节点递增；文档内唯一）。
2. 会话中节点获得 `blockId`（`ensureBlockId`）后，**`uid` 保持不变**；store 维护 `blockId -> uid` / `uid -> blockId` 索引。仅当整篇重新解析（`reload`、外部修改重载）后，`uid` 才按规则 1 重算。
3. 组件**不得**把 `uid` 写进持久数据（`data.json` 只出现 `blockId` 或弱键）；不得假设 `uid` 形如 `b:*`。
4. 持久身份键（`block-id.ts`）：
   - 有块 ID：`b:<blockId>`（折叠、导航折叠）；
   - 无块 ID：弱键 `w:<hashText(pathIndex.join('.') + '|' + node.text)>`（`hashText` 为 8 位 hex）；`pathIndex` 是节点在根森林中的同级索引路径（如 `[0, 2, 1]`）。
   - 解析 `ui.folded` / `activeWeakKey` 时按当前文档重建 `uiKey -> uid` 映射；未命中的键丢弃（下次保存时剔除）。弱键会因路径或文本变化失效，这是可接受的。
5. `meta.nodes` 键 = `nodeMetaKey(docPath, blockId) = `${docPath}#${blockId}``。解析用 `parseNodeMetaKey` 以**最后一个 `#`** 分隔。
6. **已有块 ID 兼容**：任何合法 Obsidian 块 ID（`/^[A-Za-z0-9-]+$/`，如 `lingneng`）都视为 `blockId`；给这类节点加标签/关系时直接复用该键，**绝不**在行尾再追加 `^rl-xxxxxx`（一行两个 ID 会破坏 Obsidian 块解析）。
7. 插件生成的块 ID：`rl-` + 6 位 base36 小写（`[0-9a-z]`）；生成前对「当前文档全部 `collectBlockIds` ∪ 全库已知块 ID ∪ `meta.nodes` 键」查重，最多重试 64 次，仍冲突则抛错（由调用方转 `saveError`）。**不依赖时间戳**。
8. 块 ID 不自动删除：移除最后一个标签后仍保留块 ID；只有显式清理命令（清理未使用块 ID，第二阶段可选）才可移除。
9. **同一文档内重复块 ID（原生编辑器复制含 `^id` 的行等）**：
   - 解析时维护本文档 `seenBlockIds`：**首次出现**的节点保留 `blockId` 与 `uid = b:<blockId>`；后续重复节点分配 `uid = n<seq>`、`blockId = null`（不共享 meta 键、不合并索引），`source.dirty=false`，`rawLines` 原样保留（行尾 `^id` 仍在磁盘原文中，不立刻改写用户笔记）；
   - 解析结果 `warnings` 追加一条中文告警（如 `重复块 ID "lingneng"（第 2 次出现，行 N）：已降级为无块 ID 节点，原行保留`）；store 把各文档 `warnings` 汇总到 `state.warnings`（加载/重载时重置）；`LoreDocument.warnings` 同步保存；
   - 重复节点后续调用 `ensureBlockId` 时：因 raw 行尾已存在块 ID（`extractBlockId(rawBody).blockId !== null` 且与 `node.blockId` 不同），**必须**生成新 `rl-xxxxxx` 并置 `dirty=true`，由规范行写回（**替换**原重复 ID，而不是追加第二个 ID）；
   - 跨文档同名块 ID 合法（Obsidian 块 ID 作用域为文件）；`meta.nodes` 键含 docPath，不冲突。
   - 测试：`tests/markdown.test.ts` / `tests/store.test.ts` 用含两行 `^lingneng` 的 fixture 断言：仅首节点 `uid=b:lingneng`、第二节点 `blockId=null` 且 `warnings.length===1`、`byId` 保留两个节点；对第二节点 `setNodeTags` 后写回行为新 ID 且原行不再含重复 ID。

### 1.4 Markdown 解析 / 序列化规则

#### 1.4.1 行扫描与缩进

- `splitSourceLines(text)`：按 `/\r?\n/` 切分；`eol` 取首次出现的 `\r\n` 或 `\n`（无换行默认 `\n`）；`endsWithNewline = /\r?\n$/.test(text)`；`lines` 不包含「末尾换行产生的虚构空行」（即 `"a\n"` → `lines=['a']`、`endsWithNewline=true`；`"a"` → `['a']`、`false`）。`text === ''` → `lines=[]`。
- `expandIndentCols(ws, tabSize=4)`：空格 +1；Tab 停靠到下一个 `tabSize` 的倍数（`col = col + tabSize - (col % tabSize)`）。`\t    ` → 8；`\t        ` → 12；` \t` → 4。
- 行的分类**按以下优先级**（每行只归一类）：

| 顺序 | 类型 | 正则 / 判定 | 节点 `blockType` |
|---|---|---|---|
| 1 | 空行 | `/^\s*$/` | 不产生节点；累加下一个节点的 `blankBefore`，并中断 quote 合并 |
| 2 | 独立标题 | 零缩进 `/^(#{1,6})\s+(.*)$/` | `heading`（孤立 H1 被识别为标题时跳过） |
| 3 | 列表项 | `/^([ \t]*)[-*+](?:[ \t]+(.*)\|[ \t]*)$/` | `empty`（正文去块 ID 后为空）或 `bullet` |
| 4 | 独立图片 | 取出前导空白计算 `indentCols`，对剩余内容（`raw` 去掉前导空白）先做 `extractBlockId`，再整行匹配 `^!\[([^\]]*)\]\(([^)\s]+)\)$` 或 `^!\[\[([^\]]+)\]\]$`（图片行可带前导缩进与行尾块 ID） | `image` |
| 5 | 引用行 | `/^([ \t]*)>[ \t]?(.*)$/` | `quote` |
| 6 | 其它非空行 | 剩余所有行（可按缩进成为子节点；见下） | `text`（无标记的列表族节点） |

- 列表 / 引用 / 图片 / 裸文本的**缩进秩**均为 `rank = 1000 + indentCols`（裸文本只是没有列表标记，同样参与缩进秩）；标题的秩为 `level`（1-6）。
- 树构建沿用栈式 `popTo(rank)`：弹出所有 `rank >= 当前 rank` 的栈项，挂到栈顶。因此：
  - 标题是其后内容的容器；标题后缩进 0 的列表项（或裸文本行）是标题的直接子节点（`depth = 标题.depth + 1`）；缩进 2 是孙子；
  - 列表项的子节点缩进必须大于父节点（按列宽比较）；裸文本行同理，可作为其它节点的子节点，也可有子节点；
  - 独立图片行挂到**栈中最近一个缩进严格小于图片行缩进的节点**；不存在则成为根级图片节点（`depth=0`）。这复现了 `浮世地域集.md` 9 张图片的归属（107→101、128→127、138→129、148→139、158→149、168→159、188→179、198→189、209→199）。图片行**不压栈**，因此 image 永远是叶子（见 1.4.6 I4）。
- `text` 行**不是**根级分隔符：它按 `indentCols` 正常入树（例如 `# 标题` 后缩进 0 的裸文本是标题直接子节点；缩进 2 则是上一列表项的子节点）。规范序列化输出 `'  '.repeat(indentCols) + markdown`；解析器先判「零缩进标题」，带前导空白的 `# ...` 不会被当作标题，因此可无损往返。真实两篇笔记中 `texts === 0`。

#### 1.4.2 文档标题判定（`titleMode`，文档级持久状态）

标题判定**不是**每次解析重新统计的启发式（否则编辑会翻转标题、使标题行的块 ID/meta/关系悬空），而是文档级持久状态。`parseLoreMarkdown` 接受 `options.titleMode`：

| 模式 | 行为 |
|---|---|
| `'lone-h1'` | **首个独立 H1 行**（零缩进、匹配 `/^#\s+\S/` 的第一行，不限位置）作为文档标题：不进入节点树；`title = extractMarkdownTitle(该行)`；`titleLine = 原始整行`；`titleSource='h1'`。找不到任何 H1 时回退为 `'none'`（`title=null`、`titleSource='filename'`、返回 `titleMode:'none'`）。 |
| `'none'` | 所有 H1 都是根或子 `heading` 节点（`rawLevel=1`、`heading=1`）；`title = null`（store 回退 basename，`titleSource='filename'`）；`titleLine=null`。 |
| `'auto'`（仅 `parseLoreMarkdown` 的默认值；store 不得长期使用） | 兼容旧行为的首次探测：`isLoneH1 = hasLists && h1Count === 1 && /^#\s+\S/.test(firstNonEmpty)`；命中 → `'lone-h1'`，否则 → `'none'`。 |

**store 持久化规则**

1. 首次载入某文档（`meta.docs[docPath]?.titleMode` 缺失）：以 `'auto'` 解析，并把解析返回的 `titleMode` 写入 `meta.docs[docPath].titleMode`（随 `data.json` 保存）。
2. 此后每次解析（重载、外部修改、结构编辑后的自检重解析）都显式传入已持久化的 `titleMode`；增删列表行/H1 行不会隐式翻转模式。若持久化模式为 `'lone-h1'` 但解析返回 `'none'`（标题行被删除/不再有 H1），store 把 `meta.docs[docPath].titleMode` 更新为 `'none'`。
3. 仅显式动作 `store.setDocumentTitleMode(docPath, mode)`（见 3.3）允许翻转模式；转换必须满足 1.4.6 不变式，否则返回 false。
4. `createDocument` 写出的 `# <标题>\n` 文档在创建时显式登记 `titleMode:'none'`：其 H1 永远是节点，后续加子节点/列表不会翻转。
5. 例：`浮世地域集.md`（3 个 H1，auto）→ `titleMode='none'`，3 个根 heading 节点；`恋爱请在世界毁灭后.md`（1 个 H1 且首个非空行，auto）→ `titleMode='lone-h1'`，标题 `恋爱请在世界毁灭后`，10 个根 bullet 节点，无根 heading。`stats.h1Count` 统计所有独立 H1 行（含标题行）。

#### 1.4.3 列表项、块 ID、行内格式

- 列表项正文 `body = group2.trim()`（无 group2 时 `''`）。
- 若 `body` 以 `#{1,6}\s+` 开头：`heading = min(3, #数量)`，去掉该前缀（前缀不进入 `markdown`）。**列表内 `###` 仍写回为列表项前缀**，不得变成独立标题行。
- 再执行 `extractBlockId(body)`（见 1.3 / 模块 `block-id.ts`）得到 `inline` 与 `blockId`。
- `inline === ''`：`blockType = 'empty'`（保留空列表项时）；否则 `blockType='bullet'`。
- `markdown = inline`；`text = inlineMarkdownToText(markdown)`；`html = renderInlineMarkdown(markdown, options.inlineOptions)`；`images = extractImageRefs(markdown)`。
- 独立标题：对 `hm[2]` 执行 `extractBlockId` 得 `inline/blockId`；`rawLevel = #数量`；`heading = min(3, rawLevel)`；`markdown = inline`；`text/html/images` 同上派生。
- 裸文本行（`text`）：前导空白只用于计算 `indentCols`；对去前导空白后的内容执行 `extractBlockId` 得 `inline/blockId`；`markdown = inline`、`heading=0`、`rawLevel=null`、`text/html/images` 同上派生（`html` 用 `inlineOptions`）。因此 text 节点也可携带块 ID（行尾 `^id` 不进入正文）与 meta/关系；`source.rawLines` 保留原始缩进。
- 引用：同缩进且连续（中间无空行/无其它类型行）的 `>` 行合并为一个 `quote` 节点。每行取 `> ` 之后内容 `trim()`（保留行内 Markdown；行首多余空格按 trim 去除）；只在**最后一行**提取块 ID。`markdown = lines.join('\n')`；`text` 保留换行；`html` 把 `\n` 渲染为 `<br>`。空 `>` 行跳过并中断合并。未修改时 `rawLines` 原样保留，所以 42 行的 9 个前导空格只存在于 rawLine，不进入 `markdown`。
- 独立图片：
  - `![alt](url)` → `LoreImageRef { alt, target: url, embed: false, width: null, raw: '![alt](url)' }`
  - `![[target|300]]` → 末段为纯数字时作为 `width`，否则整段作为 `target`，`embed: true`；`alt: ''`、`raw` 原样。`target` 可含子路径（`附件/a.png`）与 `#` 子路径（保留原样，不拆）。
  - `markdown = raw`；`images = [ref]`；`text = alt || 文件名(去扩展名) || '图片'`；`html = renderInlineMarkdown(markdown, options.inlineOptions)`。
- **行内 Markdown ↔ HTML 映射**（`inline-markdown.ts` / `inline-dom.ts` 共用）：

| 语义 | Markdown 存储（规范写法） | 清洗后 DOM（展示） | 说明 |
|---|---|---|---|
| 粗体 | `**文字**`（读入兼容 `__`、`<span class="bold">`） | `<strong>` | `***x***` 为粗斜体 |
| 斜体 | `*文字*` | `<em>` | 孤立 `* ` 不配对（`浮世 103 行`）；`*` 首尾须为非空白/非 `*` |
| 粗斜体 | `***文字***` | `<strong><em>` | `浮世 2/371/373/527/791...` |
| 下划线 | `<u>文字</u>` | `<u>` | Markdown 无原生下划线 |
| 删除线 | `~~文字~~` | `<s>` | 工具栏 S |
| 字体颜色 | `<span style="color:#c0392b">文字</span>` | 同左（只允许 `color` / `background-color`） | 8 色见 `EDITOR_TEXT_COLORS`；清除颜色只去掉该属性 |
| 底色 | `<span style="background-color:#fff3a3">文字</span>` | 同左 | 6 色见 `EDITOR_HIGHLIGHT_COLORS` |
| 软换行 | `<br>` 或 `\n` | `<br>` | Shift+Enter |
| 外链 | `[label](https://...)` | `<a class="rl-external-link" href="<url>" target="_blank" rel="noopener noreferrer" data-md="[label](url)">label</a>` | 仅 `isSafeExternalUrl(url)`（`^https?://` 且 hostname 不为 `file`）渲染为 `<a>`；否则渲染不可点击原子 `<span class="rl-link is-unsupported" data-rl-link="1" data-md="[label](url)">label</span>`（无 `href`；点击由委托提示「不支持该链接协议」，**不打开**）。`http://file/...` 归入此类 |
| 外链图片 | `![alt](https://...)` | `<img class="rl-image" src alt data-md>` | 仅 `isSafeImageUrl(url)`（`https?://` 且 hostname 不为 `file`，或 `data:image/(png\|jpeg\|gif\|webp);base64,`）允许作为 `src`；否则无 `src` 显示占位 |
| 附件图片 | `![[file.png]]` / `![[file.png\|300]]` | `<img class="rl-image" data-embed="1" data-target data-md>` | `src` 由 `inlineOptions.resolveEmbed(target)` 解析（store 提供，值须通过 `isSafeImageUrl` 或 `isSafeResourceUrl` 才输出 `src`，否则无 `src` 展示占位）；宽度写入 `width` 属性 |
| 页链 | `[[笔记]]` / `[[笔记\|别名]]` | `<span class="rl-link" data-rl-link="1" data-md data-linkpath data-subpath contenteditable="false">` | 未解析加 `is-unresolved`；显示别名或目标名 |
| 块引用 | `[[笔记#^块ID\|别名]]` / `[[#^块ID\|别名]]` | 同上，`data-subpath="^块ID"` | 同笔记块引用 `linkpath=''` |
| 行内代码/数学 | 暂不特殊解析，按字面 | 文本 | `$1+1=2$` 原样 |

- **安全清洗白名单**（`sanitizeInlineHtml` / `cleanInlineHtml` **共用同一实现**）：
  - 允许标签：`strong, em, b, i, u, s, br, span, a, img`。
  - `span`：普通样式 span 仅允许 `style`（`color`/`background-color`，值为 `#hex`/`rgb()/rgba()`/命名色）与 `class`（仅允许 `rl-link`、`is-unresolved`、`is-unsupported` 的组合）。**当且仅当 `class` 含 `rl-link` 时**，额外允许 `data-rl-link="1"`、`data-md`、`data-linkpath`、`data-subpath`、`contenteditable="false"`；`data-md` 的值必须匹配 `^\[\[[^\[\]\n]+\]\]$`（双链）或 `^\[[^\]\n]+\]\([^)\s]+\)$`（`is-unsupported` 的 Markdown 链接原文），否则剥离该 span 的原子属性并降级为普通文本（保留文本内容）。
  - `a`：仅允许 `class="rl-external-link"`、`href`（必须 `isSafeExternalUrl`）、`target="_blank"`、`rel="noopener noreferrer"`、`data-md`（必须匹配 `^\[[^\]\n]+\]\([^)\s]+\)$` 且其中 URL 与 `href` 相同）、`contenteditable="false"`。
  - `img`：仅允许 `class="rl-image"`、`src`（必须 `isSafeImageUrl` 或 `isSafeResourceUrl`）、`alt`、`width`（正整数）、`data-md`、`data-embed="1"`、`data-target`、`contenteditable="false"`。
  - 删除所有未列出的属性（含全部 `on*`、`id`、`name`、`tabindex`）；删除 `script/iframe/object/embed/style/link/meta/form/input/svg` 等标签；拒绝 `javascript:`/`data:text/html`/`vbscript:` URL 与 CSS `url()`/`expression`/`@import`。
  - 原子识别：`cleanInlineHtml` 依赖白名单**保留**的 `span[data-rl-link="1"]` 与 `img.rl-image`，并为它们设置 `contenteditable="false"`；只有 `class` 而 `data-md` 不合法的伪造 span 仍被清洗为普通 span（不视为原子，`serializeInlineDom` 输出其文本）。
  - **必须测试**：`sanitizeInlineHtml(renderInlineMarkdown('[[大静默|静默]]'))` 保留 `data-rl-link`/`data-md`/`data-linkpath`/`data-subpath`/`contenteditable="false"`；`cleanInlineHtml(renderInlineMarkdown('[[大静默|静默]]'))` 保留同一组属性，再经 `serializeInlineDom` 还原为 `[[大静默|静默]]`；`<span class="rl-link" data-md="<img onerror=alert(1)>">` 的原子属性被剥离；`renderInlineMarkdown('[3](http://file/x.md)')` 不产生 `<a>`、不产生 `href`。**禁止直接 `v-html` 未清洗内容**。

#### 1.4.4 序列化规则（`markdown-serialize.ts`）

- **`preserveRaw`（默认 true）**：按 DFS 遍历树输出（标题 `titleLine` 若存在先输出）：
  - 每个节点先输出 `source.blankBefore` 个空行（保留空行）；再输出节点行：
    - `!dirty && rawLines.length > 0` → 原样输出 `rawLines`（多行 quote 逐行输出）；
    - 否则 → 规范行。
  - 全部节点输出完后输出 `trailingBlankLines`（默认 `doc.source.trailingBlankLines`）个空行；`finalNewline` 默认 `doc.source.endsWithNewline`。
  - 不修改任何节点时，输出必须与 `doc.source.text` **字节级一致**（两篇真实笔记的验收项）。
- **规范行**（`serializeLoreNodeLine(node, indentCols)`，`indentCols = 2 * 非 heading 祖先数量`）——序列化器按 1.4.6 内容不变式（I6）实现，并对 `empty` 做防线：
  - `bullet`：`' '.repeat(indentCols) + '- ' + (heading ? '#'.repeat(heading) + ' ' : '') + markdown + idSuffix`；`markdown.trim() === ''` 时按空项输出 `indent + '-'`（有 id 时 `- ^id`）。
  - `empty`：**若 `markdown.trim()` 非空则按 `bullet` 输出正文**（`indent + '- ' + markdown + idSuffix`，防线；正常流程 store 已把非空 empty 归一为 bullet）；否则 `indent + '-'`（有块 ID 时 `indent + '- ^id'`，**不得**丢弃非空正文）。
  - `heading`：`'#'.repeat(rawLevel ?? Math.max(1, heading)) + ' ' + markdown + idSuffix`（独立标题零缩进；markdown 非空由 I6 保证）。
  - `quote`：`markdown.split('\n')` 每行 `indent + '> ' + line`，`idSuffix` 加在最后一行行尾（各行非空且已 trim 由 I6 保证）。
  - `image`：`indent + markdown + idSuffix`。
  - `text`：`' '.repeat(indentCols) + markdown + idSuffix`（与列表族同缩进规则；裸文本行按缩进归父；markdown 非空、不以行首块语法开头由 I6 保证，否则重解析会被分类成 heading/list/quote/image）。
  - `idSuffix = blockId ? ' ^' + blockId : ''`（`markdown` 为空时用 `'^' + blockId` 避免多空格）。
  - **禁止**在 `serializeLoreDocument` 中自动修复或丢弃内容：内容不合法应在上游（store 的 `updateNodeMarkdown/mergeNodes/splitNode` 与写回前 `validateLoreTreeInvariants`）被拒绝。
- **规范缩进**：`indentCols = 2 × 祖先中 `blockType !== 'heading'` 的数量`。因此标题的子节点从 0 缩进开始，列表根节点 0、其子级 2、孙级 4……；与解析的 rank 规则一致。
- **`preserveRaw=false`（整篇规范化）**：所有节点走规范行；空行策略：除第一个输出节点外，每个根 `heading` 节点前输出 1 个空行，其余空行不输出；`trailingBlankLines=0`；`finalNewline` 默认 `true`；`titleLine` 原样输出（若存在）。不默认启用；仅用户显式触发或测试使用。
- **局部重排**：当结构操作移动节点但规范缩进未变时，节点可保留 `rawLines`（只改变输出顺序）；若规范缩进变化，store 置 `dirty=true` 但**保留 `markdown` 原文**，规范行只重写缩进/标记（不重排行内格式）。
- **子树 Markdown**（复制/剪切/纯文本粘贴）：`serializeNodeSubtreeMarkdown` 用规范行（相对缩进从 `baseIndentCols` 开始），`stripBlockIds` 默认 true；`serializeClipboardMarkdown(index, uids)` 拼接多个子树（每个根之间不插空行）。
- `doc.titleLine` 存在时必须输出；`doc.titleLine` 为 null 时普通节点照常输出。新建文档（`createDocument`）内容为 `# <清洗后标题>\n`，并在 `meta.docs[docPath]` 登记 `titleMode:'none'`，因此其 H1 永远是根 heading 节点（后续加列表也不会变成标题行，见 1.4.2）。
- **序列化前断言**：`serializeLoreDocument` 不做自动修复；store 在每次排队写回前必须对内存树运行 `validateLoreTreeInvariants(doc.nodes)`，非空则中止写回并置 `saveError`（最后一道防线，见 1.4.6 与 7.1）。

#### 1.4.5 导入（`parseLoreImport`）与外部链接

- `format: 'md'`：**固定调用 `parseLoreMarkdown(text, { titleMode: 'none', keepEmptyItems: true, tabSize, docPath: '' })`**（`titleMode:'none'`：任何 H1 都作为 heading 节点保留，**绝不**把首 H1 当标题吞掉）；取全部 `nodes`（含所有 H1/H2… 根）；**剥离所有块 ID**（`blockId=null`、`uid` 重排为 `n1…`，`parentId` 同步重映射）；所有节点 `source = { lineStart:-1, lineEnd:-1, rawLines:[], blankBefore:0, dirty:true }`；`title`/`titleLine` 不返回。
- `format: 'txt'`：按 `/\r?\n/` 切分，非空行 `trim()` 各生成一个根 `bullet` 节点（`markdown=line`、`heading=0`、无块 ID）；空行忽略。
- 导入结果由 store 插入到目标位置（`importMarkdown` / `pasteClipboard` / `pastePlainText`），不携带元数据/关系；含 heading 的落点/降级策略见 1.4.6 与 3.3「导入/粘贴落点」。
- `parseLoreImport` 的返回节点本身必须满足内容不变式 I6（`parseLoreMarkdown` 的正常行分类天然满足）。`format:'txt'`：每行 trim 后作为 bullet 的 `markdown`；若该行以 `#{1,6}\s` 开头则解析为 `heading = min(3, #数量)` 并剥离前缀（避免 `- # x` 被重解析成 heading 前缀）；空行跳过。

#### 1.4.6 可表达树不变式（根森林 / 标题 / 图片 / 行内容 I6）与结构动作落点

Markdown 秩规则（标题秩 1–6 < 列表族 1000+indent）决定了**并非任意树都能在规范序列化后被原样重解析**（例如根级非 heading 节点出现在 heading 之后会被解析为该 heading 的子节点；heading 被缩进到 bullet 下会零缩进输出并弹回上级）。因此定义如下不变式，由 `tree.ts::validateLoreTreeInvariants(nodes)` 校验（返回 `LoreTreeInvariantViolation[]`，空数组表示可表达；`isRepresentableTree(nodes)` 为 `length === 0`）：

| 编号 | 名称 | 规则 |
|---|---|---|
| I1 | 标题父级 | `blockType==='heading'` 的节点：`parentId` 必须为 `null` 或另一个 `heading`；`rawLevel ∈ 1..6`；父为 heading 时 `parent.rawLevel < node.rawLevel`。 |
| I2 | 标题后缀 | 对任一父节点（含虚拟根）：按 `sortOrder` 排序的子节点中，`heading` 子节点必须构成**后缀**——一旦出现 heading 子节点，其后不得再出现非 heading 子节点。根级含义：根森林中**所有非 heading 根节点必须位于所有根 heading 节点之前**（根 heading 之后缩进 0 的列表项会被解析为该 heading 的子节点，而不是根）。 |
| I3 | 标题兄弟层级不增 | 同一父节点下相邻的 heading 兄弟，后者 `rawLevel <= 前者.rawLevel`（否则后一个会被解析为前一个的子节点）。 |
| I4 | 图片是叶子 | `blockType==='image'` 的节点不能有子节点（图片行不压栈，其后的缩进项会挂到图片的父节点）。 |
| I5 | 连通 / 无环 / uid 唯一 | 每个节点从根可达且恰好访问一次（`cycle`）；`uid` 不重复（`duplicate-uid`）；`parentId` 指向存在的节点（`missing-parent`）；无环。 |
| I6a | empty / bullet 内容 | `empty`：`markdown.trim() === ''` 且 `heading === 0`；`bullet`：`markdown.trim() !== ''` 且 `markdown === markdown.trim()`。违反：`empty-content` / `empty-heading`。 |
| I6b | bullet 标题前缀歧义 | `bullet` 且 `heading === 0` 时 `markdown` 不得匹配 `/^#{1,6}\s/`（否则 `- # x` 会被重解析为 heading=1 且丢掉 `# ` 前缀）。违反：`bullet-heading`。 |
| I6c | text 行分类 | `text`：`markdown` 非空且已 trim；不得匹配 `/^#{1,6}\s/`、`/^[-*+](?:[ \t]|$)/`、`/^>/`、整行图片 `^!\[[^\]]*\]\([^)\s]+\)$` 或 `^!\[\[([^\]]+)\]\]$`（否则重解析会变成 heading/bullet/quote/image）。`heading=0`、`rawLevel=null`。违反：`text-line`。 |
| I6d | quote 行分类 | `quote`：`markdown` 非空；按 `\n` 切分的每一行都非空且已 trim（解析器逐行 trim 并跳过空 `>` 行；空 quote 会把子节点改挂）。违反：`quote-empty`。 |
| I6e | heading 内容 | `heading`：`markdown` 非空且已 trim；`rawLevel ∈ 1..6`；`heading = min(3, rawLevel)`。违反：`heading-content` / `heading-level`。 |
| I6f | image 语法 | `image`：`markdown` 是完整合法的图片写法（`parseInlineImage(markdown)` 非空且其 `raw === markdown`，并与 `images[0]` 一致）；`heading=0`、`rawLevel=null`。违反：`image-syntax`。 |
| I6g | 块 ID 后缀 | 任意节点的 `markdown` 不得以可被 `extractBlockId` 识别的 ` ^id` 结尾（块 ID 只经 `node.blockId` / 行尾 idSuffix 表达，否则重解析会把末尾当块 ID 抽走）。违反：`block-id-suffix`。 |

> I6 的实现位于 `markdown-parse.ts::validateLoreNodeContent(node)`（供 store 的 `updateNodeMarkdown/mergeNodes/splitNode` 单节点调用）；`tree.ts::validateLoreTreeInvariants` 先校验 I1–I5，再对每个节点调用 `validateLoreNodeContent` 合并违规列表。

**充分性**：当树满足 I1–I5 **与 I6**、同级按 `sortOrder` 升序、非 heading 节点按 `2 × 非 heading 祖先数` 缩进输出时，`parseLoreMarkdown(serializeLoreDocument(doc, { preserveRaw:false }))` 重建的 `parentId / 顺序 / blockType / heading / markdown / blockId` 与内存树一致；`preserveRaw:true` 时未修改节点保留原始行，修改/新建节点按规范行输出，同样一致。

**为什么必须强制（典型非法位置）**

- `# 现实模版` 的子节点 `长明共和国` 若被 `outdent` 到根级，会序列化为紧跟 `# 现实模版` 的零缩进 `- 长明共和国`，重解析仍挂回 `现实模版` 且排到末尾 → **父节点是 heading 的节点不可 outdent**。
- 在 `# 设定` 之后的文档末尾 `addRoot` / `importMarkdown(null)` / `createLinkedNode` 写出的零缩进项会被解析为 `设定` 的子节点 → 根级末尾追加统一改为落入最后一个根 heading 的末尾子树（`resolveDocumentAppendParent`）。
- 把 heading `indent` 到 bullet 下会零缩进输出并重解析回根/上级 heading 子节点 → **heading 不可 indent/outdent**；移动 heading 必须仍满足 I1/I3。
- heading 已有 heading 子节点时再追加非 heading 兄弟/子节点，会被解析进最后一个 heading → **末尾子节点落点沿最后的 heading 子链下钻**（`resolveLastChildTarget`）；以 heading 为目标的 `after` 改为插入为其首个子节点。
- 在 heading 之后、已有 heading 兄弟之后再插入非 heading 兄弟（`before` heading 且前面已有 heading 兄弟）→ 候选树违反 I2，动作返回 null。
- 清空 `empty` 节点内容后仍写 `-` 会丢字 / 清空 `quote`/`text` 会写出空行导致节点消失 / `bullet` 输入 `# x` 或 `text` 输入 `- x` 会改变行分类 → 由 I6 与 store 归一/拒绝规则保证：`empty↔bullet` 自动互转；`quote` 行 trim/去空行；`text`/`quote`/`heading` 归一后为空或命中行首语法则拒绝；`image` 不可作为合并/拆分目标。

**统一校验流程（所有结构动作）**

```
candidate = clone(doc.nodes)
→ 按动作语义 + 落点修正生成候选树（不修改 doc）
→ violations = validateLoreTreeInvariants(candidate)
→ violations.length === 0 ? 提交（checkpoint 历史 → 替换节点/重排 → 重建索引/搜索/反向链接 → 排队写回）
                          : 放弃并返回 null / false / []（无副作用）
```

**落点辅助（`tree.ts`）**

- `resolveLastChildTarget(index, parentUid)`：从 `parentUid` 起，若其最后一个子节点是 `heading` 则进入该 heading，重复直到最后子节点不是 heading（或无子节点）；返回最终 uid。用于 `addChild`、`addNode` 的 `inside/last-child`、`pasteClipboard/pastePlainText` 的 `inside/last-child`、`importMarkdown` 的 `targetUid` 非空、`moveNode(mode='inside')`（源非 heading）、`createLinkedNode(parentUid 非空)`。
- `resolveDocumentAppendParent(index)`：若最后一个根节点是 `heading` → `resolveLastChildTarget(index, lastRoot.uid)`；否则返回 `null`（根级末尾）。用于 `addRoot`、`addNode` 的 `parentUid:null` 或 `targetUid:null`、`pasteClipboard/pastePlainText(targetUid:null)`、`importMarkdown(targetUid:null)`、`createLinkedNode(parentUid 缺省 null)`。
- 首个子节点插入（heading 目标 `after`、`splitNode(heading)`）直接放入目标 `children` 首位并重排 `sortOrder`，不另设辅助函数。

**回归要求**：`tests/tree.test.ts` / `tests/move.test.ts` 必须包含 `parse → 结构动作 → serialize → parse` 等价性用例（使用浮世 fixture），至少覆盖：对 H1 直接子节点 `outdentNode` 返回 false；`addRoot` 落入最后 heading 子树；`indentNode(浮世 heading)` 返回 false；`moveNode` 把 heading 移入 bullet 返回 false；`splitNode(浮世 heading)` 成为首个子节点；并断言重解析后的 `parentId`/兄弟顺序与内存树一致。

### 1.5 `data.json` 结构（v1）

```ts
interface LorePluginData {
  version: 1
  settings: LoreSettings   // 见 src/settings.ts
  meta: LoreMeta           // 见下
  ui: LoreUiState          // 见 1.7
}

interface LoreMeta {
  nodes: Record<string, LoreNodeMeta>        // 键：`${docPath}#${blockId}`
  tagMeta: Record<string, LoreTagMetaEntry | number>  // 新写一律对象；读取兼容旧数字
  relations: LoreRelation[]
  docs?: Record<string, LoreDocMeta>         // 键 = docPath；目前保存 titleMode
  orphans?: {
    nodes: Record<string, { value: LoreNodeMeta; deletedAt: number }>
    relations: Record<string, { value: LoreRelation; deletedAt: number }>
    docs?: Record<string, { value: LoreDocMeta; deletedAt: number }>
  }
}

interface LoreDocMeta {
  titleMode?: 'lone-h1' | 'none'   // 文档标题模式（见 1.4.2）；首次加载探测后持久化
}

interface LoreNodeMeta {
  tags?: string[]                  // 去重、≤12 个、每个 ≤20 字
  weight?: EntryWeight | null      // 显式权重；null/缺省 = 跟随标签推导
  heading?: 0 | 1 | 2 | 3          // 兼容缓存；读取时忽略（Markdown 为真源）
  kind?: LoreKindId | null         // 领域分类覆盖
  imageUi?: Record<string, { hidden?: boolean; width?: number | null }>  // 键 = 图片 raw 或 target
}

interface LoreTagMetaEntry { weight: EntryWeight; createdAt: number } // createdAt = 毫秒时间戳
```

完整示例（含真实笔记场景）：

```json
{
  "version": 1,
  "settings": {
    "settingsFolder": "设定",
    "attachmentFolder": "",
    "backupFolder": "backups",
    "backupEnabled": true,
    "tabSize": 4,
    "keepEmptyItems": true,
    "autosaveDelay": 350,
    "historyLimit": 60,
    "defaultView": "write",
    "defaultTreeDirection": "single",
    "defaultTreeEdgeStyle": "elbow",
    "maxImageBytes": 10485760
  },
  "meta": {
    "nodes": {
      "设定/浮世地域集.md#lingneng": {
        "tags": ["能力", "体系"],
        "weight": "key"
      },
      "设定/浮世地域集.md#rl-a1b2c3": {
        "tags": ["国家", "核心势力"],
        "weight": "core",
        "heading": 0,
        "kind": "faction",
        "imageUi": {
          "![image-1](https://api2.mubu.com/v3/document_image/xxx.png)": { "hidden": false, "width": 320 }
        }
      }
    },
    "tagMeta": {
      "核心势力": { "weight": "key", "createdAt": 1760000000000 },
      "体系": 1760000000001
    },
    "docs": {
      "设定/浮世地域集.md": { "titleMode": "none" },
      "设定/恋爱请在世界毁灭后.md": { "titleMode": "lone-h1" }
    },
    "relations": [
      {
        "id": "rel_a1b2c3d4",
        "from": { "kind": "node", "docPath": "设定/浮世地域集.md", "blockId": "rl-a1b2c3" },
        "to": { "kind": "note", "path": "人物/某角色.md" },
        "label": "控制",
        "reverseLabel": "被控制",
        "description": "国家层面的实际掌控者",
        "createdAt": 1760000000002
      },
      {
        "id": "rel_e5f6g7h8",
        "from": { "kind": "set", "docPath": "设定/浮世地域集.md" },
        "to": { "kind": "set", "docPath": "设定/恋爱请在世界毁灭后.md" },
        "label": "关联",
        "reverseLabel": "",
        "description": "同一世界观下的短篇"
      }
    ],
    "orphans": { "nodes": {}, "relations": {}, "docs": {} }
  },
  "ui": {
    "view": "write",
    "activeDocPath": "设定/浮世地域集.md",
    "activeBlockId": "lingneng",
    "activeWeakKey": null,
    "scope": "all",
    "navFold": [],
    "folded": { "设定/浮世地域集.md": ["b:lingneng", "w:3f9a2c1b"] },
    "widths": { "nav": 220, "list": 300, "detail": 348 },
    "navClosed": false,
    "listClosed": false,
    "detailClosed": false,
    "treeDirection": "single",
    "treeEdgeStyle": "elbow",
    "query": "",
    "linksOpen": false,
    "referenceTab": "backlinks",
    "positions": { "设定/浮世地域集.md": { "scrollTop": 0, "anchorBlockId": "lingneng" } },
    "mapViews": { "设定/浮世地域集.md": { "zoom": 1, "panX": 0, "panY": 0 } },
    "historyBack": [],
    "historyForward": []
  }
}
```

**版本与兼容规则**

- `version` 缺失或 `null` → 视为 1；`version > 1` → 抛出 `LoreDataVersionError`，store 置 `status:'error'`、**只读不写**（避免覆盖新版本数据）。
- `tagMeta` 值可为数字（旧格式 `createdAt`）；`normalizeMeta` 读取时升级为 `{ weight: 'standard', createdAt: n }`，保存时统一写对象。
- `meta.nodes` 中无法解析的脏条目：丢弃并记录 warning；`tags` 经 `sanitizeNodeTags`；`weight` 非法 → `null`；`kind` 非 `KINDS` 键 → `null`。
- `relations` 中端点非法/缺少 `id` 的条目丢弃并 warning；保留的 `id` 冲突时重新生成。
- `meta.docs`：只保留键为字符串、`titleMode ∈ {'lone-h1','none'}` 的条目；非法条目丢弃（下次加载会按 `'auto'` 首次探测并重新持久化）。`meta.docs` 缺失不影响旧数据读取。
- `meta.orphans.docs` 可选：文件删除时把该文档的 `LoreDocMeta` 移入，格式同 `orphans.nodes`。
- `data.json` 位于 `.obsidian/plugins/reverie-lore/data.json`（`adapter.loadPluginData/savePluginData`），**不**写入仓库笔记目录。

### 1.6 关系模型（端点 / 去重 / 方向 / 级联）

**端点（`LoreRelationEndpoint`）**

| kind | 形状 | 语义 | 必须条件 |
|---|---|---|---|
| `node` | `{ kind:'node', docPath, blockId }` | 设定节点（含 H1 根分区） | `docPath` 是已加载设定笔记；节点存在且有块 ID |
| `set` | `{ kind:'set', docPath }` | 设定集（整篇设定笔记） | `docPath` 是已加载设定笔记 |
| `note` | `{ kind:'note', path }` | 仓库任意 Markdown 笔记（人物等） | `path` 以 `.md` 结尾且 `adapter.exists(path)` |

**关系记录**：`{ id, from, to, label, reverseLabel?, description?, color?, createdAt? }`。`id = 'rel_' + 8 位 base36`（`createRelationId`）。

**规则**

- **单向存储、双向展示**：`from -> to` 展示 `label`；在 `to` 一侧展示 `reverseLabel || label`。不自动创建反向记录。
- **清洗**：`label` trim + 合并空白，长度 1..24（空/超长拒绝）；`reverseLabel` trim，可为空，≤24；`description` trim，≤240。
- **禁止自连**：`sameEndpoint(from, to) === true` 拒绝。
- **去重**：存在 `r.id !== ignoreId && sameEndpoint(r.from, from) && sameEndpoint(r.to, to) && r.label.trim() === normalized.label` 时拒绝（同向同标签同端点）。反向同标签不视为重复。
- **颜色/图标**：`color = relation.color || relColor(label)`（`tagColor` 同款 hash）；`icon = relIconFor(label)`（预设 5 种，未知回落 `link`）。
- **端点相等**：`node:${docPath}#${blockId}` / `set:${docPath}` / `note:${path}`；`set(docPath)` 与 `note(path)` 不互相等于（即使指向同一文件）。
- **展示顺序**：出向（`from` 为当前端点）在前，入向在后，各自保持 `meta.relations` 数组顺序；入向 `label = r.reverseLabel || r.label`；对端标题见 `relations.ts::relationsOf`。
- **级联删除**：`deleteNode(docPath, uid)` 删除节点子树时，移除所有「端点 blockId 属于被删节点集合」的关系，并移除对应 `meta.nodes` 键；`ui.folded[docPath]` 中相关 UI 键一并移除；历史快照保存三者，`undo(docPath)` 恢复。
- **节点合并**：`mergeNodes(source → target)` 时把以 `source.blockId` 为端点的关系改指 `target.blockId`，随后按（from,to,label）去重；`target` 无块 ID 时必须先生成（同步生成，行写入排队）。
- **重命名**：`remapDocRelations(relations, oldPath, newPath)` 迁移 `node` / `set` 的 `docPath` 与 `note` 的 `path`（若为旧路径）；`meta.nodes` 键前缀迁移；`ui` 各映射迁移。
- **外部删除 / 失效**：外部删除笔记 → 相关节点 meta 移入 `meta.orphans.nodes`（键仍 `oldDocPath#blockId`），相关关系移入 `meta.orphans.relations`；外部删除节点行（未通过插件）→ 其 `meta.nodes` 键保留为 dangling，关系保留并展示 `resolved:false`（失效目标）；`cleanupOrphanData()` 清理 dangling 关系并清空 `orphans`。

### 1.7 UI 状态字段（`ui`）与默认值

| 字段 | 默认 | 说明 |
|---|---|---|
| `view` | `settings.defaultView`（`'write'`） | 三视图：`write` 节点大纲 / `detail` 阅读视图 / `map` 层级导图 |
| `activeDocPath` / `activeBlockId` / `activeWeakKey` | `null` | 恢复激活节点：`activeBlockId` 优先 → `activeWeakKey` → 文档首个根节点 |
| `scope` | `'all'` | `'all'` 全部设定集 / `'set'` 当前设定集 |
| `navFold` | `[]` | **导航树折叠项**：`docPath`（整篇收起）或 `${docPath}#${uiKey}`（收起某节点）；镜像为 `state.navFoldKeys`；由 `toggleNavDocFold/toggleNavNodeFold/.../collapseNavUnrelated` 读写，与 `folded` 独立 |
| `folded` | `{}` | **大纲/导图折叠**：`docPath -> uiKey[]`（`b:<blockId>` / `w:<hash>`）；加载时解析为 `state.foldedByDoc` 与 `state.foldedUids`（活动文档）；由 `toggleFold/foldAll/foldToLevel/...`（均带 docPath）读写 |
| `widths` | `{ nav: 220, list: 300, detail: 348 }` | 经 `clampWidth` 夹紧；范围见 `lore-layout.ts` |
| `navClosed` / `listClosed` / `detailClosed` | `false` | 列收起为 40px 细轨（`RAIL_W`） |
| `treeDirection` | `settings.defaultTreeDirection` | `'single' \| 'double'` |
| `treeEdgeStyle` | `settings.defaultTreeEdgeStyle` | `'elbow' \| 'curve'` |
| `query` | `''` | 目录 / 整库检索词（重开恢复） |
| `linksOpen` | `false` | 链接与引用面板展开 |
| `referenceTab` | `'backlinks'` | `'backlinks' \| 'toc' \| 'relations'` |
| `positions` | `{}` | `docPath -> { scrollTop, scrollLeft?, anchorBlockId? }` |
| `mapViews` | `{}` | `docPath -> { zoom, panX, panY }` |
| `historyBack` / `historyForward` | `[]` | 后退 / 前进栈（`LoreNavigationLocation[]`，上限 50） |

### 1.8 历史快照

```ts
interface LoreHistorySnapshot {
  nodes: LoreNode[]                       // 该文档全部节点深拷贝（含 source）
  meta: {                                 // 仅影响该文档的元数据（**不含 tagMeta**）
    nodes: Record<string, LoreNodeMeta>   // key 以 `${docPath}#` 开头
    relations: LoreRelation[]             // 端点为该文档（node/set docPath 或 note path）的关系
  }
  activeUid: string | null
  selectedUids: string[]
  label?: string
}
```

- 每篇文档独立历史：`{ past, future, group, at }`；`past` 上限 `settings.historyLimit`（默认 60）。
- **语义**：`checkpointLore(history, snapshotBefore, { group, at })` 在**变更前**压入当前状态；`stepLoreHistory(history, current, direction)` 弹出 `past`（undo）或 `future`（redo），把 `current` 压入另一侧，返回要恢复的快照；`group` 清空。
- 文本输入：`group = 'text:' + docPath + ':' + uid`，距上次 `at` ≤ 1200ms 且 group 相同则不重复压栈（合并）。
- **可撤销范围（group 均为 null，每步独立）**：
  - 结构编辑（add/split/move/indent/outdent/delete/merge/paste/duplicate/setHeading/标题模式转换等）；
  - 文本更新 `updateNodeMarkdown`（group=`text:${docPath}:${uid}`，默认 1.2s 合并；`options.group:null` 独立）；
  - 元数据 `setNodeTags` / `setNodeWeight` / `setNodeKind` / `setNodeImageUi`；
  - 关系 `addRelation` / `removeRelation` / `updateRelation`（归属文档规则见 3.3「关系历史归属」）；
  - 链接插入 `insertLink` / `createLinkedNode`（记录在 `sourceDocPath` 文档历史）。
- **`ensureBlockId` 与快照顺序（固定）**：先 `await ensureBlockId` 完成（含写回/落盘与 rawLines 追加），**然后**采集 `snapshotBefore`（此时已包含新生成的块 ID / dirty 状态）并 `checkpointLore`，**再**写入标签/权重/分类/关系。因此 `undo` 回退标签/关系时**不会删除块 ID**（与 7.6 P6「绝不删除块 ID」一致）；若节点原本已有块 ID 则直接采集快照后修改。
- **不进入历史**：`createTag` / `setTagWeight`（全局标签池；文档 undo 不恢复 `tagMeta`，避免跨文档回滚他人的标签池修改）、`cleanupOrphanData`、`setNodeImageUi` 的缓存刷新（`refreshEmbeds` 只改 html）、UI/折叠/浮层状态。`meta.docs` 的首次 `titleMode` 探测亦不进历史。
- 恢复时：节点树替换、文档相关 `meta.nodes` 与涉及该文档端点的 `relations` 合并回 `meta`（先移除当前文档相关键，再写入快照值；**不触碰 `tagMeta` 与 `meta.docs`**）、`activeUid`/selection 恢复（uid 在快照中存在则用，否则回退解析）；所有恢复的节点 `source.dirty = true`（只保留 `source.rawLines` 已不可信；按当前树重写 Markdown），并触发写回。**恢复后块 ID/元数据/关系与删除前完全一致**。

---

## ② 核心模块清单与精确导出签名

### 2.0 通用约定

- **依赖方向**：`constants.ts` / `hash.ts` ← `types.ts` ← 所有 core 模块 ← `store` ← `view` ← `main.ts`。core 模块**禁止** import `obsidian` / `vue` / `electron` / DOM（`inline-dom.ts` 例外：只操作传入的 DOM，不 import 框架）。`store` 只依赖 core 与 `VaultAdapter`；`view` 只依赖 core 类型 + `LoreStore` 接口 + `lore-context.ts`。
- 纯函数优先；不读全局状态、不改入参（除明确标注 in-place 的 `applyLoreMovePlan` / `checkpointLore`）。
- 所有导出必须显式标注类型；`strict` 下通过 `vue-tsc`。
- 签名中 `LoreNodeUid` 等价于 `string`。

### 2.1 架构师已实现（冻结）

- `src/core/constants.ts`：所有常量（`LORE_DATA_VERSION=1`、`RL_BLOCK_ID_PREFIX='rl-'`、`RL_BLOCK_ID_LENGTH=6`、`META_KEY_SEP='#'`、`DEFAULT_TAB_SIZE=4`、`AUTOSAVE_DEBOUNCE_MS=350`、`DATA_SAVE_DEBOUNCE_MS=200`、`HISTORY_LIMIT=60`、`HISTORY_TEXT_GROUP_MS=1200`、`MAX_TAGS_PER_NODE=12`、`MAX_TAG_LENGTH=20`、`MAX_RELATION_LABEL_LENGTH=24`、`MAX_RELATION_DESCRIPTION_LENGTH=240`、`RELATION_TITLE_MAX_LENGTH=40`、`BACKLINK_EXCERPT_MAX_LENGTH=160`、`BACKLINK_SOURCE_MAX_LENGTH=120`、`SUMMARY_TEXT_MAX_LENGTH=90`、`NAV_HISTORY_LIMIT=50`、`MAX_IMAGE_BYTES=10MB`、`IMAGE_EXTS`、`DEFAULT_IMAGE_WIDTH=240`、`EDITOR_TEXT_COLORS`（8 色）、`EDITOR_HIGHLIGHT_COLORS`（6 色）、设置默认值与合法范围）。
- `src/core/hash.ts`：`fnv1a32`, `hashText`, `shortHash`（已实现，FNV-1a 与桌面端同种子）。
- `src/core/types.ts`、`src/core/contracts.ts`：所有数据模型、入参/结果类型、`VaultAdapter`、`LoreStoreState`、`LoreStore`、`CreateLoreStoreOptions`。
- `src/settings.ts`：`LoreSettings`、`DEFAULT_SETTINGS`、`normalizeSettings`、`extractSettings`。

### 2.2 Markdown 线（owner: `markdown`）

#### `src/core/block-id.ts`

```ts
export function createBlockId(existing?: Iterable<string>, random?: () => number): string
export function isValidBlockId(id: string | null | undefined): boolean
export function isGeneratedBlockId(id: string | null | undefined): boolean
export function extractBlockId(content: string): { inline: string; blockId: string | null }
export function appendBlockId(inline: string, blockId: string | null | undefined): string
export function collectBlockIds(text: string): Set<string>
export function nodeMetaKey(docPath: string, blockId: string): string
export function parseNodeMetaKey(key: string): { docPath: string; blockId: string } | null
export function weakNodeKey(pathIndex: readonly number[], plainText: string): string
export function nodeUiKey(node: Pick<LoreNode, 'blockId' | 'text'>, pathIndex: readonly number[]): string
export function parseUiKey(key: string): { kind: 'b' | 'w'; value: string } | null
```

- `createBlockId`：`'rl-' + 6 位 [0-9a-z]`；与 `existing` 冲突重试（≤64 次），耗尽抛 `Error('无法生成唯一块 ID')`。`random` 默认 `Math.random`。
- `isValidBlockId`：`/^[A-Za-z0-9-]+$/`。`isGeneratedBlockId`：`/^rl-[0-9a-z]{6}$/`。
- `extractBlockId(content)`：对 `content.replace(/\s+$/,'')` 匹配 `/(?:^|\s)\^([A-Za-z0-9-]+)$/`；命中时 `inline = 前段.trim()`、`blockId = 捕获组`；未命中 `inline = content.trim()`、`blockId=null`。只认最后一个合法 ID；`^` 前必须有空白；`foo^bar` 不算。
- `appendBlockId(inline, blockId)`：`blockId` 为空 → `inline`；`inline` 为空 → `'^' + blockId`；否则 `${inline} ^${blockId}`。
- `collectBlockIds(text)`：逐行 `extractBlockId(line)` 收集所有非空块 ID（用于查重；不要求行是合法节点）。
- `nodeMetaKey`：`${docPath}#${blockId}`；`parseNodeMetaKey`：从最后一个 `#` 切分（`#` 在首位或末尾非法 → null）。
- `weakNodeKey`：`'w:' + hashText(pathIndex.join('.') + '|' + plainText)`；`nodeUiKey`：`node.blockId ? 'b:' + node.blockId : weakNodeKey(...)`；`parseUiKey`：`b:`/`w:` 前缀解析，其它返回 null。

#### `src/core/inline-markdown.ts`

```ts
// InlineRenderOptions 定义在 types.ts（ParseLoreMarkdownOptions 也要引用），本模块原样再导出
export type { InlineRenderOptions } from './types'
export function escapeHtml(text: string): string
export function isSafeExternalUrl(url: string): boolean      // ^https?:// 且 hostname !== 'file'（http://file/... 返回 false）
export function isSafeImageUrl(url: string): boolean         // (^https?:// 且 hostname !== 'file') 或 ^data:image/(png|jpeg|gif|webp);base64,
export function isSafeResourceUrl(url: string): boolean      // 宿主资源 URL：^app:// 或 ^capacitor:// 或 ^https?://(localhost|127.0.0.1)(:\d+)?/_capacitor_file_/
export function renderInlineMarkdown(markdown: string, options?: InlineRenderOptions): string
export function inlineMarkdownToText(markdown: string): string
export function sanitizeInlineHtml(html: string): string
export function normalizeInlineMarkdown(markdown: string): string
export function parseInlineImage(raw: string): LoreImageRef | null
export function extractImageRefs(markdown: string): LoreImageRef[]
export function extractEmbedTargets(markdown: string): string[]   // 扫描 ![[target|width]]，返回去重后的 target（去空白/去 |width）
```

- 渲染：先抽取原子 token（`![[...]]`、`![alt](url)`、`[[...]]`、`[label](url)`、`<u>...</u>`、`<span style=...>...</span>`、`<span class="bold">...</span>`、`<br>`），再转义文本并应用强调 `***` → `**` → `*`、`~~`；最后还原 token。优先级与孤立 `* ` 规则沿用桌面端 `formatMubuInline` 的正则。
- `isSafeExternalUrl`：`http/https` 且 hostname 不是 `file`（`http://file/...` 返回 false）；`isSafeImageUrl`：`http/https`（hostname 非 `file`）或 `data:image/(png|jpeg|gif|webp);base64,`；`isSafeResourceUrl`：宿主 `adapter.getResourcePath` 产生的资源 URL（`app://`、`capacitor://`、Capacitor Android 的 `http(s)://localhost/_capacitor_file_/...`）。三者之外一律视为危险 URL。
- 原子链接输出：`<span class="rl-link" data-rl-link="1" data-md="<原始>" data-linkpath="..." data-subpath="..." contenteditable="false">显示文本</span>`；未解析加 `is-unresolved`；显示文本：`alias` 优先，否则 `wikilinkTitle(...)`，否则 `linkpath`（空则 `subpath` 去掉 `^`）。
- 外链输出：`isSafeExternalUrl(url)` → `<a class="rl-external-link" href="<url>" target="_blank" rel="noopener noreferrer" data-md="[label](url)">label</a>`；不安全（含 `http://file/...`、`javascript:` 等）→ `<span class="rl-link is-unsupported" data-rl-link="1" data-md="[label](url)">label</span>`（**无 `href`**，`data-md` 保留原文供 DOM 还原，点击由 view 委托提示「不支持该链接协议」）。
- 图片输出：`<img class="rl-image" data-md="<原始>" src="<安全URL>" alt="..." width="..." data-embed="1" data-target="...">`；`![alt](url)` 的 `src` 仅在 `isSafeImageUrl(url)` 时输出；`![[...]]` 的 `src` 由 `options.resolveEmbed(target)` 注入且结果须满足 `isSafeImageUrl || isSafeResourceUrl`，否则不输出 `src`（展示占位）。**`![[...]]` 的 `resolveEmbed` 由 store 提供**（见 3.3「Embed 解析」）；未传 `resolveEmbed`（如纯单测）时 `img` 无 `src`、保留 `data-target`。
- `inlineMarkdownToText`：`[[t|alias]]`→`alias`（无别名→`t`，空 t→subpath 去 `^`）；`![[...]]`→`''`；`![alt](url)`→`alt`；`[label](url)`→`label`；`<u>x</u>`→`x`；`<span class="bold">x</span>`→`x`；`<br>`→`\n`；去 `**`/`*`/`~~` 标记；解码实体；最后 `trim()`。
- `sanitizeInlineHtml` 与 `cleanInlineHtml` 使用**同一白名单实现**（见 1.4.3：含 `rl-link` 原子 span 的 `data-*`/`contenteditable`、`a.rl-external-link` 的 `target/rel/data-md`、`img` 的安全 `src`/`data-*`）；`normalizeInlineMarkdown` 做幂等整理（合并相邻同格式、去空标签、统一 `***` 顺序为外粗内斜），不得改变 `$...$` 与孤立 `*`。
- `parseInlineImage(raw)` 支持 `![alt](url)` 与 `![[target|300]]`（整串，要求 `raw === raw.trim()` 且无多余内容；否则 null）；`extractImageRefs` 扫描任意行内文本中的这两种写法。
- 性能：所有正则线性、无嵌套量词；单行 1000+ 字符不回溯爆炸。

#### `src/core/inline-dom.ts`（DOM 环境）

```ts
export type InlineFormatCommand = 'bold' | 'italic' | 'underline' | 'strike'
export function cleanInlineHtml(html: string): string
export function serializeInlineDom(root: Node): string
export function inlineTextOf(root: Node): string
export function inlineCaretOffset(root: HTMLElement, selection: Selection): number | null
export function setInlineCaret(root: HTMLElement, offset: number): boolean
export function splitInlineAtOffset(root: HTMLElement, offset: number): { before: string; after: string }
export function applyInlineFormat(root: HTMLElement, command: InlineFormatCommand): boolean
export function applyInlineColor(root: HTMLElement, property: 'color' | 'background-color', value: string): boolean
export function clearInlineColor(root: HTMLElement): boolean
export function clearInlineFormat(root: HTMLElement): boolean
export function insertInlineText(root: HTMLElement, text: string): boolean
export function insertLineBreak(root: HTMLElement): boolean
export function createLinkAtom(rawMarkdown: string, displayText: string, meta: { linkpath: string; subpath: string | null; resolved: boolean }): HTMLElement
```

- `cleanInlineHtml`：白名单清洗（**同 `sanitizeInlineHtml` 实现**，保留 `span.rl-link[data-rl-link="1"]` 的全部 `data-*` 与 `contenteditable="false"`、`a.rl-external-link` 的 `href/target/rel/data-md`、`img.rl-image` 的安全 `src`/`data-*`），原子 `span[data-rl-link="1"]` / `img.rl-image`/`a.rl-external-link` 标 `contenteditable="false"`（`a` 在编辑器中作为原子外链）。
- `serializeInlineDom`：DOM → 行内 Markdown；原子元素（`span[data-rl-link]`、`img.rl-image`、`a.rl-external-link`）直接输出 `data-md`；`strong/em` 嵌套输出 `***`（外粗内斜）、单独 `**`/`*`；`u`→`<u>`；`s`→`~~`；颜色 span→`<span style="color:...">`；`br`→`<br>`；普通 `a`→`[label](href)`；不得输出 `innerHTML` 存储。**`cleanInlineHtml(renderInlineMarkdown('[[大静默|静默]]'))` → `serializeInlineDom` 必须还原 `[[大静默|静默]]`**（非法/伪造原子退化为文本）。
- 光标：`data-rl-link` 原子与 `img` 各按 **1 个字符**计长（`inlineCaretOffset` 与 `setInlineCaret` 必须一致）；文本节点按 `textContent.length`。空行光标偏移 0。
- `splitInlineAtOffset`：按纯文本偏移拆分 DOM，分别 `serializeInlineDom` 返回 `{ before, after }`（用于 Enter）；光标在原子节点边界时归属左侧。
- `applyInlineFormat`：对当前选区包裹/取消包裹 `strong/em/u/s`；`applyInlineColor` 仅改 `style.color` / `backgroundColor` 并保留其它格式；`clearInlineColor` 只去颜色属性（对应桌面 `clearLoreInlineColor`）；`clearInlineFormat` 去全部行内格式但保留原子链接/图片文本。
- **职责边界**：IME 保护（`compositionstart/end`、`isComposing`、`keyCode===229`）、快捷键、失焦提交在 view 的编辑组件中实现；本模块不注册全局监听。

#### `src/core/markdown-parse.ts`

```ts
export function splitSourceLines(text: string): { lines: string[]; eol: '\n' | '\r\n'; endsWithNewline: boolean }
export function expandIndentCols(ws: string, tabSize?: number): number
export function extractMarkdownTitle(line: string): string
export function parseLoreMarkdown(text: string, options?: ParseLoreMarkdownOptions): ParsedLoreMarkdown
export function parseLoreImport(
  text: string,
  options?: { format?: 'md' | 'txt'; docPath?: string; tabSize?: number }
): { nodes: LoreNode[]; stats: LoreDocumentStats }
/** 内容级不变式 I6 单节点校验（供 store 的 updateNodeMarkdown / mergeNodes / splitNode 与 tree.ts 调用）。 */
export function validateLoreNodeContent(
  node: Pick<LoreNode, 'uid' | 'parentId' | 'blockType' | 'markdown' | 'heading' | 'rawLevel' | 'blockId'>
): LoreTreeInvariantViolation[]
```

- `extractMarkdownTitle(line)`：去掉行首 `#` 与空白后，先经 `extractBlockId` 去除行尾 `^id`（标题行也可带块 ID；`titleLine` 保留原始整行），再经 `inlineMarkdownToText` 得到标题纯文本（如 `# [[恋爱请在世界毁灭后]]` → `恋爱请在世界毁灭后`；`# ***现实模版***` → `现实模版`）。`setDocumentTitleMode('none')` 转换时复用该 `^id` 作为新 heading 节点的 `blockId`。
- **标题模式**：`options.titleMode` 默认 `'auto'`（仅首次探测），规则与持久化见 1.4.2；返回 `title / titleLine / titleMode / titleSource`（`titleSource = title !== null ? 'h1' : 'filename'`）。
- **重复块 ID 降级**：解析按 1.3 规则 9 维护 `seenBlockIds`；首个保留 `b:<blockId>`，后续重复节点 `uid=n<seq>`、`blockId=null`、`rawLines` 保留原样，并向 `warnings` 追加中文告警。`ParsedLoreMarkdown.warnings: string[]`（无告警为 `[]`）。
- 解析细节严格按 1.4.1–1.4.4（含 1.4.6 可表达树约束——解析产物本身必须满足 I1–I5 与 I6）；返回的 `nodes` 为 DFS 前序扁平数组，`parentId` 为父节点 uid，`sortOrder = 同级 index * 1000`，`depth` 根 0。
- uid 分配：随 DFS 顺序；有 blockId（且文档内首次出现）→ `b:${blockId}`；否则 `n${seq}`（seq 从 1 递增，仅对无块 ID 节点递增）。
- `stats`：`total, roots, maxDepth, bullets, empties, quotes, headings, images, texts, h1Count, lineCount`；`lineCount = lines.length`。
- `options.meta` 提供时，按 `${docPath}#${blockId}` 水合 `tags` / `weight` / `kind`（`heading` 不水合；拷贝数组避免共享引用；重复降级节点 `blockId=null` 不水合）。
- `options.inlineOptions` 传给每次 `renderInlineMarkdown(markdown, options.inlineOptions)` 生成 `node.html`（store 传入 `resolveEmbed` / `wikilinkTitle`，使 `![[...]]` 带 `src`、双链显示别名标题）；不传时按默认（`![[...]]` 无 src）。
- 裸文本行（`text`）也执行 `extractBlockId`（见 1.4.3），可按缩进入树、可带块 ID。
- `parseLoreImport`：`format:'md'` **固定 `titleMode:'none'`**（保留全部 H1/H2 为 heading 节点，不吞标题行），再剥离块 ID、重排 uid；`format:'txt'` 每行生成 bullet（行首 `#{1,6}\s` 转 heading 前缀，见 1.4.5）；结果满足 I6。
- `validateLoreNodeContent(node)`：逐条检查 1.4.6 的 I6a–I6g（规则使用与解析器相同的行分类正则与 `extractBlockId`/`parseInlineImage`）；合法返回 `[]`，每个违规返回 `{ code, uid, parentUid, message }`（code ∈ `empty-content|empty-heading|bullet-heading|text-line|quote-empty|heading-content|image-syntax|block-id-suffix|heading-level`）。**注意**：`bullet` 的 `heading > 0` 时 markdown 可以以 `#` 开头（前缀由序列化添加，解析会剥掉一层）；`heading === 0` 时才禁止。
- 解析器不得修改传入的 `meta`；不读写文件；不抛错（异常行降级为 `text` 节点保留原文）。

#### `src/core/markdown-serialize.ts`

```ts
export interface SerializeLoreOptions {
  preserveRaw?: boolean          // 默认 true
  indentStep?: number            // 默认 2
  eol?: '\n' | '\r\n'            // 默认 doc.source.eol
  finalNewline?: boolean         // 默认：preserveRaw ? doc.source.endsWithNewline : true
  trailingBlankLines?: number    // 默认：preserveRaw ? doc.source.trailingBlankLines : 0
  includeTitleLine?: boolean     // 默认 true
}
export function serializeLoreDocument(doc: LoreDocument, options?: SerializeLoreOptions): string
export function serializeLoreNodeLine(node: LoreNode, indentCols: number, options?: { includeBlockId?: boolean; eol?: string }): string
export function serializeNodeSubtreeMarkdown(
  index: LoreNodeIndex,
  uid: LoreNodeUid,
  options?: { stripBlockIds?: boolean; baseIndentCols?: number; indentStep?: number }
): { markdown: string; count: number }
export function serializeClipboardMarkdown(
  index: LoreNodeIndex,
  uids: readonly LoreNodeUid[],
  options?: { stripBlockIds?: boolean }
): string
```

- 规则见 1.4.4。`serializeLoreDocument` 内部自建索引（`indexLoreTree(doc.nodes)`）；若 `doc.titleLine` 非空且 `includeTitleLine !== false`，先输出它，再输出节点（第一个节点的 `blankBefore` 负责与标题之间的空行）。
- `preserveRaw:false` 时不输出 `blankBefore`/`trailingBlankLines`；根 `heading` 前插 1 空行（首个输出节点除外）。
- `serializeNodeSubtreeMarkdown`：对子树根及其后代输出规范行；`stripBlockIds` 默认 `true`；缩进相对根（根在 `baseIndentCols`，默认 0）；`count` 为输出节点数。`serializeClipboardMarkdown` 依次拼接多个子树（每棵根 `baseIndentCols=0`）。

#### `src/core/wikilinks.ts`

```ts
export interface ParsedWikilink {
  raw: string
  start: number
  end: number
  linkpath: string              // '#' 前，trim；同笔记块引用为 ''
  subpath: string | null        // '#' 后，trim；如 '^lingneng' / '标题'
  blockId: string | null        // subpath 以 '^' 开头时去掉 '^'
  heading: string | null        // subpath 不以 '^' 开头时
  alias: string | null          // '|' 后，trim；无则 null
}
export function parseWikilinks(markdown: string): ParsedWikilink[]
export function parseEmbed(raw: string): { target: string; width: number | null; raw: string } | null
export interface BuildLinkOptions { alias?: string | null; shortest?: boolean }
export function sanitizeLinkAlias(alias: string): string
export function buildBlockLink(sourceDocPath: string, targetDocPath: string, targetBlockId: string, options?: BuildLinkOptions): string
export function buildNoteLink(targetPath: string, sourceDocPath: string | null, options?: BuildLinkOptions): string
export function isSettingNotePath(path: string, settingsFolder: string): boolean
export interface WikilinkResolver {
  resolveLinkpath(linkpath: string, sourceDocPath: string): string | null
  resolveNodeByBlock(docPath: string, blockId: string): { uid: string } | null
}
export function scanNodeLinks(node: LoreNode, resolver: WikilinkResolver): LoreOutgoingLink[]
export function buildBacklinkIndex(docs: readonly LoreDocument[], resolver: WikilinkResolver): LoreBacklinkIndex
export function backlinksForNode(index: LoreBacklinkIndex, docPath: string, blockId: string): LoreBacklink[]
export function backlinksForNote(index: LoreBacklinkIndex, path: string): LoreBacklink[]
```

- `parseWikilinks`：扫描 `[[...]]`，跳过前面紧跟 `!` 的嵌入；不支持嵌套/跨行；`raw` 为 `[[...]]` 整段；`start/end` 为在 `markdown` 中的偏移（供 `replaceRange`）。
- `parseEmbed`：整串匹配 `^!\[\[([^\]]+)\]\]$`；`target|num` 拆 width；不规范返回 null。
- `sanitizeLinkAlias`：去掉 `[`、`]`、`|`、`#`、换行并折叠空白（避免破坏链接语法）。
- `buildBlockLink`：同文档 → `[[#^id|alias]]`；跨文档 → linkpath 默认 **完整路径（去 `.md`，`shortest` 默认 `false`）**；仅当调用方显式 `shortest: true`（且已确认 basename 全库唯一）才用 basename；alias 非空则加 `|alias`。块引用调用方应传 alias（节点标题）。
- `buildNoteLink`：linkpath 默认 **完整路径（去 `.md`，`shortest` 默认 `false`）**；`shortest: true` 仅用于已确认 basename 唯一的场景；alias 可选（store 的 `insertLink` 缺省传 basename 作为别名）。
- **路径转义约束**：`linkpath` 中的 `#` 是子路径分隔符，`|`/`[`/`]` 是语法字符；生成链接前调用方应保证目标路径不含这些字符（`createDocument`/`importImage` 已清洗；已有笔记若含 `#`，`build*Link` 不做 URL 编码，调用方应改用 `shortest:false` 仍无法解析时提示用户）。
- `scanNodeLinks`：解析节点 `markdown` 中双链；`linkpath===''` 时目标为 `node.docPath`；块引用用 `resolver.resolveNodeByBlock` 找目标 uid 与 `resolved`；页链/标题链接用 `resolveLinkpath`；未解析 `kind:'unresolved'`、`resolved:false`。
- `buildBacklinkIndex`：扫描全部文档全部节点；块引用（含同笔记 `[[#^id]]`）→ `byNodeKey['targetDoc#blockId']`（`kind:'block'`，`targetBlockId=blockId`，`targetPath=null`）；页链/标题链接 → `byNotePath[targetDoc]`（`kind:'note'`，`targetBlockId=null`，`targetPath=targetDoc`）；排除自引用（source 与 target 同一节点）。`sourceText` 截断 120 字，`excerpt` 取链接所在行（按 `\n` 切分）截断 160 字。
- `isSettingNotePath(path, settingsFolder)`：`path.startsWith(settingsFolder + '/')` 且以 `.md` 结尾（大小写不敏感扩展名）。

#### `src/core/encoding.ts`

```ts
export interface DecodedText { text: string; encoding: 'utf-8' | 'utf-16le' | 'utf-16be' | 'gb18030' }
export function decodeText(bytes: ArrayBuffer | Uint8Array): DecodedText
```

- 规则与桌面 `importers.js` `decodeText` 一致：BOM 优先（UTF-16LE/BE、UTF-8）；否则 UTF-8 fatal 失败回退 `gb18030`。不引入 JSZip 等无关依赖。

#### `src/core/media.ts`

```ts
export function isImageFileName(name: string): boolean
export function imageMime(fileName: string): string
export function sanitizeAttachmentName(name: string): string
export function nodeImageWidth(node: Pick<LoreNode, 'images'>, options?: { defaultWidth?: number }): number
```

- 扩展名取自 `IMAGE_EXTS`（小写比较）；`imageMime` 映射 `png/jpg/jpeg/gif/webp/svg/bmp/avif`，未知 `application/octet-stream`。
- `sanitizeAttachmentName`：取 basename、替换 `[\\/:*?"<>|#^\[\]{}]` 与控制字符为 `-`（`# ^ [ ] { }` 会破坏 `![[...]]` 嵌入/双链语法，一并替换）、trim、去掉首部 `.`、限长 80（保留扩展名）、空名回落 `image-<timestamp>`（调用方可再传唯一名）。
- `nodeImageWidth`：取 `node.images` 中 `width ?? defaultWidth(240)` 的最大值；无图片返回 0。

#### `src/core/doc-path.ts`

```ts
export function sanitizeDocumentTitle(title: string): string
export function normalizeRelativeFolder(folder: string): string | null
export function resolveDocumentCreatePath(
  settingsFolder: string,
  folder: string | undefined,
  title: string
): string | null
```

- `sanitizeDocumentTitle(title)`：`\`→`/` 后取最后一段（basename）；把控制字符与 **`[\\/:*?"<>|#^\[\]{}]`** 全部替换为 `-`（除 Windows 文件名非法字符外，还清洗 Obsidian 链接/块语法字符：`#` 是 wikilink 子路径分隔符，`^` 可能是块 ID 起始，`[`/`]`/`{}` 破坏 `[[...]]` 与 Markdown 链接）；连续空白折叠为单空格；trim；去掉首部 `.` 与尾部 `.`/空格；若为空或 `.`/`..` 回落 `'未命名设定集'`；限长 60 字符后再次 trim 尾部点/空格；空则回落。保证结果可安全作为 Windows/macOS/Linux 文件名、Obsidian `# 标题` 行文本（不含换行、不会触发 `extractBlockId`）与 `[[...]]` 链接路径段。
- `normalizeRelativeFolder(folder)`：`undefined`/`''` → `''`；若以 `/`、`\` 开头或形如 `C:`（盘符）→ 返回 `null`（拒绝绝对路径）；`\`→`/`；按 `/` 切分，跳过空段与 `.`；遇到 `..`、或含 `[<>:"|?*#^\[\]{}]`/控制字符的段 → 返回 `null`；否则返回 `a/b` 形式。
- `resolveDocumentCreatePath(settingsFolder, folder, title)`：先规范化 `settingsFolder`（同样拒绝绝对路径/`..`/非法字符，规范化后为空 → `null`）；`folder` 经 `normalizeRelativeFolder`（`undefined` → `''`；返回 `null` → `null`）；文件名 = `${sanitizeDocumentTitle(title)}.md`；`docPath = [settingsFolder, relFolder, fileName].filter(Boolean).join('/')`；最终断言：`docPath` 以 `${settingsFolder}/` 开头、以 `.md` 结尾、各段无 `..` 且不含 `#^[]{}|`，否则返回 `null`。
- `store.createDocument` 必须使用本函数决定路径；返回 `null` 时不写任何文件、不修改 `meta`。写入内容 `# <sanitizeDocumentTitle(title)>\n`（显式登记 `titleMode:'none'`）；重名检测在 store 中用 `adapter.exists` 完成（`标题.md` 存在 → `标题 2.md`、`标题 3.md`…，上限 999，全占用返回 `null`）。测试：`tests/markdown.test.ts` 覆盖 `../x`、`a/b`、`设定:1`、空串、超长标题、绝对 folder、`..` folder，以及 **`C#`、`a ^b`、`[x]`、`{y}`**：断言清洗后不含 `# ^ [ ] { }`，且 `parseLoreMarkdown('# ' + sanitizeDocumentTitle(t) + '\n')` 不产生 blockId、标题文本等于清洗结果；`buildNoteLink` 生成路径经 `parseWikilinks` 解析 `linkpath` 不截断。

### 2.3 算法线（owner: `algorithms`）

#### `src/core/weights.ts`（移植 `lore-weights.js`，行为不变）

```ts
export const DEFAULT_ENTRY_WEIGHT: EntryWeight
export const ENTRY_WEIGHT_ORDER: readonly EntryWeight[]
export const ENTRY_WEIGHTS: readonly Readonly<EntryWeightMeta>[]
export const ENTRY_WEIGHT_MAP: Readonly<Record<EntryWeight, EntryWeightMeta>>
export function isValidEntryWeight(value: unknown): value is EntryWeight
export function normalizeEntryWeight(value: unknown): EntryWeight
export function entryWeightMeta(weight: unknown): EntryWeightMeta
export function entryWeightRank(weight: unknown): number
export function entryWeightScale(weight: unknown): number
export function tagMetaCreatedAt(entry: LoreTagMetaEntry | number | null | undefined): number
export function tagMetaWeight(entry: LoreTagMetaEntry | number | null | undefined): EntryWeight
export function tagWeightOf(tagMeta: LoreTagMetaRaw | null | undefined, tagName: string): EntryWeight
export function deriveWeightFromTags(tags: readonly string[] | null | undefined, tagMeta: LoreTagMetaRaw | null | undefined): EntryWeight
export function resolveEntryWeight(entry: { weight?: unknown; tags?: readonly string[] | null } | null | undefined, tagMeta: LoreTagMetaRaw | null | undefined): EntryWeight
```

- 五档元数据、顺序、取值与桌面完全一致（`core/key/standard/accent/trivial`，label 核心/关键/标准/点缀/末节）。
- `resolveEntryWeight`：`entry.weight` 是合法权重 → 用它；否则 `deriveWeightFromTags`（取非 standard 标签中优先级最高者，无则 standard）。
- `tagMetaCreatedAt` / `tagMetaWeight` 兼容旧数字条目。

#### `src/core/kinds.ts`（移植 `lore-kinds.js`）

```ts
export interface LoreKindInput { kind?: string | null; tags?: readonly string[] | null; text?: string | null; name?: string | null }
export const KINDS: Readonly<Record<LoreKindId, { label: string; icon: string }>>
export const DEFAULT_MUBU_SETS: ReadonlyArray<{ kind: Exclude<LoreKindId, 'entry'>; text: string }>
export function kindOf(node: LoreKindInput | null | undefined): LoreKindMeta
export function setKindOf(node: LoreKindInput | null | undefined): LoreKindMeta
```

- `KINDS` 12 类 + `entry` 兜底，与桌面一致（`place/faction/rule/history/object/belief/tech/creature/power/record/resource/event/entry`）；`NAME_HINTS` 顺序一致；`kindOf` 兜底 `{kind:'entry',label:'条目',icon:'tag'}`；`setKindOf` 兜底 `{kind:'container',label:'设定集',icon:'container'}`。
- 查找顺序：`node.kind`（键名或中文 label）→ `node.tags[0]`（键名或中文 label）→ `node.text`/`node.name` 名称启发式 → 兜底。

#### `src/core/tags.ts`

```ts
export const TAG_PALETTE: readonly string[]   // ['#c0392b','#2980b9','#27ae60','#8e44ad','#d35400','#16a085','#b8860b']
export function tagColor(name: string): string   // fnv1a32(name) % 7
export function normalizeTagName(name: string): string
export function sanitizeNodeTags(tags: readonly string[]): string[]
```

- `tagColor` 必须与桌面 `tagcolors.js` 结果一致（同一 FNV-1a 种子与取模）。
- `normalizeTagName`：trim → 去首部 `#` → 内部空白折叠为单空格 → 截断 20 字；空串返回 `''`。
- `sanitizeNodeTags`：逐个 `normalizeTagName`，去空、去重、保留首次出现顺序，最多 12 个。

#### `src/core/tree.ts`

```ts
export interface LoreFlatRow {
  node: LoreNode
  index: number
  depth: number
  hasChildren: boolean
  parentUid: LoreNodeUid | null
  pathIndex: number[]
}
export function indexLoreTree(nodes: readonly LoreNode[]): LoreNodeIndex
export function loreChildren(index: LoreNodeIndex, uid: LoreNodeUid | null): LoreNode[]
export function loreDescendants(index: LoreNodeIndex, uid: LoreNodeUid): LoreNode[]
export function subtreeNodes(index: LoreNodeIndex, uid: LoreNodeUid): LoreNode[]
export function lorePath(index: LoreNodeIndex, uid: LoreNodeUid): LoreNode[]
export function lorePathIds(index: LoreNodeIndex, uid: LoreNodeUid): LoreNodeUid[]
export function loreSibling(index: LoreNodeIndex, uid: LoreNodeUid, delta: -1 | 1): LoreNode | null
export function resolveLoreFocus(nodes: readonly LoreNode[], wantedUid: LoreNodeUid | null | undefined, ancestors?: readonly LoreNodeUid[]): LoreNodeUid | null
export function computeDepthMap(nodes: readonly LoreNode[]): Map<LoreNodeUid, number>
export function listDepthOf(index: LoreNodeIndex, uid: LoreNodeUid): number
export function listIndentOf(index: LoreNodeIndex, uid: LoreNodeUid, indentStep?: number): number
export function flattenVisibleRows(index: LoreNodeIndex, rootUids: readonly LoreNodeUid[], folded: ReadonlySet<LoreNodeUid>): LoreFlatRow[]
export function flattenAllRows(index: LoreNodeIndex, rootUids?: readonly LoreNodeUid[]): LoreFlatRow[]
export function uiKeyToUidMap(index: LoreNodeIndex): Map<string, LoreNodeUid>
export function findNodeByUiKey(index: LoreNodeIndex, key: string): LoreNode | null
export function loreRowAtOffset(offsets: readonly number[], offset: number): number
export function loreViewportIndices(offsets: readonly number[], top: number, height: number, overscan: number, pinned: readonly number[]): number[]
// 可表达树不变式与落点辅助（见 CONTRACTS.md 1.4.6）
export function validateLoreTreeInvariants(nodes: readonly LoreNode[]): LoreTreeInvariantViolation[]
export function isRepresentableTree(nodes: readonly LoreNode[]): boolean
export function resolveLastChildTarget(index: LoreNodeIndex, parentUid: LoreNodeUid): LoreNodeUid
export function resolveDocumentAppendParent(index: LoreNodeIndex): LoreNodeUid | null
```

- `indexLoreTree`：按 `sortOrder` 升序（相等时保持输入顺序）建 `byId`、`children`（键为 `parentUid`，根用 `null`）、`roots`、`live`；**约定：`live` 保持输入 `nodes` 顺序（解析后即 DFS），`roots`/`children` 已排序**。防环：遇到已访问节点跳过（避免死循环）。
- `loreDescendants` 不含自身；`subtreeNodes` 含自身；均 DFS 顺序。`lorePath` 根→自身（防环）。
- `resolveLoreFocus`：在 `wantedUid` 与 `ancestors`（逆序）中找第一个存在于 `nodes` 的 uid；没有返回 `null`。
- `listDepthOf`：从根到该节点的**祖先**中 `blockType !== 'heading'` 的数量（不含自身）；`listIndentOf = listDepthOf * indentStep(2)`。这是规范缩进列的唯一真源（解析/序列化/移动共用）。
- `flattenAllRows`：从 `rootUids ?? index.roots.map(r=>r.uid)` 做 DFS，附 `pathIndex`（每层同级索引数组，根层 `[i]`，子层 `[i, j]`）、`index`（行序号）、`depth`（节点 depth）、`hasChildren`。
- `flattenVisibleRows`：同上但遇到 `folded.has(uid)` 不展开其子节点；`folded` 节点本身仍输出一行。
- `uiKeyToUidMap`：遍历 `flattenAllRows`，对每个节点用 `nodeUiKey(node, row.pathIndex)` 建映射（重复键保留第一个）；`findNodeByUiKey` 用其查找。
- `loreRowAtOffset` / `loreViewportIndices`：原样移植 `lore-core.js:17-34`（二分查找 + overscan + pinned）。
- `validateLoreTreeInvariants(nodes)`：按 1.4.6 校验 **I1–I5 与 I6**：先检查 `uid` 重复（`duplicate-uid`）、`parentId` 缺失（`missing-parent`）、成环/不可达（`cycle`）；再 `indexLoreTree` 检查 heading 父级与层级、每个父节点（含根）的 heading 后缀、同级 heading 层级不增、image 叶子；最后对每个节点调用 `markdown-parse.ts::validateLoreNodeContent(node)` 合并内容级违规（I6a–I6g）。返回全部违规（不短路，便于测试定位）；合法返回 `[]`。`isRepresentableTree` 等价于 `length === 0`。
- `resolveLastChildTarget(index, parentUid)`：沿「最后一个子节点是 heading」链下钻（见 1.4.6），返回最终可挂载非 heading 末尾子节点的父 uid；`parentUid` 必须存在（否则返回原值，调用方先校验）。
- `resolveDocumentAppendParent(index)`：最后一个根是 heading → `resolveLastChildTarget(index, lastRoot.uid)`；否则 `null`（根级末尾；无根节点也为 `null`）。

#### `src/core/move.ts`（移植 `lore-move.js`）

```ts
export function planLoreMove(
  nodes: readonly LoreNode[],
  sourceUid: LoreNodeUid,
  targetUid: LoreNodeUid | null,
  mode: MoveMode,
  placement?: MovePlacement
): LoreMovePatch[]
export function applyLoreMovePlan(
  nodes: LoreNode[],
  patches: readonly LoreMovePatch[],
  options?: { markDirty?: boolean }
): { changed: boolean; movedUids: LoreNodeUid[] }
export function planIndentMove(nodes: readonly LoreNode[], sourceUid: LoreNodeUid): LoreMovePatch[]
export function planOutdentMove(nodes: readonly LoreNode[], sourceUid: LoreNodeUid): LoreMovePatch[]
export function planMoveUp(nodes: readonly LoreNode[], sourceUid: LoreNodeUid): LoreMovePatch[]
export function planMoveDown(nodes: readonly LoreNode[], sourceUid: LoreNodeUid): LoreMovePatch[]
```

- `planLoreMove`：移植桌面实现（`id → uid`、`parentId` 指父 uid；`placement.referenceId` 也是 uid）。**输入 `nodes` 可乱序；实现必须先按 `sortOrder` 对同级排序**，且以 `uid` 为键。返回值只包含 `parentId` 或 `sortOrder` 发生变化的节点（`sortOrder = index * 1000`）。**注意根级节点**：移植实现要求源节点有 `parentId`，除非 `placement.allowRoot === true`（此时 `before/after` 也可以把根节点移到根级同级位置；`mode:'before'|'after'` + 根目标也需 `allowRoot:true`）。本契约约定：`planIndentMove` / `planMoveUp` / `planMoveDown` 一律传 `{ allowRoot: true }`；`store.moveNode` 由调用方显式在 `placement` 传 `allowRoot`（视图对根级节点拖拽/移动时传 `true`）。根级移动是否合法最终仍由 `validateLoreTreeInvariants` 判定（例如根 heading 不可移到 bullet 下/打乱标题层级）。模式语义：
  - `before`/`after`：成为 `targetUid` 的同级前/后；
  - `inside`：成为 `targetUid` 的最后一个子节点；
  - `outdent`：成为原父节点的下一个兄弟（`targetUid` 传原父 uid；参考桌面 `reference = byId.get(oldParent)`）；根级节点无效果；
  - `lift` / `sink`：按桌面语义（`lift` 需 target 是 oldParent 的祖先；`sink` 需 target 在同根链上），`placement.referenceId` 指定参照兄弟；调用方一般用 `indentNode/outdentNode`，无需直接使用；
  - `swap`：与后代目标交换（桌面语义）；
  - `root`：仅当 `placement.allowRoot === true` 时移到根级末尾。
  - 循环/非法/无变化返回 `[]`。
- `applyLoreMovePlan`：先记录 `listIndentOf` 旧值；把 patches 应用到 `node.parentId` / `node.sortOrder`；重建索引重算所有 `depth`；对比新旧缩进，凡 `parentId`、`sortOrder` 或缩进变化的节点收集到 `movedUids`；当 `markDirty !== false` 且缩进变化时置 `source.dirty = true`（保留 `markdown` 原文）。`changed = patches.length > 0`。**就地修改 `nodes`**。
- 便捷计划（均返回 `planLoreMove` 结果；**均带 `{ allowRoot: true }`** 以支持根级节点）：
  - `planIndentMove`：取前一兄弟 `prev`；无则 `[]`；`planLoreMove(nodes, uid, prev.uid, 'inside', { allowRoot: true })`。
  - `planOutdentMove`：取父 `parent`；无则 `[]`；`planLoreMove(nodes, uid, parent.uid, 'outdent', { allowRoot: true })`。
  - `planMoveUp`：取前一兄弟 `prev`；无则 `[]`；`planLoreMove(nodes, uid, prev.uid, 'before', { allowRoot: true })`。
  - `planMoveDown`：取后一兄弟 `next`；无则 `[]`；`planLoreMove(nodes, uid, next.uid, 'after', { allowRoot: true })`。
- 这些便捷计划只做「几何候选」；heading 父级/后缀/层级与 image 叶子等约束由 store 在应用前用 `validateLoreTreeInvariants` 判定（或由 store 先做前置拒绝，见 3.3）。

#### `src/core/history.ts`

```ts
export function createLoreHistory(): LoreHistoryState
export function cloneHistorySnapshot(snapshot: LoreHistorySnapshot): LoreHistorySnapshot
export function checkpointLore(
  history: LoreHistoryState,
  snapshotBefore: LoreHistorySnapshot,
  options?: { group?: string | null; at?: number; limit?: number; textGroupMs?: number }
): void
export function stepLoreHistory(
  history: LoreHistoryState,
  current: LoreHistorySnapshot,
  direction: 'undo' | 'redo'
): LoreHistorySnapshot | null
export function canUndo(history: LoreHistoryState): boolean
export function canRedo(history: LoreHistoryState): boolean
```

- `checkpointLore`：若 `group` 为空，或 `group !== history.group`，或 `at - history.at > textGroupMs`（默认 1200），或 `past` 为空 → push `cloneHistorySnapshot(snapshotBefore)`，超出 `limit`（默认 60）shift 最旧；然后 `history.group = group ?? null; history.at = at; history.future = []`。注意：push 的是「变更前」状态（与桌面 `checkpointLore` 一致）。
- `stepLoreHistory`：`undo` 从 `past` 弹出、把 `clone(current)` 压入 `future`；`redo` 反之；返回弹出的快照（调用方恢复），`history.group = null`；空栈返回 null。`clone` 用 `structuredClone`（不可用回退 JSON）。

#### `src/core/search.ts`（移植 `lore-search.js`）

```ts
export function parseLoreQuery(raw: string): string[]
export function matchLoreNode(node: LoreNode, tokens: readonly string[]): { matched: boolean; textHit: boolean; matchedTags: string[]; score: number }
export function ancestorPathText(node: LoreNode, byId: ReadonlyMap<string, LoreNode>, separator?: string): string
export function searchLoreNodes(live: readonly LoreNode[], byId: ReadonlyMap<string, LoreNode>, rawQuery: string, docPath?: string): LoreSearchDocResult
export function searchLoreDocuments(docs: readonly LoreDocument[], indexes: Readonly<Record<string, LoreNodeIndex>>, rawQuery: string): LoreSearchResult
export function highlightSegments(text: string, tokens: readonly string[]): HighlightSegment[]
```

- `matchLoreNode` / `searchLoreNodes`：与桌面 `lore-search.js` 打分、排序、祖先保留完全一致；`hits[i].docPath = docPath ?? node.docPath ?? ''`。
- `searchLoreDocuments`：对每篇文档调用 `searchLoreNodes`，合并 hits（`order` 全局递增），`hitIds[docPath]` / `keepIds[docPath]`；空查询返回 `{ query:'', tokens:[], hits:[], hitIds:{}, keepIds:{} }`。
- `highlightSegments`：与桌面实现一致（合并重叠区间）。

#### `src/core/layout.ts`（移植 `lore-tree-layout.js`）

```ts
export interface LoreTreeLayoutEntry { uid: string; children: string[]; imageWidth?: number }
export interface LoreTreeSize { width: number; height: number }
export interface LoreTreeLayoutOptions { mode?: 'single' | 'double'; edgeStyle?: 'elbow' | 'curve'; centerWidth?: number; centerHeight?: number }
export interface LoreTreeLayoutNode {
  id: string; depth: number; side: 'left' | 'right'; width: number; height: number
  x: number; y: number; columnWidth: number; childCount: number; collapsed: boolean
}
export interface LoreTreeLayoutEdge { id: string; parentId: string | null; depth: number; d: string }
export interface LoreTreeLayoutResult {
  center: { x: number; y: number; width: number; height: number }
  nodes: LoreTreeLayoutNode[]
  edges: LoreTreeLayoutEdge[]
  bounds: { x: number; y: number; w: number; h: number }
}
export function loreTreeMaxDepth(rootIds: readonly string[], childrenOf: (id: string) => readonly string[]): number
export function loreFoldedIdsForLevel(rootIds: readonly string[], childrenOf: (id: string) => readonly string[], level: number): Set<string>
export function loreActiveFoldLevel(rootIds: readonly string[], childrenOf: (id: string) => readonly string[], folded: ReadonlySet<string>): number | null
export function loreInitialFoldedIds(rootIds: readonly string[], childrenOf: (id: string) => readonly string[], options?: { maxVisible?: number; activeId?: string | null }): Set<string>
export function layoutLoreTree(
  rootIds: readonly string[],
  entries: ReadonlyMap<string, LoreTreeLayoutEntry>,
  folded: ReadonlySet<string>,
  sizes: ReadonlyMap<string, LoreTreeSize>,
  options?: LoreTreeLayoutOptions
): LoreTreeLayoutResult
export function loreTreeEntriesFromIndex(
  index: LoreNodeIndex,
  computeImageWidth?: (node: LoreNode) => number
): Map<string, LoreTreeLayoutEntry>
```

- 布局常量与算法原样移植（列宽 320、列间距 76、分支间距 24/14、根间距 64/36、紧凑阈值 120、PADDING 48）；`entries` 的键与 `children` 均为 `uid`；输出 `nodes[].id` 也是 `uid`。
- 折叠函数签名：`childrenOf(id)` 返回子节点 uid 数组（空数组表示叶子）。`loreInitialFoldedIds`：≤40 全展开；41–150 自动收敛；>150 展开 2 级；自动展开 `activeId` 祖先链（与桌面一致）。
- `loreTreeEntriesFromIndex`：每个节点 `{ uid, children: children.map(c=>c.uid), imageWidth: (computeImageWidth ?? nodeImageWidth)(node) }`；默认 `nodeImageWidth` 来自 `media.ts`。

#### `src/core/nav-tree.ts`（移植 `lore-nav-tree.js`）

```ts
export const LORE_NAV_COMPACT_CAP: number   // 48
export const LORE_NAV_WIDE_CAP: number      // 72
export const LORE_NAV_WIDE_THRESHOLD: number // 300
export function loreNavDepthCap(wide?: boolean): number
export function loreNavIndentPx(depth: number, options?: { wide?: boolean }): number
export function loreNavGuideX(depth: number, options?: { wide?: boolean }): number | null
export function loreNavCollapseIds(
  liveNodes: readonly LoreNode[],
  childrenOf: (uid: string) => readonly LoreNode[],
  activePathIds?: readonly string[],
  currentFoldIds?: readonly string[],
  options?: { pinOpenIds?: readonly string[] }
): string[]
```

- 常量与算法原样移植（窄侧栏 10/6 封顶 48，宽侧栏 12/8 封顶 72）。

#### `src/core/relations.ts`

```ts
export interface RelPreset { label: string; reverse: string; icon: string }
export const REL_PRESETS: readonly RelPreset[]
export const REL_KIND_LABEL: Readonly<Record<LoreRelationEndpointKind, string>>
export function relKindLabel(kind: LoreRelationEndpointKind): string
export function relIconFor(label: string): string
export function relColor(label: string): string
export function createRelationId(existing?: Iterable<string>, random?: () => number): string
export function endpointKey(endpoint: LoreRelationEndpoint): string
export function sameEndpoint(a: LoreRelationEndpoint, b: LoreRelationEndpoint): boolean
export function isSelfRelation(from: LoreRelationEndpoint, to: LoreRelationEndpoint): boolean
export type RelationRejectReason = 'empty-label' | 'label-too-long' | 'description-too-long' | 'self' | 'duplicate'
export interface NormalizedRelationFields { label: string; reverseLabel: string; description: string }
export function normalizeRelationFields(input: { label: string; reverseLabel?: string; description?: string }): NormalizedRelationFields
export function validateRelationInput(
  input: { from: LoreRelationEndpoint; to: LoreRelationEndpoint; label: string; reverseLabel?: string; description?: string },
  existing: readonly LoreRelation[],
  options?: { ignoreId?: string }
): { ok: true; normalized: NormalizedRelationFields } | { ok: false; reason: RelationRejectReason }
export interface RelationEndpointInfo { title: string; subtitle?: string; resolved: boolean; target?: LoreNodeTarget }
export type RelationEndpointLookup = (endpoint: LoreRelationEndpoint) => RelationEndpointInfo
export function relationsOf(relations: readonly LoreRelation[], endpoint: LoreRelationEndpoint, lookup: RelationEndpointLookup): LoreRelationView[]
export function relationColor(relation: Pick<LoreRelation, 'label' | 'color'>): string
export function relationIcon(relation: Pick<LoreRelation, 'label'>): string
export function removeRelationsForNodes(relations: readonly LoreRelation[], docPath: string, blockIds: Iterable<string>): { kept: LoreRelation[]; removed: LoreRelation[] }
export function remapNodeRelations(relations: readonly LoreRelation[], docPath: string, fromBlockId: string, toBlockId: string): { relations: LoreRelation[]; changed: boolean }
export function remapDocRelations(relations: readonly LoreRelation[], oldPath: string, newPath: string): { relations: LoreRelation[]; changed: boolean }
export function findDanglingRelations(relations: readonly LoreRelation[], exists: (endpoint: LoreRelationEndpoint) => boolean): { valid: LoreRelation[]; dangling: LoreRelation[] }
```

- `REL_PRESETS`：`[{位于/包含/map-pin},{属于/拥有/tag},{控制/被控制/landmark},{影响/受影响/megaphone},{关联///link}]`（与桌面一致）。
- `REL_KIND_LABEL = { node: '设定节点', set: '设定集', note: '笔记' }`（扩展桌面）。
- `createRelationId`：`'rel_' + 8 位 base36`，与 `existing` 冲突重试 ≤64。
- `relationsOf`：出向在前、入向在后；入向 `label = reverseLabel || label`；`otherTitle/otherSubtitle/color/icon/resolved/target` 由 `lookup` + relation 计算。
- 迁移/级联辅助函数保持输入顺序，不修改原数组（返回新数组）。

#### `src/core/lore-layout.ts`（移植 `lore-layout.js`）

```ts
export const LORE_PANE: {
  nav: { min: number; max: number; def: number }
  list: { min: number; max: number; def: number }
  detail: { min: number; max: number; def: number }
}
export const RAIL_W: number      // 40
export const MAIN_MIN: number    // 480
export function clampWidth(size: LorePaneKey, width: number | string | null | undefined): number
export function loreWidths(input: {
  view: LoreViewMode
  innerWidth: number
  navWidth?: number
  listWidth?: number
  detailWidth?: number
  navClosed?: boolean
  listClosed?: boolean
  detailClosed?: boolean
}): { nav: number; list: number; detail: number; narrow: boolean }
export function resetWidth(size: LorePaneKey): number
export function keyboardDelta(size: LorePaneKey, key: string, shift?: boolean): number
```

- 常量与公式与桌面 `lore-layout.js` 一致（nav 180-360/220，list 240-420/300，detail 280-460/348；`innerWidth <= 1099` 返回 `{ nav: 40, list: 0, detail: 0, narrow: true }`）。
- `innerWidth` 传视图容器宽度（`LoreShell` 用 `ResizeObserver`，不用 `window.innerWidth`）。

#### `src/core/templates.ts`

```ts
export const STARTER_LORE_ENTRIES: ReadonlyArray<{ kind: Exclude<LoreKindId, 'entry'>; text: string }>
export function createStarterEntries(): Array<{ kind: Exclude<LoreKindId, 'entry'>; text: string }>
```

- 12 类顶层条目模板，文本与桌面 `lore-entries.js` 一致；`createStarterEntries` 返回浅拷贝数组（无 id/时间戳，由 store 赋值）。

### 2.4 Store 线（owner: `store`）

#### `src/store/data-normalize.ts`

```ts
export class LoreDataVersionError extends Error {
  readonly found: number
  constructor(found: number)
}
export function createEmptyMeta(): LoreMeta
export function createDefaultUiState(settings: LoreSettings): LoreUiState
export function normalizeMeta(raw: unknown, now?: () => number): LoreMeta
export function normalizeUiState(raw: unknown, settings: LoreSettings): LoreUiState
export function normalizePluginData(
  raw: unknown,
  fallbackSettings: LoreSettings,
  now?: () => number
): { data: LorePluginData; warnings: string[] }
```

- 按 1.5 规则；`normalizePluginData` 接受 `null`（全新）→ `{ version:1, settings: normalizeSettings(fallbackSettings), meta: createEmptyMeta(), ui: createDefaultUiState(settings) }`。
- `raw.version > LORE_DATA_VERSION` 抛 `LoreDataVersionError`。
- `raw.settings` 存在时覆盖 `fallbackSettings`（store.state.settings 以规范化后的 data.settings 为准）。
- `ui.widths` 用 `clampWidth` 夹紧；`view`/`scope`/`treeDirection`/`treeEdgeStyle`/`referenceTab` 非法回退默认；`historyBack/Forward` 截断到 50；`folded` 只保留「键为 docPath、值为字符串数组」的条目；`navFold` 只保留字符串数组（项须为 `docPath` 或 `${docPath}#b:...`/`${docPath}#w:...` 形态，非法项丢弃）；`positions`/`mapViews` 数值非法回退默认。
- `normalizeMeta` 升级旧 `tagMeta` 数字为新对象；过滤非法关系并补齐缺失 `id`（用 `createRelationId`）；`docs` 只保留 `titleMode ∈ {'lone-h1','none'}` 的条目；`orphans.docs` 同规则；`createEmptyMeta()` 返回 `{ nodes: {}, tagMeta: {}, relations: [], docs: {}, orphans: { nodes: {}, relations: {}, docs: {} } }`。
- `createDefaultUiState(settings)`：`view = settings.defaultView`、`treeDirection = settings.defaultTreeDirection`、`treeEdgeStyle = settings.defaultTreeEdgeStyle`、`widths = { nav: 220, list: 300, detail: 348 }`、`navFold = []`、`folded = {}`、其余空/默认（见 1.7）。

#### `src/store/obsidian-vault-adapter.ts`

```ts
export interface ObsidianVaultAdapterOptions {
  app: App
  plugin: { loadData(): Promise<unknown>; saveData(data: unknown): Promise<void> }
  settings: () => LoreSettings
}
export class ObsidianVaultAdapter implements VaultAdapter {
  constructor(options: ObsidianVaultAdapterOptions)
}
```

实现要点（详见 `VaultAdapter` 接口注释）：

- 文件：`app.vault.getAbstractFileByPath` / `getMarkdownFiles` / `read` / `create` / `modify` / `createBinary` / `rename` / `delete` / `createFolder` / `process` / `adapter.getResourcePath`；`stat` 用 `TFile.stat`（`mtime`, `size`）。
- `listMarkdown(folder, { recursive=true, excludePrefixes })`：基于 `getMarkdownFiles()` 过滤 `path === folder` 或 `path.startsWith(folder + '/')`；默认排除任一路径段以 `.` 开头的文件；排除 `excludePrefixes`；按 `path.localeCompare` 排序。
- `process`：`vault.process(file, data => { before = data; return mutate(data) })`，返回 `{ before, after }`。
- `backup`：写 `<pluginDir>/<settings.backupFolder>/<YYYYMMDD-HHmmss>/<path>.md`（`pluginDir` 从 `app.plugins.plugins['reverie-lore']?.manifest.dir` 或 `.obsidian/plugins/reverie-lore` 取得；用 `app.vault.adapter.mkdir/write`，隐藏目录不触发 vault 事件）；失败返回 null（由 vault-io 决定中止写入）。
- `resolveLink`：`linkpath === ''` → `sourcePath`；否则 `app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath)?.path ?? null`。
- `openNote`：`app.workspace.getLeaf(newLeaf ? 'tab' : false)` + `openFile(file, { active: true, eState: subpath ? { subpath } : undefined })`；`mode: 'peek'` 可暂用 `openLinkText`/新叶子实现（非必须）。
- `getAttachmentFolder`：`app.vault.getConfig('attachmentFolderPath') ?? null`（类型不在 d.ts 时用 `(app.vault as unknown as { getConfig?(k: string): unknown }).getConfig?.('attachmentFolderPath')`）。
- `openNote` 之外的 `external link` **不**在此实现（见 7.9 P9）。
- 事件：`app.vault.on('create'|'modify'|'delete'|'rename')`；`create/modify/delete` 的 `file.path`，`rename` 的 `(file, oldPath)`；`on` 返回 `() => app.vault.offref(ref)`。

#### `src/store/vault-io.ts`（内部实现约定）

```ts
export interface VaultIOHooks {
  onWriteSuccess(docPath: string, text: string, hash: string, stat: VaultFileStat | null): void
  onWriteConflict(conflict: LoreWriteConflict): void
  onWriteError(docPath: string, message: string): void
  onExternalCreate(path: string): void
  onExternalModify(path: string): void
  onExternalDelete(path: string): void
  onExternalRename(oldPath: string, newPath: string): void
}
export interface VaultIOOptions {
  adapter: VaultAdapter
  settings: () => LoreSettings
  hooks: VaultIOHooks
  debounceMs?: number   // 默认 350
  now?: () => number
}
export class VaultIO {
  constructor(options: VaultIOOptions)
  scheduleWrite(docPath: string, text: string, baseHash: string): void
  flush(docPath?: string): Promise<void>
  flushAll(): Promise<void>
  markSelfWrite(docPath: string, text: string): void
  isSelfWrite(docPath: string, diskText: string): boolean
  readDocument(docPath: string): Promise<{ text: string; stat: VaultFileStat | null }>
  backupOnce(docPath: string, originalText: string): Promise<string | null>
  subscribe(settingsFolder: string, excludePrefixes?: readonly string[]): () => void
  pendingCount(): number
  dispose(): void
}
```

行为必须满足第 ⑦ 节 P1–P11（7.1–7.11）。

#### `src/store/lore-store.ts`

```ts
export function createLoreStore(options: CreateLoreStoreOptions): LoreStore
```

- 返回对象实现 `LoreStore` 接口；`state` 用 Vue `reactive` 创建（store 是唯一允许 import `vue` 的非 view 文件）。
- 内部持有：`VaultIO`、每文档 `LoreHistoryState`、`pendingWrites`、`dataSaveTimer`、`selfWrite` 标记、`uidSeq` 计数器、`linkTargetsCache`、**embed URL 缓存 `Map<`${docPath}|${target}`, string | null>`**、最近一次解析使用的 `inlineOptions`。
- **Embed URL 解析（`![[...]]`）**：`load()` 在两阶段读取中先收集各文档的全部 `![[target]]`（`extractEmbedTargets` / `node.images.filter(embed)`），逐个调用 `options.embedResolver ?? (adapter.resolveLink → adapter.getResourcePath)` 得到 URL（未解析缓存 null）；然后把 `inlineOptions = { resolveEmbed: t => cache.get(`${docPath}|${t}`) ?? null, wikilinkTitle: ... }` 传给 `parseLoreMarkdown` / `renderInlineMarkdown` 生成 `node.html`。`importImage` 写入附件后立即写缓存并用 `renderInlineMarkdown(node.markdown, inlineOptions)` 重算该节点 `html`；`refreshEmbeds()` 重新解析全部 targets 并重算受影响节点的 `html`（保持 `markdown/text/dirty` 不变）。订阅 `create/delete/rename` 事件，对可能影响附件的变化（非设定文档，或路径为附件/图片扩展名）做 300ms 防抖调用 `refreshEmbeds()`。
- 内部维护派生：`foldedByDoc`（每文档 `ui.folded` → uid 集合，`foldedUids = foldedByDoc[activeDocPath] ?? ∅`）、`navFoldKeys`（`new Set(ui.navFold)`）、`activeBacklinks/activeOutgoingLinks/activeRelations`、`warnings`（全部文档解析告警汇总，load/reload 重置）；任何相关变化（编辑、折叠、选择、链接/元数据变更、加载）都同步刷新这些字段，不留给组件计算。
- 历史快照 `meta` 仅含文档相关 `meta.nodes` 与涉及该文档端点的 `relations`（**不含 `tagMeta`**）；可撤销范围与 `ensureBlockId` 顺序见 1.8 / 3.3。
- `load()` 流程见 3.3。`dispose()` 取消定时器与事件订阅，**不**自动 `save()`（`main.ts` 的 `onunload` 先 `await store.save()` 再 `dispose()`）。

### 2.5 真实笔记回归基线（阶段 1 必测断言）

测试从 `LORE_TEST_NOTES_DIR`（**临时副本目录**）只读加载两篇笔记；不要硬编码真实库路径，不写回。未设置环境变量时，相关用例跳过（`describe.skipIf`）。

**`浮世地域集.md`**（102,637 字节；1036 行；UTF-8 无 BOM；LF；末尾无换行）

| 断言 | 期望 |
|---|---|
| 未修改往返 | `serializeLoreDocument(parseLoreMarkdown(text))` 与原文**字节级一致**（含 Tab、行尾空格、空行、行 1 前导空行） |
| 标题模式 | `auto` 首次探测 → `titleMode:'none'`、`titleSource:'filename'`、`title='浮世地域集'`、`titleLine=null`；3 个 H1 均为根节点；持久化后显式传 `titleMode:'none'` 结果不变 |
| 根节点 | 3 个：`现实模版` / `虚构国度` / `设定`（`blockType:'heading'`、`heading:1`、`rawLevel:1`、`depth:0`） |
| 可表达树 | `validateLoreTreeInvariants(nodes)` 为空；`parse(serialize(doc, {preserveRaw:false}))` 的 `parentId`/兄弟顺序与内存树一致 |
| 节点总数 | `keepEmptyItems=true`：**1031**（heading 3 + bullet 1010 + empty 6 + quote 3 + image 9 + text 0）；`keepEmptyItems=false`：1025 |
| 最大深度 | 9；`stats.roots=3`；`stats.h1Count=3`；`stats.empties=6`；`stats.quotes=3`；`stats.images=9` |
| Tab=4 父子 | 行 9 `明澜市` 的父节点文本为 `东部经济特区`（`明澜市.depth=5`）；行 504-509 的 `长明`、`德特明斯共治联盟`、`卡埃鲁姆`、`萨拉提艾德诸国`、`静默海大岛群`、`远陆统合国` 父节点为 `恒常席位`（depth 7）；行 523 `谋易` 父节点为 `势力`（depth 3） |
| 空列表项 | 行 10、629、632、659、919、1036 均生成 `blockType:'empty'` 节点（`markdown:''`），未被丢弃 |
| 引用 | 41-42 合并为 1 个 quote 节点（`markdown` 两行，用 `\n` 连接；42 行 9 个前导空格已 trim）；442、600 各 1 个 quote 节点 |
| 图片 | 9 个 `blockType:'image'` 节点；父节点文本依次为：107→`局徽：监察之眼（对外：九州共识传媒）`、128→`寓意： 象征情报网络如根系般深入地下的每一个角落，从混沌中汲取信息，转化为可视的数据。`（`**寓意：**` 转纯文本后保留其后的空格）、138→`三科：若木 —— 隐秘办事科`、148→`四科：扶桑 —— 武装镇暴科`、158→`常识塑造处：北斗`、168→`后勤维护处：堙洪`、188→`下层决策室：幽荧`、198→`设备研发处：天工`、209→`境外行动处：山海`；`target` 保持原 mubu URL |
| 列表内标题 | 行 75：`blockType:'bullet'`、`heading:3`、`markdown:'**阶级划分（以火焰热度命名）：**'`、`text:'阶级划分（以火焰热度命名）：'`；规范写回仍为 `- ### **阶级划分（以火焰热度命名）：**` |
| 行内格式 | 行 2 `text='现实模版'`；行 103 孤立 `*` 保留字面；行 933 `text='本质： 它是“逻辑的真空”。在这里， $1+1=2$ 不一定成立，苹果不一定落地。'`（无 `****`） |
| 双链 / 块 ID | 行 403 `[[大静默]]`、406 `[[恋爱请在世界毁灭后]]` 解析为页链；行 554 `[[#^lingneng\|【灵能】]]` 为块引用（`linkpath:''`、`blockId:'lingneng'`）；行 628 `blockId:'lingneng'`、`markdown:'【灵能】'`；给该节点加标签时**不追加**新 ID，meta 键 `设定/浮世地域集.md#lingneng` |
| 懒生成 | 给无 ID 节点（如 `长明共和国`）加标签/关系：仅该行行尾追加 ` ^rl-xxxxxx`，其它行不变（字节比较） |
| 链接 | 行 439 `[3](http://file/...)`、`[4](...)` 原样保留；不渲染为可点击外链 |

**`恋爱请在世界毁灭后.md`**（708 字节；15 行；无末尾换行）

| 断言 | 期望 |
|---|---|
| 未修改往返 | 字节级一致（含第 2、4、6、8 行空行） |
| 标题 | `auto` 首次探测 → `titleMode:'lone-h1'`；`title='恋爱请在世界毁灭后'`、`titleSource='h1'`、`titleLine='# [[恋爱请在世界毁灭后]]'`；不进入节点树；持久化 `titleMode:'lone-h1'` 后新增第二个 H1 仍保持首 H1 为标题（第二个 H1 成为节点） |
| 节点 | 10 个根 bullet 节点、无子节点、`maxDepth=0`、`stats.h1Count=1`；`blankBefore` 依次为 `[1,1,1,1,0,0,0,0,0,0]` |
| 双链 | 行 3 `[[大静默]]` 为页链；标题行不被解析为节点 |
| 修改局部性 | 编辑/新增/删除任一节点后，未修改节点行与空行保持原样 |

---

## ③ `LoreStore` 状态、动作与浮层约定

> 以下签名以 `src/core/contracts.ts` 为准；本节解释语义、默认行为与组件读取方式。

### 3.1 State 字段

`state` 为 `reactive` 对象；**组件只读**，修改一律走动作。字段清单见 `contracts.ts::LoreStoreState`，分组：

| 组 | 字段 |
|---|---|
| 生命周期 | `status`（`idle/loading/ready/error`）、`error`、`saveError`、`warnings`、`saving`、`pendingWriteCount`、`lastSavedAt` |
| 数据 | `settings`、`docs`、`docsByPath`、`indexes`、`meta`、`ui` |
| 当前上下文（派生） | `activeDocPath`、`activeUid`、`activeDoc`、`activeIndex`、`activeNode`、`activePath` |
| 视图与检索 | `view`（镜像 `ui.view`）、`scope`（镜像 `ui.scope`）、`foldedUids`（活动文档大纲折叠）、`foldedByDoc`（全部文档大纲折叠）、`navFoldKeys`（导航树折叠键集合）、`revealTick`、`navFocus`、`searchQuery`、`searchResult` |
| 链接/关系 | `backlinks`、`activeBacklinks`、`activeOutgoingLinks`、`activeRelations` |
| 交互 | `overlays`、`clipboard`、`canUndo`、`canRedo`、`historyDepth`、`conflict` |

派生规则：

- `state.activeNode` = `activeIndex.byId.get(activeUid)`；`activePath` = `lorePath(activeIndex, activeUid)`；`activeDoc` = `docsByPath[activeDocPath]`。
- `foldedByDoc`：遍历 `ui.folded[docPath]`，用 `uiKeyToUidMap(indexes[docPath])` 解析为 uid 集合（未命中键丢弃）；`foldedUids = foldedByDoc[activeDocPath] ?? ∅`。**大纲/导图折叠动作（`toggleFold/setFold/foldAll/unfoldAll/foldToLevel`，均带 `docPath`）同时更新 `ui.folded[docPath]`（写 UI 键）与 `foldedByDoc[docPath]`**。
- `navFoldKeys`：`new Set(ui.navFold)` 的镜像；**导航树折叠动作（`toggleNavDocFold/setNavDocFold/toggleNavNodeFold/setNavNodeFold/clearNavFold`）与 `collapseNavUnrelated` 只读写 `ui.navFold` 与 `navFoldKeys`，不触碰 `ui.folded`**。两套折叠相互独立（导航树 vs 大纲/导图）。
- `activeRelations`：`activeNode?.blockId` 存在时，以 `{kind:'node',docPath,blockId}` 调 `relationsOf(meta.relations, endpoint, lookup)`；否则 `[]`。
- `activeBacklinks`：`activeNode?.blockId` 存在 → `backlinksForNode(backlinks, docPath, blockId)`；否则 → `backlinksForNote(backlinks, activeDocPath)`。
- `activeOutgoingLinks`：`activeNode` ? `scanNodeLinks(activeNode, resolver)` : `[]`。
- `canUndo/canRedo/historyDepth`：当前活动文档的 `LoreHistoryState`。
- `pendingWriteCount`：`VaultIO.pendingCount()` + 待保存 data.json（0/1）。

### 3.2 动作清单

完整签名见 `contracts.ts::LoreStore`。按用途分组（调用示例省略 `store.` 前缀）：

| 分组 | 动作 |
|---|---|
| 生命周期 | `load()`, `reload(options?)`, `save()`, `updateSettings(patch)`, `resolveConflict(choice)`, `dismissError()`, `dismissSaveError()`, `dispose()` |
| 导航 | `selectDocument(docPath|null, options?)`（同步）, `selectNode(docPath, uid|null, options?)`（同步）, `openLocation(loc, options?)`（同步）, `goBack()`（同步）, `goForward()`（同步）, `setView(view)`, `setScope(scope)`, `setNavFocus(docPath, uid|null)`, `collapseNavUnrelated(docPath?)`, `setSearchQuery(q)`, `clearSearch()`, `openLink(raw, sourceDocPath, options?)`, `openNote(path, options?)`, `createDocument(title, options?)`, `setDocumentTitleMode(docPath, mode)` |
| 查询 | `getNode(docPath, uid)`, `effectiveWeightOf(docPath, uid)`, `resolvePeek(target)`, `searchLinkTargets(query, options?)` |
| 大纲/导图折叠（按文档） | `toggleFold(docPath, uid)`, `setFold(docPath, uid, folded)`, `foldAll(docPath)`, `unfoldAll(docPath)`, `foldToLevel(docPath, level)` |
| 导航树折叠（`ui.navFold`） | `toggleNavDocFold(docPath)`, `setNavDocFold(docPath, folded)`, `toggleNavNodeFold(docPath, uid)`, `setNavNodeFold(docPath, uid, folded)`, `clearNavFold(docPath?)` |
| 结构编辑（显式 docPath） | `addNode(docPath, input)`, `addSibling(docPath, uid, placement, markdown?)`, `addChild(docPath, uid, markdown?)`, `addRoot(docPath, markdown?, options?)`, `splitNode(docPath, uid, beforeMarkdown, afterMarkdown)`, `updateNodeMarkdown(docPath, uid, markdown, options?)`, `setHeading(docPath, uid, heading)`（返回 boolean）, `indentNode(docPath, uid)`, `outdentNode(docPath, uid)`, `moveNode(docPath, src, target, mode, placement?)`, `moveNodeUp(docPath, uid)`, `moveNodeDown(docPath, uid)`, `deleteNode(docPath, uid)`, `mergeNodeWithPrevious(docPath, uid, mergedMarkdown?)`, `mergeNodes(docPath, src, target, mergedMarkdown)`, `copySubtree(docPath, uid)`, `cutSubtree(docPath, uid)`, `pasteClipboard(docPath, targetUid, position)`, `pastePlainText(docPath, targetUid, position, text)`, `duplicateNode(docPath, uid)` |
| 元数据 | `ensureBlockId(docPath, uid)`, `setNodeTags(docPath, uid, tags)`, `setNodeWeight(docPath, uid, weight)`, `setNodeKind(docPath, uid, kind)`, `setNodeImageUi(docPath, uid, imageKey, ui)`, `createTag(name, weight?)`, `setTagWeight(name, weight)` |
| 关系 | `addRelation(input)`, `removeRelation(id)`, `updateRelation(id, patch)`, `cleanupOrphanData()` |
| 链接 | `insertLink(input)`, `createLinkedNode(input)`, `refreshLinks()`, `resolveEmbed(target, docPath)`, `refreshEmbeds()` |
| 导入/图片 | `importMarkdown(docPath, targetUid|null, text, options?)`, `importImage(docPath, uid, input)` |
| 撤销/重做 | `undo(docPath?)`, `redo(docPath?)` |
| UI | `setPaneWidth(pane, w)`, `resetPaneWidth(pane)`, `setPaneClosed(pane, closed)`, `setTreeDirection(dir)`, `setTreeEdgeStyle(style)`, `setScrollPosition(docPath, pos)`, `setMapViewport(docPath, view)`, `setLinksOpen(open)`, `setReferenceTab(tab)` |
| 浮层 | `openTagPanel(target,x,y)`, `closeTagPanel()`, `openRelationPanel(target,x,y,focusId?)`, `closeRelationPanel()`, `openLinkPicker(input)`, `setLinkPickerQuery(q)`, `closeLinkPicker()`, `openContextMenu(menu)`, `closeContextMenu()`, `openPeek(target,x,y,options?)`, `closePeek()`, `moveOverlay(overlay,x,y)`, `closeOverlay(key)`, `closeAllOverlays()` |

### 3.3 关键动作语义

#### 加载与重载（`load` / `reload` / `save`）

- `load()`：
  1. `status='loading'`；`adapter.loadPluginData()` → `normalizePluginData(raw, options.settings)`；`LoreDataVersionError` → `status='error'`、`error` 提示、**不写**。成功后 `state.settings`/`meta`/`ui` 就位。
  2. `adapter.listMarkdown(settings.settingsFolder, { recursive:true, excludePrefixes:[解析后的附件目录] })`；读取全部文本后按文档处理：
     - **titleMode**：若 `meta.docs[docPath]?.titleMode` 有效则使用；否则先以 `'auto'` 探测（解析一次或预判）并把结果写入 `meta.docs[docPath].titleMode`（本次加载末尾随 data.json 保存）。
     - **embed URL 预解析**：对每篇用 `extractEmbedTargets(text)` 收集 `![[target]]`，逐个经 `options.embedResolver`（缺省 `adapter.resolveLink(target, docPath)` → 非空则 `adapter.getResourcePath(path)`）解析为 URL 或 `null`，写入 embed 缓存（键 `${docPath}|${target}`）。
     - **解析**：`parseLoreMarkdown(text, { docPath, tabSize, keepEmptyItems, meta, titleMode, inlineOptions })`，其中 `inlineOptions.resolveEmbed = t => cache.get(`${docPath}|${t}`) ?? null`（`wikilinkTitle` 可传入基于 `docsByPath`/`adapter` 的解析器），从而 `node.html` 中的 `![[...]]` 生成时即带可用 `src`；若 `titleMode:'lone-h1'` 但返回 `titleMode:'none'`，把 `meta.docs[docPath].titleMode` 更新为 `'none'`。组装 `LoreDocument`（`basename`、`title`、`titleSource`、`titleLine`、`source` 含 `stat`/`loadedAt`、`warnings: parsed.warnings`）；`stat` 失败则 `mtime/size=null`。`state.warnings` = 全部文档 `warnings` 的扁平汇总（加载/重载开始置 `[]`）；单篇读取/解析失败：跳过该篇，记入 `error`（取第一条），继续加载其它篇。
  3. 建 `indexes`、`backlinks`（resolver：`resolveLinkpath` 先查 `docsByPath` 的精确/去 `.md`/basename 匹配，再 `await adapter.resolveLink`；注意 `buildBacklinkIndex` 是同步的 → 链接解析结果需先批量预取并缓存在 Map 里，或首次用本地匹配 + 异步补全后重建；**约定**：本地可解析的同步完成，无法本地解析的暂记 `resolved:false`，随后异步批量 `adapter.resolveLink` 完成后重建一次索引）。
  4. 恢复 UI：`activeDocPath` 不存在 → 取 `docs[0]?.docPath ?? null`；`activeBlockId` → 在 active index 找节点；否则 `activeWeakKey` → `findNodeByUiKey`；否则取首个根节点；`ui.folded` 经 `uiKeyToUidMap` 解析为 `foldedByDoc`（`foldedUids = foldedByDoc[activeDocPath] ?? ∅`）；`navFoldKeys = new Set(ui.navFold)`；`searchQuery = ui.query` → `searchLoreDocuments`；`view = ui.view`；`scope = ui.scope`；`navFocus = null`；重建 `activeRelations` 等。
  5. `status='ready'`；若步骤 2 写入了新探测的 `meta.docs`（或 `titleMode` 回退）→ 防抖保存 data.json；`lastSavedAt=now`。
- `reload(options?)`：
  - 先 `await save()`（冲刷本地待写）。
  - `options.docPath`：重读该篇（不存在则按外部删除处理：移入 orphans、从 docs 移除）；使用已持久化的 `titleMode` 重新解析（同上 embed 预解析 + `inlineOptions`）、重水合、重建索引/反向链接、按 `activeBlockId`/弱键恢复当前节点（失效则回退根）；`lone-h1` 回退 `none` 时更新 `meta.docs`。
  - 无 `docPath`：重新 `load()` 全流程（保留当前 UI 中仍可解析的位置）。
- `save()`：
  - `await vaultIO.flushAll()`；然后立即保存 `data.json`（取消防抖定时器，`adapter.savePluginData({ version:1, settings, meta, ui })`）；`saving` 在期间为 true；成功 `lastSavedAt=now`、`saveError=null`；失败设 `saveError` 并保留 dirty 状态待下次重试。**必须可重入/幂等**（并发调用共享同一 Promise）。

#### 选择与历史导航（全部同步）

> `selectDocument` / `selectNode` / `openLocation` / `goBack` / `goForward` 均为**同步**方法：全部设定文档已在内存，跨文档选择在同一调用栈内完成，不存在「先 await 切文档再选节点」的竞态。`selectNode(docPath, uid)` 若发现 `docPath !== activeDocPath`，先同步执行 `selectDocument` 内部逻辑，再选中节点。

- `selectDocument(docPath, options)`：
  - `docPath=null` → 清空 active 上下文；`options.keepSearch === false` 时清空 `searchQuery`；**默认保留搜索词**（切换文档不丢筛选）。`options.view` 存在时 `setView`。
  - 切换文档时：若当前 `activeUid` 属于新文档则保留；否则尝试 `ui.positions[docPath]?.anchorBlockId` 找节点；否则 `null`。更新 `ui.activeDocPath`、`foldedUids`、保存（防抖）。
  - 刷新 `activeRelations/activeBacklinks/activeOutgoingLinks`。
- `selectNode(docPath, uid, options)`：
  - 若 `docPath !== activeDocPath` → 同步切换活动文档（同上逻辑）；`uid` 必须存在于该文档（否则视为无效，置 `null`）；`options.switchView` → `setView`。
  - 更新 `activeUid`、`ui.activeBlockId`/`activeWeakKey`、`ui.positions[docPath].anchorBlockId`；`options.recordHistory !== false` 且目标与当前不同 → 把**旧位置**压入 `ui.historyBack`（上限 50），清空 `ui.historyForward`；`options.reveal !== false` → `revealTick++`；刷新 `active*` 派生字段。
- `openLocation(location, options)`：同步解析 `docPath`（必须存在；null 清空）→ 解析节点：`location.uid` 存在且有效 → 用它；否则 `blockId` 在文档 index 中按 `.blockId` 查找；否则 `weakKey` → `findNodeByUiKey`；否则 `null`。设置 `view`/文档/节点；`options.recordHistory !== false` 时压栈。
- `goBack()`：`historyBack.pop()` → 把当前位置压入 `historyForward`（上限 50）→ 应用位置（不压栈）。`goForward()` 对称。无历史则无操作。
- `setView(view)`：若与当前不同 → 把当前位置（旧 view）压入 `historyBack`、清空 `historyForward`；`ui.view=view`、`state.view=view`；不改变 active 节点；保存。
- `setSearchQuery(q)`：`state.searchQuery=q`、`ui.query=q`；`searchResult=searchLoreDocuments(docs, indexes, q)`；不改变折叠/选择；保存（防抖）。

#### 折叠（大纲/导图）与导航树折叠

- **两套独立折叠**：
  - 大纲/导图折叠：`ui.folded[docPath]`（UI 键数组）↔ `foldedByDoc[docPath]`（uid 集合）；`toggleFold(docPath, uid)` / `setFold(docPath, uid, folded)` 解析 uid 的 `pathIndex`（`flattenAllRows`）与 `nodeUiKey`，增删 `ui.folded[docPath]` 中的 UI 键（空数组时删除该 doc 键），同步 `foldedByDoc` 与 `foldedUids`，防抖保存 data.json。`foldAll(docPath)` = `loreFoldedIdsForLevel(rootUids, childrenOf, 1)` 映射为 UI 键；`unfoldAll(docPath)` = `[]`；`foldToLevel(docPath, level)` 用 `loreFoldedIdsForLevel`（`level=Infinity` → `[]`）。折叠动作不改变 active/选择/历史。
  - 导航树折叠：`ui.navFold`（`docPath` 或 `${docPath}#${uiKey}`）↔ `state.navFoldKeys`。`toggleNavDocFold(docPath)` / `setNavDocFold` 增删 `docPath` 项；`toggleNavNodeFold(docPath, uid)` / `setNavNodeFold` 增删 `${docPath}#${nodeUiKey(node, row.pathIndex)}` 项；`clearNavFold(docPath?)` 清空全部，或仅删除该文档的 `docPath` 与 `${docPath}#...` 项；均防抖保存。大纲折叠不影响导航树，反之亦然。
- **`collapseNavUnrelated(docPath?)`**：`targetDoc = docPath ?? activeDocPath`（无 → 无操作）；`currentFoldIds` = `navFoldKeys` 中 `${targetDoc}#...` 项经 `uiKeyToUidMap(indexes[targetDoc])` 解析出的 uid；`activePathIds` = 若 targetDoc 为活动文档且 activeUid 存在则 `lorePathIds(activeIndex, activeUid)`，否则 `[]`；`result = loreNavCollapseIds(index.live, uid => index.children.get(uid) ?? [], activePathIds, currentFoldIds, { pinOpenIds: [] })`；从 `ui.navFold` 删除该文档全部 `${targetDoc}#...` 项后加入 `result` 对应的 `${targetDoc}#${nodeUiKey(node, pathIndex)}`；同步 `navFoldKeys`；防抖保存。**只写 `ui.navFold`，不写 `ui.folded`**。

#### 文档创建与标题模式

- `createDocument(title, { folder } = {})`：
  1. `docPath = resolveDocumentCreatePath(settings.settingsFolder, folder, title)`（`doc-path.ts`）；为 `null` → 返回 `null`（不写文件、不改 meta）。
  2. 重名检查：`docPath` 已存在 → 在文件名追加 ` 2`、` 3`…（`标题 2.md`、`标题 3.md`，保留目录与 `.md`），最多 999 次；全部占用 → 返回 `null`；最终路径再次断言 `isSettingNotePath(finalPath, settingsFolder)`。
  3. `await adapter.create(finalPath, '# ' + sanitizeDocumentTitle(title) + '\n')`；失败 → 返回 `null`（不登记 meta）。
  4. 解析并登记 `meta.docs[finalPath] = { titleMode: 'none' }`；加入 `docs/indexes`；`selectDocument(finalPath)`；防抖保存 data.json；返回 `finalPath`。
  - 新文档的 H1 永远是根 heading 节点（`titleSource:'filename'`、`title=basename`），后续加列表/子节点不会触发标题翻转。
- `setDocumentTitleMode(docPath, mode)`（唯一允许翻转 `titleMode` 的入口）：
  - 文档不存在 → false；`doc` 的当前模式（`meta.docs[docPath]?.titleMode ?? 'none'`）等于 `mode` → true（无操作）。
  - `→ 'none'`（要求 `doc.titleLine` 非空）：以 `titleLine` 解析出 heading 节点（`rawLevel=1`、`heading=1`、`markdown` 为 H1 正文、`blockId` 若标题行有则复用）；把现有全部根节点改为该 heading 的子节点（`parentId = heading.uid`，重算 `depth`；标题不贡献缩进，原根非 heading 节点缩进不变，只有缩进变化的节点置 `dirty`）；`titleLine=null`、`title=basename`、`titleSource='filename'`；校验候选树（如根中存在 heading `rawLevel<=1` 会违反 I1 → false）。
  - `→ 'lone-h1'`（要求 `doc.titleLine === null`）：取第一个根节点，要求 `blockType==='heading'`、`rawLevel===1`、`blockId===null`、无 meta 键、无关系端点指向它（否则 false）；用其原始行（`!dirty && rawLines[0]`）或 `'# ' + node.markdown` 作为新 `titleLine`；`title = node.text`、`titleSource='h1'`；其子节点上提为根并放回该节点原位置；移除该 heading 节点；校验候选树（如与后续根 heading 层级冲突 → false）。
  - 成功后：`meta.docs[docPath].titleMode = mode`、更新 `doc.title/titleLine/titleSource`、替换节点、重建索引/搜索/backlinks、清空该文档历史、排队写回 Markdown 并保存 data.json；返回 true。任何校验失败不修改并返回 false。

#### 结构编辑（显式 docPath + 可表达树校验）

- **统一流程**：每个结构动作先复制候选节点数组（`clone` 节点对象）→ 按下方落点规则在候选上修改 → `validateLoreTreeInvariants(candidate)`。有违规 → **直接返回 null/false/[]，不改文档、不压历史**；无违规 → `checkpointLore(history, snapshotBefore, { group: null })` → 用候选替换 `doc.nodes` → 重建 `indexes[docPath]`（含 `activeIndex`）、重算 `searchResult`（有 query 时）、刷新 `backlinks` / `active*` 派生 → 排队写回（`vaultIO.scheduleWrite(docPath, serializeLoreDocument(nextDoc), baseHash)`；写回前再次断言不变式）。**结构动作不 await 写盘**；写失败/冲突通过 `saveError`/`conflict` 暴露。所有 `uid` 必须属于 `docPath`，否则返回失败。
- 新节点 uid：store 维护每文档 `uidSeq`（起始为解析后最大 `n` 序号 + 1）；新 uid = `n${seq++}`，永不复用；`docPath` = 文档路径；`blockId=null`；`tags=[]`；`weight=null`；`kind=null`；`images=[]`；`heading`/`blockType` 按入参；`source={lineStart:-1,lineEnd:-1,rawLines:[],blankBefore:0,dirty:true}`；`depth` 由索引重算；`sortOrder` 重排为 `index*1000`。
- **落点规则（所有「新建/粘贴/导入」动作共用）**：
  - `parentUid: null` 或 `targetUid: null` → `resolveDocumentAppendParent(index)`：返回 `null` 时追加到根级末尾，返回 uid 时经 `resolveLastChildTarget` 追加为该 heading 末尾子树；**永不产生「根 heading 之后的根级非 heading 节点」**。
  - `parentUid` 非空 / `inside` / `last-child` → `p = resolveLastChildTarget(index, parentUid)` 后追加为 `p` 的最后一个子节点（`p` 为 `image` 时校验拒绝（叶子）；`p` 为 `text` 时允许，text 可带子节点且缩进按 `2×非heading祖先数` 输出）。
  - `first-child` → 插入目标 `children` 首位（heading 目标：新 non-heading 排在 heading 子节点之前，合法；新 heading 排在 non-heading 子节点前会违反 I2 → 校验拒绝）。
  - `before` / `after`：新节点为 bullet 且目标是 heading 时，`after` 改为插入为该 heading 的**首个子节点**；`before` 保持同级字面位置（若目标前已有 heading 兄弟 → 校验拒绝）；新节点为 heading 时按字面位置（I1/I3 校验）。
- `addNode(docPath, input)`：`docPath` 必须已加载；`input.parentUid !== undefined` 时走 `parentUid` 规则（`placement` 忽略）；否则用 `targetUid` + `placement`（默认 `'after'`）；`blockType` 默认 `'bullet'`；bullet/empty 由 `markdown.trim()` 决定（空→`empty`、非空→`bullet`，trim 后存储）；`'heading'` 时要求 `markdown.trim()` 非空（否则返回 null），`rawLevel = clamp(1..6, input.heading || 1)`、`heading = min(3, rawLevel)`；`markdown` 默认 `''`；候选树（I1–I6）校验失败返回 null。
- `addSibling(docPath, uid, placement, markdown?)`：等价 `addNode(docPath, { targetUid: uid, placement, markdown, blockType: 'bullet' })`。
- `addChild(docPath, uid, markdown?)`：等价 `addNode(docPath, { parentUid: uid, placement: 'last-child', markdown, blockType: 'bullet' })`（沿最后 heading 子链下钻）。
- `addRoot(docPath, markdown?, { heading } = {})`：等价 `addNode(docPath, { parentUid: null, markdown, heading, blockType: 'bullet' })`（文档级追加位；含根 heading 的文档落到最后一个根 heading 的末尾子树）。
- `splitNode(docPath, uid, beforeMarkdown, afterMarkdown)`：
  - `image` 节点 → 返回 null（图片原子不可拆分）。
  - 原节点按 I6 归一：bullet/empty 按 `beforeMarkdown.trim()` 互转（空→`empty` 且 `heading` 归 0、`rawLevel=null`；非空→`bullet`）；`quote` 行 trim/去空行后须非空；`text`/`heading` trim 后须非空且 text 不得命中行首语法；归一失败 → 返回 null（不改）。
  - 新节点按 I6 归一：bullet/empty 由 `afterMarkdown.trim()` 决定（空→`empty`，否则 `bullet`，`heading=0`）；`afterMarkdown` 若非空且匹配 `/^#{1,6}\s/`（会被重解析成 heading 前缀）→ 返回 null；无 blockId/meta/children，`source` 新建；`dirty=true`。
  - 插入位置：原节点是 `heading` → 新节点成为该 heading 的**首个子节点**；其他节点（含 `text`）→ 原节点的下一个同级兄弟（children 仍归原节点；`text` 若为根则新节点仍为根级）。
  - 原节点保留 blockId/标签/权重/子节点；历史 group null；返回新 uid（候选树校验失败 null）。
- `updateNodeMarkdown(docPath, uid, markdown, options?)`：**返回 boolean**（成功/无变化 true；内容不合法 false 且不改任何状态）。流程：
  1. 按 1.4.6 I6 归一/校验（`validateLoreNodeContent` 同规则）：
     - 所有节点：若 `extractBlockId(markdown).blockId !== null`（末尾 ` ^id` 会被解析器当作块 ID 抽走）→ false；
     - `bullet`/`empty`：`m = markdown.trim()`；`m === ''` → `blockType='empty'`、`heading=0`、`rawLevel=null`；否则 `blockType='bullet'`；若 `heading===0` 且 `/^#{1,6}\s/.test(m)` → false；
     - `quote`：`m = markdown.split('\n').map(l => l.trim()).filter(Boolean).join('\n')`；`m === ''` → false；否则 `blockType` 仍为 quote、`markdown=m`；
     - `text`：`m = markdown.trim()`；`m === ''` 或匹配 `/^#{1,6}\s/`、`/^[-*+](?:[ \t]|$)/`、`/^>/`、整行图片语法 → false；否则 `markdown=m`；
     - `heading`：`m = markdown.trim()`；`m === ''` → false；否则 `markdown=m`（`rawLevel/heading` 不变）；
     - `image`：`m = markdown.trim()`；必须 `parseInlineImage(m)?.raw === m` → 否则 false；`images = extractImageRefs(m)`。
  2. 归一后 `m === node.markdown && blockType/heading 未变` → 返回 true（不 checkpoint、不写回）。
  3. `checkpointLore(..., { group: options?.group === null ? null : (options?.group ?? 'text:' + docPath + ':' + uid) })`；更新 `blockType`/`heading`（必要时）/`markdown`/`text`/`html`（`renderInlineMarkdown(m, inlineOptions)`）/`images`、`dirty=true`；**若从 empty 变 bullet 或反之，同步 blockType 与 heading**；不改变 blockId/父子关系；重算搜索/backlinks 并排队写回；返回 true。
- `setHeading(docPath, uid, heading)`：返回 boolean，失败不改。`empty` 节点保持 `empty`（heading 0，返回 false 除非 heading===0）；`bullet`：设为 0-3；若设为 `0` 且 `markdown` 匹配 `/^#{1,6}\s/` → 返回 false（会撞标题前缀）；写 `heading`、`dirty=true`（group null）；`heading`：`newRawLevel = Math.max(1, Math.min(6, heading || 1))`，在候选上改 `rawLevel/heading`（并确认 `heading-content` 非空）后校验 I1/I2/I3（父 heading 层级 < 新层级、子 heading 层级 > 新层级、前后 heading 兄弟层级不增），通过才提交；其他 `blockType` 返回 false。
- `indentNode(docPath, uid)`：前置拒绝：节点是 `heading`（不能成为非标题子节点）；无前一兄弟 `prev`；`prev.blockType === 'image'`（叶子）。候选：`planIndentMove`（allowRoot:true）→ `applyLoreMovePlan` → 校验 → 提交；成功后展开新祖先（从 `ui.folded[docPath]` 移除被移动节点所有祖先的 UI 键）并 `revealTick++`。
- `outdentNode(docPath, uid)`：前置拒绝：节点是 `heading`；无父节点；**父节点是 `heading`**（非标题节点不能成为 heading 的兄弟，否则违反 I2）。候选：`planOutdentMove`（allowRoot:true）→ 应用 → 校验 → 提交；成功同样展开祖先并 `revealTick++`。
- `moveNode(docPath, sourceUid, targetUid, mode, placement?)`：
  1. 源/目标校验；落点修正（保证可表达）：`mode='inside'` 且源节点非 heading → 目标改为 `resolveLastChildTarget(index, targetUid)` 后追加为末尾子节点；`mode='after'` 且目标为 heading 且源节点为非 heading → 改为把源节点作为目标的首个子节点（即插到目标 `children[0]`；若目标无子节点则等价 `inside`）；`mode='root'`（且 `placement.allowRoot===true`）且源节点非 heading → 目标改为 `resolveDocumentAppendParent(index)` 的结果（若有则成为该 heading 的末尾子树，否则根级末尾）。其余按 `planLoreMove`（调用方移动根节点时须传 `placement.allowRoot: true`）。
  2. 在候选上 `applyLoreMovePlan` → 重算排序 → `validateLoreTreeInvariants`；违规或计划为空 → false 且不修改。
  3. 提交：checkpoint、替换、重建索引/搜索/backlinks、展开被移动节点的新祖先（移除 `ui.folded[docPath]` 中相关 UI 键）、排队写回；若被移动节点是 active 或其后代 → `revealTick++`；返回 true。
  - 典型拒绝：把 heading 移入非 heading；破坏同级 heading 层级不增（如交换 `# A` 与 `## B` 为 `## B` 在 `# A` 前且父链冲突）；把非 heading 插入到某 heading 已有 heading 子节点之后（调用方应走 `inside` 下钻）。
- `moveNodeUp(docPath, uid)` / `moveNodeDown(docPath, uid)`：取前一/后一兄弟，用 `planMoveUp/Down`（allowRoot:true）→ 应用 → 校验 → 提交（失败 false）。交换根 heading 与非 heading 兄弟、破坏标题层级的交换会被校验拒绝。
- `deleteNode(docPath, uid)`：收集 `subtreeNodes`（含自身）→ 从候选移除；级联移除 `meta.nodes` 键与关系（`removeRelationsForNodes`）；清理 `ui.folded[docPath]` 中相关 UI 键；若 `activeUid` 在子树内 → 移到被删节点之前的兄弟或父节点或 null；校验（合法树删除子树恒满足 I1–I5）→ 提交；返回 true（uid 不存在 → false）。
- `mergeNodes(docPath, sourceUid, targetUid, mergedMarkdown)`：要求 `target` 是 `source` 的**紧邻前一兄弟**（同 parent）；**source 或 target 为 `heading` 或 `image` 时返回 false**（heading 合并破坏标题不变式；image 是原子行）。否则：
  1. 对 `mergedMarkdown` 按 `updateNodeMarkdown` 的 I6 规则归一 target（bullet/empty 按 trim 互转；empty 目标合并进文字 → 变 `bullet`；quote 行 trim/去空行；text/heading 须非空且 text 不命中行首语法；非法 → 返回 false，不改）；`target.blockType/heading/markdown` 按归一结果更新（转 empty 时 heading=0，转 bullet 时 heading 取原 target.heading 或 0）；`dirty=true`、重算 html/text/images。
  2. checkpoint（group null）→ 按 7.7 合并元数据/块 ID/关系 → `source` 的子节点**上提为 target 的同级、紧随 target 之后**（保持原顺序，`parentId=target.parentId`；缩进变化 → `dirty=true`）→ 移除 `source` → 校验 → 提交。
  3. 清理 `ui.folded[docPath]` 中 source 键；若 `activeUid===source.uid` → 改为 `target.uid`；返回 true。
- `mergeNodeWithPrevious(docPath, uid, mergedMarkdown?)`：若节点为 `image` 或前一兄弟为 `heading`/`image` → 处理：节点为 `image` → false；前一兄弟为 `heading` 时不可合并（`outdentNode` 也会拒绝）→ false；否则取前一兄弟 `prev`：有 → `mergedMarkdown ?? prev.markdown + node.markdown` 并调用 `mergeNodes(docPath, uid, prev.uid, merged)`；无 prev 但有 parent → `outdentNode(docPath, uid)`；否则 false。
- `copySubtree(docPath, uid)`：`state.clipboard = { mode:'copy', markdown: serializeNodeSubtreeMarkdown(index, uid, { stripBlockIds:true }).markdown, at: now }`；不修改文档、不压历史。
- `cutSubtree(docPath, uid)`：checkpoint → 收集 `LoreCutPayload`（子树节点深拷贝、子树内 blockId 对应的 `meta.nodes`、以这些 blockId 为端点的关系）→ `markdown = serializeClipboardMarkdown(index, [uid], { stripBlockIds:true })` → 从候选移除子树（级联移除活跃 meta/关系/folded）→ 提交（校验）→ `state.clipboard = { mode:'cut', payload, markdown, at }` → 返回 true。
- `pasteClipboard(docPath, targetUid, position)`：空剪贴板 → `[]`。按下方「导入/粘贴落点（含 heading）」解析插入位置并做 heading 保留/降级；checkpoint 一次（校验通过后才压栈）：
  - `copy`：`parseLoreImport(markdown, { format:'md' })`（**`titleMode:'none'`**，保留所有 H1）→ 生成新节点（新 uid、无 blockId/meta）→ 按落点策略插入候选 → 校验 → 提交；返回新根 uid；剪贴板保留。
  - `cut` 且 `payload.sourceDocPath === docPath`：恢复 payload 节点（保留原 uid/blockId/meta）到新位置，父级按位置设置；若载荷含 heading 且落点不接受 heading，则先递归降级 heading 为 bullet（`heading=min(3,rawLevel)`、`rawLevel=null`）再放置；把 payload.meta 写回 `meta.nodes`（降级节点的块 ID 保留）；把 payload.relations 按（from,to,label）去重后写回（若端点存在）→ 校验 → 提交；清除剪贴板；返回恢复根 uid。
  - `cut` 且不同文档：按 `copy` 语义解析 markdown 插入（剥离 ID/meta）→ 落点策略 → 校验 → 提交；清除剪贴板；返回新 uid。
  - 保留与降级两条路径均不满足不变式（极少见）→ 返回 `[]`，不改文档、不清剪贴板；调用方用 `Notice` 提示「无法粘贴：目标位置在 Markdown 中无法表示」。
  - 粘贴到自身后代：cut 模式下目标不可能在被剪子树内（已删除）；copy 模式允许。
- `pastePlainText(docPath, targetUid, position, text)`：若文本含至少一行匹配列表/标题/引用/图片（`/(^|\n)[ \t]*([-*+]|#{1,6})\s/`）→ `parseLoreImport(text, { format:'md' })`（titleMode none），否则 `format:'txt'`（每行一个 bullet）；落点/heading 降级/校验/失败语义同 `pasteClipboard` 的 copy 分支；返回新根 uid。
- `duplicateNode(docPath, uid)`：`markdown = serializeNodeSubtreeMarkdown(index, uid, { stripBlockIds:true }).markdown`；`parseLoreImport(markdown, { format:'md', ... })`（titleMode none：`# H\n- a` 的副本保留 heading `# H` 及其子节点，不再被 auto 吞掉）→ 插入到 uid 之后（同级；heading 副本保留同 `rawLevel`，同父/同层级兄弟满足 I3；根级 heading 副本位于根 heading 后缀内）→ 校验 → 提交；返回新根 uid（失败 null）。
- **导入/粘贴落点（含 heading，`importMarkdown` / `pasteClipboard` / `pastePlainText` 共用）**：
  1. 输入树 `rootNodes`（解析后的根群，满足 I1–I6）与 `containsHeading = rootNodes.some(n => n.blockType==='heading')`。
  2. **候选 A（保留 heading）**：
     - `targetUid === null`（文档级）：先试「根级末尾」＝现有 roots + rootNodes（根 heading 后缀，按 I2/I3 校验）；若不合法再试「文档级追加父节点」＝`resolveDocumentAppendParent(index)` 的末尾子树（若为 heading 父级，按 I1/I3 校验）。
     - `targetUid !== null`：按 `position` 与「落点规则」计算（`inside/last-child` → `resolveLastChildTarget`；`heading` 目标 `after` → 首个子节点；`before` 后已有 heading 兄弟 → 校验失败）；其中 **`first-child`/first child 插入**按保持导入根顺序置于该父 `children` 开头。
     - 候选 A 必须同时满足：父节点链与 heading 层级（I1/I3）、heading 后缀（I2）、image/text/empty 等结构约束；通过则提交保留 heading 的结果。
  3. **候选 B（降级 heading）**：若 `containsHeading` 且候选 A 不合法 → 对导入子树中**所有** `heading` 节点递归降级：`blockType='bullet'`、`heading=min(3, rawLevel || 1)`、`rawLevel=null`、`dirty=true`、`markdown` 保持（渲染为 `- ### 文本` 的 bullet 标题，文本与子节点全保留）；然后重新按同样落点（此时都是非 heading，`inside/last-child` 走 `resolveLastChildTarget`）校验；通过则提交。
  4. 候选 B 仍不合法 → 返回 `[]` 且不修改。**绝不允许静默丢行**（包括首 H1、`# ` 开头的纯文本、`## 小节` 导入等）。
  - 例：`createDocument` 新文档（`# 标题` 根 H1，titleMode `none`）导入 `# H\n- a` → 候选 A「根级末尾」`# 标题`、`# H`（1>=1 且非 heading 根在前）合法 → 两节并存；导入 `## 小节\n- a` → 根级末尾不合法（1>=2 false）→ 候选 A「文档级追加父节点」= `# 标题`(level1)，`## 小节`(level2) 作为其末尾子树合法；`浮世地域集` 导入 `# H` → 根级末尾追加第 4 个 H1 分区；导入 `## 小节` → 落入最后一个根 heading 子树（层级允许时）或降级 bullet；把 `# 标题\n- a` 粘贴为 bullet 目标的子节点 → 候选 A 因 I1 拒绝 → 候选 B 降级为 bullet heading=1（`- # 标题`）并插入，文本完整保留。

#### 元数据与块 ID

- `ensureBlockId(docPath, uid)`：查找节点；已有 `blockId` → 返回；否则：
  1. 生成唯一 ID（见 1.3；候选集合 = 文档 `collectBlockIds(doc.source.text)` ∪ `meta.nodes` 中该文档的 blockId 部分 ∪ 本会话已知 ID）。
  2. 若节点 `!source.dirty && rawLines.length > 0` **且 raw 正文末尾没有块 ID**（`extractBlockId` 结果 `blockId === null`；重复 ID 降级节点 raw 行尾仍有旧 ID，见 1.3 规则 9）：`rawLines[rawLines.length-1] = rawLines[last].replace(/\s+$/,'') + ' ^' + id`，保持 `dirty=false`（只改这一行）；否则（新建/dirty/**重复 ID 降级节点**）`node.blockId=id`、`dirty=true`，由规范行写回（**替换**旧重复 ID，绝不追加第二个 ID）。
  3. 设 `node.blockId=id`；重建索引以支持 `resolveNodeByBlock`。
  4. **等待该文档当前内容落盘**（`await vaultIO.flush(docPath)`，序列化最新文档）；若写失败/冲突 → 回滚 `blockId` 与 `rawLines` 修改，返回 null。
  5. 返回 id。
- **元数据动作的统一流程（含历史顺序）**：每个动作（`setNodeTags` / `setNodeWeight` / `setNodeKind` / `setNodeImageUi`）：
  1. 若需要块 ID（见 7.6 触发条件）→ 先 `await ensureBlockId`（失败返回 false）；此时节点已带 `blockId`（以及可能的 rawLines 追加/`dirty`），**未修改 meta**。
  2. 采集 `snapshotBefore = captureHistorySnapshot(docPath)`（包含刚生成的块 ID）→ `checkpointLore(history, snapshotBefore, { group: null })`。
  3. 修改 `meta.nodes[key]`（必要时创建/删除空 meta 条目，但**保留块 ID**）；写 `meta.docs[..].heading` 兼容缓存如实现。
  4. 保存 data.json（await）；刷新 `activeRelations`/`effectiveWeight` 等派生；返回 true。
  - `setNodeTags`：`sanitizeNodeTags(tags)`；空数组 → 只写/清除 `tags` 字段（不删除块 ID）；`tagMeta` 不自动创建。
  - `setNodeWeight`：`null` → 清除显式（`weight: null`/删字段）；否则校验合法后写入。
  - `setNodeKind`：`null` → 清除；否则必须为 `KINDS` 键（含 `entry`）。
  - `setNodeImageUi`：`imageKey` = 图片 `raw` 或 `target`；`ui=null` 删除该键；否则合并 `{ hidden?, width? }`（width 取整、>0）；只写 `meta.nodes[key].imageUi`，**不改 Markdown**。
  - **undo 效果**：回退到「有块 ID、无本次标签/权重/分类/图片 UI」的状态；块 ID 不会被删除（1.8）。
- `createTag(name, weight?)`：`normalizeTagName`；空 → false；已存在 → 若传了合法 weight 则更新，返回 false；否则写入 `tagMeta[name] = { weight: weight ?? 'standard', createdAt: now() }`，保存，返回 true。**不压历史**（全局标签池，不可 undo）。
- `setTagWeight(name, weight)`：规范化名称；合法权重；存在则更新，不存在则创建；保存。**不压历史**。

#### 关系

- **关系历史归属**：`relationDocOf(endpointFrom, endpointTo)`：`from.kind==='node'` → `from.docPath`；否则 `to.kind==='node'` → `to.docPath`；否则 `from.kind==='set'` → `from.docPath`；否则 `to.kind==='set'` → `to.docPath`；否则（`note`↔`note`）→ `null`（不进文档历史）。归属文档存在时，关系动作在该文档历史里单步可撤销（group null）；`undo(doc)` 会把 `meta.relations` 恢复到快照值（仅涉及该文档端点的关系）。
- `addRelation(input)`：
  1. 解析 `from`/`to` 为 `LoreRelationEndpoint`：`node` → 要求 `docPath` 在 `docsByPath`；`uid` → 找节点并 `await ensureBlockId`（失败 → null；**此步的块 ID 写回先于快照**）；`blockId` → 节点必须存在（或至少文档已加载且 `collectBlockIds` 含之）；`set` → `docPath` 必须已加载；`note` → `path` 非空、`/\.md$/i`、`await adapter.exists(path)`。任一端无效 → null。
  2. `validateRelationInput({...resolved, label, reverseLabel, description}, meta.relations)`；失败 → null。
  3. 计算 `histDoc = relationDocOf(from, to)`；若 `histDoc` 非空 → `checkpointLore(history[histDoc], captureHistorySnapshot(histDoc), { group: null })`（**在 ensureBlockId 之后**）。
  4. `id = createRelationId(meta.relations.map(r=>r.id), random)`；写入 `{ id, from, to, label, reverseLabel, description, createdAt: now() }`（`reverseLabel`/`description` 统一保留字符串）；保存 data.json；刷新 `activeRelations`；返回记录。
- `removeRelation(id)`：不存在 → false；查找关系并计算 `histDoc = relationDocOf(r.from, r.to)`；若 `histDoc` 非空 → checkpoint（变更前，含该关系）→ 移除 → 保存 → 刷新派生 → 返回 true。undo 可恢复该关系。
- `updateRelation(id, patch)`：合并现有字段，`validateRelationInput(..., { ignoreId:id })`；失败 → false；计算 `histDoc` 并 checkpoint（变更前）→ 更新、保存、返回 true。
- `cleanupOrphanData()`：用异步 `exists` 判断每个关系端点（node：文档与 blockId 存在；set：文档存在；note：`adapter.exists`）；移除 dangling 活跃关系（计数 `removedRelations`）；清空 `meta.orphans.nodes`（`removedOrphanNodes`）、`meta.orphans.relations`（`removedOrphanRelations`）与 `meta.orphans.docs`（`removedOrphanDocs`）；保存；返回计数。

#### 链接

- `insertLink(input)`：解析目标：`node` → 目标文档节点，`await ensureBlockId` 得 `targetBlockId`；`set` → 目标文档 `title` 与完整 `docPath`；`note` → 完整 `path` 与 basename。`alias = input.alias?.trim() || 默认`（node：目标节点 `text` 截断 40 字或 `'未命名节点'`；set：文档标题；note：basename 去 `.md`）。**所有链接均用完整仓库相对路径生成（`shortest: false`），并始终写别名**：
  - node → `buildBlockLink(sourceDocPath, targetDocPath, targetBlockId, { alias, shortest: false })`（同文档仍为 `[[#^id|alias]]`；跨文档 `[[设定/浮世地域集#^id|alias]]`）
  - set → `buildNoteLink(targetDocPath, sourceDocPath, { alias, shortest: false })`（`[[设定/恋爱请在世界毁灭后|恋爱请在世界毁灭后]]`）
  - note → `buildNoteLink(path, sourceDocPath, { alias, shortest: false })`（`[[人物/某角色|某角色]]`）
  - 不得改用 basename（同名笔记/子目录同名设定集会产生歧义），即使候选来自 `searchLinkTargets` 的 subtitle 消歧展示。
  插入到源节点 `markdown`：`replaceRange` 存在 → `before + link + after`；否则 `source.markdown ? source.markdown + ' ' + link : link`。`checkpointLore`（group null）→ 更新源节点（dirty）→ 排队写回 → `refreshLinks()` → 保存 → 返回 true；源节点/目标无效 → false。测试：两篇同名笔记分处 `人物/某角色.md` 与 `其他/某角色.md`、两个子目录同名设定集 → 分别 `insertLink` 后 `openLink` 必须打开各自完整路径目标。
- `createLinkedNode(input)`：新建 bullet 节点（`markdown = input.newText`）插入 `sourceDocPath`：`parentUid` 缺省 `null` → 走 `resolveDocumentAppendParent`（文档级追加位，含根 heading 时落入末尾分区子树）；`parentUid` 非空 → `resolveLastChildTarget` 后追加为末尾子节点。`checkpointLore` 一次 → 校验候选树 → 提交新节点 → `await ensureBlockId(sourceDocPath, newUid)`（失败则回滚新节点与源节点修改并返回 null）→ 构造链接（alias = `input.alias?.trim()` || `newText` 截断 40）→ 按 `input.replaceRange` 替换/追加到 `sourceUid` 节点 → 重算 html、排队写回 + `refreshLinks()` → 返回 `{ uid:newUid, blockId, linkMarkdown }`。
- `refreshLinks()`：重建 `backlinks`（用本地 resolver + 缓存的外部链接解析结果；外部解析异步补全后可再次调用 `refreshLinks`）并更新 `activeBacklinks`/`activeOutgoingLinks`。
- `openNote(path, { newLeaf, subpath } = {})`：`path` 为空或非 `.md` → false；`await adapter.exists(path)` 为 false → false；`await adapter.openNote(path, { newLeaf, subpath })`；异常 → false；成功返回 true。用于 Peek `kind:'note'` 的「进入目标」以及已解析出完整路径的外部笔记跳转（不经 basename 歧义解析）。
- `openLink(raw, sourceDocPath, { newLeaf })`：解析 `parseWikilinks(raw)[0]`；块引用 → 目标文档（`linkpath` 为空则源文档，否则 `adapter.resolveLink` 得到**完整路径**）内按 `blockId` 找节点：设定文档则 `openLocation`（`newLeaf:true` 时改用 `adapter.openNote` 并带 `subpath:'#^'+blockId`），非设定笔记则 `openNote(targetDocPath, { newLeaf, subpath:'#^'+blockId })`；页链/标题链接 → 若解析出的完整路径是设定文档则同步 `selectDocument`，否则 `openNote(targetDocPath, { newLeaf, subpath })`；未解析返回 false 并提示。外链安全规则见 7.9 P9；返回是否成功。
- **Embed 解析（`![[...]]`）**：
  - `resolveEmbed(target, docPath)`：同步读取内部缓存（键 `${docPath}|${target}`；值为 `adapter.getResourcePath(resolvedPath)` 或 `null`）；不触发 IO。
  - 缓存填充：`load()`/`reload()` 预解析（见 3.3 加载步骤）；`refreshEmbeds()` 重新收集所有文档的 `extractEmbedTargets` 与 embed 图片，对每个 `(docPath,target)` 调 `options.embedResolver ?? ((t,d) => adapter.resolveLink(t,d).then(p => p ? adapter.getResourcePath(p) : null))`，重建缓存，并用 `renderInlineMarkdown(node.markdown, inlineOptions)` 重算所有含 embed 的节点 `html`（只改 `html`，不改 `markdown/text/dirty`）；`importImage` 成功后写入缓存（`${docPath}|${fileName}` → `getResourcePath(path)`）并重算该节点 `html`。
  - 订阅仓库事件：非设定文档的 `create/delete/rename`（或命中图片扩展名/附件目录的路径变化）防抖 300ms 调 `refreshEmbeds()`；`settings.attachmentFolder` 变化后也调用一次。
  - 组件只渲染 `node.html`（已带 `src`）；富文本编辑器需要为原子图片提供 `src` 时调用 `store.resolveEmbed(target, docPath)`（同步，未解析返回 null → 渲染占位/`data-target`）。

#### 导入 / 图片

- `importMarkdown(docPath, targetUid, text, { format })`：`parseLoreImport(text, { format })`（md 固定 `titleMode:'none'`，不吞 H1）；按「导入/粘贴落点（含 heading）」策略计算并插入：`targetUid === null` 先试根级末尾、再试 `resolveDocumentAppendParent`，`targetUid` 非空经 `resolveLastChildTarget` 追加；保留 heading 候选不合法 → 递归降级 heading 为 bullet 再试；仍不合法 → 返回 `[]`（不修改、调用方提示）；成功 → checkpoint → 提交；返回新根 uid 列表。
- `importImage(docPath, uid, input)`：
  1. 校验扩展名 ∈ `IMAGE_EXTS`、字节数 ≤ `settings.maxImageBytes`、mime 为图片（若提供）。
  2. 解析附件目录（见 7.10 P10）；`sanitizeAttachmentName(input.fileName)`；重名时 `name-1.ext`、`name-2.ext`… 查 `adapter.exists` 直到唯一；若目录不存在 `adapter.mkdir`。
  3. `adapter.createBinary(path, input.data.buffer 截取正确区间)`；`embed = '![[' + fileName + (input.width ? '|' + Math.round(input.width) : '') + ']]'`。
  4. 写入 embed 缓存（`${docPath}|${fileName}` → `adapter.getResourcePath(path)`）；`checkpointLore`；把 `embed` 追加到节点 `markdown`（非空时前置一个空格）、`dirty=true`、用 `inlineOptions` 重算 `text/html/images`；排队写回；刷新；返回 `{ path, fileName, embed }`。失败返回 null（若文件已创建但节点更新失败，尝试 `adapter.delete` 回滚并清缓存）。
- `resolveEmbed` / `refreshEmbeds` 的实现见上方「Embed 解析」。

#### 撤销 / 重做

- `undo(docPath?)`：`targetDoc = docPath ?? activeDocPath`（无 → false）；取该文档 history；`snapshot = stepLoreHistory(history, captureHistorySnapshot(targetDoc), 'undo')`；无 → false。应用快照：`doc.nodes = clone(snapshot.nodes)`（全部 `source.dirty = true`，`rawLines` 保留但不再视为可信；快照中的块 ID 原样保留，不删除），校验不变式 I1–I6（防御性；失败则回滚历史并返回 false），合并 meta（先删除当前文档 `meta.nodes` 键与涉及关系，再写入快照值；**不触碰 `tagMeta`**），重建索引/backlinks/search/active 派生（`activeUid` 若不存在回退 blockId/弱键/根；仅当 targetDoc 为活动文档时更新 active 派生），排队写回 Markdown 与 data.json；返回 true。`redo(docPath?)` 对称。`canUndo/canRedo` 对活动文档同步更新。**标签池（`tagMeta`）不随 undo 恢复**；`meta.docs` 不随 undo 恢复。
- 历史栈**按文档**；切换文档时不清空；`reload` 重新解析后清空该文档历史（磁盘为准）。

#### 设置 / UI / 浮层

- `updateSettings(patch)`：`normalizeSettings({...state.settings, ...patch})`；持久化；若 `settingsFolder` / `tabSize` / `keepEmptyItems` 变化 → `await reload()` 重扫；若 `attachmentFolder` 变化 → 更新排除前缀、保存并 `await refreshEmbeds()`；同步 `state.ui` 默认值不覆盖已有 UI。
- `setPaneWidth(pane, width)`：`clampWidth(pane, width)` → `ui.widths[pane]`；保存（防抖）。`resetPaneWidth` 用 `resetWidth`。`setPaneClosed` 切换布尔并保存。
- `setTreeDirection` / `setTreeEdgeStyle` / `setLinksOpen` / `setReferenceTab`：设置 `ui.*` 并保存。
- `setScrollPosition`：`ui.positions[docPath] = { ...old, ...position }`；保存防抖（避免滚动卡顿；`save()` 会立即写）。
- `setMapViewport`：合并进 `ui.mapViews[docPath]`；保存防抖。
- 浮层动作严格按 3.4；打开互斥浮层时自动关闭其它互斥浮层；位置写入 `overlays.*.x/y`。

### 3.4 浮层（overlay）状态约定

**单例与互斥**

- `state.overlays` 中每种浮层全局最多一个。**互斥组**：`tagPanel` / `relationPanel` / `linkPicker` / `contextMenu`——打开其中一个立即关闭其余三个。`peek` 独立（可与上述任一共存；但打开 `contextMenu` 不关闭 `peek`）。
- `closeAllOverlays()` 关闭全部 5 个；`Esc` 的关闭顺序（组件实现）：`contextMenu` → `linkPicker` → `tagPanel` / `relationPanel` → `peek`。点击浮层外部关闭互斥浮层（组件调用对应 `close*`）；`peek` 默认不因外部点击关闭（`pinned` 语义见下）。
- 坐标为**视口坐标**（`clientX/clientY`；CSS `position: fixed`）。`FloatingLayer` 负责把浮层夹在视口内并向 store 回写拖动后的坐标（`moveOverlay`）；`peek` 用 `openPeek(target, x, y)` 更新位置。

| 浮层 | 状态字段 | 打开动作 | 关闭动作 | 拖动/关闭约定 | 读取组件 |
|---|---|---|---|---|---|
| 标签面板 | `overlays.tagPanel: { target: {docPath,uid}, x, y } \| null` | `openTagPanel(target,x,y)`（x,y 取触发元素 client 坐标，通常加偏移 8px） | `closeTagPanel()` | 可拖动（`moveOverlay('tagPanel',x,y)`）；Esc/外部点击关闭 | `TagPanel.vue` 读 `target` + `state.activeNode`/`getNode`、`meta.tagMeta`、`effectiveWeightOf` |
| 关系面板 | `overlays.relationPanel: { target:{docPath,uid}, x, y, focusRelationId? } \| null` | `openRelationPanel(target,x,y,focusId?)` | `closeRelationPanel()` | 可拖动（`moveOverlay('relationPanel',...)`）；Esc/外部点击关闭 | `RelationPanel.vue` 读 `target` 节点的 `activeRelations`（若 target 不是 active 节点则用 `relationsOf` + lookup 计算，或先 `selectNode`）、`searchLinkTargets` |
| 链接选择器 | `overlays.linkPicker: { docPath, nodeUid, x, y, query, replaceRange? } \| null` | `openLinkPicker({docPath,nodeUid,x,y,replaceRange,query?})`；`[[` 触发时 `replaceRange` 从 `[[` 起到光标（`{start, end}` 针对源节点 markdown） | `closeLinkPicker()` | 不拖动；输入变化调 `setLinkPickerQuery(q)`；Esc/外部点击/选中后关闭；↑↓/Enter 由组件处理 | `LinkPicker.vue` 读 `linkPicker`、`searchQuery` 相应状态；候选通过 `store.searchLinkTargets(query)` 异步获取（防抖 ~80ms）；选中调 `insertLink` 或 `createLinkedNode` |
| 右键菜单 | `overlays.contextMenu: { x, y, target:{anchor,docPath,nodeUid,selectedUids} } \| null` | `openContextMenu({x,y,target})`（`contextmenu` 事件 `preventDefault` 后） | `closeContextMenu()` | 不拖动；点击外部/Esc/执行菜单项后关闭 | `ContextMenu.vue` 按 `target.anchor`/`target.docPath`/`target.nodeUid` 渲染菜单项并调用 store 动作（**结构/折叠/标签/关系动作的 docPath 一律取 `target.docPath`**，不要假设是活动文档——目录树右键可作用于非活动文档） |
| Peek 预览 | `overlays.peek: { target: PeekTarget, x, y, pinned } \| null` | `openPeek(target,x,y,{pinned?})`（`pinned` 默认 false） | `closePeek()` | 可拖动（`moveOverlay('peek',...)`）；未 pinned 时鼠标离开/外部点击可关闭（组件决定）；Esc 关闭；`pinned:true` 时仅显式关闭 | `PeekPanel.vue` 读 `peek`，`watch` target 调 `store.resolvePeek(target)` 得 `LorePeekContent`；「进入目标」：`node`/`local-node` → `openLocation`，`set` → `selectDocument`，`note` → **`store.openNote(path)` 直接按完整路径打开**（不经 basename 解析，同名笔记不歧义） |

**浮层组件通用约定**

- 统一用 `FloatingLayer` 包裹（渲染到 `body` 的 `.rl-root.rl-portal`），默认 `position: fixed`；`z-index` 令牌：`--rl-z-menu: 1000`、`--rl-z-panel: 1010`、`--rl-z-picker: 1020`、`--rl-z-peek: 990`。
- `TagPanel`：标签池 = `Object.keys(meta.tagMeta)` ∪ 所有节点已用标签（去重）；点击标签切换绑定 → `setNodeTags`（沿用桌面「点击应用/取消」）；权重分段选择器：点击档位 → `setNodeWeight`，点回由标签派生的档位 → 传 `null` 清除显式；「创建标签并指定权重」→ `createTag`；修改标签权重 → `setTagWeight`；Esc/点外关闭由组件调用 `closeTagPanel`。
- `RelationPanel`：来源固定为 `target`；目标搜索框用 `searchLinkTargets`（防抖 80ms，显示 `title` + `subtitle` + 类型图标）；预设 chips 用 `REL_PRESETS`；正/反名与描述输入；提交 → `addRelation({ from:{kind:'node',docPath:target.docPath,uid:target.uid}, to: 解析后的端点, label, reverseLabel, description })`；已有关系行用 `RelationRows`（`removable`）→ `removeRelation`；重复/自连由 store 返回 null，组件用 `Notice`/内联提示。
- `LinkPicker`：候选列表来自 `store.searchLinkTargets(query)`；键盘 `↑/↓/Enter/Esc/Tab`；选中：`node`/`set`/`note` → `store.insertLink({ sourceDocPath: picker.docPath, sourceUid: picker.nodeUid, target, replaceRange: picker.replaceRange })`，然后 `closeLinkPicker()`；若查询非空且无精确命中，列表末尾提供「新建设定节点：`query`」→ `store.createLinkedNode({ sourceDocPath: picker.docPath, sourceUid: picker.nodeUid, newText: query, replaceRange: picker.replaceRange, alias: query })`；失败提示。`[[` 检测与 `replaceRange` 计算由编辑器组件负责（见 5.3）。
- `ContextMenu`：至少覆盖桌面菜单项分组（格式/颜色/清除格式；降级/升级/上移/下移；复制/剪切/粘贴子树；粘贴为同级/子节点；粘贴纯文本；插入/移除关系链接；设置标签；设置关系；打开阅读视图；新建同级/子节点；折叠/展开；删除；撤销/重做）。所有动作的 `docPath` 取自 `target.docPath`（目录树可右键非活动文档节点）；`target.nodeUid === null` 时为文档级菜单（如新建根节点/重命名?）。是否禁用按目标节点类型与剪贴板/历史状态判断（如 heading 的降级/升级禁用；image 不可作为父节点）。格式项调 store 写入 Markdown（如加粗包裹选区需编辑器配合：通过 `updateNodeMarkdown(docPath, uid, md)` 或 `applyInlineFormat` 后提交）；不应直接改 DOM 不落库。
- `PeekPanel`：普通笔记展示 `bodyLines`；设定节点展示标题/正文前 3 段/子节点（最多 8）/反向链接与关系数；「进入目标」：`node` → `store.openLocation({ view:'write', docPath, blockId, weakKey:null, uid })` 并 `store.closePeek()`；`local-node` → `store.selectNode(docPath, uid, { reveal:true })`（同步）+ `closePeek`；`set` → `store.selectDocument(docPath)` + `closePeek`；`note` → **`await store.openNote(path)`** 并 `closePeek`（按 PeekTarget 的完整 `path` 打开，不构造 `[[basename]]` 链接，避免同名笔记歧义；view 仍不直接持有 adapter）。

### 3.5 组件如何读取 store（统一约定）

- `LoreView.onOpen()`：
  ```ts
  const app = createApp(LoreShell)
  provideLoreStore(app, this.plugin.store)   // src/view/lore-context.ts：app.provide(LORE_STORE_KEY, store)
  app.mount(mountEl)
  ```
- `src/view/lore-context.ts`（view 工程师实现）：
  ```ts
  export const LORE_STORE_KEY: InjectionKey<LoreStore>
  export function provideLoreStore(app: App, store: LoreStore): void
  export function useLoreStore(): LoreStore   // inject 缺失时 throw new Error('LoreStore 未注入：请在 LoreView 中 provideLoreStore')
  ```
- **容器组件零 props**：直接 `const store = useLoreStore()`，模板/`computed` 中读 `store.state.xxx`；动作直接 `store.xxx()`。不得把 `state` 或 `store` 通过 props 逐层传递。
- 高频子组件（`WriteRow`、`NavNode`、`RelationRows` 等）按第 ⑤ 节表格接收最小渲染 props；需要写状态时优先调用 `useLoreStore()` 的动作（`WriteRow`、`NavNode`）或用 emit 交给父级（`RelationRows` 等纯展示组件）。
- 组件**不得**直接修改 `state.*` 字段、不得直接持有/调用 `VaultAdapter`、不得直接读写 `data.json` 或笔记文件；全部经 `LoreStore` 动作。
- **图片/嵌入渲染**：`node.html` 由 store 用带 `resolveEmbed` 的 `inlineOptions` 生成，`![[file.png]]` 的 `<img>` 已带可用 `src`；组件直接 `v-html="node.html"`（已清洗）即可，不需要 adapter。富文本 `contenteditable` 需要重建原子图片 HTML 时，调用 `store.resolveEmbed(target, docPath)`（同步）获取 `src`；返回 null 时渲染占位元素（`data-target` 保留），不得直接拼本地路径。
- **外链点击**：`node.html` 中的 `a.rl-external-link` 带 `target="_blank" rel="noopener noreferrer"`，但 Obsidian Electron 中仍须由视图统一 `preventDefault` 后走 `common/external-url.ts::openExternalUrl`（`window.open`）；`span.rl-link.is-unsupported`（含 `http://file/...`）**没有 `href`**，只提示「不支持该链接协议」。所有 `v-html` 容器必须绑定 `common/link-click.ts::handleLoreHtmlClick`（见 5.1/5.2）。
- **导航动作是同步的**：`selectDocument / selectNode / openLocation / goBack / goForward` 不需要 `await`；`selectNode(docPath, uid)` 可直接跨文档（内部同步切文档后选中）。文件读写类（`createDocument / openNote / openLink / importImage / undo / redo / reload / save`）才是 async。
- 响应式约定：`state` 为 `reactive`；高频派生（搜索、折叠、有效权重）在组件 `computed` 中用 core 纯函数计算；不要在渲染函数里做 O(n²) 全量扫描（1000+ 节点用 `indexes`/`byId`）。
- 异步动作：`void store.setNodeTags(...)`；失败通过返回值或 `store.state.saveError`/`Notice` 提示；不要吞掉未处理 rejection（store 动作内部捕获并转为状态/返回值，不抛出）。
- 初始加载：`LoreView` 打开时 store 可能仍在 `loading`；`LoreShell` 按 `state.status` 渲染加载/错误/就绪（`error` 展示重试 `store.reload()`）。

---

## ④ 文件所有权表

> 规则：**只改自己名下的文件**；需要他人文件变更时在交付说明中提出，由对应 owner 修改。架构师冻结文件（`core/types.ts`、`core/contracts.ts`、`core/constants.ts`、`core/hash.ts`、`settings.ts`、构建配置、`docs/CONTRACTS.md`）除架构师外不得修改。

| 路径 | Owner | 阶段 / 说明 |
|---|---|---|
| `package.json` `manifest.json` `tsconfig.json` `vite.config.mjs` `vitest.config.ts` `.gitignore` `src/env.d.ts` | architect | 冻结；构建/发布契约 |
| `src/core/types.ts` `src/core/contracts.ts` `src/core/constants.ts` `src/core/hash.ts` `src/settings.ts` | architect | 冻结；已实现 |
| `docs/CONTRACTS.md` | architect | 契约真源；变更登记在文末 |
| `scripts/check-build.mjs` | architect | 已实现；产物静态校验 |
| `tests/skeleton.test.ts` | architect | 已实现；骨架/设置/hash 契约 |
| `src/main.ts` | architect（骨架）→ view/integration（接入 store 后） | 阶段 0 骨架已交付；view 接入 store 时更新命令/注入/onunload，不得改动 manifest/构建配置 |
| `src/view/LoreView.ts` `src/view/LoreShell.vue` `src/view/SettingsTab.ts` `src/styles/main.css` | architect（骨架）→ view | 阶段 0 占位已交付；view 在保留公开约定前提下替换/扩展 |
| `src/core/block-id.ts` `inline-markdown.ts` `inline-dom.ts` `markdown-parse.ts` `markdown-serialize.ts` `wikilinks.ts` `encoding.ts` `media.ts` `doc-path.ts` | markdown | 按 2.2 实现；`doc-path.ts` 负责 `sanitizeDocumentTitle` / `normalizeRelativeFolder` / `resolveDocumentCreatePath` |
| `src/core/tree.ts` `move.ts` `history.ts` `weights.ts` `kinds.ts` `tags.ts` `relations.ts` `search.ts` `layout.ts` `nav-tree.ts` `lore-layout.ts` `templates.ts` | algorithms | 按 2.3 实现 |
| `src/store/data-normalize.ts` `obsidian-vault-adapter.ts` `vault-io.ts` `lore-store.ts` | store | 按 2.4 / ③ / ⑦ 实现；`createLoreStore` 是唯一工厂 |
| `src/view/lore-context.ts` `src/view/components/*` `src/view/nav/*` `src/view/write/*` `src/view/detail/*` `src/view/map/*` `src/view/panes/*` `src/view/overlays/*` `src/view/common/*` `src/view/composables/*` `src/view/editor/*` | view | 按 ⑤ / ⑥ 实现 |
| `tests/markdown.test.ts` `tests/block-id.test.ts` `tests/inline-markdown.test.ts` `tests/wikilinks.test.ts` `tests/encoding.test.ts` `tests/helpers/real-notes.ts` `tests/fixtures/*` | markdown | 合成 fixture 入库；真实笔记经 `LORE_TEST_NOTES_DIR` 只读加载 |
| `tests/tree.test.ts` `tests/move.test.ts` `tests/history.test.ts` `tests/weights.test.ts` `tests/kinds.test.ts` `tests/tags.test.ts` `tests/relations.test.ts` `tests/search.test.ts` `tests/layout.test.ts` `tests/nav-tree.test.ts` `tests/lore-layout.test.ts` | algorithms | 纯逻辑单测（node 环境） |
| `tests/data-normalize.test.ts` `tests/vault-io.test.ts` `tests/store.test.ts` `tests/helpers/memory-vault.ts` | store | `MemoryVaultAdapter` 实现 `VaultAdapter`；覆盖冲突/重命名/删除/撤销/元数据/关系/复制剪切粘贴/图片 |
| `scripts/install-to-vault.mjs` `README.md`（使用/安装说明） | release | 按 environment.md 第 9 节；显式 `--vault`、`--dry-run`、备份、只复制 3 文件、不碰 `data.json`、不杀 Obsidian |

**并行协作规则**

1. 各 owner 在 `tests/<自己模块>.test.ts` 中验证；不得改他人测试来「让测试通过」。
2. 需要共享的新类型：先在交付说明提出，由架构师加入 `types.ts`/`contracts.ts`；**不要**在各自模块里另造同名结构。
3. 文件内不 import 父工程路径（`../../src/...`、`../packages/...`）；`src/` 内只用相对导入（不加 `.ts` 后缀，符合 Vite 习惯；类型导入用 `import type`）。
4. 完成后各自运行 `npm run test -- <自己的测试>`、`npm run typecheck`、`npm run build`；合并后由架构师/集成者跑 `npm run verify`。
5. 发现契约冲突（例如两个模块对同一字段语义理解不同）→ 停止并上报，不自行「兼容」出第二套规则。

---

## ⑤ Vue 组件约定

### 5.1 目录与组件清单

| 文件（`src/view/` 下） | 类型 | Props | Emits | Store 读取 / 职责 |
|---|---|---|---|---|
| `LoreView.ts` | ItemView | — | — | 创建 Vue 应用、`provideLoreStore`、挂载 `LoreShell`、卸载清理（见 3.5） |
| `LoreShell.vue` | 容器（零 props） | — | — | 读 `state.status/view/ui/widths`；`ResizeObserver` 容器宽度 → `loreWidths` 计算三栏；渲染 HeaderBar / PaneDivider / NavPane / SiblingList / WriteView / DetailView / MapView / ReferencesPane / 浮层 / PeekPanel；全局 `Esc`、`Alt+←/→`（非编辑焦点时）→ `closeAllOverlays`/`goBack`/`goForward` |
| `components/OIcon.vue` | 纯展示 | `{ name: string; size?: number }` | — | 无 store；移植桌面 `OIcon.vue` 图标字典（确保 `map-pin/tag/landmark/megaphone/link/anchor/history/moon/gear/user/sparkle/books/diamond/flag/container/file-text/book-open/chevron-*` 等存在） |
| `components/WeightIcon.vue` | 纯展示 | `{ weight: EntryWeight; size?: number }` | — | 无 store；移植 `LoreWeightIcon.vue` 五档 SVG；CSS 变量 `--lw-*` 见 ⑥ |
| `components/FloatingLayer.vue` | 纯展示+交互 | `{ x: number; y: number; width?: number; height?: number; minWidth?: number; draggable?: boolean; closeOnOutside?: boolean; closeOnEsc?: boolean; layerKey?: string; zIndex?: number }` | `move(x: number, y: number)`；`close(reason: 'outside' \| 'esc' \| 'button')` | 无 store；`Teleport to="body"` 到 `.rl-root.rl-portal`；视口夹紧；拖动时 emit move；点外/Esc emit close；默认 slot |
| `components/PaneDivider.vue` | 容器 | `{ pane: LorePaneKey }` | — | 读 `state.ui.widths/closed`；拖动 → `setPaneWidth`；双击/`Home` → `resetPaneWidth`；键盘 `←/→`（±10，`Shift` ±40）用 `keyboardDelta`；点击细轨 → `setPaneClosed` |
| `components/RelationRows.vue` | 纯展示 | `{ items: LoreRelationView[]; compact?: boolean; removable?: boolean; clickable?: boolean }` | `pick(view: LoreRelationView)`；`remove(id: string)`；`hover(view: LoreRelationView \| null)` | 无 store；移植 `LoreRelRows.vue`（`kindShort` 扩展 `node/set/note`） |
| `nav/NavPane.vue` | 容器 | — | — | 读 `state.docs/indexes/scope/searchResult/searchQuery/navFoldKeys/navFocus`；搜索框 → `setSearchQuery`；scope 切换；两段式收起 → `collapseNavUnrelated(activeDocPath)`；渲染根笔记/H1 分区 + `NavNode`（每个根传 `docPath` 与根 `uid`）；空白处点击取消下钻 `setNavFocus(docPath,null)`；右键菜单 `openContextMenu`（target 带 `docPath`） |
| `nav/NavNode.vue` | 递归子组件 | `{ docPath: string; uid: LoreNodeUid; depth: number; pathIndex: number[] }` | `pick(docPath: string, uid: string)` | 读 `state.indexes[docPath]` 的节点、`state.navFoldKeys`（整篇折叠：`navFoldKeys.has(docPath)`；节点折叠：`navFoldKeys.has(`${docPath}#${nodeUiKey(node, pathIndex)}`)`）、搜索高亮、`kindOf`、`tagColor`；缩进 `loreNavIndentPx`/引导线 `loreNavGuideX`；折叠按钮 → `toggleNavNodeFold(docPath, uid)`（整篇收起按钮 → `toggleNavDocFold(docPath)`）；点击 → emit pick（父级 `selectNode(docPath, uid)`）；拖拽 `dataTransfer` → `moveNode(docPath, ...)`（allowRoot:true，候选非法则回滚 UI）；右键菜单 `openContextMenu`（target 带 `docPath`/`nodeUid`） |
| `write/WriteView.vue` | 容器 | — | — | 读 `state.activeDocPath/activeDoc/activeIndex/foldedUids/searchResult/revealTick`；用 `flattenVisibleRows`（搜索时用 `searchResult.keepIds` 过滤保留命中+祖先并自动展开命中路径）；渲染 `WriteToolbar` + `WriteRow[]`（传 `docPath = activeDocPath`）；可选虚拟窗口 `useRowWindow`（>80 行启用）；`watch(revealTick)` 滚动到 `activeUid` 并闪烁 |
| `write/WriteToolbar.vue` | 容器 | — | — | 读 `state.activeDocPath/canUndo/canRedo/activeNode`；按钮调用 `undo(activeDocPath)/redo(activeDocPath)`、格式/颜色（通过 `useInlineEditor` 或当前编辑事件）、`importMarkdown(activeDocPath, …)`（隐藏 file input + `decodeText`）、`importImage(activeDocPath, …)`（图片 input）、`addSibling(activeDocPath, …)/addChild(activeDocPath, …)`、`foldAll(activeDocPath)/unfoldAll(activeDocPath)/foldToLevel(activeDocPath, …)`、`setHeading(activeDocPath, …)`、`openLinkPicker`；显示条目计数 |
| `write/WriteRow.vue` | 子组件 | `{ docPath: string; node: LoreNode; depth: number; hasChildren: boolean; rowIndex: number }` | — | 直接调用 store 动作（`updateNodeMarkdown(docPath, …)`、`toggleFold(docPath, uid)`、`addChild/addSibling/splitNode/mergeNodeWithPrevious/deleteNode/moveNode*/setHeading` 均带 `docPath`、`openTagPanel/openRelationPanel`）；`contenteditable` 编辑 + IME 保护；折叠箭头/圆点/引导线/权重与标签 chip/关系 chip/图片（`node.html` 已含解析后的 `src`）；行尾操作；右键 `openContextMenu`（target 带 `docPath`） |
| `detail/SiblingList.vue` | 容器 | — | — | 读 `state.activeDocPath/activePath`（父节点）、`loreChildren`、标签筛选（本地 ref）；渲染父名/同级数/标签下拉/条目卡（`kindOf`、`effectiveWeightOf`、叶子摘要 `descOf` 前两层、标签、关系数）；新建 → `addChild(activeDocPath, …)`（或根级 `addRoot(activeDocPath)`）；点击 → `selectNode(docPath, uid)`（同步）；收起用 pane 状态 |
| `detail/DetailView.vue` | 容器 | — | — | 读 `state.activeDocPath/activeNode/activePath/activeRelations/activeOutgoingLinks`；大标题、类型图标（`kindOf`）、权重徽章（`effectiveWeightOf`）、可点击标签（`setSearchQuery`）、图片、直属叶子段落、关系列表（`RelationRows` + 添加 → `openRelationPanel`）、子条目编号 + 摘要 + 添加；「在条目中定位」→ `selectNode(docPath, uid, { reveal:true })` + `setView('write')`；「查看导图」→ `setView('map')`；`Esc` → `goBack()` 或回 `write` |
| `map/MapView.vue` | 容器 | — | — | 读 `state.view`；渲染导图工具栏（方向、连线、适应视图、缩放百分比、按层折叠、聚焦）与 `TreeMap` + `Inspector`（右侧细轨 40px 收起态） |
| `map/TreeMap.vue` | 容器 | — | — | 读 `state.activeDocPath/activeIndex/foldedUids/ui.treeDirection/ui.treeEdgeStyle/mapViews`；`loreTreeEntriesFromIndex` + `layoutLoreTree`；`ResizeObserver` 实测卡片尺寸；`usePanZoom`；拖拽落点 before/after/inside → `moveNode(activeDocPath, …, { allowRoot:true })`（返回 false 时回弹）；双击/Enter/F2 → `MapEditor`；节点折叠 → `toggleFold(activeDocPath, uid)`；`watch(revealTick)` 聚焦 active |
| `map/MapEditor.vue` | 子组件 | `{ uid: LoreNodeUid }` | `done(reason: 'commit' \| 'cancel')` | 读 `state.activeDocPath` 与 `getNode(activeDocPath, uid)`；浮动富文本编辑器 + 工具栏；`Ctrl+Enter` 保存（`updateNodeMarkdown(activeDocPath, uid, md, { group:null })`）→ emit done('commit')；`Esc` 取消；IME 保护 |
| `map/Inspector.vue` | 容器 | — | — | 读 `state.activeNode`、直属叶子前 3 段、标签、关系、子条目；底部「查看完整详情 / 在条目中定位 / 添加关联」 |
| `panes/ReferencesPane.vue` | 容器 | — | — | 读 `state.ui.linksOpen/referenceTab`、`activeBacklinks/activeOutgoingLinks/activeRelations`、`activeDoc`（本页目录 = 文档根/标题行）；Tab 切换 → `setReferenceTab`；点击反向链接 → `openLocation`（同步）或 `openPeek`；关闭 → `setLinksOpen(false)` |
| `panes/PeekPanel.vue` | 容器 | — | — | 读 `state.overlays.peek`；`watch` → `resolvePeek`；渲染节点/设定集/笔记预览与进入/关闭；「进入目标」：`node`/`local-node` → `openLocation`/`selectNode`，`set` → `selectDocument`，`note` → **`await store.openNote(path)`**；用 `FloatingLayer`（拖拽 → `moveOverlay('peek',...)`） |
| `overlays/TagPanel.vue` | 容器 | — | — | 读 `state.overlays.tagPanel`、目标节点、`meta.tagMeta`、`effectiveWeightOf`；动作 `setNodeTags/setNodeWeight/createTag/setTagWeight`；用 `FloatingLayer`（`draggable` → `moveOverlay('tagPanel',...)`） |
| `overlays/RelationPanel.vue` | 容器 | — | — | 读 `state.overlays.relationPanel`、`activeRelations`/`relationsOf`；目标候选 `searchLinkTargets`；动作 `addRelation/removeRelation`；`FloatingLayer` + `RelationRows` |
| `overlays/LinkPicker.vue` | 容器 | — | — | 读 `state.overlays.linkPicker`；`searchLinkTargets`；动作 `insertLink/createLinkedNode/setLinkPickerQuery/closeLinkPicker`；`FloatingLayer` |
| `overlays/ContextMenu.vue` | 容器 | — | — | 读 `state.overlays.contextMenu`、`state.clipboard`、`canUndo/canRedo`；渲染菜单并调用 store；`FloatingLayer`（无拖拽、点外/Esc 关闭） |
| `common/LinkChip.vue`（可选） | 纯展示 | `{ link: LoreOutgoingLink; raw?: string }` | `open(raw: string)`；`peek(raw: string)` | 无 store；渲染 `rl-link` / `is-unresolved` |
| `common/external-url.ts` | 工具模块（非组件） | — | — | `export function openExternalUrl(url: string): boolean`：仅当 `isSafeExternalUrl(url)` 为真时 `window.open(url, '_blank', 'noopener,noreferrer')` 并返回 true；否则返回 false（不 import electron）。`export function openUnsupportedNotice(url: string): void`：`new Notice('不支持该链接协议：' + url)` |
| `common/link-click.ts` | 工具模块（非组件） | — | — | `export function handleLoreHtmlClick(event: MouseEvent, docPath: string, store: LoreStore): boolean`：在 `event.currentTarget` 内匹配 `a.rl-external-link` / `span.rl-link[data-rl-link]`（`closest`）；命中则 `preventDefault()`+`stopPropagation()`：`a.rl-external-link` → `openExternalUrl(href)`（失败提示）；`span.rl-link` 读 `data-md`：以 `[[` 开头 → `void store.openLink(dataMd, docPath)`；`is-unsupported` 或非安全 URL → `openUnsupportedNotice(url)`；未命中返回 false。**所有通过 `v-html` 渲染 `node.html` 的容器必须绑定 `@click="e => handleLoreHtmlClick(e, docPath, store)"`**（DetailView / SiblingList / Inspector / PeekPanel / WriteRow 非编辑态 / TreeMap 卡片 / MapEditor 预览 / ReferencesPane 内嵌 node.html 区域） |
| `composables/usePanZoom.ts` | — | — | — | 见 5.4 |
| `composables/useRowWindow.ts` | — | — | — | 移植桌面 `useLoreRowWindow.js`（>80 行启用虚拟窗口；`rowIndex` 与 `WriteRow` 配合）；view 内部使用 |
| `composables/useInlineEditor.ts`（建议） | — | — | — | 封装 `inline-dom.ts`：`compositionstart/end`、`isComposing`、`keyCode===229`、`keydown`（Enter/Shift+Enter/Tab/Shift+Tab/Alt+↑↓/Backspace 行首/↑↓ 跨行/Ctrl+B/I/U/Z/Y）、失焦提交、`[[` 检测 → `openLinkPicker`；依赖 `inline-dom` 与 store |
| `composables/useLoreImages.ts` | — | — | — | 读文件/剪贴板/拖入图片 → 校验类型与 `settings.maxImageBytes` → `store.importImage`；`fileToBytes` 辅助 |
| `composables/useLoreSort.ts`（可选） | — | — | — | 拖拽排序契约（圆点拖动、落点 before/after/inside、FLIP、自动滚动）；落库调 `moveNode`；保留 DOM 类名契约（见 ⑥） |
| `editor/ImageControls.vue` `editor/ImageHiddenNotice.vue` | 可选（阶段 2） | 按需 | 按需 | 图片宽度/显隐 UI；调 `store.setNodeImageUi(docPath, uid, image.raw, { hidden, width })`；不写 HTML、不改 `![[...]]` 宽度 |

> **v-html 容器点击委托（强制）**：`WriteRow`（非编辑态展示）、`SiblingList`、`DetailView`、`TreeMap` 卡片、`Inspector`、`MapEditor` 预览、`PeekPanel`、`ReferencesPane` 中任何渲染 `node.html` 的元素都必须绑定 `@click="e => handleLoreHtmlClick(e, docPath, store)"`（`common/link-click.ts`），阻止 Electron 默认导航；`WriteRow` 的 `contenteditable` 内原子链接点击由 `useInlineEditor` 调同一 helper 处理。

### 5.2 统一规则

1. **容器零 props，直接 `useLoreStore()`**；纯展示组件接收 props 并 emit 事件；`WriteRow` / `NavNode` / `MapEditor` 接收最小数据 props 并可直接调用 store。
2. 组件不得通过 `defineExpose` 暴露全局状态；跨组件通信走 store 或事件。
3. 所有 `v-html` 只允许绑定 `node.html` 或 `renderInlineMarkdown(...)` 的输出（已清洗）；禁止绑定未清洗字符串。**任何 `v-html` 容器必须同时绑定 `handleLoreHtmlClick` 点击委托**（`common/link-click.ts`）：外链 `a.rl-external-link` 只经 `openExternalUrl`（`window.open(..., '_blank', 'noopener,noreferrer')`）打开；`span.rl-link` 双链走 `store.openLink(dataMd, docPath)`；`is-unsupported`/`http://file/...` 等给出 `Notice('不支持该链接协议：…')`，**不得**依赖 Electron 默认导航，也不得使用 `shell.openExternal`。编辑器 `contenteditable` 内点击原子 `span[data-rl-link]` 由 `useInlineEditor` 做同样处理并阻止移动光标。
4. 菜单/命令的标签、提示、空状态文案使用中文。
5. 列表 `:key` 一律用 `node.uid`（不用 `index` 或 `blockId`）；折叠/选中用 `uid`。
6. 任何编辑提交必须落到 store（`updateNodeMarkdown`），不允许仅改 DOM 不写回；IME 组合期间不提交、不触发快捷键。`updateNodeMarkdown` 返回 false（内容违反 I6）时，编辑器应恢复为提交前的 `node.html`/文本并给出轻提示（不得保留未落库的 DOM 内容）。

### 5.3 编辑器交互契约（`WriteRow` / `useInlineEditor`）

> 移植桌面 `MubuView.vue` 的交互契约；差异处已标注。

| 键 / 交互 | 行为 | Store 调用 |
|---|---|---|
| `Enter` | 光标处拆分富文本为 `before`/`after`（`splitInlineAtOffset`） | `splitNode(docPath, uid, before, after)`；焦点到新节点开头（heading 上 Enter → 新节点成为首个子节点） |
| `Shift+Enter` | 插入 `<br>` 软换行 | 提交后 `updateNodeMarkdown(docPath, uid, md)` |
| `Tab` | 降级（成为前一兄弟的最后子节点） | `indentNode(docPath, uid)`；失败保持焦点（heading 不可降级） |
| `Shift+Tab` | 升级（成为原父的下一个兄弟） | `outdentNode(docPath, uid)`；父为 heading / 节点为 heading 时返回 false |
| `Alt+↑` / `Alt+↓` | 与前一/后一兄弟交换 | `moveNodeUp(docPath, uid)` / `moveNodeDown(docPath, uid)` |
| `Ctrl/Cmd+Enter` | 进入节点阅读视图 | `selectNode(docPath, uid, { switchView:'detail' })`（同步） |
| 行首 `Backspace` | 合并到前一兄弟（子节点上提）；无前兄弟则升级 | `mergeNodeWithPrevious(docPath, uid, mergedMarkdown)`；光标定位到合并点 |
| `↑` / `↓`（非组合输入） | 跨行移动焦点（行首/行尾规则沿用桌面） | 组件本地 |
| `Ctrl/Cmd+Z` / `Shift+Z` / `Y` | 撤销 / 重做 | `undo(docPath)` / `redo(docPath)` |
| `Ctrl/Cmd+B` / `I` / `U` | 富文本格式 | `applyInlineFormat` → 提交 `updateNodeMarkdown(docPath, uid, md)` |
| `[[` 输入 | 弹出链接选择器；`replaceRange` = 从 `[[` 到光标的源节点 markdown 偏移 | `openLinkPicker({ docPath, nodeUid, x, y, replaceRange, query:'' })` |
| 粘贴（纯文本/HTML/图片） | 文本按 `pastePlainText(docPath, …)` 或插入光标处；图片 → `useLoreImages` → `importImage(docPath, …)` | 见 store |
| 拖入图片（文件） | 同粘贴图片 | `importImage(docPath, uid, input)` |
| 双击行 / 点击圆点 | 双击进入详情；点击圆点进入/聚焦分支（或拖拽排序） | `selectNode(docPath, uid, {switchView:'detail'})` / `setNavFocus`；拖拽 `moveNode(docPath, …)` |
| 图片点击 | 显示控制（阶段 2） | 组件本地 / `setNodeImageUi(docPath, uid, image.raw, …)` |
| 点击链接原子 / 外链 | 编辑态下 `span.rl-link` 跳转或 Peek；`a.rl-external-link` 经 `openExternalUrl`；`is-unsupported`（含 `http://file/...`）只提示 | `handleLoreHtmlClick(e, docPath, store)`（阻止光标移动/默认导航） |

- **IME**：`compositionstart` 置 `composing=true`；`compositionend` 后再提交；`keydown` 中 `e.isComposing || e.keyCode === 229` 直接 return；`beforeinput` 的 `inputType === 'insertCompositionText'` 不处理快捷键。
- **搜索高亮**：桌面用 `CSS.highlights`（Chromium）；移动端不支持时降级为 `<mark>` 片段（`highlightSegments`）。`highlightSegments` 输出必须经模板转义，不能用 `v-html` 拼未清洗数据。
- **性能**：1000+ 行笔记启用行窗口化（`useRowWindow`）与 `content-visibility: auto`；折叠子树不渲染；`node.html` 缓存复用；仅更新受影响行（`:key=uid`）；拖拽时隐藏被拖分支（可选）。验收目标：`浮世地域集.md` 输入/折叠/搜索无明显卡顿（需 Obsidian 运行时实测，无运行时不作为已通过项）。
- **嵌入图片编辑**：`WriteRow` / `MapEditor` 重建 `contenteditable` 的初始 HTML 时直接使用 `node.html`；如果自行从 `markdown` 重新渲染（例如仅重绘该行），必须传 `{ resolveEmbed: (t) => store.resolveEmbed(t, docPath) }`，否则 `![[...]]` 的 `img` 会缺 `src`。
- **结构操作失败反馈**：`indentNode/outdentNode/moveNode*/splitNode/setHeading/merge*` 返回 false/null 时保持 DOM/焦点不变，可用 `Notice('该位置在 Markdown 中无法表示')` 轻提示；不要做乐观 DOM 更新后再回滚（store 校验失败不修改数据）。

### 5.4 视口/缩放/图片 composable（建议签名）

```ts
// src/view/composables/usePanZoom.ts
export interface UsePanZoomOptions {
  container: Ref<HTMLElement | null>
  initial?: Partial<LoreMapViewport>
  minZoom?: number          // 默认 0.25
  maxZoom?: number          // 默认 2.5
  onChange?: (viewport: LoreMapViewport) => void
}
export function usePanZoom(options: UsePanZoomOptions): {
  zoom: Ref<number>
  panX: Ref<number>
  panY: Ref<number>
  panning: Ref<boolean>
  fit: (bounds: { x: number; y: number; w: number; h: number }) => void
  centerOn: (x: number, y: number) => void
  setViewport: (viewport: Partial<LoreMapViewport>) => void
  zoomBy: (factor: number, clientX?: number, clientY?: number) => void
}
```

- 滚轮以光标为锚点缩放；空白处拖拽平移；`pointerdown` 在 `.rl-tm-node` / `[data-lore-card]` / 输入控件上时不平移；`onScopeDispose` 移除监听；缩放/平移变化通过 `onChange` 写回 `store.setMapViewport`（节流 ≥100ms）。

---

## ⑥ CSS 约定

### 6.1 命名与作用域

- **所有 class 以 `rl-` 开头**（`rl-shell`、`rl-header`、`rl-nav`、`rl-nav-node`、`rl-write`、`rl-row`、`rl-detail`、`rl-sibling`、`rl-map`、`rl-tm-node`、`rl-inspector`、`rl-refs`、`rl-peek`、`rl-tag-panel`、`rl-relation-panel`、`rl-link-picker`、`rl-context-menu`、`rl-floating`、`rl-chip`、`rl-btn`、`rl-icon`、`rl-divider`、`rl-link`、`rl-image` …）。
- 状态类统一：`.is-active`、`.is-selected`、`.is-folded`、`.is-collapsed`、`.is-unresolved`、`.is-drag-over`、`.is-dragging`、`.is-invalid`、`.is-loading`、`.is-narrow`、`.is-compact`。禁止用 `!` 前缀或与 Obsidian 原生类冲突的名字。
- 所有规则限制在 `.rl-root` / `.rl-portal` 或 `.rl-` 类自身之下；**禁止**覆盖 `body`、`.workspace-*`、`.modal`、`.menu` 等 Obsidian 选择器；不使用 `!important`（除非有注释说明的宿主覆盖）。
- 浮层 Teleport 到 body 时根节点写 `class="rl-root rl-portal rl-floating"`（以继承 `--rl-*`、`--lw-*` 变量并应用主题）。

### 6.2 CSS 变量（`src/styles/main.css` 已定义，view 扩展时保持）

| 变量 | 映射 | 用途 |
|---|---|---|
| `--rl-bg` | `var(--background-primary)` | 主背景 |
| `--rl-bg-secondary` | `var(--background-secondary)` | 部分栏/页头背景 |
| `--rl-bg-hover` | `var(--background-modifier-hover)` | hover/选中弱背景 |
| `--rl-bg-active` | `var(--background-modifier-active-hover, var(--background-modifier-hover))` | 激活项 |
| `--rl-border` | `var(--divider-color, var(--background-modifier-border))` | 分隔线/边框 |
| `--rl-border-strong` | `var(--background-modifier-border-hover, var(--background-modifier-border))` | 强边框 |
| `--rl-text` | `var(--text-normal)` | 正文 |
| `--rl-text-muted` | `var(--text-muted)` | 次要文字 |
| `--rl-text-faint` | `var(--text-faint)` | 弱化文字/占位 |
| `--rl-accent` | `var(--interactive-accent)` | 强调/选中 |
| `--rl-accent-hover` | `var(--interactive-accent-hover)` | 强调 hover |
| `--rl-on-accent` | `var(--text-on-accent)` | 强调色上的文字 |
| `--rl-selection` | `var(--text-selection)` | 选中背景 |
| `--rl-radius-s/m/l` | `var(--radius-s/m/l, fallback)` | 圆角 |
| `--rl-shadow` / `--rl-shadow-l` | `var(--shadow-s/l, fallback)` | 浮层/卡片阴影 |
| `--rl-font` / `--rl-font-mono` | `var(--font-text, ...)` / `var(--font-monospace, ...)` | 字体 |
| `--rl-nav-w` `--rl-list-w` `--rl-detail-w` | 运行时由 `LoreShell` 内联设置 | 三栏宽度（来自 `loreWidths`） |
| `--rl-z-menu` `--rl-z-panel` `--rl-z-picker` `--rl-z-peek` | 1000 / 1010 / 1020 / 990 | 浮层层级 |
| `--lw-cyan` `--lw-cyan-soft` `--lw-core-fill` `--lw-white` `--lw-dim` `--lw-violet` `--lw-moon` | 暗色默认值 + `.theme-light` 覆盖 | `WeightIcon.vue` 专用；**必须有亮色覆盖**（已在 main.css 提供，可调整但不得删除覆盖） |

- 语义色（标签/关系/权重/文字颜色/底色）使用 `TAG_PALETTE`、`relColor`、`EDITOR_TEXT_COLORS`、`EDITOR_HIGHLIGHT_COLORS`、`ENTRY_WEIGHTS[].color`，以 CSS 变量或内联 style 注入；**不得**用固定深色写死表面/文字颜色。
- 亮/暗主题验证：所有界面在 `.theme-light` 与 `.theme-dark`（以及用户自定义主题）下文字可读、边框可见、浮层有阴影；Obsidian 主题变量名以宿主提供为准，缺失时使用 `var(--x, fallback)`。
- 禁止在 CSS 中引用外部图片/字体/网络资源（安装脚本只复制 3 个文件；资源需内联或系统字体）。

### 6.3 DOM 类名契约（供拖拽/测试/样式复用）

| 元素 | 必需 class / data 属性 |
|---|---|
| 工作台根 | `.rl-root.rl-shell`；窄档加 `.is-narrow` |
| 页头 | `.rl-header`；视图按钮带 `data-view="write\|detail\|map"` 与 `.is-active` |
| 三栏 | `.rl-nav`、`.rl-list`、`.rl-detail`、`.rl-main`；收起细轨 `.rl-rail`；分隔条 `.rl-divider`（`role="separator"`、`tabindex="0"`、`data-pane`） |
| 导航节点 | `.rl-nav-node[data-uid]`、`.rl-nav-node__fold`、`.rl-nav-node__label`、`.rl-nav-guide`；折叠态 `.is-folded` |
| 大纲行 | `.rl-row[data-uid]`、`.rl-row__fold`、`.rl-row__bullet`、`.rl-row__guide`、`.rl-row__text`（`contenteditable="true"`）、`.rl-row__chips`、`.rl-row__actions`、`.rl-row__image` |
| 行内原子 | `.rl-link[data-rl-link="1"]`、`.rl-image`、`.is-unresolved` |
| 导图卡片 | `.rl-tm-node[data-uid]`、`.rl-tm-node.is-active`、`.rl-tm-node.is-drop-before/.is-drop-after/.is-drop-inside`；画布 `.rl-tm-canvas`、连线 `path.rl-tm-edge` |
| 浮层 | `.rl-floating` + 具体 `.rl-tag-panel` / `.rl-relation-panel` / `.rl-link-picker` / `.rl-context-menu` / `.rl-peek`；挂载在 `body > .rl-root.rl-portal` |
| 标签/权重 chip | `.rl-chip.is-tag`、`.rl-chip.is-weight`、`.rl-chip.is-relation` |

---

## ⑦ 持久化安全规则（红线）

> 目标：**永不丢用户笔记内容、永不覆盖外部修改、永不把元数据写进笔记正文**。以下规则由 `store/vault-io.ts` 与 `store/lore-store.ts` 实现，测试用 `MemoryVaultAdapter` 覆盖。

### 7.1 P1 —— Markdown 写回防抖与原子写

- 节点内容/结构变化后，store 立即在内存更新文档并重建索引；**排队写回前必须运行 `validateLoreTreeInvariants(doc.nodes)`**：`violations.length > 0` → 不序列化、不写入、置 `saveError='树结构不满足 Markdown 可表达不变式'`（正常结构动作已在提交前拦截，这是最后防线，见 1.4.6）；通过后把最新序列化文本放入 `VaultIO.scheduleWrite(docPath, text, baseHash)`；**每篇文档 350ms 防抖**（`settings.autosaveDelay`），期间新写入覆盖旧待写（coalesce）。
- 写入时：`baseHash` = 上次成功读取/自身写入时的 `hashText(text)`。用 `adapter.process(docPath, current => { if (hashText(current) !== baseHash) throw new WriteConflictError(...); return pendingText })` 做 CAS；成功记录 `lastWrittenHash = hashText(written)`、`baseHash = newHash`、更新 `doc.source`（text/hash/mtime/size）；失败按 P3/P4 处理。
- 待写队列非空时 `state.pendingWriteCount > 0`；`save()` 立即 `flushAll()`；`onunload` 必须 `await store.save()` 后再 `dispose()`。
- 写失败（IO/权限/冲突/不变式）不丢弃内存修改；`saveError` 或 `conflict` 暴露，用户可重试/解决；下一次编辑或 `save()` 重试。

### 7.2 P2 —— 首次写入前备份

- 每个文档**每个会话**首次写入前调用 `adapter.backup(docPath, { originalText: doc.source.text, label: 'first-write' })`；备份写入 `<pluginDir>/<settings.backupFolder>/<YYYYMMDD-HHmmss>/<docPath>`（保留子目录结构）。
- `settings.backupEnabled === false` 时跳过；`true` 且备份返回 `null`/抛错 → **中止写入**、`saveError='首次写入前备份失败，已中止写入'`、保留待写；不得无备份覆盖原文。
- 备份只做一次/文档/会话（`backupOnce` 缓存）；`overwrite` 冲突解决时对磁盘当前内容额外备份一次（`originalText: diskText`）。

### 7.3 P3 —— 自身写入标记与回声抑制

- 写入成功后记录 `{ docPath, hash: hashText(written), at: now() }`。收到 `modify` 事件时：
  - 事件处理读取磁盘文本（或依赖事件后短延迟读取）；若 `hashText(disk) === selfWrite.hash` 或 `=== doc.source.hash` → **忽略**（自身写入回声）。
  - 若 `selfWrite` 已过期（如 >2s）且内容等于当前 doc.source.hash → 仍忽略。
- 自身写入后**不得**触发重新解析、重置 UI 或清空撤销栈。
- 若外部编辑器写入与自身写入内容恰好相同（概率极低），忽略无害。

### 7.4 P4 —— 外部修改冲突保护

- **无本地待写/未 dirty 节点**时的 `modify`：直接重读并重新解析该文档（沿用 `meta.docs[docPath].titleMode`，缺失则 auto 探测并写入；`lone-h1` 找不到 H1 时回退为 `none`；按 3.3 预解析 `![[...]]` 后传 `inlineOptions`），水合 meta、重建索引/backlinks/search、按 `activeBlockId`/弱键恢复 active 节点（不改变 UI 折叠之外的状态）；不写回、不保存 meta（避免循环；`meta.docs` 首次探测除外）；若解析失败 → `error` 提示并保留旧内存文档（不丢当前视图）。
- **有本地待写或 dirty 节点**时的 `modify`：**不覆盖**、不静默重载；读取磁盘文本 → 设置 `state.conflict = { docPath, expectedHash: doc.source.hash, diskHash, diskText, detectedAt, reason:'external-modify' }`；保留本地修改与待写队列；UI 显示冲突条（重新载入 / 覆盖 / 取消）。
- 写入时 CAS 比对失败（`process` 回调发现 hash 不一致）同样进入冲突：记录 `diskText = current`，中止写入；**不**自动重试覆盖。
- `resolveConflict('reload')`：丢弃该文档本地修改与待写（清空 pending、dirty 节点以磁盘为准）；重读磁盘 → 重解析 → 水合 → 恢复位置；清空 `conflict`；不修改磁盘。
- `resolveConflict('overwrite')`：先 `adapter.backup(docPath, { originalText: conflict.diskText, label:'conflict-overwrite' })`（失败则中止并提示）；以 `baseHash = conflict.diskHash` 写入当前序列化内容（`adapter.process` 再次校验 hash === diskHash；若又变化则重新进入冲突）；成功后更新 source、清空 `conflict`。
- 文件在待写期间消失（`missing-file`）：`reload` → 按外部删除处理并清空；`overwrite` → `adapter.create(docPath, text)` 重建（备份失败可忽略，因磁盘已无内容）。

### 7.5 P5 —— 外部 create / delete / rename 迁移

- **create**（限定在 `settingsFolder` 内、`.md`、非排除目录）：`read` → 按 `meta.docs[docPath].titleMode`（缺失则 auto 并登记）解析（含 embed 预解析 + `inlineOptions`）→ 水合 meta（若已有元数据）→ 加入 `docs/indexes` → 重建 backlinks/search；若当前无 activeDoc → 设为 active；不自动选中；不写回。
- **delete**：从 `docs/indexes/search` 移除；其 `meta.nodes` 键（前缀 `${docPath}#`）移入 `meta.orphans.nodes`（`{ value, deletedAt: now() }`）；`meta.relations` 中涉及该文档的关系（`node`/`set` 的 `docPath===oldPath` 或 `note` 的 `path===oldPath`）移入 `meta.orphans.relations`；`meta.docs[oldPath]` 移入 `meta.orphans.docs`；清理 `ui.folded[oldPath]`、`ui.positions[oldPath]`、`ui.mapViews[oldPath]`、`ui.navFold` 中 `oldPath` 与 `oldPath#...` 项；若 `activeDocPath===oldPath` → 切换到 `docs[0]` 或 null；保存 data.json。**不**删除 `meta.tagMeta`（标签池保留）。取消该文档待写（若存在且未写入，提示 saveError 或冲突）。
- **rename**：`oldPath → newPath`：
  1. 若待写存在：尝试先 `flush(oldPath)`；失败/冲突则把待写重绑到 `newPath`（baseHash 取 `newPath` 当前内容 hash，若不同则冲突）。
  2. 文档对象 `docPath`、所有 `node.docPath` 更新；`basename/title` 按新路径重算（`titleSource==='filename'` 时 `title` 跟随新 basename；`titleSource==='h1'` 时 `title` 保留；`meta.docs[oldPath]` 迁移为 `meta.docs[newPath]`）。
  3. `meta.nodes` 键前缀迁移 `oldPath#` → `newPath#`；`meta.orphans` 中同前缀与 `meta.orphans.docs[oldPath]` 亦迁移；`meta.relations` 用 `remapDocRelations`；`ui.activeDocPath`、`ui.folded`/`positions`/`mapViews` 键迁移、`ui.navFold` 中 `oldPath` / `oldPath#...` 迁移；`ui.historyBack/Forward` 中 docPath 迁移。
  4. 重建 backlinks（`[[旧名]]` 是否更新由 Obsidian 的「自动更新内部链接」设置负责；插件不批量改写正文）；`refreshEmbeds()`（embed 缓存键含 docPath，renamed 文档的相对 `![[...]]` 需重解析）。
  5. 保存 data.json；若活动文档是它 → 保持活动；重算 backlinks/search。
- **rename 到 settings 文件夹外**：等同于「从设定文件夹移除」——按 delete 的孤儿处理（不删除磁盘文件）。
- 外部 `rename` 与 `delete` 对 `.md` 触发文档迁移；附件目录/图片文件的 `create/delete/rename` 只触发 300ms 防抖的 `refreshEmbeds()`（重算 `![[...]]` 的 `src`，不改文档结构）。

### 7.6 P6 —— 块 ID 懒生成与落盘

- 触发：`setNodeTags`（非空）、`setNodeWeight`（非 null）、`setNodeKind`（非 null）、`setNodeImageUi`（非 null）、`addRelation` 的 `node` 端点、`insertLink`/`createLinkedNode` 的目标节点。
- `ensureBlockId` 必须在**返回前**把块 ID 写入 Markdown 并落盘成功（`await flush`），因为随后写入的 `[[...#^id]]` 需要 Obsidian 能解析到目标；落盘失败 → 回滚 ID、返回 null、动作失败。
- 所有 `blockType`（含 `text` 与 `heading`）的行尾 `^id` 都由解析器提取（见 1.4.3：text 行同样执行 `extractBlockId`）；因此 `ensureBlockId` 对任意节点通用。text 行写入 `^id` 不会落入正文，重解析 `blockId` 与 meta 键保持一致。
- 已有 `!dirty` 节点：只在该行 `rawLines[last]` 末尾追加 ` ^id`（去掉行尾空白后），保持 `dirty=false`，不重排缩进/其它行。新节点或已 dirty 节点：设 `blockId` + `dirty=true`，由序列化输出。
- 绝不删除已有块 ID（包括 `^lingneng`）；copy 剥离；cut 保留；跨文档 cut→paste 降级为 copy（剥离）。

### 7.7 P7 —— 节点删除 / 合并 / 复制 / 剪切 / 粘贴规则

- **删除节点**（`deleteNode`）：见 3.3；关系级联删除；`meta.nodes` 删除；历史快照保存节点 + 文档相关 meta + 涉及关系（**不含 tagMeta**），`undo` 恢复。删除后剩余树自动满足 I1–I6，无需归一。
- **合并**（`mergeNodes`）：
  - 前置：`source` 或 `target` 为 `heading` 或 `image` 时拒绝（返回 false；heading 的合并会破坏标题父级/后缀/层级不变式；image 是原子行）。候选树仍须通过 `validateLoreTreeInvariants`（含 I6）。
  - 内容归一：`mergedMarkdown` 按 `updateNodeMarkdown` 的 I6 规则归一 target（bullet/empty 按 trim 互转；empty 目标并入文字 → 变 `bullet`；quote 行 trim/去空行；text/heading 须非空且 text 不命中行首语法；非法 → false，不改）；`target.heading` 保持（转 empty 时归 0）。**修复「合并进 empty 丢字」**。
  1. target 保留 uid；若 target 无 blockId 且（source 有 blockId，或 source 有 meta/关系）→ 同步生成 target 的 `rl-xxxxxx`（唯一性检查同 7.6；写回排队，不等待落盘）。
  2. `target.markdown = mergedMarkdown`（归一后）、`dirty=true`；source 的子节点上提为 target 的同级紧随 target 之后（`parentId = target.parentId`，缩进变化 → `dirty=true`）。
  3. source meta 合并：tags 并集（target 在前，去重、`sanitizeNodeTags`）；显式 weight：target 优先，target 无显式且 source 有显式 → 继承 source；kind：target 优先，target 无 → 继承 source；imageUi：`{ ...source.imageUi, ...target.imageUi }`。
  4. 关系：`remapNodeRelations(relations, docPath, sourceBlockId, targetBlockId)` 后按（from,to,label）去重；source meta 键删除；source 节点移除。
  5. 历史快照（节点 + 文档相关 meta + 关系，不含 tagMeta）可整体撤销。
- **复制**（`copySubtree`）：纯 Markdown 子树，`stripBlockIds=true`，不携带 meta/relations；不修改文档。
- **剪切**（`cutSubtree`）：保留 uid/blockId/meta/relations 到剪贴板载荷；删除原节点（级联从活跃 meta/relations 移除）；`undo` 可整体恢复；粘贴回**同一文档**时原样恢复（相同 uid/blockId/meta/relations）；跨文档粘贴降级为复制（不携带 ID/meta/relations）。
- **粘贴**：新节点 uid 由 `uidSeq` 分配；不继承 meta；剪贴板 copy 模式可重复粘贴；cut 模式粘贴后清空。

### 7.8 P8 —— 数据保存与内存一致性

- `data.json` 的 `meta`/`ui`/`settings` 变更后 200ms 防抖保存（`DATA_SAVE_DEBOUNCE_MS`）；`save()` 取消防抖并立即写；`meta`/`settings` 关键动作（关系增删、标签/权重、设置）在返回 Promise 前**等待保存完成**（或者在 action 结束前 `await persistData()`），保证操作返回即持久。
- `state.meta` 与 `state.ui` 即 `data.json` 的权威内存镜像；不要在别处缓存第二份可写副本。
- `ui` 高频字段（scroll/pan/ zoom）用防抖保存，不阻塞交互。
- 保持 `data.json` 中未知的顶层字段？**不保留**：结构由 `LorePluginData` 定义；但 `version > 1` 时拒绝写入（见 1.5）。
- 关系/元数据变更不触发 Markdown 重写（除非同时需要 ensureBlockId/链接插入）。

### 7.9 P9 —— 笔记正文安全与改写边界

- 只写 `settings.settingsFolder` 下的 `.md`（以及附件目录的二进制图片、插件目录的 data.json/backups）；**绝不**写 `.obsidian` 其它文件、其它笔记、真实库路径（插件运行在用户库内，路径一律经 `settingsFolder` 与 adapter 校验，拒绝 `..` 逃逸）。
- **新建文档路径安全**：`createDocument` 必须经 `doc-path.ts::resolveDocumentCreatePath(settingsFolder, folder, title)`；标题取 basename 并清洗非法字符/控制字符/前导点/尾点、**以及 Obsidian 链接/块语法字符 `# ^ [ ] { }`**（替换为 `-`），限长 60、空名回落 `'未命名设定集'`；`folder` 只能是设定文件夹下的相对子目录（绝对路径、盘符、`..`、Windows 非法字符、`#^[]{}` → `null`）；最终路径必须通过 `isSettingNotePath(path, settingsFolder)` 且无 `..` 段，否则不写文件并返回 `null`。
- 未修改节点原样保留（raw）；只有 `dirty` 节点规范化。整篇规范化仅显式触发（`serializeLoreDocument(doc, { preserveRaw:false })`），并先备份。
- 不自动把 `http://file/...` 链接转成内部链接、不下载/改写 mubu 外链图片 URL。
- **外链与清洗**：`renderInlineMarkdown` 对 `isSafeExternalUrl(url)`（`^https?://` 且 hostname 非 `file`）输出 `<a class="rl-external-link" href target="_blank" rel="noopener noreferrer" data-md>`；其余（含 `http://file/...`、`javascript:`）输出 **无 `href`** 的 `<span class="rl-link is-unsupported" data-rl-link="1" data-md>`。`sanitizeInlineHtml`/`cleanInlineHtml` 共用白名单（1.4.3）并**保留** `rl-link` 原子的 `data-*`/`contenteditable`、`a.rl-external-link` 的 `target/rel/data-md`、`img` 的安全 `src`/`data-*`；`node.html` 与 `inline-dom` 输出必须经白名单清洗。**所有 `v-html` 容器绑定 `handleLoreHtmlClick`**（5.1/5.2）：`a.rl-external-link` 只经 `openExternalUrl` 用 `window.open(url, '_blank', 'noopener,noreferrer')` 打开；`span.rl-link` 双链走 `store.openLink(dataMd, docPath)`；`is-unsupported`/`http://file/...` 只 `Notice('不支持该链接协议：…')`。**禁止** `shell.openExternal` / `electron` 导入，禁止依赖 Electron 默认导航（未拦截的 `<a href>` 不得出现在 `node.html` 中）。
- `[[...]]` 链接生成用 `buildBlockLink`/`buildNoteLink`，**默认完整路径（`shortest:false`）并带别名**（`insertLink` 强制）；不手拼含特殊字符的链接；路径中的 `# ^ [ ] { }` 由生成侧（`createDocument`/`importImage`）清洗保证。

### 7.10 P10 —— 外部链接 / 图片附件解析

- 附件目录解析顺序（`importImage`）：
  1. `settings.attachmentFolder` 非空 → 规范化后的仓库相对路径；
  2. 否则 `adapter.getAttachmentFolder()`（Obsidian 配置）：`null`/`''` → `${settingsFolder}/${DEFAULT_ATTACHMENT_SUBFOLDER}`（即 `设定/附件`）；`'./'` → 当前笔记所在目录；`'./sub'` → 当前笔记目录 + `/sub`；其它 → 仓库相对路径；
  3. 路径规范化（去 `..`、统一 `/`）；不存在时 `adapter.mkdir`。
- 图片资源 URL：`adapter.getResourcePath(path)`（自定义视图）；必须通过 `isSafeResourceUrl`（`app://`、`capacitor://`、Capacitor Android 本地 `/_capacitor_file_/`）才写入 `img.src`；外链图片直接使用原 URL（须 `isSafeImageUrl`；`http://file/...` 等不给 `src`，离线裂图显示占位/alt，不改写）。
- **`![[...]]` 嵌入解析归属 store**：`resolveEmbed(target, docPath)` 同步读缓存；缓存由加载预解析、`importImage`、附件事件触发的 `refreshEmbeds()` 维护；解析链为 `embedResolver ?? (adapter.resolveLink(target, docPath) → adapter.getResourcePath(path))`。`node.html` 在解析/更新节点时已用 `inlineOptions.resolveEmbed` 生成 `src`（仅当结果满足 `isSafeImageUrl || isSafeResourceUrl`）；组件不持有 adapter。附件 `create/delete/rename` 不触发文档迁移，只防抖 300ms 调 `refreshEmbeds()` 重算 `html`。
- 图片节点不自动下载、不转存；仅新导入图片写入附件目录。

### 7.11 P11 —— 设置页与 store 的单写者

- 阶段 0 骨架中 `main.ts::saveSettings()` 以 read-merge-write 方式写 `data.json` 的 `settings` 字段。
- store 接入后：**`LoreStore.updateSettings()` 是 `data.json` 的唯一写入者**；`SettingsTab` 应改调 `this.plugin.store.updateSettings(patch)`，`main.settings` 通过 `store.state.settings` 读取（或由 `updateSettings` 同步回 `plugin.settings`）；不得同时存在两套写路径导致 meta/ui 被覆盖。
- `main.ts::activateLoreView()` 等命令在 store 接入后补充调用 store 动作（新建节点/切换视图/重载）；占位 `Notice` 移除。

---

## ⑧ 验收命令与验证边界

### 8.1 命令

> 所有命令在 `obsidian-plugin/` 目录执行。

| 命令 | 作用 | 频率 / 负责人 |
|---|---|---|
| `npm install` | 安装依赖（首次生成 `package-lock.json`；registry 走用户级代理配置） | 一次性 / 所有人 |
| `npm run dev` | `vite build --watch`（监听构建到 `dist/`） | 开发期 |
| `npm run test` | `vitest run`（`tests/**/*.test.ts`，node 环境） | 每次提交前 / 各 owner |
| `npm run test:watch` | `vitest` 监听 | 开发期 |
| `npm run typecheck` | `vue-tsc --noEmit`（检查 `.ts` + `.vue` 模板；`strict`） | 每次提交前 / 各 owner |
| `npm run build` | `vite build`（产出 `dist/main.js`、`dist/styles.css`、`dist/manifest.json`） | 每次提交前 |
| `npm run verify` | `npm run test && npm run typecheck && npm run build && node scripts/check-build.mjs` | 集成/交付前必须通过 |
| `node scripts/check-build.mjs` | 构建产物静态校验（文件存在、manifest/package 契约、CJS/外部化/语法、CSS 命名与变量） | `verify` 内自动调用 |

**`check-build.mjs` 已断言**（见脚本实现）：

- `dist/main.js`、`dist/styles.css`、`dist/manifest.json` 存在且非空；
- `manifest`：`id=reverie-lore`、`name=空想书典 · 设定`、`author=linque`、`isDesktopOnly=false`、`version` 与 `package.json` 一致、`minAppVersion`/`description` 合法；
- `dist/manifest.json` 与根 `manifest.json` 字节一致；
- `package.json` 依赖与脚本契约（`dev/build/test/typecheck/verify` 字符串精确匹配）；
- `dist/main.js`：含 `module.exports =`、`require("obsidian")`、继承 `obsidian.Plugin` 与 `obsidian.ItemView` 的类、无 `process.env.NODE_ENV` 残留、无 `sourceMappingURL`、无 `data-skin`、通过 `node --check`（以 `.cjs` 临时副本检查）；
- `dist/styles.css`：含 `.rl-` 选择器、含 `var(--` 主题变量、无 `data-skin`。

**注意**：`vite.config.mjs` 的 `build.lib` 必须保留 `cssFileName: 'styles'`（否则产物名为 `reverie-lore.css`，Obsidian 不会加载）；`exports: 'default'` + `inlineDynamicImports: true`；external 含 `obsidian` / `electron` / `@codemirror/*` / `@lezer/*` / Node 内置模块。

**API 版本约束**：`manifest.minAppVersion = 1.6.0`。新增 Obsidian API 调用前查看 `node_modules/obsidian/obsidian.d.ts` 的 `@since` 注释；例如 `Workspace.revealLeaf` 为 `@since 1.7.2`，因此 `main.ts` 使用 `Workspace.setActiveLeaf(leaf, { focus: true })`（`@since 0.16.3`）。若确需更高版本 API，须同步调高 `minAppVersion` 并说明。

### 8.2 已执行的阶段 0 自检（架构师，本次）

> 仅记录本次实际执行过的命令；结果见交付 JSON。未执行的项不得视为通过。

- `npm install`（在 `obsidian-plugin/`）→ 安装成功：`added 80 packages`（obsidian 1.16.0、vue 3.5.48、vite 6.4.6、@vitejs/plugin-vue 5.2.4、typescript 5.9.3、vue-tsc 3.4.4、vitest 5.1.2、@types/node 24.19.5）。
- `npm run test` → `tests/skeleton.test.ts` 10 项通过（1 file / 10 tests）。
- `npm run typecheck` → `vue-tsc --noEmit` 通过（无输出、退出码 0）。
- `npm run build` → 产出 `dist/main.js`（约 73.7 kB）、`dist/styles.css`（约 2.6 kB）、`dist/manifest.json`。
- `node scripts/check-build.mjs` → 6 项静态校验通过。
- `npm run verify` → 完整链路通过（test → typecheck → build → check-build）。
- v1.1 契约评审修正（types.ts / contracts.ts / CONTRACTS.md）后再次运行 `npm run verify` → 仍通过：`tests/skeleton.test.ts` 10 项通过、`vue-tsc --noEmit` 无错误、`vite build` 产出 `dist/main.js` 73.72 kB / `dist/styles.css` 2.63 kB / `dist/manifest.json`、`check-build.mjs` 6 项静态校验通过。**实际实现模块（markdown/算法/store/view）尚未编写，本轮只验证冻结契约与骨架可编译构建。**
- v1.2 契约评审修正（内容不变式 I6、清洗白名单、导入 heading 落点、全路径链接、文档标题清洗、元数据历史、重复块 ID、外链委托）后运行 `npm run verify` → 通过：`tests/skeleton.test.ts` 10 项通过、`vue-tsc --noEmit` 无错误（另跑 `vue-tsc --noEmit --noUnusedLocals --noUnusedParameters` 无输出）、`vite build` 产出 `dist/main.js` 73.72 kB / `dist/styles.css` 2.63 kB / `dist/manifest.json`、`check-build.mjs` 6 项静态校验通过。**业务模块仍待实现，本轮只验证冻结契约与骨架可编译构建。**
- 只读校验：两篇真实笔记分类计数（浮世 1036 行 / 1031 节点 / 9 图 / 6 空项 / 3 引用节点 / 最大深度 9；恋爱请 15 行 / 10 节点 / 1 孤立 H1）与图片父节点归属，已用只读脚本核对（未写入真实库）。

### 8.3 无 Obsidian 运行时可以验证的边界

**可以验证（`npm run verify` + Node 单测）**

- 纯逻辑：Markdown 解析/序列化（含真实笔记临时副本的字节级回归）、`titleMode` 三模式与持久化探测、`doc-path.ts` 标题/路径清洗（含 `C#`、`a ^b`、`[x]`、`{y}`）、text 行块 ID 提取、行内 Markdown ↔ HTML/文本、块 ID、**重复块 ID 降级与 warnings**、双链解析/生成（默认完整路径 + 别名）/反向链接、树索引/路径/不变式校验（I1–I6）与落点辅助（`resolveLastChildTarget` / `resolveDocumentAppendParent`）、移动计划/历史、权重/分类/标签色/关系校验、搜索/高亮、导图布局/折叠、导航缩进/收起、三栏宽度；所有结构动作的 `parse → 操作 → serialize → parse` 等价性回归。
- store 行为（用 `MemoryVaultAdapter`）：多文档加载与 `docPath` 维度动作、防抖写回（fake timers 或注入 `now`）、首次备份、自身写入回声抑制、外部修改冲突与两种解决、重命名/删除迁移（含 `meta.docs`/`meta.orphans.docs` 与 `navFold`）、节点删除级联与撤销、标签/权重/块 ID 懒生成（含 text 行与重复 ID 节点重写）、关系增删与去重、复制/剪切/粘贴（含 heading 保留/降级）、导入/图片附件路径解析、**embed 解析（`resolveEmbed`/`refreshEmbeds`/`importImage` 后 `node.html` 带 src；`embedResolver` 注入）**、`createDocument`（路径清洗/重名/`titleMode:'none'` 不翻转）、`setDocumentTitleMode` 转换及失败回滚、大纲折叠（`foldedByDoc`）与导航树折叠（`navFoldKeys`/`collapseNavUnrelated`）互不干扰、`openNote` 同名笔记按完整路径打开、`insertLink` 同名目标按完整路径、**元数据/关系单步 undo（先 ensureBlockId 再压快照，undo 保留块 ID）**、UI 状态持久化与恢复。
- 安全/清洗：`sanitizeInlineHtml(renderInlineMarkdown('[[大静默|静默]]'))` 保留 `rl-link` 原子的 `data-rl-link/data-md/data-linkpath/data-subpath/contenteditable`；`cleanInlineHtml` → `serializeInlineDom` 还原 `[[大静默|静默]]`（DOM 用例需 DOM 环境：可用 jsdom/happy-dom 或留待 Obsidian 内验证；引入新 devDependency 需架构师批准）；伪造 `span.rl-link[data-md]` 被剥离；`renderInlineMarkdown('[3](http://file/x.md)')` 不产生 `<a>`/`href`；`a.rl-external-link` 带 `target="_blank"`、`rel="noopener noreferrer"`；`isSafeExternalUrl('http://file/x') === false`、`isSafeResourceUrl('app://…') === true`。`handleLoreHtmlClick` 的点击分派（外链/双链/unsupported）可用 DOM 环境单测。
- 静态构建产物：存在性、manifest/package 契约、CJS/外部化/语法、CSS 命名与变量。

**无法验证（必须留待 Obsidian 运行时/人工验收，报告为「未验证」）**

- 插件能否被 Obsidian 加载、`ItemView` 是否正常挂载/卸载、`onload` 是否报错（需 `obsidian plugin:reload` / 控制台，当前 CLI 未注册）；
- `vault.process` 的事件时序与原子性、`metadataCache` 链接解析、`vault.getConfig('attachmentFolderPath')`、`fileManager` 行为、块 ID 在列表项/引用/标题上的 Obsidian 语义；
- 真实主题（亮/暗/自定义）下 CSS 变量可用性与视觉；
- contenteditable 光标/选区/IME/快捷键在 Obsidian Electron 中的实际表现、`document.execCommand` 替代方案是否满足所有格式操作；
- 拖拽（行排序、导图卡片）与自动滚动、虚拟窗口在 1000+ 节点笔记（`浮世地域集.md`）上的性能；
- `isDesktopOnly:false` 下移动端 WebView 行为（Obsidian 移动端未测试）；
- 安装脚本 `scripts/install-to-vault.mjs` 在真实库的写权限、Obsidian 进程检测、原子替换、`community-plugins.json` 格式保留、Obsidian 退出回写行为；
- 真实库 `E:/小小的说/obsidian笔记/linque` 的任何写入（本轮明确禁止；测试只能用临时副本）；
- `obsidian` CLI 端到端（`plugin:reload`、`dev:errors`、`dev:screenshot`、`dev:dom`）——环境勘察确认当前 CLI 不可用，需用户先注册。

### 8.4 真实笔记回归的测试方式

- `tests/helpers/real-notes.ts`：
  ```ts
  export function loadRealNotes(): { fushi: string; love: string; dir: string } | null
  ```
  读取 `process.env.LORE_TEST_NOTES_DIR`（期望指向**临时副本**目录，包含两个文件名）；未设置或文件缺失返回 `null`；**只读**，绝不写回；不把真实库路径写死。
- 测试用法：`const notes = loadRealNotes(); describe.skipIf(!notes)('真实笔记回归', () => { ... })`；把 `notes.fushi` 的内存字符串直接传入 `parseLoreMarkdown` / `serializeLoreDocument`，不落盘。
- 合成 fixture 放 `tests/fixtures/*.md`（覆盖 Tab、引用、图片、行内 HTML、双链、块 ID、空列表项、松散列表、多 H1、孤立 H1、**含块 ID 的裸文本行（text）**、**标题后跟列表 + 标题已有 heading 子节点**、**含 `![[附件.png]]` 嵌入的笔记**、**重复 `^lingneng` 块 ID**、**多 H1 的 addRoot/outdent/indent/split 结构操作样本**等边界），可入库、可自由读写临时目录。
- 阶段 1 验收时必须给出：设置 `LORE_TEST_NOTES_DIR=<临时副本>` 后跑 `npm run test` 的输出；不得把「未设置环境变量而跳过」当作真实笔记回归通过。
- 内容级往返测试（必须）：对浮世 6 个 empty 行（10/629/632/659/919/1036）执行 `updateNodeMarkdown(docPath, uid, '内容')` → blockType 变 `bullet`、序列化 `- 内容`、重解析文本不丢；空行后一行行首 Backspace 合并进 empty target → target 变 `bullet` 且文本保留；清空 quote/text 的 `updateNodeMarkdown` 返回 false 且节点不变；对 text 输入 `- x`/`> x`/`# x` 返回 false；对 bullet(heading=0) 输入 `# x` 返回 false；`setHeading(docPath, bulletUid, 0)` 在 markdown 以 `# ` 开头时返回 false；image 参与 split/merge 返回失败。
- 结构操作往返测试（不依赖真实笔记，使用上述 fixture + 浮世临时副本）：每个结构动作执行后断言 `validateLoreTreeInvariants` 为空且 `parse(serialize(doc, {preserveRaw:false}))` 的 `parentId/顺序/blockType/heading/markdown/blockId` 与内存一致；对 `outdent(浮世 H1 子节点)`、`addRoot(浮世)`、`indentNode(浮世 heading)`、`moveNode(heading → bullet)` 断言返回失败且节点树不变。
- 导入/粘贴/复制测试（必须）：`parseLoreImport('# H\n- a', { format:'md' })` 返回 heading `H` + 子 bullet `a`（不吞 H1）；`createDocument` 新文档导入 `# H\n- a` → 两节并存；导入 `## 小节\n- a` → 落入 `# 标题` 子树或降级 bullet（满足不变式）；`pastePlainText` 以 `# ` 开头的文本粘贴到 bullet 目标下 → heading 降级为 bullet（`- # …`）且文本不丢；`duplicateNode(根 heading)` 保留 heading 与子节点；把 `# 标题\n- a` 粘贴到浮世 non-heading 目标不返回 [] 且不丢行。
- 元数据/关系历史测试（必须）：`setNodeTags` 给无块 ID 节点 → undo → 节点仍有块 ID（磁盘/内存均保留）且标签回退；`addRelation` → undo → 关系消失、端点块 ID 保留；`removeRelation` → undo → 关系恢复；`createTag`/`setTagWeight` 后 undo 不改变 `tagMeta`；`undo` 后 `tagMeta` 不被快照回滚。

### 8.5 阶段 0 → 阶段 1 待接入清单（已知缺口）

1. `main.ts` 尚未创建 `store`（`createLoreStore` 未实现）；`LoreView` 尚未 `provideLoreStore`；占位命令仍为 `Notice`；`SettingsTab` 仍写 `plugin.saveSettings()` 而非 `store.updateSettings`。
2. `src/core/*` 除 `constants.ts` / `hash.ts` / `types.ts` / `contracts.ts` 外尚未实现（由 markdown / algorithms / store 工程师按第 ② 节完成）。
3. `src/view/*` 除骨架外的全部组件、composables、样式尚未实现。
4. `scripts/install-to-vault.mjs`、`README.md` 尚未实现（release 工程师）。
5. 无 Obsidian 运行时验证；CLI 不可用；`dist` 产物尚未在 Obsidian 中加载。
6. `tests/` 目前只有 `tests/skeleton.test.ts`；各模块测试与真实笔记回归待补。
7. 性能（1000+ 节点）、IME、拖拽、移动端、主题适配均未实测。

---

## 附录 A：新模块接入检查清单（给各 owner）

- [ ] 导出签名与第 ② 节逐字一致（参数顺序、可选性、返回类型）；差异必须在交付说明列出。
- [ ] 不 import `obsidian` / `vue` / `electron` / 父工程路径；core 模块零 DOM（`inline-dom.ts` 除外）。
- [ ] 不修改冻结文件与别人名下文件。
- [ ] 新增/修改的测试通过：`npm run test -- tests/<your>.test.ts`。
- [ ] `npm run typecheck`、`npm run build` 通过。
- [ ] 中文注释/文档；未完成/未验证项在交付说明的 `knownGaps` 明确写出，不伪造结果。
- [ ] 涉及 `state`/`ui`/`meta`/`Markdown` 写路径的改动对照第 ⑦ 节逐条自查。

## 附录 B：变更记录

| 日期 | 版本 | 变更 | 作者 |
|---|---|---|---|
| 2026-12-25 | v1.0 | 初始契约：数据模型、core 模块签名、store 接口、浮层、所有权、组件、CSS、持久化安全、验收边界；阶段 0 骨架落地 | 架构师 |
| 2026-12-25 | v1.1 | 独立契约评审修正 8 项：① 新增 1.4.6 可表达树不变式 I1–I5 与结构动作落点/拒绝规则（`validateLoreTreeInvariants`、`resolveLastChildTarget`、`resolveDocumentAppendParent`、`setHeading` 返回 boolean、写回前断言）；② 结构/折叠动作全部显式 `docPath`、导航动作改同步、`NavNode` 增加 `docPath`；③ 文档标题模式持久化 `meta.docs`/`titleMode` 与 `setDocumentTitleMode`；④ store 负责 `![[...]]` 嵌入解析（`resolveEmbed`/`refreshEmbeds`/`embedResolver`/`inlineOptions`）；⑤ 导航树折叠 `ui.navFold` 独立动作（`toggleNavDocFold` 等）与 `navFoldKeys`/`foldedByDoc`；⑥ 新增 `openNote(path)`，Peek 笔记目标不再经 basename 链接；⑦ `doc-path.ts`（`sanitizeDocumentTitle`/`resolveDocumentCreatePath`）与 `createDocument` 清洗/边界；⑧ text 行补块 ID 提取规则；同步更新 types.ts / contracts.ts。 | 架构师 |
| 2026-12-25 | v1.2 | 独立契约评审第二轮修正 8 项：① 1.4.6 增加内容级不变式 I6a–I6g 与 `validateLoreNodeContent`；`updateNodeMarkdown` 返回 boolean 并按 I6 归一（empty↔bullet、quote 行 trim、text/heading/image 校验/拒绝）；`splitNode`/`mergeNodes` 同步归一与拒绝（heading/image 不可合并、image 不可拆分）；empty 序列化防线（有正文按 bullet 输出）；② 清洗白名单显式保留 `rl-link` 原子的 `data-rl-link/data-md/data-linkpath/data-subpath/contenteditable`、`a.rl-external-link` 的 `target/rel/data-md`、`img` 的 `data-*` 与 `isSafeResourceUrl`；③ `parseLoreImport` 固定 `titleMode:'none'`，新增「导入/粘贴落点（含 heading）」：保留 heading → 递归降级 bullet+heading 前缀 → 仍不合法返回 []（不静默丢行）；④ `insertLink` 强制完整路径（`shortest:false`）+ 始终带别名；`buildBlockLink/buildNoteLink` 默认 `shortest:false`；⑤ `sanitizeDocumentTitle`/`normalizeRelativeFolder`/`sanitizeAttachmentName` 额外替换 `# ^ [ ] { }`；⑥ 1.8 明确可撤销范围与 `ensureBlockId` 顺序（先落盘 ID 再压快照）；快照移除 `tagMeta`；关系归属文档规则；⑦ 重复块 ID 解析降级（首个 `b:`、后续 `n#` + `blockId=null` + warnings）；`ensureBlockId` 替换旧重复 ID；⑧ 外链统一：`isSafeExternalUrl` 排除 `http://file/`，渲染 `<a class="rl-external-link" target="_blank" rel="noopener noreferrer">` / 无 href 的 `span.rl-link.is-unsupported`，新增 `common/external-url.ts` + `common/link-click.ts`，所有 v-html 容器绑定 `handleLoreHtmlClick`；同步 types.ts / contracts.ts。 | 架构师 |
