# 复用勘察文档（reuse-map）

> 勘察日期：2026-12-25
> 角色：复用代码勘察员（只读勘察）
> 目标工程：`obsidian-plugin/`（独立可构建的 Obsidian 插件工程；不修改 Electron 桌面端，不从父项目跨目录 `import`）
> 方案依据：`docs/08-Obsidian插件_20261225/Obsidian设定插件完整方案_20261225.md`（下称「方案」）
> 已确认默认决策：设定数据以 Markdown 笔记为真源；标签 / 权重 / 关系 / UI 状态放插件 `data.json`；人物等跨模块对象映射为仓库任意 Markdown 笔记；交付构建产物与安装脚本，不直接改动真实 Obsidian 库；原版「关系星系」3D 关系图与「恍然梦」AI 不在范围内。
>
> 只读声明：本次勘察只写入了本文件；未修改任何源码，未安装依赖，未运行构建或测试，未改动真实库 `E:/小小的说/obsidian笔记/linque` 中的任何笔记与 `.obsidian` 配置。

---

## 〇、勘察范围与证据记录

### 0.1 已读取的材料

- 方案：`docs/08-Obsidian插件_20261225/Obsidian设定插件完整方案_20261225.md`（全 377 行，重点第一至五节，另核对第六至九节的工程结构、验收与决策）。
- 纯逻辑服务：`src/services/lore-core.js`、`lore-move.js`、`lore-weights.js`、`lore-search.js`、`lore-tree-layout.js`、`lore-nav-tree.js`、`lore-editor-dom.js`、`lore-entries.js`、`relation-kinds.js`、`tagcolors.js`，以及 `src/services/importers.js` 的 `decodeText`（10-20 行）、`htmlToMd`（84-127 行）、`formatMubuInline`（316-384 行）、`parseMubuMd`（399-536 行）。
- 组件：`src/components/skins/latent/lore/` 下全部 Vue 组件与 `lore-kinds.js`、`lore-layout.js`；`src/components/MubuTagPanel.vue`、`LoreRelationPanel.vue`、`LoreDetail.vue`、`LoreRelRows.vue`、`LoreWeightIcon.vue`、`OIcon.vue`、`LoreImageHiddenNotice.vue`、`LoreImageControls.vue`（仅依赖序言）。
- 被这些组件直接依赖、用于判断「改写量」的代码：`src/stores/work.js`（72-86、695-1048、1545-1625 行）、`src/stores/ui.js`（140-187、380-400 行）、`src/services/doublelinks.js`（导出与关键函数位置）、`src/services/graphview.js`、`src/composables/useLoreRowWindow.js`、`useLoreSort.js`、`useLoreImages.js`，以及 `src/styles/skins/latent/` 的样式文件规模与选择器耦合情况。
- 真实笔记（只读）：`E:/小小的说/obsidian笔记/linque/设定/浮世地域集.md`、`E:/小小的说/obsidian笔记/linque/设定/恋爱请在世界毁灭后.md`。

### 0.2 运行过的只读检查（均在本次勘察内执行）

| 检查 | 方式 | 关键结果 |
|---|---|---|
| 真实笔记特征统计 | `node -e` 只读读取两篇笔记，按行统计缩进、Tab、空列表项、H1、引用、图片、行内格式、双链、块 ID、编码等 | 结果见第二、三节；浮世地域集 102637 字节 / 1036 个内容行（`\n` 计 1035，末行无换行符）/ LF / 无 BOM；恋爱请 708 字节 / 15 个内容行（`\n` 计 14，末行无换行符） |
| 现有 `parseMubuMd` 基线 | 从 `src/services/importers.js` 抽出 297-536 行函数体（不执行整个模块，避免 `JSZip` 等依赖），在内存中跑真实笔记 | 浮世：3 个根节点、1016 个节点、最大深度 9；恋爱请：10 个根节点（孤立 H1 被剥离）。发现 Tab=2 错挂 3 组节点 |
| Tab 宽度 4 模拟 | 同一份抽出的函数体，仅把 `expandIndent` 的 Tab 展开由 2 改为 4 后重跑 | 节点数与最大深度不变（1016 / 9），但 `明澜市`、`长明`、`谋易` 三组父子关系修正为符合语义 |
| 行内转换现状 | 对 L75、L103、L554、L628、L933 运行现有 `formatMubuInline` | 见 3.3 节；`formatMubuInline` 会剥离所有 `<span>`（含带样式 span），且 `###` 列表内标题得到 `heading=3` |
| 编码与换行 | `node` 读取 Buffer 检查 BOM / CRLF / 末尾换行 | 两篇均 UTF-8 无 BOM、LF、文件末尾无换行符 |

**未执行的检查**（不得视为已通过）：`npm install`、`vite build`、任何单元测试、Obsidian 加载 / `plugin:reload` / 端到端验证、真实库写入验证。本阶段只做静态勘察与只读解析基线。

---

## 一、结论速览

1. **桌面版有一组高质量的零 DOM 纯逻辑模块可以直接移植**：权重、搜索、移动计划、导图布局、目录缩进与折叠、标签配色、关系预设、类型启发式、三栏宽度算法（`lore-weights.js` / `lore-search.js` / `lore-move.js` / `lore-tree-layout.js` / `lore-nav-tree.js` / `tagcolors.js` / `relation-kinds.js` / `lore-kinds.js` / `lore-layout.js`）。这些模块没有 Pinia、Dexie、桌面 API 依赖，改 import 路径与少量类型即可放入 `obsidian-plugin/src/core/`。
2. **`parseMubuMd` 的思路可复用，但不能原样搬**：现有实现面向「幕布导入」，会把孤立 H1 丢掉、把空列表项丢掉、把 Tab 当 2 空格、把块 ID 留在正文里、把 `data.json` 所需的元数据全部丢掉，且输出 HTML 而不是行内 Markdown。真实 `浮世地域集.md` 的 Tab 必须按 **4 列**展开，否则三组节点的父级会挂错。详见第三、四节。
3. **编辑器 DOM 工具（`lore-editor-dom.js`）可复用其光标 / 拆分 / 清除颜色算法**，但 `cleanLoreHtml` 的双链选择器（`span[data-dl-target]`）、图片 HTML 模型、`dl-link` 判断都要换成插件自己的 `[[...]]` 原子节点模型；存储层必须从「HTML 字符串」改为「Markdown 行内语法」。
4. **Vue 组件不能整文件搬运**：`MubuView.vue`（1316 行）、`LoreWorkspace.vue`（622 行）、`MubuTree.vue`、`LoreTreeMap.vue`、`MubuTagPanel.vue`、`LoreRelationPanel.vue` 都直接依赖 `stores/work`、`stores/ui`、`doublelinks`、`naive-ui`、Electron `window.native`、`autosave`、`popOut` 等；但交互契约、DOM 类名、菜单/键盘/拖拽逻辑、布局算法可以逐块移植。
5. **真实笔记有三个方案未完全覆盖的事实**（详见第六节风险）：
   - `浮世地域集.md` 有 **3 个 H1**（`现实模版` / `虚构国度` / `设定`），不是「一篇笔记一个 H1 设定集」；顶层根是 3 个 H1 分区。
   - `浮世地域集.md` 已存在一个 Obsidian 块 ID `^lingneng`（628 行）以及同笔记块引用 `[[#^lingneng|【灵能】]]`（554 行）；插件生成的 `^rl-xxxxxx` 必须识别并复用已有块 ID，不能在同一行追加第二个块 ID。
   - `浮世地域集.md` 有 8 行 Tab 混用缩进、6 个空列表项、9 个独立外链图片行、1 个列表内 `###` 标题、1 行 Mubu `<span class="bold">` HTML、1 行 `http://file/...md` 形式链接；这些都要纳入解析 / 序列化回归。

---

## 二、可复用模块清单

> 落点路径按方案第六节工程结构命名（`obsidian-plugin/src/...`）。所有移植文件都进入 `obsidian-plugin/src` 内，**禁止** `import '../../src/...'` 或任何跨出插件目录的引用。

### 2.1 纯逻辑核心（建议原样移植）

| 源文件（行号） | 建议落点 | 复用度 | 依赖与注意点 |
|---|---|---|---|
| `src/services/lore-weights.js`（8-156） | `src/core/weights.ts` | 原样 | 零依赖、全冻结常量。`ENTRY_WEIGHTS` 五档（core/key/standard/accent/trivial）、`normalizeEntryWeight`、`tagMetaCreatedAt` / `tagMetaWeight` 同时兼容旧数字与 `{createdAt, weight}`，可直接读 `data.json` 的 `tagMeta`。`deriveWeightFromTags` / `resolveEntryWeight` 规则不变，作为标签权重派生唯一真源 |
| `src/services/lore-move.js`（2-102） | `src/core/tree.ts` | 原样 | 纯函数 `planLoreMove(nodes, sourceId, targetId, mode, placement)`，支持 `before/after/inside/outdent/lift/sink/swap/root`、`allowRoot`、循环检测、返回 `[{id,parentId,sortOrder}]`。注意它不筛 `deletedAt`，调用方必须传「活的节点数组」（桌面 `mubuDrop` 用 `liveMubu()`，work.js:941-954）；插件节点模型需保留 `id/parentId/sortOrder` 字段（或写适配层） |
| `src/services/lore-core.js`（3-63、86-100） | `src/core/tree.ts` + `src/store/history.ts` | 原样 / 小改 | `indexLoreTree` 过滤 `deletedAt` 并按 `sortOrder` 排序（插件节点可保留空字段或去 `deletedAt` 条件）；`loreDescendants` / `lorePath` / `resolveLoreFocus` 有防环保护；`loreRowAtOffset` / `loreViewportIndices` 供行窗口化；`createLoreHistory` / `checkpointLore` / `stepLoreHistory` 按 1.2 秒合并、最多 60 步。**注意**：`captureLoreNodes` 用 `JSON.parse(JSON.stringify(nodes))` 全量快照，1000+ 节点 × 60 步内存可观（见 6.8 性能建议） |
| `src/services/lore-core.js`（101-118） | `src/core/wikilinks.ts` | **重写**（保留 `referenceTargets` / `incomingReferences` 的思路与返回形状） | 现状扫描 `data-dl-target`（仅 `chapter\|mubu\|character\|outline\|olnode\|snippet`，105 行）并按标题唯一匹配裸 `[[标题]]`；插件需要解析 Obsidian 四种链接（`[[笔记]]`、`[[笔记\|别名]]`、`[[笔记#^块ID\|别名]]`、`[[#^块ID\|别名]]`），并区分页链 / 块引用。不能直接使用 |
| `src/services/lore-core.js`（65-84） | 不移植 | — | `resolveLoreGalaxy` 只服务关系星系，明确不在范围 |
| `src/services/lore-search.js`（7-171） | `src/core/search.ts` | 原样 | 零依赖。多词元 AND、标签/正文打分、祖先保留、`highlightSegments` 高亮区间；只依赖 `node.text/node.tags/node.parentId`，插件把 `data.json` 的 tags 合并进节点视图即可。已有回归脚本 `tools/lore-search-test.mjs` 可作移植后单测模板参考 |
| `src/services/lore-tree-layout.js`（39-250） | `src/core/layout.ts` | 原样 | 零依赖纯函数：`loreTreeMaxDepth`、`loreFoldedIdsForLevel`、`loreActiveFoldLevel`、`loreInitialFoldedIds`（≤40 全展开、41-150 自动收敛、>150 两级、自动展开 active 祖先）、`layoutLoreTree`（先度量后落位，单侧/双侧、肘形/贝塞尔、>120 可见节点紧凑间距）。`entries` 需提供 `children` 与 `imageWidth`，`sizes` 为 DOM 实测 Map |
| `src/services/lore-nav-tree.js`（9-73） | `src/core/nav-tree.ts` | 原样 | 零依赖：缩进阶梯（窄侧栏 10/6 封顶 48，宽侧栏 12/8 封顶 72）、引导线 `loreNavGuideX`、两段式收起 `loreNavCollapseIds` |
| `src/services/tagcolors.js`（7-18） | `src/core/tags.ts` | 原样 | 7 色固定色板 + FNV-1a hash，同名恒同色；关系色也复用它（`relation-kinds.js:24-26`） |
| `src/services/relation-kinds.js`（6-26） | `src/core/relations.ts` | 小改 | 仅依赖 `tagcolors`。`REL_PRESETS` 五组预设 + 图标 + 默认反向名直接复用；`REL_KIND_LABEL` 目前只有 `mubu/character`（14 行），插件需扩展 `node`（设定节点）/`set`（设定集）/`note`（仓库笔记），并核对图标名在插件图标集内 |
| `src/components/skins/latent/lore/lore-kinds.js`（12-100） | `src/core/kinds.ts` | 原样 / 小改 | 12 类 `KINDS` + 名称启发式 `NAME_HINTS` + `kindOf` / `setKindOf`（兜底 `entry` / `container`）；是侧栏、集头、详情、导图的共用真源。插件节点标题来自列表行文本，`setKindOf` 可继续给顶层 H1 分区兜底「设定集」 |
| `src/components/skins/latent/lore/lore-layout.js`（9-64） | `src/core/panes.ts` | 原样 | 三栏宽度预算纯函数：`LORE_PANE`（nav 180-360/220、list 240-420/300、detail 280-460/348）、`RAIL_W=40`、`MAIN_MIN=480`、`loreWidths`（≤1099 窄档返回 `narrow:true`）、`clampWidth`、`resetWidth`、`keyboardDelta`（±10 / Shift ±40 / detail 反向）。插件外壳继续用这套度量即可与设计稿一致；`innerWidth` 建议取视图容器宽度而非只取 `window.innerWidth`（嵌入 Obsidian 侧栏/分屏时更稳） |
| `src/services/lore-entries.js`（4-24） | `src/core/templates.ts` | 可选原样 | 12 类新作品预置顶层条目；`starterLoreEntries(workId, id, at)` 依赖桌面 uid/now 工厂，插件可改为 `createStarterEntries()` 仅返回 `{kind,text}` 后由 store 赋 ID |
| `src/services/graphview.js`（5-76） | `src/view/composables/panzoom.ts` | 小改 | `usePanZoom` 零业务依赖（仅 `vue` 的 `ref/computed`），滚轮光标锚定缩放、拖拽平移、`fit` / `centerOn` 可复用于层级导图；第 36 行排除选择器 `.oc-node,.rg-node,.om-sat,...` 需补上插件导图卡片类名（如 `.rl-tm-node` / `[data-lore-tree-id]`），否则在节点上拖拽会误触发画布平移 |

### 2.2 Markdown / 富文本 / 编辑器 DOM（改造移植，不可整文件 import）

| 源文件（行号） | 建议落点 | 复用度 | 需要改写的依赖 / 注意点 |
|---|---|---|---|
| `src/services/importers.js` `parseMubuMd`（399-536）+ `formatMubuInline`（316-384） | `src/core/markdown-parse.ts`（并新建 `src/core/markdown-serialize.ts`） | **算法移植 + 重写** | **不可 `import '../services/importers'` 整文件**：文件顶部 `import JSZip from 'jszip'`（第 6 行），且含 PDF/EPUB/DOCX/Electron 导入逻辑，会把无关依赖与浏览器副作用带入插件。<br>必须处理：① `expandIndent`（401 行）把 Tab 当 2 空格 → 改为 Tab 按 4 列（与 Obsidian 默认 Tab 宽度一致，待阶段 0 验证；真实笔记实证见 2.3）；② 独立 H1 判定（403-413 行）保留思路，但要返回 `title` 与 `roots`，不直接丢弃孤立 H1；③ 块 ID 识别（` ^id`）与剥离；④ 空列表项（454 行 `if (!body) continue`）改为保留策略；⑤ Wiki 链接 `[[...]]`、Obsidian 图片 `![[...]]`；⑥ 输出从 HTML 改为「节点 + 行内 Markdown + 原始行」；⑦ 列表内 `###` 标题已由 `formatMubuInline` 319-323 行解析，注意得到 `heading = Math.min(3, hm[1].length)`，`###` 得 3；⑧ 引用连续行合并（487-512 行）、独立图片挂到「按缩进匹配的父节点」html（465-485 行，同缩进时挂父节点而非前一行）的语义要在插件节点模型中显式表达；⑨ `isSafeMediaUrl` / `isSafeLinkUrl`（308-314 行）只允许 http(s)/data:image，插件需兼容附件嵌入；⑩ 导出 `parseInlineMarkdown` 给编辑器显示，不要「先转 HTML 再转 Markdown」二次失真 |
| `src/services/importers.js` `formatMubuInline`（316-384） | `src/core/inline-markdown.ts` | **重写，保留边界用例** | 现有逻辑会 `replace(/<\/?span\b[^>]*>/gi, '')`（328 行）把所有 `<span>` 剥掉，包括插件自己写入的 `<span style="color:...">`；只能保留 `class="bold"` → `**` 的兼容分支（325-328 行）作为导入兼容，新增 `<span style>` 白名单保留；图片 `![alt](url)`（337-345 行）、链接 `[label](url)`（348-356 行，数字 label 显示为 `[3]` 是真实笔记行为）、`***`/`**`/`*` 顺序与「孤立 `* ` 不配对」（362-372 行）都是真实笔记依赖的正确行为，需保留回归 |
| `src/services/importers.js` `decodeText`（10-20） | `src/core/encoding.ts` | 直接复制 | 支持 UTF-16LE/BE、UTF-8（fatal）、GB18030 回退；导入 MD/TXT 时复用。不要连带导入 `JSZip` |
| `src/services/importers.js` `htmlToMd`（84-127） | 参考（粘贴纯文本/HTML 辅助） | 参考 | 只覆盖 h1-6/br/p/li/blockquote/img/strong/em，缺 `u/s/del/span[style]/wikilink/![[...]]`；不可当核心序列化器 |
| `src/services/lore-editor-dom.js`（5-240） | `src/core/inline-dom.ts` + `src/view/editor-dom.ts` | **改造移植** | ① `cleanLoreHtml`（10-14 行）用 DOMPurify（项目依赖 `dompurify ^3.4.17`），当前只 `FORBID_TAGS`、`ADD_ATTR: data-dl-target/data-dl-title`，并把 `span[data-dl-target]` 标为 `dl-link` + `contenteditable=false`；插件需换为 `span[data-rl-link]` 原子链接、对 `style` 做 `color/background-color` 白名单（防 CSS 注入）、允许 `u/s/span/br/img/a`；② `loreText`（64-73 行）/ `loreCaret`（74-78 行）/ `setLoreCaret`（79-106 行）对 `IMG` 计 1、对 `contenteditable=false` 元素按 `textContent.length` 计长，二者一致；若插件要把 `[[别名]]` 当作原子符，需同步修改「计长」与「定位」两处，否则光标偏移会错；③ `splitLoreSelection`（107-116 行）依赖 `cleanLoreHtml`，插件要输出两段 DOM 片段再各自序列化为行内 Markdown；④ `clearLoreInlineColor`（183-240 行）逻辑完整（保留其他格式、只清颜色/底色），可几乎原样复用，只改 `isProtectedInline` 的链接选择器；⑤ `loreImageHtml` / `hasHiddenLoreImages` / `setLoreImageHtml` / `changeLoreImages`（15-48 行）以 HTML 里的 `<img class="lore-image" width hidden>` 为状态，与「Markdown 为真源」冲突，需改为 `![[文件\|宽度]]` 或 `data.json` 的图片 UI 状态 |
| `src/composables/useLoreRowWindow.js`（1-310） | `src/view/composables/useRowWindow.ts` | 改造移植 | 依赖 `loreRowAtOffset` / `loreViewportIndices`（`lore-core.js:17-34`）；以 `row.node.key`、`row.depth` 和 DOM 高度做虚拟窗口（>80 行才启用），含 `pinnedKeys`、拖拽时隐藏分支（`hiddenBranch`）。对 1016 节点的 `浮世地域集.md` 值得移植；需把 `row` 结构换成插件行模型 |
| `src/composables/useLoreImages.js`（67-184） | `src/view/composables/useLoreImages.ts` | **前半复用、后半重写** | 读文件 → dataURL → `Image.decode`（12-54 行）、剪贴板图片提取（25-37 行，DOMPurify + dataURL 类型校验）、10MB 限制、粘贴/拖入/选择入口（130-182 行）可复用；`insert`（83-128 行）直接写 `work.mubuAdd` / `work.mubuSetText` 并插入 `<img>`，需改为：写入 Obsidian 附件目录（`vault.createBinary`）→ 在节点行内插入 `![[文件名.png]]`（如支持宽度 `![[文件名.png\|300]]`）；依赖 `fileio.js` 的 `IMAGE_EXTS/imageMime` 要替换为插件内常量 |
| `src/composables/useLoreSort.js`（259 行起）+ `usePointerRowSort.js` | `src/view/composables/useLoreSort.ts` | 参考重写 | 拖拽排序契约完整（圆点拖动、落点 before/after/inside/outdent、推动让位、FLIP、自动滚动、拖拽时隐藏被拖分支）；但强绑定 DOM 契约 `.ob-row/.ob-bullet/.ob-guide/[data-lore-sort-row]` 与 `work.mubuPlace`（`useLoreSort.js:8-25`、`MubuView.vue:647-649`）。若插件保留同类名，可移植大半；落库改为插件 store 的 `moveNode` 并触发 Markdown 写回 |
| `src/services/lore-editor-dom.js` 中图片相关（15-63） | `src/core/images.ts`（新） | 思路重写 | `loreMapContent` 会从图片 `width` 属性算 `imageWidth` 供导图列宽；插件从 `![[文件\|宽度]]` 解析宽度即可 |

### 2.3 UI 组件（按复用程度分级）

| 源文件（行号） | 建议落点 | 复用程度 | 依赖 / 改写点 |
|---|---|---|---|
| `src/components/OIcon.vue`（11-71） | `src/view/components/OIcon.vue` | **直接复用** | 纯 Vue + 内联 SVG 字典（约 60 个图标）。`relation-kinds.js` / `lore-kinds.js` 用到的 `map-pin/tag/landmark/megaphone/link/anchor/history/moon/gear/user/sparkle/books/diamond/flag/container` 均已覆盖；无需改 |
| `src/components/LoreWeightIcon.vue`（10-92） | `src/view/components/WeightIcon.vue` | **直接复用** | 五档几何 SVG，CSS 变量 `--lw-*` 带深色回退值（25-90 行）。Obsidian 亮色主题下需在 `styles/main.css` 为 `--lw-core-fill/--lw-white/--lw-cyan/--lw-dim` 定义亮色值，否则图形可读性下降 |
| `src/components/LoreRelRows.vue`（4-58） | `src/view/components/RelationRows.vue` | **直接复用 + 小改** | 仅依赖 `OIcon` + `relation-kinds`；`kindShort`（26-28 行）目前有 `mubu/character/chapter/snippet/olnode/outline`，需补 `node/set/note`；props（`entries/compact/removable/clickable/hoverLink/dossier`）与事件 `pick/remove/hover` 可直接沿用 |
| `src/components/skins/latent/lore/LoreDivider.vue`（1-80） | `src/view/components/PaneDivider.vue` | 逻辑复用 | 依赖 `ui` store 的 `lore*Width` 与 `lore-layout.js`；拖拽 / 双击复位 / 键盘 `←/→/Home`（58-61 行）逻辑照搬，写回改 `data.json` 的 `ui` |
| `src/components/MubuTagPanel.vue`（1-303） | `src/view/overlays/TagPanel.vue` | 逻辑复用，模板重写 | 依赖 `useGlazeMuseum`（3 行）、`NButton`（10 行）、`work/ui` store。核心逻辑可复用：标签池 = 派生池 ∪ `tagMeta` 创建时间表（38-51 行）、五档分段选择与「选回派生值即清除显式覆盖」（90-94 行）、创建并应用（114-120 行）、点外/Esc 关闭（144-154 行）。需把 `work.mubuSetTags/SetWeight/SetTagWeight/CreateTag` 换成插件 store（并给节点补块 ID、写回 `data.json`），`NButton` 换原生按钮 |
| `src/components/LoreRelationPanel.vue`（1-184） | `src/view/overlays/RelationPanel.vue` | 逻辑复用，模板重写 | 依赖 `NButton/NInput/NSelect`（9 行）、`useGlazeMuseum`、`work.characters`。预设 chips（54-62 行）、自填正/反名与描述、已有关系可删（157 行）可复用；`targetOptions`（33-46 行）只枚举 `liveMubu + liveCharacters`，必须扩展到「设定节点 / 设定集 / 仓库任意笔记」并支持按路径消歧；`addLoreLink` 的 `okKind` 只允许 `mubu/character`（work.js:1581），需扩展 |
| `src/components/skins/latent/lore/LoreHead.vue`（8-43） | `src/view/components/HeaderBar.vue` | 结构复用 | 依赖 `work/ui` store；面包屑 / 三视图切换 / 链接面板开关 / 新建按钮结构与类名可照搬；删除星系的 `galaxy` 分支（23-31、33-36 行）与关系星系模式；导航路径从「设定集」改为「笔记标题 › H1 分区 › …」 |
| `src/components/skins/latent/lore/MubuTree.vue`（1-236）+ `LoreNavNode.vue`（1-64） | `src/view/nav/NavTree.vue` + `NavNode.vue` | 结构 / 交互复用，数据层重写 | 搜索状态直接复用 `searchLoreNodes`（30-31 行）、高亮 `highlightSegments`（81-83 行）、标签色 `tagColor`（84-89 行）、`loreNavCollapseIds`（102-112 行）、下钻 `hoist`（91-112、208-224 行）、拖拽 `application/x-lore-node` 与 `work.mubuPlace`（131-139、45-53 行）。需替换 `work/ui` store；删除星系 emit（113-120、128 行）；右键删除从「软删可撤销」改为「删除 Markdown 行 + 快照撤销」；目录树数据源变为多笔记森林（笔记 → H1 分区 → 节点） |
| `src/components/skins/latent/lore/MubuView.vue`（1-1316） | `src/view/write/WriteView.vue` + `WriteRow.vue` + `ContextMenu.vue` | **重点改造，绝不整文件复制** | 依赖清单：`useLoreSort` / `useLoreRowWindow` / `useLoreImages`（2-6 行）、`TaskLauncher` 与 `useAiStore`（9、18、32 行，删）、`DLinkPicker` / `doublelinks`（23-24 行，换插件链接选择器）、`naive-ui NPopover`（11 行）、`window.native.clipboard*`（529、763、777 行）、`pickFiles` / `window.$msg`（19、678 行）、`work/ui` store 大量方法、`autosave` 错误条（459 行）。<br>可保留的交互契约：工具栏与按钮（1069-1124 行）、行结构（1130-1217 行：折叠箭头 / 圆点 / 引导线 / contenteditable / 权重与标签 chip / 关系 chip / 行尾操作）、键盘处理（557-616 行：Enter 拆分、Shift+Enter 软换行、Tab/Shift+Tab、Alt+↑↓、Ctrl+Enter、行首 Backspace 合并/升级、↑↓ 跨行、Ctrl+Z/Y/B）、`onEnter`（480-488 行）、`onBackspace`（617-644 行，注意 623-633 行的合并修复注释）、复制/剪切/粘贴子树（519-545 行，需剥离块 ID 与元数据）、右键菜单结构（1249-1307 行）、关系悬停浮层（905-944 行）、双击进详情（970-974 行）、导入入口（661-679 行，需改为读 Obsidian 文件/剪贴板并处理标题）、`CSS.highlights` 搜索高亮（170-201 行，Obsidian 桌面基于 Chromium 可用，移动端不支持需降级）。<br>必须替换：`work.mubuSetText(id, text, html)` 的 HTML 存储 → `text/inlineMarkdown` + 脏行写回；`work.mubuCheckpoint/Undo` → 插件历史；`work.mubuAdd/mubuPlace` → 插件 store；`window.native` 剪贴板 → `navigator.clipboard` / `vault`；`fmt()` 的 `document.execCommand`（438-442 行）需评估在 Obsidian 的可用性或改为选区命令；AI 入口（811-818、1292-1297 行）删除 |
| `src/components/skins/latent/lore/LoreEntryList.vue`（20-58） | `src/view/detail/SiblingList.vue` | 逻辑复用 | `descOf`（40-58 行，向下最多两层收集叶子摘要）与标签筛选（25-30 行）直接复用；数据换插件 store；`build`（72-78 行）从新增软节点改为写 Markdown 行；`relCountOf` 接插件关系 |
| `src/components/skins/latent/lore/LoreDetail.vue`（8-19、55-93） | `src/view/detail/DetailView.vue` | 逻辑复用 | `proseList`（55-61 行，直属叶子段落）、`kids`（63-71 行，两位编号 + 摘要）、标签筛选、`pickRel` 逻辑结构可沿用；`jumpTo`（18 行）改插件路由（设定节点同笔记/跨笔记定位、笔记打开）；`loreContentHtml/loreImageHtml` 改为新行内渲染；`ui.loreRelationPanel` 定位规则复用 |
| `src/components/skins/latent/lore/LoreInspector.vue`（20-42） | `src/view/map/Inspector.vue` | 逻辑复用 | 摘要取直属叶子前 3 段（34-41 行）、标签/关系/子条目区块；数据换插件 store；`jumpTo` 改插件 |
| `src/components/skins/latent/lore/LoreTreeMap.vue`（1-525） | `src/view/map/TreeMap.vue` | **逻辑复用，数据与渲染改写** | `layoutLoreTree` 调用（74-79 行）、`contentOf` HTML 缓存（99-105 行）、`ResizeObserver` 实测卡片尺寸（406-423 行）、平移缩放（36 行 `usePanZoom`）、折叠层级（204-242 行）、拖拽落点判定（261-316 行，`planLoreMove` 只读校验后 `work.mubuPlace`）、双击/Enter/F2 内联编辑（244-248、493-495 行）、Escape 取消拖拽（318-323 行）全部保留思路。需改：`work.mubuRoots/liveMubu/mubuPath/mubuPlace/mubuUndo` 换插件 store；`work.work?.title` 中心卡片（469 行）改为当前笔记 / 设定集标题；`loreMapContent` 的图片宽度改为解析 `![[...\|宽度]]`；`LoreImageHiddenNotice` 改为插件图片提示；缩放快捷键 `Ctrl+Z/Y`（325-332 行）保留但加 IME 保护 |
| `src/components/skins/latent/lore/LoreMapEditor.vue`（1-122） | `src/view/map/MapEditor.vue` | 逻辑复用 | 浮动富文本编辑器 + 工具栏（26-29、114-119 行）、`save` 去抖比较（45-52 行）、`Ctrl+Enter`/Esc 完成（69-83 行）、光标定位（85-96 行）。依赖 `useLoreImages`、`LoreLinkComposer`、`lore-editor-dom`，随主编辑器一并改 Markdown 存储；`document.execCommand` 同样需评估 |
| `src/components/skins/latent/lore/LoreLinkComposer.vue`（1-90） | `src/view/common/LinkPicker.vue` | 骨架复用，目标检索重写 | `[[` 触发检测正则（`/\[\[([^\[\]\n]*)$/`，24 行）、光标点定位（20 行）、↑↓/Enter/Esc/Tab 键处理（48-56 行）、创建新节点分支（34-38 行）可复用；`searchTargets` / `KIND_LABEL`（7 行）来自 `doublelinks.js`，需改为检索 Obsidian 笔记 + 插件节点；插入物从 `<span data-dl-target>` 改为行内 Markdown `[[笔记#^块ID\|标题]]`，并先确保目标块 ID 已落盘 |
| `src/components/skins/latent/lore/LoreReferences.vue`（1-29） | `src/view/panes/ReferencesPane.vue` | 骨架复用，数据重写 | 三标签（反向链接 / 本页目录 / 关系）与 Teleport overlay 结构可复用；`findReferences` / `findOutgoingReferences` / `targetById` 全部来自桌面 `doublelinks`，改为：节点级扫描设定文件夹内 `[[...#^块ID]]`（可用 Obsidian `metadataCache` 或自己的索引），出链解析 `[[...]]`，目标预览走插件 Peek |
| `src/components/skins/latent/lore/LorePeek.vue`（1-22） | `src/view/panes/PeekPanel.vue` | 骨架复用，目标解析重写 | 结构可复用；`targetById/previewFor/findReferences/jumpTo` 全部桌面实现；插件需支持设定节点与任意笔记的预览、进入目标；可评估直接复用 Obsidian 的 Page Preview（`app.workspace.trigger('link-hover')`）以减少实现量 |
| `src/components/skins/latent/lore/LoreWorkspace.vue`（1-622） | `src/view/LoreShell.vue` | **外壳重写，保留布局契约** | 依赖 `autosave`、`naive-ui NPopover`、`doublelinks`、`panelwindows`、`work/ui` store、`LoreGalaxy`（9-32 行）。可保留：三栏矩阵与 CSS 变量（46-60 行）、`loreWidths` 结果驱动、三视图切换保留条目与滚动（111-134 行）、`locate` 定位流程（141-149 行）、历史后退/前进（125-129 行）、窄档抽屉与两屏（39-40、77-92 行）、Esc / Alt+←→（309-318 行）、链接点击分派（368-376 行）。需改：多笔记文档上下文（当前文件、H1 分区、节点）；删除 `LoreGalaxy` 与 `relations` 导图模式（184-208、437-438、481 行）；`popOut` 改 Obsidian 弹窗能力（可后置）；`autosave.error` 改插件写回错误条 |
| `src/components/LoreImageControls.vue`（1-249）、`LoreImageHiddenNotice.vue`（1-35） | `src/view/editor/ImageControls.vue`、`ImageHiddenNotice.vue` | 参考 / 改造 | 依赖 `work` store、`changeLoreImages`、HTML `img` 属性和 `loreImageNode`/`loreSortRow` 数据属性；插件图片改为 `![[文件\|宽度]]` 后，图片宽度应写回 Markdown 或 `data.json` 的图片 UI 状态，显隐也应走 `data.json`。第二阶段增强项，阶段 1 可只保留插入与渲染 |
| `src/components/LoreDetail.vue`（顶层，263 行） | 不移植 | — | 旧的全屏详情页，内嵌 `LoreGraph`（14 行）关系图谱与 `crimson` 皮肤；方案采用的是 `skins/latent/lore/LoreDetail.vue` 的阅读区，且关系图谱 / 关系星系不在范围 |
| `src/components/skins/latent/lore/planets/*`（`LoreGalaxy.vue` 等） | 不移植 | — | 关系星系（3D 轨道星图）明确不在范围 |
| `src/styles/skins/latent/lore-base.css`（1134 行）、`lore-free-tree.css`（215 行）、`dsh.css`（2568 行）、`panel-light.css`（249 行） | 不直接搬运；重写 `obsidian-plugin/src/styles/main.css` | — | 样式大量带 `html body[data-skin='dsh']` 前缀（`lore-base.css:4` 注释说明由迁移脚本生成；`dsh.css` 含 469 处 `data-skin`），并硬编码深色 `rgba(255 255 255/.xx)` / `#e4daee` 等。按方案必须改用 Obsidian 主题变量（`--background-primary`、`--text-normal`、`--text-muted`、`--interactive-accent`、`--divider-color` 等）；可借鉴布局尺寸、间距、类名结构与「幻流」克制的视觉语言 |

### 2.4 不建议直接搬运的 store / 基础设施 / 依赖

| 源 | 原因 | 插件替代 |
|---|---|---|
| `src/stores/work.js`（2213 行，Pinia + Dexie IndexedDB） | 数据模型是「作品 → 扁平 mubu 行（`id/parentId/sortOrder/deletedAt`）」存 IndexedDB，与「Markdown 笔记为真源」冲突；含回收站软删、`workId`、人物/大纲/章节等跨模块状态。但 **695-1048 行的行为语义是极好的规格说明**：`mubuAdd`（781-800）、`mubuAddTree`（802-840，DFS 展开并维护 `lastAt` 深度栈）、`mubuDrop/mubuPlace`（941-972，`planLoreMove` 落库 + 展开祖先 + 导航折叠清理 + 切当前集）、`mubuSetTags`（862-873，trim/去重/≤20 字/≤12 个）、`mubuSetWeight`（889-899）、`mubuToggleFold/FoldAll/SetFoldMap`（901-935）、`mubuRemove`（1021-1030，软删，与 Markdown 不符）、`loreLinksOf`（1561-1576，出向在前、入向取反向名）、`addLoreLink`（1579-1597，清洗/去重/禁止自连，但 `okKind` 仅 mubu/character）、`removeLoreLink` / `purgeLoreLinksFor`（1612-1625） | `store/lore-store.ts` + `store/vault-io.ts`：文档树（笔记 → 行节点）、`data.json` 元数据（tags/weight/kind/relations/ui）、历史快照、脏行写回；**不保留** `deletedAt` 软删（删除即删 Markdown 行，历史撤销恢复行与元数据/关系） |
| `src/stores/ui.js`（645 行） | 全局桌面 UI 状态，含 skin、窗口、面板窗口、作品切换；`lore*` 约 140-187 行，持久化到 `appconfig` 的 `lorestate:<workId>`（380-400 行）、`mubucoll:<workId>`（740-751）、`mubutagmeta:<workId>` | `data.json` 的 `ui` 按 vault 持久化；字段可沿用命名（`loreView`、`loreActiveId`、`loreRootId`、`loreScope`、`loreNavFold`、`loreNavWidth/ListWidth/DetailWidth`、`loreNavClosed/...`、`loreTreeDirection`、`loreTreeEdgeStyle`、`mubuQuery`、`loreLinksOpen`、`loreReferenceTab`、`lorePositions`）。把 `workId` 维度换成 `文件路径` / `notePath`；折叠状态与节点 ID 的对应见 5.4 节 |
| `src/services/doublelinks.js`（444 行） | 依赖 ProseMirror `Mark`（20 行）、桌面各模块（章节/人物/大纲/灵感）与 `jumpTo`（252 行）、`findReferences`（426 行）扫描桌面 store；`KIND_LABEL`（17 行）为 desktop 六类 | `core/wikilinks.ts` + `store/links.ts`：Obsidian 链接解析与生成、块引用索引、目标解析（`metadataCache.getFirstLinkpathDest`）、跨笔记跳转 |
| `src/services/autosave.js` | 桌面 IndexedDB 350ms 防抖自动保存 | `store/vault-io.ts`：Markdown 防抖写回（约 350ms）、自身写入标记、写前冲突比对、首次写前快照备份、`vault.on(create/modify/delete/rename)` 限定设定文件夹、`vault.process` 原子修改（细节见 4.8） |
| `src/services/panelwindows.js`（`popOut`）、`services/appbus.js`、`services/fileio.js`（`pickFiles` / Electron 文件选择）、`window.native` / `window.$msg` | Electron 宿主专有 | Obsidian：`app.workspace.getLeaf('window')`（后续可选）、`vault`、`FilePicker`/`input[type=file]`、`new Notice()`；`fileio.js` 的 `IMAGE_EXTS` / `imageMime` 可复制为 `core/media.ts` |
| `naive-ui ^2.41.0`（`NPopover/NButton/NInput/NSelect`） | 仅 4 个组件用到浮动层/按钮/输入/下拉；整包带入会增加 bundle 与样式冲突（会把 naive 的 CSS 变量/弹层挂到 body） | 用原生 Vue 浮层组件（定位/点外关闭/Esc 逻辑在 `MubuSet` 等组件里已有），或按需引入；推荐原生 + Obsidian 主题变量，保持「浮层单例可拖动」契约 |
| `useGlazeMuseum`（`MubuTagPanel.vue:2-3`、`LoreRelationPanel.vue:2-3`、`LoreDetail.vue:7-8`） | 幻流皮肤视觉辅助，Obsidian 内无对应 | 删除，弹层样式用 Obsidian 变量 |
| `components/ai/TaskLauncher.vue`、`stores/ai`、`MubuView.vue:811-818/1292-1297` 的「发送给恍然梦」 | 恍然梦 AI 明确不在范围 | 删除；`ui.experimentalAiEnabled` 相关分支一并移除 |
| `services/lore-core.js` `resolveLoreGalaxy`（65-84） | 关系星系专用 | 不移植 |

---

## 三、真实设定笔记格式勘察（只读）

### 3.1 `E:/小小的说/obsidian笔记/linque/设定/浮世地域集.md`

文件事实（实测）：

- 102637 字节；LF 换行（无 CRLF）；UTF-8 无 BOM；**末尾无换行符**；按 `\n` 切分得到 1036 个内容行（`wc -l` 计 1035 是因为末行没有换行符）；第 1 行为空行；最长行在 623 行（523 字符）。
- 列表标记全部是 `-`（1016 行列表行，无 `*` / `+` / 有序列表 / 代码块 / 表格 / 分隔线）。
- 缩进分布：0 空格 17 行；2 空格 63 行；4 空格 182 行；6 空格 175 行；8 空格 197 行；10 空格 172 行；12 空格 122 行；14 空格 68 行；16 空格 12 行；另有 8 行混入 Tab（9、504-509、523）。
- 空列表项 6 个：行 10（`        - `）、629（`      -  `）、632（`      - `）、659（`    -`）、919（`  -`）、1036（`  -`，文件最后一行、无换行符）。
- 独立 H1 标题 3 个：行 2 `# ***现实模版***`、行 791 `# ***虚构国度***`、行 921 `# 设定`（921 行后紧跟列表，无空行）。
- 引用行 4 行：41-42（同缩进 8，连续两行 `>`；42 行 `> ` 后有 9 个空格引导正文）、442（缩进 6）、600（缩进 12）。按现有解析器，41-42 合并为 1 个节点，442、600 各 1 个，共 3 个引用节点。
- 独立图片行 9 个：107、128、138、148、158、168、188、198、209，均为 `![image-1](https://api2.mubu.com/v3/document_image/....png)`。现有解析器（`importers.js:465-485`）按「栈中最近一个缩进小于图片行的节点」挂载：同缩进时挂到**父节点**而非前一行。实测挂载结果：107（缩进 10）→ 101 行「局徽：监察之眼」节点；128（缩进 16，大于 127 行的 14）→ 127 行「寓意」节点；138（缩进 14）→ 129 行「三科：若木」节点；148 → 139 行「四科：扶桑」；158 → 149 行「常识塑造处：北斗」；168 → 159 行「后勤维护处：堙洪」；188 → 179 行「下层决策室：幽荧」；198 → 189 行「设备研发处：天工」；209 → 199 行「境外行动处：山海」。
- 列表项内标题 1 处：75 行 `        - ### **阶级划分（以火焰热度命名）：**`（现有 `formatMubuInline` 解析为 `heading = 3`、文本 `阶级划分（以火焰热度命名）：`、html `<b>阶级划分（以火焰热度命名）：</b>`）。
- 行内格式：358 行含 `**` 粗体；11 行含 `***`（其中 2、371、373、527、791、959、966、973、1003、1008、1012）；6 行含单星号斜体（83、951、952、960、967、997），例如 960 行 `*堙洪处*会将废弃建筑...`；103 行含 `**形态描述：** * **外层：** ...`，其中孤立 `* ` 不是斜体配对；933 行是 Mubu HTML `<span class="bold">本质：</span><span> 它是**“逻辑的真空”**。在这里， $1+1=2$ ...</span>`。
- Obsidian 双链 / 块引用：3 处——403 行 `[[大静默]]`、406 行 `[[恋爱请在世界毁灭后]]`、554 行 `[[#^lingneng|【灵能】]]`。
- 已有块 ID 1 个：628 行 `    - 【灵能】 ^lingneng`（与 554 行块引用对应）。
- Markdown 链接：439 行含 `[3](http://file/3bd6d6a6-978a-46db-a3b1-8f2cc2a81256.md)` 与 `[4](...)` 同文件链接（`http://file/...` 不是普通公网 URL）。
- 行尾空白 6 行：10、535、548、629、631（如 `- 至天塔    `）、632。
- 空行分布：行 1 前导空行；790（H1 前）、920（H1 前）；以及若干列表段之间。

**现有解析器基线（Tab 按 2 空格）**：3 个根节点（`现实模版`/`虚构国度`/`设定`，`heading=1`）、1016 个节点、最大深度 9。但 Tab 混用导致 3 处父级挂错：

| 节点 | 行 | 现有解析（Tab=2）实际节点路径 | Tab=4 模拟后的节点路径（符合语义） |
|---|---|---|---|
| `明澜市` | 9（`\t    - 明澜市`，Tab+4 空格） | `现实模版 > 长明共和国 > 国家概括 > 核心区划 > 明澜市`（depth 4，误与 `东部经济特区` 同级） | `… > 核心区划 > 东部经济特区 > 明澜市`（depth 5，与 `临江市（直辖都会）` 同级） |
| `长明` | 504（`\t        - 长明`，Tab+8 空格） | `… > 统一现实 > 内部构成 > 统一现实大会 > 长明`（depth 6，误与 `恒常席位` 同级） | `… > 统一现实大会 > 恒常席位 > 长明`（depth 7） |
| `谋易` | 523（`\t- 谋易`，Tab+0 空格） | `现实模版 > 德特明斯（determine）共治联盟 > 谋易`（depth 2，误成国家子级） | `现实模版 > 德特明斯（determine）共治联盟 > 势力 > 谋易`（depth 3，与 `统一现实`/`晦暗黄金（商会）` 同级） |

结论：**该笔记的 Tab 必须按 4 列展开**（与 Obsidian 默认 Tab 宽度一致；`\t` 停在 4 列网格上，`\t    ` = 8 列、`\t        ` = 12 列、`\t` = 4 列）。现有 `parseMubuMd` 第 401 行 `replace(/\t/g, '  ')` 必须改。模拟中节点数仍为 1016、最大深度仍为 9。

### 3.2 `E:/小小的说/obsidian笔记/linque/设定/恋爱请在世界毁灭后.md`

文件事实（实测）：

- 708 字节；LF；UTF-8 无 BOM；末尾无换行符；15 个内容行（`wc -l` 计 14）。
- 第 1 行 `# [[恋爱请在世界毁灭后]]`（标题本身是一个指向同名笔记的双链）；第 2 行为空行；第 3-15 行共 10 个 `- ` 列表项，全部 0 缩进、无嵌套；第 4、6、8 行为列表项之间的空行；第 3 行 `- [[大静默]]` 为双链。
- 无引用、无图片、无 Tab、无空列表项、无块 ID、无行内粗斜体。
- 现有 `parseMubuMd` 满足 `hasLists && standaloneHeadings === 1 && firstNonEmpty 是 #` → 剥离孤立 H1，得到 10 个顶层根节点；**标题信息被丢弃**（恰好与文件名相同，但若 H1 与文件名不同则无法取到）。插件需要把孤立 H1 的文本（去掉行内格式/双链括号后为 `恋爱请在世界毁灭后`）保存为文档标题，并在写回时原样保留该行。
- 空行分隔的 10 个列表项仍是同一层扁平列表；若整篇规范化，第 4、6、8 行空行会消失（需在增量写回或 `blankBefore` 元数据中保留）。

### 3.3 必须兼容的格式特征汇总（按「特征 → 真实实例 → 现有代码行为 → 插件要求」）

| 特征 | 真实实例 | 现有代码行为 | 插件要求 / 风险 |
|---|---|---|---|
| 嵌套列表 | 浮世 0-16 空格、最大深度 9；全 `-` | 栈式 `popTo(rank)`（`importers.js:420-422`） | 保留；以 `depth` + `parentId` 重建树 |
| Tab 与空格混用 | 浮世 9、504-509、523 | `expandIndent` 把 Tab 当 2 空格（401 行）→ 3 处挂错 | Tab 按 4 列（可配置 `tabSize`，默认 4；遇到异常可检测候选宽度），并回归 3 处父级 |
| 单独 H1 标题 | 浮世 3 个 H1；恋爱请 1 个 H1 | 浮世 3 个 H1 成 3 个根节点；恋爱请孤立 H1 被丢弃（403-413、434-437 行） | 浮世：3 个 H1 是同一笔记内 3 个根分区；恋爱请：孤立 H1 作为文档标题保留原行；`parse` 返回 `{title, roots}` |
| 空列表项 | 浮世 10、629、632、659、919、1036 | 454 行 `if (!body) continue` 全部丢弃 | 建议保留为空节点（`- `）并可在 UI 显示空行；至少整篇规范化时不能凭空减少行数（回归 6 行） |
| 引用行 | 浮世 41-42（合并）、442、600 | 同缩进连续 `>` 合并为一个节点，`text` 用 `\n`、`html` 用 `<br>`（487-512 行） | 节点模型保存多行文本；序列化时按行拆回 `> ` 前缀（逐行缩进），否则 41-42 会变成一行 |
| 独立图片行 | 浮世 9 个 Mubu 外链图 | 解析器按缩进找父节点，把 `<img class="lore-image">` 追加到该父节点 html（465-485 行），不生成节点；同缩进时挂父节点（如 107 挂 101「局徽」），缩进更深时挂前一行（如 128 挂 127「寓意」） | 插件要能表达「节点正文 + 挂在其下的图片行」并记录图片行原始缩进；序列化输出独立 `![alt](url)` 或 `![[附件]]` 行；面板/导图取 `imageWidth` |
| 行内粗体 / 斜体 / 粗斜体 | 浮世 358 行 `**`、6 行 `*`、11 行 `***` | `formatMubuInline` 按 `***` → `<b><i>`、`**` → `<b>`、`*` → `<i>`（370-372 行） | 保留优先级与「不配对孤立 `* `」规则（103 行）；HTML→MD 时 `<strong><em>` 回写 `***`，`<strong>` 回写 `**`，`<em>` 回写 `*` |
| 行内 HTML span | 浮世 933 行 `<span class="bold">本质：</span><span> ...` | 325-328 行把 `class="bold"` 转 `**`，其余 `<span>` 全剥离 | 导入兼容 `class="bold"`；插件自己的颜色 span 必须保留（只剥离无样式/未知 span），否则颜色丢失 |
| 列表内 `###` 标题 | 浮世 75 行 | `formatMubuInline` 解析出 `heading=3`（319-323 行） | 节点 `heading` 从行内前缀解析；序列化时把 `### ` 放回列表项正文前，不能变成独立 H1 行（否则破坏树） |
| 数学 / 特殊文本 | 浮世 933 行 `$1+1=2$`；103 行孤立 `*` | 作为纯文本保留 | 纯文本保留；不要启用 `$...$` 解析；序列化时注意 `*` 转义 |
| 页链 `[[笔记]]` | 浮世 403、406；恋爱请 1、3 | 原样留在 text 中，不解析 | 作为原子链接解析/渲染；显示别名或目标名；写回 `[[目标]]`（不改写） |
| 块引用 `[[#^块ID\|别名]]` | 浮世 554 `[[#^lingneng\|【灵能】]]` | 原样留在 text | 解析为同笔记块引用；与 628 行块 ID 互相对应 |
| 已有块 ID | 浮世 628 `^lingneng` | 留在 text 末尾（`【灵能】 ^lingneng`） | 解析为 `blockId` 并剥离正文；后续需要元数据时**复用**而非追加第二个 ID |
| Markdown 链接 | 浮世 439 `[3](http://file/...md)`、`[4](...)` | `formatMubuInline` 生成 `<a href="http://file/...">[3]</a>` | 保留原 Markdown；不要用 `shell.openExternal` 打开 `http://file/`；可尝试映射为仓库内文件 |
| 空行 / 行尾空格 / 无末尾换行 | 浮世/恋爱请均无末尾换行；浮世 6 行行尾空格、行 1/790/920 空行、恋爱请 4/6/8 空行 | 解析忽略空行与行尾空格；全量重写会丢失 | 行级增量写回保留原始行；规范化模式需明确策略并在测试中锁定 |
| 超长行 | 浮世 623 行 523 字符；554 行很长 | 正常字符串处理 | 行内解析避免回溯正则；渲染注意性能；纯文本摘要截断（`LoreEntryList.descOf` 90 字、`LoreDetail` 80 字） |

---

## 四、Markdown 双向转换设计建议

### 4.1 数据模型与真源分层

建议把「真源」和「派生视图」严格分开：

- **真源（磁盘）**：`设定/**/*.md` 的原始文本，逐行保留。每个节点记录：
  - `key`（内存稳定键，如 `path#lineIndex` 或 `path#blockId`）；
  - `blockId`（可选，来自行尾 `^id`）；
  - `kind`：`bullet` / `quote` / `heading`（独立 `#` 行）/ `image`（独立图片行，若显式成节点）/ `empty`；
  - `depth`、`parentId`、`sortOrder`；
  - `heading`（0-3，来自列表项正文 `###` 前缀或独立标题行级别）；
  - `inline`（行内 Markdown 正文，不含前缀、缩进、块 ID）；
  - `rawLine`（原始整行，含缩进/Tab/行尾空格/行内原始写法）；
  - `blankBefore`（前导空行数量，保留空行）；
  - `children`。
- **真源（元数据）**：插件 `data.json` 只存无法从 Markdown 唯一表达的东西：`meta.nodes[path#blockId] = { tags, weight, kind, imageUi? }`、`meta.tagMeta`、`meta.relations`、`ui`。**不要**把正文、标题级别（可写在 `###` 里的）、树结构再复制一份作为真源；`data.json` 里的 `heading` 若保留，只作兼容/覆盖，读取时以 Markdown 行为准（见 6.2）。
- **派生视图**：由真源实时构建的 `live` 节点（`text` 为去格式纯文本，`tags` 合并自 `data.json`，`weight` 经 `lore-weights.resolveEntryWeight` 计算），供 `lore-search` / `lore-tree-layout` / `lore-move` 使用。
- **文档模型要支持「多根」**：一篇笔记可以没有 H1（直接列表）、1 个 H1（孤立 H1 作标题，其余列表为顶层节点）或多个 H1（每个 H1 为根分区，如浮世 3 个）。「设定集」在导航树上可映射到笔记标题或 H1 根分区，但不要强假设一篇笔记只有一个顶层根。

### 4.2 解析（Markdown → 节点树 + DOM）

建议在 `parseMubuMd` 基础上重写为 `parseLoreMarkdown(text, { tabSize = 4, titleFromLoneH1 = true })`，返回：

```js
{
  title: '恋爱请在世界毁灭后' | null,
  titleLine: rawTitleLine | null,
  roots: [Node...],          // Node 见 4.1，children 递归
  stats: { lineCount, emptyItems, quotes, images, h1Count }
}
```

关键规则：

1. **先按行扫描**（`split(/\r?\n/)`，保留原始行与是否有末尾换行），识别每行类型：
   - 独立标题：`/^(#{1,6})\s+(.*)$/`（仅行首无缩进；与现有 431 行一致）；
   - 列表项：`/^([ \t]*)[-*+](?:[ \t]+(.*)|[ \t]*)$/`（现有 449 行；建议仍只支持 `-*+` 无序，不把有序列表当设定树；若未来需要可扩展）；
   - 独立图片：`/^([ \t]*)!\[([^\]]*)\]\(([^)\s]+)\)[ \t]*$/` 以及 Obsidian 嵌入 `/^([ \t]*)!\[\[([^\]]+)\]\][ \t]*$/`；
   - 引用：`/^([ \t]*)>[ \t]?(.*)$/`；
   - 空行；
   - 其他（零缩进分区标题 / 正文行，沿用 514-533 行逻辑）。
2. **缩进换算**：把前导空白展开为列宽——Tab 按 `tabSize`（4）列，空格 1 列；或直接按「Tab 停在下一个 `tabSize` 倍数」计算（对 `\t    ` 这种 Tab 后接空格，两种算法都得到 8）。保持现有「`rank = 1000 + indent`、`popTo(rank)`」栈算法即可正确挂树。
3. **块 ID 提取**：对列表正文、引用正文、标题正文统一执行 `stripBlockId(raw)`：
   - 匹配行尾 `\s+\^([A-Za-z0-9-]+)\s*$`（要求 `^` 前有空白，与 Obsidian 规则一致）；
   - 提取 `blockId`，从正文剔除，保留其余空格；若行尾还有多个 `^` 只取最后一个合法 ID，其余保留为正文并告警；
   - 注意 `浮世地域集.md:628` 的 `^lingneng` 命中；`^` 在正文中间（如数学/文本）不匹配。
4. **行内解析**：见 4.4。解析结果为 `inline`（规范化前的原文，尽量保持用户书写），显示时再编译为清洗后的 HTML（带原子链接/图片 token）。
5. **独立 H1 判定**：保留现有启发式（有列表 && 唯一独立 H1 && 首个非空行是 H1 → 作为 `title`，不进入 `roots`）；否则所有独立标题都进入 `roots`（`kind:'heading'`，`heading` 取 min(3, level) 或保留 1-6? 桌面 UI 只支持 0-3，方案也是 0-3，可保留 `rawLevel` 供写回）。`# 设定` 这种第 3 个 H1 保留为根节点。
6. **独立图片行**：建议解析为前一节点（按缩进匹配栈顶）的 `images: [{ alt, url, raw }]` 或一个 `kind:'image'` 的子节点；无论哪种，序列化必须能还原为独立行。不要像桌面那样只塞进 `html` 字符串（否则 Markdown 写回难以判断图片是独立行还是行内图）。
7. **引用合并**：同缩进连续 `>` 行合并为一个 `quote` 节点的多行 `inline`（用 `\n` 分隔），写回时逐行输出 `> `；空 `>` 行与有内容的行如何合并，按现有 490-493 行跳过空 body 的行为，但保留原始行以便未修改时原样写回。
8. **空列表项**：`body` 为空时生成 `kind:'empty'` 节点（`inline:''`、`rawLine` 原样），不再 `continue` 丢弃；是否在编辑器显示为空行由 UI 决定。
9. **HTML 兼容**：仅保留导入兼容：`<span class="bold">x</span>` → `**x**`，无样式 `<span>` 剥壳；`<font color>`/`<span style>` 在「导入 Mubu HTML」场景解析为颜色 span；不要把这些兼容逻辑用于插件自己序列化出的内容（避免二次转换）。
10. **性能**：1016 行 / 102KB 一次解析无压力；行内正则均线性、无嵌套量词；对每行按需惰性编译 DOM（仅可见行）。

### 4.3 序列化（节点树 / 脏行 → Markdown）

推荐**「行级增量写回」为主，整篇规范化重写为辅**，以最大程度保证真实笔记往返不失真：

1. **未修改行**：节点 `dirty=false` 时直接输出 `rawLine`（保留 Tab、行尾空格、`<span class="bold">`、原始链接写法、行内多余空格）；`blankBefore` 原样输出空行；文件末尾是否有换行按原始 `endsWithNewline` 保持（两篇真实笔记均为 false）。
2. **修改行**：节点 `dirty=true` 时按规范格式输出：
   - 列表项：`'  '.repeat(depth) + '- ' + (heading ? '#'.repeat(heading) + ' ' : '') + inlineMarkdown + (blockId ? ' ^' + blockId : '')`；
   - 引用：`'  '.repeat(depth) + '> ' + line`，多行按 `\n` 拆成多条 `> ` 行；
   - 独立标题：`'#'.repeat(level) + ' ' + inlineMarkdown + idSuffix`；
   - 独立图片：`'  '.repeat(depth) + imageMarkdown`（保留原 `![alt](url)` 或新 `![[file|width]]`）；
   - 空项：`'  '.repeat(depth) + '- '`。
3. **结构编辑**（新增 / 删除 / 移动 / 改父级 / 改顺序）：
   - 从 `planLoreMove` 得到新树后按 DFS 顺序输出；对被移动但内容未改的节点：若其「目标深度」等于原深度且父级未变，可保留原始正文与行内写法，仅按新位置输出；若深度变化，重写前导缩进为 `2 * depth` 空格（正文仍保留原 `inline`/raw 正文，不强制重排行内格式），并丢弃原行前导空白；子节点随之迁移；
   - 对整篇规范化（用户显式触发或首次写入策略选择）才把所有行统一为 2 空格 `-`、统一去除行尾空格、统一空行策略（见 4.3.4）。
4. **规范化模式（说明并测试，不默认启用）**：
   - 嵌套统一 2 空格 `-`（Obsidian/CommonMark 兼容，父行 `- ` 内容列 2，2 空格即子级；现有笔记就是 2 空格步进）；
   - Tab 展开为 4 列后再按深度归一；
   - 空列表项保留为 `- `；
   - 空行：保留 H1 前的空行；列表项之间的空行（如恋爱请 4/6/8）在规范化模式可去掉（需在设置/文档中声明），增量模式保留；
   - 行尾空格去掉；末尾换行保持原状或统一为「有换行」（需明确并测试）。
5. **写回前校验**：读取当前磁盘文本，与上次加载/上次自身写入的哈希比对；若外部已改，放弃覆盖并提示；成功后记录自身内容哈希与 `mtime`，忽略自身触发的 `modify` 事件。
6. **不要用 Markdown 序列化库**把整篇重新 dump：会丢失 Tab/空行/夸张的原始写法与 `http://file/` 链接；自己按行拼装更可控。

### 4.4 行内 Markdown ↔ 富文本 DOM 映射表

| 语义 | Markdown 存储（规范写法） | DOM 显示（清洗后白名单） | 说明 |
|---|---|---|---|
| 粗体 | `**文字**`（兼容 `__` 读入） | `<strong>`（或 `<b>`，统一后一种） | `***x***` 表示粗斜体 |
| 斜体 | `*文字*`（`_` 仅在安全 flanking 下读入，建议只写 `*`） | `<em>` | 不配对孤立 `* ` 按字面（浮世 103 行） |
| 粗斜体 | `***文字***` | `<strong><em>` | 浮世 2/371/373/527 等 |
| 下划线 | `<u>文字</u>` | `<u>` | Markdown 无原生下划线，保留行内 HTML（方案 §三.2 已约定） |
| 删除线 | `~~文字~~` | `<s>` | 现有真实笔记未使用，但工具栏有 S |
| 字体颜色 | `<span style="color:#c0392b">文字</span>` | 同左，仅允许 `color`/`background-color` | 来自 `MubuView.vue:59` 的 8 色；清除颜色时只去该属性并保留粗体等（复用 `clearLoreInlineColor` 思路） |
| 底色 | `<span style="background-color:#fff3a3">文字</span>` | 同左 | 来自 `MubuView.vue:60` 的 6 色；`removeFormat` 清全部 |
| 软换行 | `<br>` | `<br>` | Shift+Enter；引用多行可用 `<br>`/`\n` 表示，写回引用时拆行 |
| 外链 | `[label](https://...)` | `<a data-href="..." rel="noopener noreferrer">` | 只对 `https?://` 渲染为链接；`http://file/...`（浮世 439 行）保留原样，不交给 `shell.openExternal`，可提示/映射到仓库文件 |
| 图片（外链） | `![alt](https://...)` | `<img class="rl-image" src data-alt>`（`contenteditable=false`） | 保留 Mubu 外链原 URL；网络不可用时显示占位/提示，不自动改写 |
| 图片（附件） | `![[file.png]]` 或 `![[file.png\|300]]` | 通过 `vault.getResourcePath` / `getFirstLinkpathDest` 解析 | 新插入图片默认落附件目录并写 `![[...]]`；宽度可写 `\|300` 或存 `data.json` 的图片 UI 状态（需二选一，建议写入链接本身以便真源完整） |
| 页链 | `[[笔记]]` / `[[笔记\|别名]]` | 原子 `<span class="rl-link" data-wikilink contenteditable="false">` | 解析目标：笔记名或路径；`metadataCache.getFirstLinkpathDest` 解析；未解析加 `is-unresolved` 样式 |
| 块引用（跨笔记） | `[[笔记#^块ID\|别名]]` | 同上，`data-subpath="^块ID"` | 生成链接用 `app.fileManager.generateMarkdownLink(file, sourcePath, '#^' + id, label)`，避免手拼路径/别名 |
| 块引用（同笔记） | `[[#^块ID\|别名]]` | 同上，`data-subpath` | 浮世 554 行即此形式；点击定位到对应节点 |
| 行内代码 / 数学 | 暂不特殊解析，按字面 | 文本 | 真实笔记无 backtick；933 行 `$1+1=2$` 按字面 |

**双向转换实现建议（避免递归解析与双重转义）**：

- 读入（Markdown → DOM）：**先抽原子 token**（`[[...]]`、`![[...]]`、`![...](...)`、`[...](...)`、`<u>...</u>`、`<span ...>...</span>`、`<br>`）替换为 `\u0000RL_TOK_n\u0000` 占位；再按 `***` → `**` → `*` 顺序做强调替换；先 `escapeHtml` 再插标签；最后恢复 token。这是现有 `formatMubuInline`（337-377 行）的思路，扩展 token 类型与 `<span style>` 保留即可。
- 写出（DOM → Markdown）：递归遍历 DOM，按节点类型输出：文本节点按需转义（`\`、`*`、`_`、`[`、`]`、`<`、`^` 行首尾等）；元素按 4.4 表输出；原子 span 读 `data-wikilink` 原串输出；图片读 `data-md` 或根据 `data-embed` 输出。**不要**把 DOM 的 `innerHTML` 直接存库。
- 特别注意：`<strong><em>` 的顺序统一（外粗内斜）以便回写 `***`；相邻同格式合并；空元素清理；文本中的 `**`/`*` 转义。
- **IME 保护**：在 `compositionstart/end`、`isComposing` 期间不提交转换、不触发快捷键（`MubuView.vue:558、1168-1169` 已有保护，必须保留；`LoreMapEditor.vue:70、108` 同理）。
- **撤销粒度**：文本输入按 `group='text:'+nodeId` 1.2 秒合并；结构操作单独 group（复用 `checkpointLore` 87-93 行规则）；每步快照只保存当前笔记节点树 + 元数据/关系差异（见 6.8）。

### 4.5 图片与附件

- 新插入：工具栏「图片」/ 粘贴 / 拖入 → 读取文件（复用 `useLoreImages.js:12-54` 的校验思路）→ 写入插件设置中的附件目录（默认遵循 Obsidian 附件配置，兜底 `设定/附件`）→ 写 `vault.createBinary` → 在目标节点行内插入 `![[文件名.png]]`（宽度可选写 `|300`）→ 写回 Markdown。
- 显示：自定义视图内用 `vault.getResourcePath(file)` 或 `app.vault.adapter.getResourcePath` 转本地 URL，或直接 `api.vault.getFirstLinkpathDest(name, sourcePath)`；对真实笔记中的外链 `https://api2.mubu.com/...png` 直接 `<img src>`，不要强行下载改写（离线可能裂图，加加载失败占位）。
- 宽度 / 显隐：原版把 `width` 和 `data-lore-image-hidden` 存在节点 HTML（`lore-editor-dom.js:25-38`）。插件建议：宽度写进 `![[file|300]]`（真源可携带），显隐放 `data.json` 的 `meta.nodes[path#id].imageUi` 或 `ui.images`（纯 UI 状态，不污染笔记）。
- 内置图片隐藏提示（`LoreImageHiddenNotice.vue`）可保留，但恢复动作改为写 `data.json`。

### 4.6 外部修改、备份与重命名

- 监听：`vault.on('create' | 'modify' | 'delete' | 'rename')`，只处理「设定文件夹内 `.md`」与附件目录；自身写入用 `lastWrittenHash` 忽略回声。
- 写入：防抖约 350ms（方案 §三.4）；写前用 `vault.read(file)` 读当前文本，与 `baseHash` 不一致则中止并提示冲突（可提供「重新载入 / 保留我的修改并覆盖」二选一）；覆盖前 `vault.modify`，可考虑 `vault.process(file, current => ...)` 在回调里比对实现原子 CAS（需在阶段 0/1 验证 Obsidian 版本行为）。
- 首次写入某篇笔记前：把原文快照备份到插件数据目录（如 `.obsidian/plugins/reverie-lore/backups/<timestamp>/<path>.md` 或 `plugin.saveData` 旁路目录；方案 §三.4 约定「插件备份目录」）。没有真实库写入授权前，不向真实库写任何东西。
- 重命名：`vault.on('rename')` 时迁移 `data.json` 中 `meta.nodes` 键前缀、关系端点的 `docPath`、`ui` 的 `activeDocPath` / 折叠键；Obsidian 的 `[[...]]` 链接由 Obsidian 自己更新（若用户启用自动更新链接），插件关系端点不会自动更新，必须处理。
- 删除：笔记删除后保留 `meta` 到 `orphans`（方案 §三.4「保留元数据待恢复或提供清理入口」）；节点行被外部删除同理：关系端点处理策略需确认（方案 §五 说删除条目级联清理；但撤销/外部恢复需可找回，建议在快照里同时保存关系与元数据，删除时「隐藏并延迟清理」，或明确清理并提供孤儿关系清理入口）。

---

## 五、块 ID（`^rl-xxxxxx`）设计建议

### 5.1 语法与识别

- 格式：行尾一个空格 + `^rl-` + 6 位小写 base36（如 `^rl-a1b2c3`）；Obsidian 块 ID 允许字母、数字、连字符，必须以空白与正文分隔并位于行尾（**此行为需在阶段 0 用测试库验证**，尤其是列表项、引用块、标题上的块引用解析范围）。
- 统一提取正则：`/(?:^|\s)\^([A-Za-z0-9-]+)\s*$/`（取最后一个匹配；去掉行尾空格后再判断，但写回保留原行尾空白仅限未修改行）。
- 解析结果：`node.blockId = 'rl-a1b2c3'`（不带 `^`）；`data.json` 键统一为 `${docPath}#${blockId}`（方案 §三.3 示例），例如 `设定/浮世地域集.md#rl-a1b2c3`。
- **已有 ID 兼容**：`浮世地域集.md:628` 的 `^lingneng` 不是 `rl-` 前缀，但同样是合法 Obsidian 块 ID 且被 554 行引用；`blockId` 字段不能假设一定是 `rl-` 开头。需要元数据时直接复用已有 ID（例如给 `【灵能】` 打标签就键为 `设定/浮世地域集.md#lingneng`），**绝不能在 `^lingneng` 后再追加 `^rl-xxxxxx`**（一行两个块 ID 会让 Obsidian 解析失效或只认其中一个）。

### 5.2 何时生成 / 何时不生成

- 方案 §三.2 已确认：**只给需要元数据或关系端点的节点追加，普通节点保持干净**。触发场景：
  1. 给节点打标签、设显式权重、设 `kind` 覆盖（写入 `data.json` 前确保 `blockId`）；
  2. 节点成为 `relations` 的 `from` / `to` 端点；
  3. 节点成为 `[[笔记#^块ID|标题]]` / `[[#^块ID|标题]]` 链接目标；
  4. 若折叠状态需要跨会话持久化到 `data.json` 的 `ui.folded`，也必须有稳定 `blockId`（建议：仅对已有 ID 的节点持久化折叠；未命中时用「路径 + 文本哈希」作弱键，或在用户折叠时也懒生成 ID——需产品确认，见 6.6）。
- 生成时写回行尾（`- 文本 ^rl-a1b2c3`），在 `data.json` 里建立一个从 `blockId` 到节点的索引；`vault.process` / `vault.modify` 落盘并等待保存完成，再写入依赖该 ID 的链接，避免链接短暂 unresolved。
- 取消元数据时（移除最后一个标签且无显式权重、无关系、无链接）：**保留**块 ID（删除它会破坏外部链接与历史）；提供「清理未使用块 ID」命令（可选，默认不做）。
- 唯一性：生成前检查当前笔记已有 ID 与 `data.json` 键、以及已扫描的 vault 块 ID 集合，冲突则重试；不要依赖时间戳/随机碰撞。

### 5.3 结构操作与块 ID 规则

| 操作 | 规则 |
|---|---|
| 编辑文字 | ID 留在行尾；不改变 |
| `Enter` 拆分（`onEnter`，MubuView 480-488 行） | 原节点（前半段）保留 ID 与元数据；后半段新节点无 ID、无元数据、无标签/权重；若原节点是 heading，桌面 `mubuAdd` 不继承 heading，插件保持一致（或明确继承策略，写入测试） |
| 行首 `Backspace` 合并（617-644 行） | 合并到上一节点：保留上一节点 ID；被合并节点若有 ID：其标签取并集、显式权重取舍（建议保留上一节点或更「核心」的一方，需写规则）、所有以它为端点的关系改指向保留 ID，然后从 Markdown 删除该节点的 ID 行并删除 `data.json` 旧键；历史快照需同时保存旧 ID/元数据/关系，撤销可恢复 |
| 删除节点 | 从 Markdown 删除该子树行；关系端点级联清理（方案 §五.4）；`meta.nodes` 删除或移入 `orphans`；撤销通过快照整体恢复（节点行 + ID + meta + relations） |
| 移动 / 缩进 / 升降级（`planLoreMove`） | 块 ID 跟随节点行移动，不重新生成；若原始行是 Tab 缩进且深度变化，只重写前导空白，正文与 ID 不变 |
| 复制 / 剪切粘贴子树（`copyNode`/`pasteClip`，MubuView 519-545 行） | **复制必须剥离 `blockId` 与全部元数据/关系**（否则仓库出现重复 ID、关系错乱）；粘贴后的节点按需重新生成新 ID；剪切是移动，保留 ID 与元数据 |
| 新建节点 | 默认无 ID；需要标签/关系/链接时再懒生成 |
| 导入 MD | 忽略/剥离源文件里的块 ID？若导入的是同一 vault 的笔记，保留也无害；建议导入前剥离 `^rl-*` 避免重复 ID（外部 Mubu 文件一般没有） |

### 5.4 元数据 / 关系 / UI 状态与块 ID 的关系

- `meta.nodes` 键：`docPath#blockId`；与 `lore-links` 的端点统一为：
  - 节点端点：`{ kind: 'node', docPath, blockId }`（可选 `nodeKind: 'set'|'heading'` 区分设定集/分区，或用 `kind:'set'`）；
  - 笔记端点：`{ kind: 'note', path }`（人物等跨模块对象就是任意 Markdown 笔记，方案 §三.2 + 用户确认决策）；
  - 关系行存储保留 `id / from / to / label / reverseLabel / description / color?`，与桌面 `work.js:1593` 对齐；去重规则（同向同类型同端点）、禁止自连保留（`work.js:1581-1591`），但 `okKind` 要扩展。
- `loreLinksOf` 的展示语义（出向在前、入向取 `reverseLabel || label`、对端标题、描述、颜色）照搬 `work.js:1561-1576`；对端标题解析：`node` → 节点文本（截断 40 字，桌面同款）、`note` → 笔记 basename / 标题。
- 关系目标失效：节点/笔记被删后，展示为「失效目标」并可跳转/清理（方案 §二.6）；删除时级联清理、撤销时恢复（快照同时含 relations）。
- `ui` 状态：
  - `view`、`activeDocPath`、`activeBlockId` / `activePath`、`folded`、`widths`、`navClosed/listClosed/detailClosed`、`treeDirection/treeEdgeStyle`、`query`、`linkTab`、`positions`（滚动/光标）等按方案示例放 `data.json`；
  - `folded` 建议存 `{ [docPath]: [blockId...] }`（仅对有 blockId 的节点），或弱键 `docPath#lineHash`；`activeId` 优先 `blockId`，无 ID 时用 `path`（如 `0/2/1` 索引路径）+ 文本校验，漂移则回退；
  - 列宽沿用 `lore-layout.js` 的 `clampWidth` 校验后存储。

### 5.5 与 Obsidian 链接生成

- 生成链接时使用 `app.fileManager.generateMarkdownLink(file, sourcePath, '#^' + blockId, alias)`（需验证 API 签名/版本）或手工规范化为：
  - 同笔记：`[[#^rl-a1b2c3|标题]]`；
  - 跨笔记：最短唯一路径 `[[设定/浮世地域集#^rl-a1b2c3|长明共和国]]`（重名笔记时带路径消歧）；
  - 普通笔记：`[[人物/某角色|某角色]]` 或 `[[某角色]]`。
- 解析时用 `metadataCache.getFirstLinkpathDest(linkpath, sourcePath)`；块引用解析要对 `#^` 子路径单独拆；别名取 `|` 后内容，缺省显示目标名/块所在行文本（Obsidian 行为，需验证）。
- `[[` 选择器（`LoreLinkComposer`）需检索「设定节点（含 H1 分区/设定集） + 仓库任意笔记」；选择设定节点时先把目标块 ID 落盘，再插入链接；选择笔记时插入 `[[笔记]]`；支持直接创建新设定节点（在当前笔记追加一行并插入其链接）。

### 5.6 `data.json` 示例（结合真实笔记多 H1 场景）

```json
{
  "version": 1,
  "meta": {
    "nodes": {
      "设定/浮世地域集.md#lingneng": {
        "tags": ["能力", "体系"],
        "weight": "key"
      },
      "设定/浮世地域集.md#rl-a1b2c3": {
        "tags": ["国家", "核心势力"],
        "weight": "core"
      }
    },
    "tagMeta": {
      "核心势力": { "weight": "key", "createdAt": 1760000000000 }
    },
    "relations": [
      {
        "id": "rel_xxx",
        "from": { "kind": "node", "docPath": "设定/浮世地域集.md", "blockId": "rl-a1b2c3" },
        "to": { "kind": "note", "path": "人物/某角色.md" },
        "label": "控制",
        "reverseLabel": "被控制",
        "description": "国家层面的实际掌控者"
      }
    ]
  },
  "ui": {
    "view": "write",
    "activeDocPath": "设定/浮世地域集.md",
    "activeBlockId": "lingneng",
    "folded": { "设定/浮世地域集.md": ["rl-a1b2c3"] },
    "widths": { "nav": 220, "list": 300, "detail": 348 }
  }
}
```

> 注意：`浮世地域集.md` 的 `# 现实模版` / `# 虚构国度` / `# 设定` 是同一笔记内的 3 个根分区，`docPath` 相同；`meta.nodes` 的键必须带 `blockId` 才能区分同笔记的不同节点。

---

## 六、真实笔记回归要点（阶段 1 验收）

### 6.1 样本与测试方式

- 建议把两篇真实笔记复制为只读 fixture（或测试时经环境变量指向只读路径）：`tests/fixtures/浮世地域集.md`、`tests/fixtures/恋爱请在世界毁灭后.md`（约 103KB，可接受；**不要**在插件运行时或测试中回写真实库）。
- 单元测试放 `tests/markdown.test.mjs` 等（方案 §六）；使用 `node:test` / `node:assert` 即可（现有 `tools/lore-search-test.mjs` 是同类风格）。
- **本次未运行任何测试**；以下断言是阶段 1 必须补齐的验收项，不是已通过结果。

### 6.2 `浮世地域集.md` 必测断言

1. 文件事实：102637 字节、按 `\n` 切分为 1036 个内容行（`wc -l` 计 1035，末行无换行符）、无 CRLF、无 BOM、末尾无换行；解析/写回后未修改场景字节级一致（含第 9/504-509/523 行 Tab、6 行尾空格、行 1/790/920 空行）。
2. 根节点：3 个，文本分别为 `现实模版`、`虚构国度`、`设定`，`heading=1`；顺序正确。
3. 节点总数：1016（若保留空列表项则为 1022）；最大深度 9；`现实模版` 分区下 `长明共和国` 为第一个子节点（第 4 行）。
4. **Tab=4 父子关系**（必须单独断言，防止回归到 Tab=2）：
   - 第 9 行 `明澜市` 的父节点是 `东部经济特区`（节点 depth 5，与 `临江市（直辖都会）` 同级）；
   - 第 504-509 行 `长明`、`德特明斯共治联盟`、`卡埃鲁姆`、`萨拉提艾德诸国`、`静默海大岛群`、`远陆统合国` 的父节点是 `恒常席位`（节点 depth 7）；
   - 第 523 行 `谋易` 的父节点是 `势力`（节点 depth 3，与 `统一现实`、`晦暗黄金（商会）` 同级）。
5. 空列表项：第 10、629、632、659、919、1036 行不被静默丢弃；若实现为 `kind:'empty'` 节点，节点数 1022 且写回行数 1036；若选择丢弃，必须在验收记录中显式声明并在 `knownGaps` 留痕（推荐保留）。
6. 引用行：41-42 合并为 1 个引用节点（文本两行，第二行保留/修剪 9 空格前导需明确），442、600 各 1 个；写回为 `>` 行且缩进/顺序不变。
7. 独立图片行：9 个图片都挂到正确父节点（107 → 101 行「局徽：监察之眼」；128 → 127 行「寓意」；138 → 129 行「三科：若木」；148 → 139 行「四科：扶桑」；158 → 149 行「常识塑造处：北斗」；168 → 159 行「后勤维护处：堙洪」；188 → 179 行「下层决策室：幽荧」；198 → 189 行「设备研发处：天工」；209 → 199 行「境外行动处：山海」）；`imageWidth` 在导图布局中可用；未修改时原 URL 不变；写回不把独立图片行变成父节点正文的一部分，也不改变其缩进归属。
8. 列表内标题：75 行解析为 `heading=3`、文本 `阶级划分（以火焰热度命名）：`、粗体保留；写回仍为 `- ### **阶级划分（以火焰热度命名）：**` 形式（不是独立 `###` 行）。
9. 行内格式：`<span class="bold">本质：</span><span> 它是**“逻辑的真空”**...`（933 行）导入后为粗体 `本质：` + 粗体 `“逻辑的真空”` + 字面 `$1+1=2$`，不出现 `****` 双重加粗；103 行 `**形态描述：** * **外层：**` 中的孤立 `*` 保留字面；960/967/997 行开头斜体正确；`***现实模版***` 粗斜体正确。
10. 双链与块 ID：
    - 403 `[[大静默]]`、406 `[[恋爱请在世界毁灭后]]` 解析为页链；
    - 554 `[[#^lingneng|【灵能】]]` 解析为同笔记块引用，目标 628 行节点；
    - 628 行解析出 `blockId='lingneng'`，正文为 `【灵能】`（不含 `^lingneng`）；给该节点加标签时**不再追加**第二个块 ID，键为 `设定/浮世地域集.md#lingneng`；
    - 给新节点（如 `长明共和国`）加标签/关系时，在行尾追加 ` ^rl-xxxxxx` 且不改变其他行。
11. 链接：439 行 `[3](http://file/...md)` / `[4](...)` 写回后原样保留；不调用 `shell.openExternal`（或点击时给出安全提示）。
12. 外部修改冲突：在测试库副本中先改磁盘文本再触发插件保存，确认不覆盖外部改动并给出提示。
13. 写前备份：首次写入副本前备份目录存在原文快照。

### 6.3 `恋爱请在世界毁灭后.md` 必测断言

1. 文件事实：708 字节、15 个内容行、无 CRLF/BOM、末尾无换行。
2. 标题：孤立 H1 行 `# [[恋爱请在世界毁灭后]]` 被识别为文档标题 `恋爱请在世界毁灭后`（去双链括号/格式），写回时该行原样保留（不能丢标题行）。
3. 节点：10 个顶层节点（全部 0 缩进）、无子节点；顺序与原文一致；`[[大静默]]` 为页链。
4. 空行：第 4、6、8 行的列表间空行在增量写回中保留；若整篇规范化则按约定处理并记录差异。
5. 未修改往返字节级一致；新增/编辑/删除任一节点后仅改动受影响行。

### 6.4 行内转换往返测试用例（建议直接以真实行为预期）

| 输入（Markdown 行内） | 期望 DOM/语义 | 期望回写 |
|---|---|---|
| `**粗体**` | `<strong>粗体</strong>` | `**粗体**` |
| `***现实模版***` | `<strong><em>现实模版</em></strong>` | `***现实模版***` |
| `*堙洪处*会将...` | `<em>堙洪处</em>会将...` | 同左 |
| `**形态描述：** * **外层：** 为正...` | 两个 bold，孤立 `*` 为文本 | 原样保留孤立 `*` |
| `<span class="bold">本质：</span><span> 它是**“逻辑的真空”**...` | 两个 bold + 字面 `$1+1=2$` | 规范化为 `**本质：** 它是**“逻辑的真空”**...`（若该行被编辑；未编辑走 rawLine） |
| `[[#^lingneng\|【灵能】]]` | 原子块引用，显示 `【灵能】` | `[[#^lingneng\|【灵能】]]` |
| `[[大静默]]` | 原子页链，显示 `大静默` | `[[大静默]]` |
| `![[图片.png\|300]]` | 图片原子节点，宽 300 | `![[图片.png\|300]]` |
| `![image-1](https://api2.mubu.com/...png)` | 图片原子节点 | 保留原 URL |
| `[3](http://file/xxx.md)` | 链接/文本，不当作公网外链打开 | 原样保留 |
| `$1+1=2$` | 文本 | 原样保留 |

### 6.5 结构操作落盘测试

- `Enter` 拆分（含富文本中途拆分）：原节点保留块 ID / 元数据，新节点无 ID；Markdown 行拆分位置与光标一致；撤销恢复原行。
- `Tab` / `Shift+Tab`：由 `planLoreMove` 计算（`outdent` / `sink` / `lift` 等）；写回后重开解析父子一致。
- `Alt+↑/↓`：同层 before/after；跨层移动不丢 ID；Tab 缩进行移动后重写为规范缩进或保留可解析缩进。
- 行首 `Backspace`：合并行内 Markdown（两段富文本拼接）与子节点上提；块 ID/标签/关系合并规则符合 5.3。
- 拖拽（圆点 / 导图卡片）：`planLoreMove` 的 before/after/inside/root；落盘后 `sortOrder` 与文件行序一致。
- 复制/剪切/粘贴子树：复制结果不含原块 ID 与元数据；剪切保留；粘贴后树与元数据一致。
- 删除：行删除、关系级联清理；撤销恢复行 + ID + 标签/权重 + 关系。
- 外部 Obsidian 编辑器修改：监听 `modify` 重解析，不触发写回循环；插件写回后 Obsidian 侧可见。

### 6.6 验收未覆盖 / 需阶段 0 验证的 Obsidian 行为

- 列表项上的 `^id` 是否只标记该项还是包含子列表；块引用 `[[#^id]]` 在列表项/引用块上的实际跳转与反链范围。
- `vault.process` 的原子性与 `modify` 事件时序。
- `generateMarkdownLink` 对块 ID、别名、重名路径的输出格式。
- Obsidian 默认 Tab 宽度与列表缩进规则（我们按 4 验证真实笔记；若用户主题/设置不同，解析器应显式固定 `tabSize` 配置）。
- 1000+ 节点下 `CSS.highlights` 搜索高亮、`content-visibility`、虚拟窗口的实际性能（方案 §五.1 要求 1035 行笔记交互流畅；本次未构建未实测）。

---

## 七、风险与待确认

1. **「设定集 = 一篇笔记」与浮世 3 个 H1 的张力**：方案 §三.2 写「设定集（顶层根节点）← 一篇 Markdown 笔记；标题取单独 H1」，但真实 `浮世地域集.md` 有 3 个 H1（`现实模版`/`虚构国度`/`设定`），现有解析成 3 个根节点。建议模型：「笔记 = 文档容器；顶层 = H1 分区（无 H1 时为顶层列表项）」，导航树显示笔记标题 + 分区；`relations` 的 `set` 端点与「设定集」文案需相应调整。需产品确认。
2. **标题级别存 Markdown 还是 `data.json`**：方案 §三.2 把「标题级别」列在 `data.json`，但真实笔记已用 `### ` 写在列表行内（75 行）与 `# ` 行（2/791/921 行）。建议：Markdown 为真源、`data.json` 只存覆盖/类型；否则 Obsidian 原生编辑标题会与 `data.json` 分叉。
3. **空列表项策略**：保留为空节点会使节点数 1016 → 1022 并可能多出空白行；丢弃则非无损。建议保留 `kind:'empty'`（写回 `- `），并在 UI 与测试中明确。
4. **Tab 宽度**：真实笔记以 4 列为准；Obsidian 用户设置可能改 Tab；建议解析器 `tabSize=4` 可配置，并在读取外部修改时若检测到 Tab 行给出固定规则（不要自动猜导致漂移）。
5. **已有块 ID 与链接**：`^lingneng` 必须复用；`[[#^lingneng]]` 是良性的同笔记块引用，插件不能把它当正文或改写坏。块 ID 上线后，Obsidian 对列表项/引用块块引用的语义需阶段 0 验证。
6. **折叠等 UI 状态缺少块 ID**：`ui.folded` 若只存 `blockId`，普通无 ID 节点无法持久化折叠；若为折叠也生成 ID，会违背「普通节点保持干净」。需二选一（建议仅对有 ID 的节点持久化，或弱键 path+hash）。
7. **关系级联删除与撤销恢复**：Markdown 真源下删除行即丢节点；关系清理若立即物理删除，撤销必须能从历史快照恢复 relations + meta（建议快照包含三者，或删除时移入 `orphans` 延迟清理）。
8. **性能与内存**：`checkpointLore` 每次全量 JSON 快照节点树；浮世 1016 节点、102KB 文本，60 步最坏可达数十 MB；建议按笔记分历史、只快照受影响行/差异，或降低上限；导图 `layoutLoreTree` 对 1016 节点走紧凑布局（>120 可见节点阈值），需实测渲染与拖拽。
9. **外链图片与 `http://file/` 链接**：真实笔记 9 张图片是 Mubu 外链（离线裂图），439 行是 `http://file/...md`（非公网）；插件要保证不改写、不误用 `shell.openExternal`，并提供失效提示。
10. **Obsidian 原生编辑器与自定义 contenteditable 的键位/IME 冲突**：`MubuView` 大量依赖 `document.execCommand`（`fmt`、`insertLineBreak`、`insertText`），在 Obsidian Electron 中可用性与移动端行为未验证；`Ctrl+B/I/U/Z/Y` 等可能被 Obsidian 全局快捷键拦截，需要 `Scope`/事件 `stopPropagation` 与 IME 保护。方案 §五.1 已点名 IME，保留 `MubuView.vue:558` / `LoreMapEditor.vue:70` 的保护。
11. **bundle 与 CSS 冲突**：移除 `naive-ui`、`useGlazeMuseum`、皮肤 CSS 后，弹层/菜单/浮动层需自建；`LoreWeightIcon` 的深色回退变量需亮色主题补齐。
12. **真实库交付方式**：用户确认「交付构建产物和安装脚本，不直接改动真实 Obsidian 库」。因此阶段 4 的「最终安装到真实库并启用」应改为：构建 `main.js / manifest.json / styles.css` + 安装脚本（复制到指定 vault 的 `.obsidian/plugins/reverie-lore/`，并提示启用），在测试库/副本验证通过后由用户执行；本次未运行安装或加载验证。
13. **未验证项**：所有 Obsidian API 行为、构建产物、性能、端到端流程均未在本轮执行；方案 §七 的验收清单仍未开始，不应把本文的解析基线当作插件已通过验收。

---

## 八、附：本次读取清单（便于复核）

- 方案：`docs/08-Obsidian插件_20261225/Obsidian设定插件完整方案_20261225.md`（1-377）。
- 服务：`src/services/lore-core.js`、`lore-move.js`、`lore-weights.js`、`lore-search.js`、`lore-tree-layout.js`、`lore-nav-tree.js`、`lore-editor-dom.js`、`lore-entries.js`、`relation-kinds.js`、`tagcolors.js`、`importers.js`（1-30、84-143、290-536）、`doublelinks.js`（导出位置与部分实现）、`graphview.js`、`autofill` 等未使用的服务未展开。
- 组件：`src/components/skins/latent/lore/` 全部 `.vue` 与 `lore-kinds.js`/`lore-layout.js`；`src/components/MubuTagPanel.vue`、`LoreRelationPanel.vue`、`LoreDetail.vue`、`LoreRelRows.vue`、`LoreWeightIcon.vue`、`OIcon.vue`、`LoreImageHiddenNotice.vue`、`LoreImageControls.vue`（头部与依赖）。
- Store / composable：`src/stores/work.js`（72-86、695-1048、1545-1625）、`src/stores/ui.js`（140-187、380-400）、`src/composables/useLoreRowWindow.js`（头部）、`useLoreSort.js`（头部）、`useLoreImages.js`。
- 真实笔记：`E:/小小的说/obsidian笔记/linque/设定/浮世地域集.md`、`E:/小小的说/obsidian笔记/linque/设定/恋爱请在世界毁灭后.md`（只读；未运行任何写入命令）。
