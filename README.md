# 空想书典 · 设定（Obsidian 插件）

> 插件 id：`reverie-lore` ｜ 版本：`1.4.2` ｜ 最低 Obsidian：`1.6.0` ｜ `isDesktopOnly: false`
> 工程目录：`F:\deepseek workplace\obsidian-plugin\`（已独立于 `novel-studio` 桌面端工程；不修改 Electron 桌面端，不跨目录 import 桌面端代码）

## 一、项目定位

把空想书典桌面版的「设定界面」带到 Obsidian，在 Obsidian 里复现同一套设定工作流与交互习惯（节点大纲 / 层级导图 / 关系图谱、目录树、搜索、标签面板、关联关系、双链引用、图片与 Markdown 导入、撤销重做），同时利用 Obsidian 的原生能力（Markdown 笔记、双链、附件、主题、反向链接）。

**核心原则**

- **Markdown 笔记为真源**：设定文件夹（默认 `设定`）下的 `.md` 就是数据本体，不另建封闭数据库；现有 `设定/*.md` 无需迁移即可读取。节点树来自 Markdown 的嵌套列表（默认 2 空格层级，Tab 按 4 列展开），未修改的节点原样保留，不会重排或改写。
- **插件 `data.json` 只存 Markdown 无法唯一表达的信息**：标签、领域分类、关联关系、图片 UI 状态、文档标题模式与界面状态。位置见[第七节](#七datajson-数据说明与备份冲突保护)。
- **交互对齐桌面版**：领域规则、快捷键、浮层联动尽量沿用空想书典。
- **独立交付**：只交付插件构建产物与安装脚本，不修改桌面端；不直接改动任何真实 Obsidian 库。

**明确不包含**

- 原版「关系星系」（视觉导图中的 3D 轨道关系星图）——视觉导图只实现「层级导图」。
- 「恍然梦」AI。
- 空想书典的书架 / 正文 / 人物模块本体；人物等跨模块对象映射为仓库中任意 Markdown 笔记（如 `人物/某角色.md`），可作为关系端点与双链目标。

### 从 Obsidian 进入设定

- 在普通 Markdown 编辑器用命令面板或右键「插入设定引用」。选择设定集或条目后，Obsidian 按当前库的链接偏好生成链接。已选文字用作别名。没有块 ID 的条目会显示提示，同篇笔记需先在工作台复制条目链接生成 ID。
- 点条目前的圆点进入分支，大纲和导图共用范围。通过上方返回按钮逐级返回或回到全文。切换视图与退出分支时，尽量恢复上一次编辑位置。左侧目录的下钻保持独立。
- 引用栏可固定当前条目，边写边核对其概览与引用。工具栏默认收起格式项，选中文字时浮出常用格式，也可以点 Aa 或从更多菜单切回完整工具栏。工具栏偏好由 Obsidian 在本机按库保存。
- 在设定 Markdown 笔记内右键选择「在设定大纲中定位此行」，或从命令面板打开当前设定笔记。匹配到节点时会展开路径，空行则打开该设定集。
- 点击工作台顶部的设定集名称，或在命令面板搜索「快速跳转到设定集或条目」。可以按标题、节点内容或标签查找。左侧目录搜索仍用于持续筛选。
- 点击页头文档图标可在右侧分栏打开当前源笔记。右键节点也可定位原文。打开源笔记前会保存修改，遇到冲突先在工作台处理。
- 在页头「更多操作」或标签页菜单中复制链接。复制笔记链接不添加块 ID。复制条目链接时，若目标还没有块 ID，插件会在笔记中添加一个。链接格式由 Obsidian 生成。
- 大纲、导图双链支持 Ctrl / Cmd 点击在新标签页打开。启用 Obsidian「页面预览」后，可以按其设置悬停预览，默认需要按住 Ctrl / Cmd。
- 「链接与引用」按当前块 ID 显示引用，没有块 ID 时显示笔记级引用。除设定内的引用，还会从 Obsidian 索引读取其他 Markdown 笔记中的正文链接和嵌入。点击外部来源可打开对应行。
- 专注模式在当前工作台标签页隐藏目录、引用栏、大纲工具栏和底栏。再次点击或在工作台内按 Esc 恢复。窄窗口点页头目录按钮打开抽屉，点 Aa 展开格式工具。引用栏优先停靠在右侧，无法同时容纳 480px 编辑区和 280px 引用栏时移至下方。导图「条目摘要」可和引用栏切换。
- 以上操作中的快速跳转、专注模式、打开源笔记和复制当前设定链接可在 Obsidian「设置 → 快捷键」中自行绑定。

## 二、验证状态（请先读）

1.4.2 增加图谱入场、分支浮动、琉璃折光与连线微光。单击节点可看到光沿直接关系传到邻居，单击连线可看到光从点击处向两端扩散。

1.4.1 统一为一张关系图谱，只保留琉璃八色。由顶部路径进入和退出分支，展开层数从当前位置向下计算。每个分支独立记忆层数、视角和拖动位置。

1.4.0 在工作台新增「关系图谱」。它使用当前设定集的实际层级和已有关系，默认采用八色琉璃与薄玻璃晶面。详见[关系图谱实施与验收方案](docs/relationship-graph-1.4.md)。

1.3.8 移除条目和标签的五档权重及对应图标。标签面板合并搜索与创建，支持键盘选择、快速移除和按完整标签名筛选。读取旧数据时保留标签、创建时间、绑定和分类，忽略旧权重字段。

1.3.7 调整关联关系面板。搜索结果将标题和路径分行显示，选中后可核对所属路径。用 ↑ / ↓ 切换候选，Enter 确认，Esc 先收起候选列表。五个预设会填入正向和反向名称，底部显示关系方向并保留添加按钮。

1.3.6 修复大纲与导图的连续编辑体验。

- 导图编辑切换视图前会先提交，按 Esc 仍可放弃。大纲撤销和重做恢复当前行的光标。上下方向键按视觉行移动，跨节点时尽量保持横向位置。
- 删除或合并前提示受影响的块引用。合并时子节点保留原层级，目标没有块 ID 时沿用来源 ID。同篇引用可确认后迁移。涉及其他笔记的 ID 冲突会阻止合并，不自动修改其他笔记。相邻的独立引用在保存和重开后保持分开。
- 筛选时正在编辑的条目保持可见，失焦后再应用筛选。在搜索框按 Enter 可进入命中节点，批注命中显示高亮片段。导图上的批注可以展开。
- 空行粘贴多行文字会复用首行。选中文字后粘贴多行可选择替换选区或新建多个节点。跨节点拖选显示已选行数和复制按钮，仅供复制，支持 Esc 取消。批注编辑时禁用正文格式按钮。

1.3.5 从大纲正文按住鼠标左键向上或向下拖，可跨节点选择文字。靠近滚动区边缘自动滚动。用 Ctrl/Cmd+C 或右键「复制选中文字」复制，保留选中的批注和换行，跳过隐藏节点。点击正文继续编辑，Esc 取消选区。拖动圆点仍用于调整节点位置。

1.3.4 大纲允许清空标题、引用和纯文本。清空后再按退格或 Delete 删除节点，有子节点、关联关系或批注时会先确认。按 Shift+Enter 可在当前节点下方写批注，批注随 Markdown 保存，也能在大纲中搜索。原有软换行改用 Alt+Enter。

1.3.3 工作台移除鼠标悬停文字气泡，保留读屏名称。点击底栏「快捷键」查看当前视图的操作说明，点击关联关系查看详情。Obsidian 的双链页面预览仍沿用原设置。

1.3.2 大纲和导图按笔记记住折叠状态，包括全部展开。切换视图、切换笔记和重开工作台时保留已收起的分支。主动定位到隐藏条目时会展开通往该条目的路径。

1.3.1 大纲工具栏右侧可以切换「居中 / 靠左」。居中保留阅读宽度，靠左让大纲占满可用编辑区，保留两侧页边距。窄分栏下显示两个图标。可通过页头更多菜单或命令面板「切换大纲布局（居中 / 靠左）」切换。布局偏好由 Obsidian 在本机按库保存，不修改 Markdown。

1.3.0 统一大纲、目录、导图和行尾「⋯」菜单。右键点中选区时优先显示文字操作，点中双链时可以打开、复制或只移除这一处链接。悬停或点击进入下级菜单，窄窗口用左上角返回。方向键导航，Enter 执行，Esc 逐级返回。

删除普通节点后可点提示中的「撤销」。若节点含下级条目或涉及设定关系，先确认删除范围。快捷撤销只针对刚才删除的设定集，后续编辑改变其历史后入口失效，原有撤销命令仍可用。

1.2.0 将大纲改为可变行高的虚拟滚动。只挂载当前屏幕附近的条目，滚动时分帧补齐缓冲。编辑行和拖拽源在操作期间保持挂载。旧版笔记和滚动记录可以直接读取。

1.1.2 让目录和大纲底栏贴合窗口下边缘，并随 Obsidian 库名栏高度调整。原生状态栏只占右下角时，底栏文字会在它左边结束。窄分屏空间不够时，底栏移到状态栏上方。修复工作台卸载时可能丢失滚动位置的问题。

1.1.1 统一目录和大纲底栏高度，分隔线占 1 px。大纲层级线与父级折叠箭头对齐，窄分栏下自动裁掉过近的线。悬停圆点仅显示一条操作提示。

1.1.0 在 Obsidian 桌面端通过 CLI 后台重载。实测嵌套分支、折叠恢复、固定检查器、Aa 展开和收起、大纲与导图互切、缩略图移动和返回。引用插入使用宿主选择器与链接生成器，接收端为内存选区。图片显示、选区格式和光标恢复另用隔离的浏览器环境测试。

在 Windows Obsidian 1.16.2 的深色主题下，用临时笔记验证了工作台加载、快速跳转、编辑写回与撤销、跨文件反向链接、右侧打开源笔记、从 Markdown 右键定位、专注模式、导图聚焦与摘要定位。最后一轮在真实分屏中复测了底部引用栏、Aa 格式行、导图摘要与专注模式，确认条目计数不再被宿主状态栏遮挡。另用独立浏览器测试 8 种窗口尺寸，覆盖引用栏左右停靠与上下停靠的切换。该记录不覆盖所有主题、设备及异常路径。

**已由自动化测试与静态校验覆盖（需运行 `npm run verify` 得到实际结果）**

- 纯逻辑：Markdown 解析/序列化（含 `tests/fixtures/` 中的浮世、恋爱两篇夹具）、块 ID 与重复块 ID 降级、行内 Markdown ↔ HTML/清洗白名单、双链解析/生成/反向链接、树索引与 Markdown 可表达性不变式（I1–I6）、移动计划、历史快照、分类/标签/关系、搜索与高亮、层级导图布局与折叠、三栏宽度、doc-path 与附件路径清洗。
- Store 行为（使用 `MemoryVaultAdapter`）：多文档加载、防抖写回与 CAS、首次写入前备份、自身写入回声抑制、外部修改冲突与两种解决、外部 create/delete/rename 迁移、节点删除级联与撤销、标签/关系与块 ID 懒生成、复制/剪切/粘贴、导入/图片附件、embed 解析、`createDocument`、折叠与 UI 状态恢复。
- 静态构建产物：`dist/main.js`、`dist/styles.css`、`dist/manifest.json` 的存在性、manifest/package 契约、CommonJS/外部化/语法、CSS 命名与主题变量（`scripts/check-build.mjs`；该脚本只做静态断言，**不能证明插件能在 Obsidian 中加载运行**）。

**尚未验证（必须留待 Obsidian 运行时 / 人工验收）**

- Obsidian CLI 端到端与开发者控制台检查未执行。
- `vault.process` 的事件时序与原子性、`metadataCache` 链接解析、`vault.getConfig('attachmentFolderPath')`、块 ID 在列表项/引用/标题上的 Obsidian 语义。
- `contenteditable` 的光标/选区/IME/快捷键在 Obsidian Electron 中的实际表现；拖拽排序与自动滚动；浮层在真实窗口中的定位。
- 1000+ 节点笔记（`浮世地域集.md` 约 1031 个节点 / 1036 行）在大纲输入、折叠、搜索、拖拽、导图操作下的实际性能。
- 亮色 / 暗色 / 自定义主题下的 CSS 变量可用性与视觉外观（含标签、字号、窄屏布局）。
- `isDesktopOnly: false` 下的 Obsidian 移动端 WebView 行为。
- 安装脚本在真实库上的写权限、Windows 文件锁/原子替换、Obsidian 退出回写 `community-plugins.json` 的行为（脚本本身只在临时骨架库验证过，见第五节）。

> 工作台原生操作测试使用内存笔记和宿主替身。页面预览、移动端和异常路径仍需进一步验收。

## 三、功能清单

> 以下描述的是当前源码实现的功能。涉及真实 Obsidian 渲染、输入法、拖拽、主题与性能的部分见[第二节](#二验证状态请先读)与[第九节](#九已知限制与未验证项)。

### 1. 节点大纲

工作台默认视图（`write`）。核心幕布编辑器，逐行对应 Markdown 列表项 / 标题 / 引用 / 图片行。

- **工具栏**：撤销 / 重做；加粗、斜体、下划线、删除线；字体颜色 8 色与恢复默认颜色；底色 6 色与清除底色；清除格式（保留双链与图片）；导入 MD/TXT；插入图片；新建同级节点 / 子节点；全部折叠 / 全部展开 / 按层级折叠；节点标题级别 0–3；插入双链；条目计数与搜索筛选条。
- **行交互**：折叠箭头、圆点（单击聚焦分支；按住拖动排序或重挂）、缩进引导线、行内富文本 `contenteditable`（含 IME 组合输入保护）、内嵌图片、标签 chips（点击按标签筛选目录）、关系摘要 chip（点击打开关系面板）、行尾操作（编辑标签 / 加子节点 / 节点菜单，删除在菜单中）。
- **拖拽**：拖动圆点重排或改变父级（落点：前 / 后 / 内部 / 根级末尾），靠近滚动容器边缘自动滚动。
- **右键菜单**：复制 / 剪切选中文本或节点文本、粘贴为纯文本；行内格式与颜色、清除格式；降级 / 升级、上移 / 下移；复制 / 剪切节点子树、粘贴为同级 / 子节点；插入关系链接（双链）、移除行内链接；编辑标签、设置关联关系；新建同级 / 子节点、折叠 / 展开、删除节点（可撤销）；撤销 / 重做。目录树与设定集标题也有对应的菜单项。
- **链接输入**：正文输入 `[[` 或工具栏「链接」打开选择器；可检索设定节点、设定集与仓库任意笔记，也可直接按 Enter 新建设定节点；插入 `[[笔记#^块ID|别名]]` 形式的双链。
- **搜索筛选**：目录检索有命中时，大纲只保留「命中 + 祖先」并自动展开命中路径、高亮命中词，顶部显示「命中 N / 总数」并提供「清除」；不改写 `ui.folded`。
- **底部**：最近四级可点击路径、条目计数、保存提示和快捷键提示；未打开设定集 / 无匹配条目 / 暂无节点三种空状态。
- **虚拟滚动**支持直接拖动滚动条到末尾。正文、图片和折叠摘要按实测高度排版，行外保留占位距离。点击或用键盘移入条目时才激活编辑。
- **结构约束**：结构动作必须满足 Markdown 可表达性（标题父级只能是标题、标题子节点不可随意升级、图片节点是叶子等）；不合法的操作会被拒绝并提示，不会写出重开后无法还原的 Markdown。

### 2. 层级导图（视觉导图）

（`map`）**只实现原版的「层级导图」**，不包含关系星系。

- **布局与连线**：单侧 / 双侧排布；肘形 / 贝塞尔曲线连线；仅首次直接用导图打开未访问过的笔记时，按节点规模选择初始折叠（≤40 全展开；41–150 自动收敛；>150 展开至 2 级骨架）；>120 可见节点使用紧凑间距。
- **导航**：开启缩略图后点击地图移动视口，可回到中心或上一次视野。滚轮缩放（光标锚定；按住 Ctrl 时步进更大）、拖拽空白画布平移、缩放百分比显示、适应视图、恢复 100% 并居中、聚焦当前条目 / 退出聚焦。
- **折叠**：按层级折叠 / 展开，与节点大纲共用同一份折叠状态（`ui.folded`）。
- **卡片编辑**：双击卡片、`Enter` 或 `F2` 进入内联富文本编辑（工具栏：粗 / 斜 / 下划线 / 删除线 / 文字颜色 / 底色 / 清除颜色 / 清除格式 / 完成 / 取消；`Ctrl+Enter` 完成、`Esc` 取消、单独 `Enter` 软换行）。
- **拖拽重挂**：拖动卡片改变父级或排序（前 / 后 / 内部，带目标高亮）；非法移动会回弹。
- **边高亮**：悬停高亮相邻连线，选中节点时高亮整条祖先路径和直接子分支。
- **条目摘要列（Inspector）**：面包屑、标题、标签、直属叶子正文前 3 段、关联关系、子条目列表，以及「在条目中定位 / 添加关联」。

### 关系图谱

- 从工作台顶部「关系图谱」或命令面板「切换视图：关系图谱」进入。整篇首次打开时智能选层。顶部的展开层数始终以当前位置为起点，不计中心本身。点击色阶可查看八级造型。
- 双击有下级的节点进入分支，并显示直接关联的外部节点。首次进入时继承当前展开层数，可选「全部展开」。用顶部路径、上一级或退出聚焦返回，恢复各自的层数、镜头和节点位置。单击节点可查看详情、定位到大纲或管理关系。
- 拖拽节点只调整当前位置。拖动画布旋转，空格加拖动平移，滚轮缩放。按住 Shift 依次点击两个节点追踪最短路径。按 `?` 查看全部操作。
- 可分别开关设定关系、双链和正文提及。点击汇总线查看真实端点。只有手动建立的设定关系支持编辑和解除。图谱浏览、切换材质和拖动节点均不改动笔记。
- 第九级起沿用第八级材质，原有深度仍可选。图谱独立保存视角和拖动位置，和大纲、导图的折叠设置互不干扰。
- 在「显示设置 → 图谱动效」选择静止、轻柔（默认）或活跃，每篇设定集分别记忆。鼠标悬停时节点会停稳，手动拖动过的节点保持原位。背景由「等高线流动」独立控制。关闭「交互动效」或开启系统「减少动态」可同时停用两者。
- 「重播入场动效」可以重新观看入场过程。大图自动暂停待机动画，仍可点选和拖动。

### 3. 标签

- 在大纲行尾点击标签图标，或从右键菜单、条目摘要打开「编辑标签」。输入框自动聚焦，输入名称后按 Enter 新建并添加，↑ / ↓ 选择已有标签。支持带 # 输入，按 Esc 先清空输入，再关闭面板。
- 各设定集共享标签库，列表按使用次数排序。点击已添加的标签可从此节点移除，仍可在其他节点复用。
- 点击大纲或摘要中的 #标签，按标签全名筛选。再次点击可取消。标签绑定保存在插件数据中，首次绑定会按需为原节点补上块 ID。
- 单个节点最多 12 个标签、每个标签最多 20 字；标签池保存在 `data.json` 的 `meta.tagMeta`。

### 4. 关联关系与双链

- **关联关系**：预设类型「位于 / 包含、属于 / 拥有、控制 / 被控制、影响 / 受影响、关联」+ 自定义正向名 / 反向名 + 描述；单向存储、双向展示（`from → to` 显示 `label`，`to` 一侧显示 `reverseLabel || label`）；颜色按标签同名同色，图标按预设（未知类型回落 `link`）；同向同标签同端点去重、禁止自连；端点支持「设定节点 / 设定集 / 仓库任意 Markdown 笔记」。
- **关系面板**：搜索目标（设定节点 / 设定集 / 仓库笔记）、选择预设或自定义类型与反向名、填写描述、添加；已有关系行可删除；失效目标以「失效」徽标提示。
- **行内关系展示**：大纲行尾关系摘要 chip（点击打开关系面板）；引用面板 / 摘要列使用关系行（类型 pill、方向 `→ / ←`、对端标题、描述、失效标记）。
- **级联与迁移**：删除节点时级联删除以其为端点的关系与节点元数据（可整体撤销）；合并节点时关系改指目标；外部重命名迁移关系端点。
- **链接与引用面板**（三标签）：
  - **反向链接**：按节点块 ID 扫描 `[[...#^块ID]]`，列出引用来源路径、摘录与计数；当前节点没有块 ID 时回退到当前设定集的页链反向链接；下方同时列出**出链**（未解析的链接标灰）。
  - **本页目录**：文档根 / 标题节点，点击展开并定位。
  - **关系**：当前条目的关联关系，可直接建立关系。
- **侧边查看（Peek）**：预览设定节点（直属叶子前 3 段 + 子条目）、设定集（根条目列表）、普通笔记（正文前若干行），显示引用数与关系数；可固定预览、继续预览子条目、进入目标（节点 / 设定集 / 笔记）；目标不存在时给出失效提示。
- **双链**：行内链接由 `[[...]]` 渲染为原子链接（不可在中间插入光标），支持页链与块引用；未解析链接标灰并在点击时提示；外链仅 `https?` 且在 `window.open(..., '_blank', 'noopener,noreferrer')` 中打开，`javascript:` / `http://file/...` 等显示为不可点击并提示「不支持该链接协议」。
- 内容渲染走白名单清洗（`strong/em/b/i/u/s/br/span/a/img`，禁止脚本、事件属性、`javascript:`、`data:text/html` 等）；所有 `v-html` 容器统一走点击委托。

### 5. 搜索

- **目录检索**：跨已载入的设定集做多词元 AND 搜索，按相关性排序；命中列表显示标题高亮、路径与标签；`↑ / ↓` 移动命中、`Enter` 选中、`Esc` 清除筛选；命中路径树保留祖先上下文。
- **大纲筛选**：命中 + 祖先保留，自动展开命中路径，高亮命中词，显示「命中 N / 总数」与「清除」。
- **标签联动**：点击大纲 / 摘要列里的标签按该标签筛选目录。
- 目录范围切换：「当前设定集」/「全部条目」（全部设定集）。

### 6. 导入与图片

- **导入 MD / TXT**：工具栏选择 `.md` / `.markdown` / `.txt`；支持 UTF-16LE/BE、UTF-8 与 GB18030 回退解码；标题、嵌套列表、引用、图片行、行内格式转为节点。导入固定按 `titleMode: 'none'` 解析（H1 保留为标题节点，不被吞掉）；导入结果不携带元数据与关系；含 heading 时按「保留 heading → 递归降级为列表项并保留标题级别 → 仍不合法则拒绝」落点，不静默丢行。
- **插入图片**：工具栏选择、粘贴剪贴板图片、把图片拖入大纲；校验扩展名（png / jpg / jpeg / gif / webp / svg / bmp / avif）与大小上限（`settings.maxImageBytes`，默认 10MB）；写入附件目录并插入 `![[文件名]]`；在大纲、导图、摘要列、Peek 中渲染。附件目录解析顺序：`settings.attachmentFolder` → Obsidian 附件配置 → 兜底 `设定/附件`。不自动下载或转存外链图片。
- **大纲内的图片**可点击预览、拖动滑块调整宽度、隐藏、重新显示或恢复默认。显示偏好保存在 `data.json`，首次调整没有块 ID 的条目会补充 ID，保留图片链接和附件原件。

### 7. 撤销与重做

- 每篇笔记独立历史（默认 60 步，可在设置页调为 10–200）；文本输入 1.2 秒内合并，结构动作、元数据、关系、链接插入各自成组。
- **可撤销**：结构编辑（新建 / 拆分 / 移动 / 升级 / 降级 / 删除 / 合并 / 粘贴 / 复制 / 标题级别 / 标题模式转换等）、文本更新、标签 / 分类、关系增删改、链接插入与新建链接节点。节点删除时级联清理的元数据与关系可整体恢复；恢复后保留块 ID。
- **不进入撤销**：全局标签池（创建标签，避免跨文档回滚他人的标签池）、孤数据清理、UI / 折叠 / 滚动状态。
- **入口**：工具栏、右键菜单、`Ctrl+Z` / `Ctrl+Y`（或 `Ctrl+Shift+Z`）；导图画布聚焦且非编辑态时也支持 `Ctrl+Z` / `Ctrl+Y`。

### 8. 设置

设置页位于「设置 → 第三方插件 → 空想书典 · 设定」，随 `data.json` 的 `settings` 字段保存：

| 设置 | 默认值 | 说明 |
|---|---|---|
| 设定文件夹 | `设定` | 设定笔记所在仓库相对文件夹；修改后重新扫描 |
| 附件文件夹 | 留空 | 导入图片的写入目录；留空跟随 Obsidian 附件配置，未配置时兜底 `设定/附件` |
| 备份目录 | `backups` | 首次写回某篇笔记前的原文快照目录（相对插件数据目录） |
| 首次写入前自动备份 | 开 | 关闭后不再生成原文快照；开启时备份失败会中止写入 |
| Tab 缩进列宽 | `4` | 解析列表缩进时 Tab 停靠的列宽（1–8）；修改后重新解析 |
| 保留空列表项 | 开 | 空列表项保留为空节点，保证无损往返；修改后重新解析 |
| 默认视图 | 节点大纲 | `write` / `map` |
| 写回防抖（毫秒） | `350` | 100–5000 |
| 每篇撤销历史上限 | `60` | 10–200 |
| 实验性 · 诊断日志 | 关 | 在开发者控制台输出载入 / 重载 / 设置 / 存储概要 |
| 实验性 · 每次打开都新开标签页 | 关 | 默认已打开工作台时聚焦现有标签页 |

- 设置页还提供「重新载入设定」按钮（先冲刷待写内容，再从磁盘重读）。
- `data.json` 的 `settings` 中另有 `defaultTreeDirection`（默认 `single`）、`defaultTreeEdgeStyle`（默认 `elbow`）、`maxImageBytes`（默认 10485760）三个字段，**当前设置页未暴露**，可手工编辑 `data.json`（修改前先备份）。
- 其他命令面板命令：`打开设定工作台`、`在设定工作台中打开当前设定笔记`、`新建设定节点`、`新建设定集`、`切换视图：节点大纲`、`切换视图：视觉导图`、`切换视图：关系图谱`、`打开/关闭链接与引用`、`重新载入设定`。
- 其他入口：左侧 Ribbon「打开空想书典 · 设定」；设定文件夹内 `.md` 的文件右键菜单「在设定工作台中打开」。

## 四、与空想书典桌面版的复用关系

插件是独立工程：**不修改桌面端、不从父工程跨目录 import**。对桌面版的复用是「算法与语义移植 + 交互契约对齐」，核心代码以 TypeScript 重写并配有单测。勘察依据见 `docs/reuse-map.md`。

| 桌面版来源 | 插件落点 | 复用方式 |
|---|---|---|
| `src/services/lore-move.js` | `src/core/move.ts` | 移动计划（before / after / inside / outdent / lift / sink / swap / root、循环检测） |
| `src/services/lore-core.js` | `src/core/tree.ts`、`src/store/history.ts` | 树索引 / 路径 / 后代、历史快照与 1.2 秒合并窗口 |
| `src/services/lore-search.js` | `src/core/search.ts` | 多词元 AND、打分、祖先保留、高亮区间 |
| `src/services/lore-tree-layout.js` | `src/core/layout.ts` | 层级导图布局、折叠层级探测、>120 节点紧凑间距 |
| `src/services/lore-nav-tree.js` | `src/core/nav-tree.ts` | 目录缩进阶梯、引导线、两段式收起 |
| `lore-layout.js`（`skins/latent/lore/`） | `src/core/lore-layout.ts` | 栏宽预算、细轨宽度、键盘调宽步长 |
| `src/services/tagcolors.js`、`relation-kinds.js` | `src/core/tags.ts`、`src/core/relations.ts` | 同色 hash 色板、关系预设 / 图标 / 反向名 |
| `lore-kinds.js`（`skins/latent/lore/`） | `src/core/kinds.ts` | 12 类领域分类与名称启发式 |
| `parseMubuMd` / `formatMubuInline`（`src/services/importers.js`） | `src/core/markdown-parse.ts`、`src/core/markdown-serialize.ts`、`src/core/inline-markdown.ts` | **算法移植 + 重写**：Tab 按 4 列、保留空列表项、`titleMode` 标题模式、块 ID 提取与复用、Markdown 为真源、行内 Markdown ↔ 清洗 HTML |
| `lore-editor-dom.js` 的光标 / 拆分 / 清除颜色思路 | `src/view/InlineRichText.vue`、`src/core/inline-markdown.ts` | 重写为 DOM ↔ 行内 Markdown、`[[...]]` 原子链接、IME 保护、快捷键与图片导入 |
| `OIcon.vue`、`LoreRelRows.vue` | `src/view/components/OIcon.vue`、`src/view/RelationRows.vue` | 直接复用 / 小改（扩展关系端点 `node` / `set` / `note`） |
| `MubuView`、`LoreWorkspace`、`LoreRelationPanel`、`LoreTreeMap`、`LoreInspector`、`LoreReferences`、`LorePeek`、`LoreLinkComposer` 等 | `src/view/` 下对应 Vue 组件 | 保留交互契约、键盘/菜单/拖拽语义与 DOM 类名结构，数据层与模板**重写**（不整文件搬运） |
| 桌面版样式（`data-skin` + 硬编码深色） | `src/styles/theme.css`、`src/styles/main.css` | 不搬运；改为 Obsidian 主题变量与亮/暗令牌映射，不引用外部字体/图片 |

**未复用 / 未移植**

- `src/stores/work.js`（Pinia + Dexie IndexedDB）、`src/stores/ui.js`、`src/services/doublelinks.js`、`graphview.js` —— 与「Markdown 真源 + `data.json`」模型不兼容，数据层与链接解析在 `src/core/wikilinks.ts`、`src/store/lore-store.ts`、`src/store/vault-io.ts` 重写。
- `LoreGalaxy` 等关系星系组件（3D 轨道星图）—— 明确不在范围。
- 大纲窗口由 `src/core/outline-window.ts` 和 `src/view/common/outline-window.ts` 实现。按条目定位和恢复位置，支持可变行高。
- `useLoreSort` —— 改写为插件内的指针拖拽引擎（`WriteRow.vue` / `WriteView.vue` / `TreeMap.vue`）。

## 五、安装

> 建议先**完全退出 Obsidian** 再复制或运行安装脚本。插件需要 Obsidian `1.6.0` 及以上；`manifest.json` 声明 `isDesktopOnly: false`，但移动端尚未测试。

### 方式 A：手动复制（3 个文件）

1. 取得构建产物（在 `obsidian-plugin/` 执行 `npm run build` 后位于 `dist/`）：
   - `dist/main.js`
   - `dist/styles.css`
   - `dist/manifest.json`
2. 在目标库中创建目录：`<vault>/.obsidian/plugins/reverie-lore/`（目录名必须是 `reverie-lore`，与 manifest 的 `id` 一致）。
3. 只把上面 **3 个文件** 复制进去。不要复制 `*.map`、源码、测试、`node_modules` 或整个 `dist` 目录以外的内容。
4. 如果目录里已有 `data.json`（旧安装或已使用过），**保留它，不要覆盖**；升级只替换 3 个文件即可。
5. 重新打开 Obsidian → **设置 → 第三方插件（Community plugins）** → 如处于安全模式/受限模式请先允许社区插件 → 在「已安装插件」中找到「空想书典 · 设定」并打开开关。该开关会在 `<vault>/.obsidian/community-plugins.json` 中写入 `"reverie-lore"`。
   - 也可以手动把 `"reverie-lore"` 追加到 `<vault>/.obsidian/community-plugins.json` 的数组末尾（保留已有插件），然后重启 Obsidian。
6. 打开工作台：点击左侧 Ribbon「打开空想书典 · 设定」，或在命令面板执行「打开设定工作台」。

### 方式 B：安装脚本（推荐）

脚本位于 `obsidian-plugin/scripts/install-to-vault.mjs`，Node ESM、零第三方依赖。`--vault` 必须显式传入，脚本不硬编码、不猜测任何库路径。

```bash
# 以下命令均在 obsidian-plugin/ 目录执行

# 1) 预演：只打印计划，不写任何文件
node scripts/install-to-vault.mjs --vault "<vault 路径>" --dry-run

# 2) 安装（只复制 3 个文件，不修改 community-plugins.json）
node scripts/install-to-vault.mjs --vault "<vault 路径>"

# 3) 安装并把 reverie-lore 加入启用列表（先备份 community-plugins.json）
node scripts/install-to-vault.mjs --vault "<vault 路径>" --enable
```

| 参数 | 说明 |
|---|---|
| `--vault <path>` | **必填**。Obsidian 库根目录（必须包含 `.obsidian` 文件夹） |
| `--enable` | 复制后把 `reverie-lore` 追加到 `<vault>/.obsidian/community-plugins.json`（保留已有插件与顺序） |
| `--dry-run` | 预演：打印将要复制 / 备份 / 修改的内容与 SHA-256，不写入任何文件 |
| `--force` | 跳过「Obsidian 正在运行」检测（会打印风险提示；脚本不会结束 Obsidian 进程） |
| `--backup-dir <dir>` | 指定备份根目录（默认 `obsidian-plugin/.install-backup`，已在 `.gitignore` 中） |
| `-h`, `--help` | 显示帮助 |

**脚本会做什么**

- 校验源文件：`dist/main.js`、`dist/styles.css`、`dist/manifest.json` 存在且非空，`manifest.id === 'reverie-lore'`、`version` 有效。
- 校验目标库：`--vault` 目录存在且包含 `.obsidian`；拒绝 `.obsidian` / `.obsidian/plugins` / 目标目录为符号链接或重解析点（junction）；校验真实路径仍在 `.obsidian/plugins` 下。
- 检查 Obsidian 进程：Windows 用 `tasklist` 过滤 `Obsidian.exe`，其它平台用 `pgrep -i -x obsidian`；检测到运行则中止并提示先退出（`--force` 可跳过）。**任何情况下都不会结束或启动 Obsidian 进程**。
- 已有插件目录时：先整目录复制到 `<backup-dir>/<YYYYMMDD-HHmmss>/plugin/reverie-lore/`。
- 复制：只写 `main.js`、`styles.css`、`manifest.json` 三个文件（临时文件 + rename 替换，失败回退直接复制），逐个做 SHA-256 比对；目标目录里的 `data.json` 与其它已有文件原样保留（脚本会校验 `data.json` 安装前后 hash 不变）。
- `--enable` 时：
  - 先把原 `community-plugins.json` 备份为 `<vault>/.obsidian/community-plugins.json.bak`（若 `.bak` 已存在，则另写 `community-plugins.json.<时间戳>.bak`，不覆盖旧备份），并在备份目录内保留一份 `community-plugins.json.bak`；
  - 保留原数组顺序，在末尾追加 `reverie-lore`；保留原文件的缩进风格、换行风格与末尾换行；原子写入后重新解析校验（原有项顺序与数量、目标 id 只出现一次），失败则恢复原内容；
  - 若 `community-plugins.json` 已包含 `reverie-lore`：不重写、不再生成 `.bak`；
  - 若 `community-plugins.json` 不存在：新建为 `["reverie-lore"]`。
- 不读写任何笔记（`设定/*.md`），不修改 `.obsidian` 的其它配置。

**备份目录结构**

```text
obsidian-plugin/.install-backup/<YYYYMMDD-HHmmss>/
  plugin/reverie-lore/        # 旧插件目录完整副本（仅当已存在旧安装；含旧 data.json / backups 等）
  community-plugins.json.bak  # 旧启用列表（仅当 --enable 且需要修改时）
```

**恢复旧版本**

- 把 `<backup-dir>/<时间戳>/plugin/reverie-lore/` 中的旧 `main.js`、`styles.css`、`manifest.json` 复制回 `<vault>/.obsidian/plugins/reverie-lore/`。备份目录里有旧 `data.json`；若要回滚元数据可一并复制，否则保留当前 `data.json`。
- 把 `<vault>/.obsidian/community-plugins.json.bak`（或脚本提示的带时间戳 `.bak`）复制回 `<vault>/.obsidian/community-plugins.json`。

**安装脚本验证情况**

- 已在 `obsidian-plugin/.tmp-install-test/` 的**临时骨架库**中验证（验证后已清理）：`--help` / 参数错误 / 缺失 `--vault`；`--dry-run` 不写文件；全新安装与 SHA-256 一致；`--enable`（原 2-space / LF / 无末尾换行格式保留、已有插件顺序保留、`.bak` 生成、`.bak` 已存在时不覆盖）；旧安装目录备份与旧文件恢复；`data.json`、自定义文件、笔记与 `.obsidian/app.json` 保持不变；重复执行 `--enable` 不重写；缺失 / 非法 `community-plugins.json`；manifest id 不匹配拒绝；目标目录为 junction 时拒绝；Obsidian 运行检测中止（配合 `--force` 跳过）。
- **待验证**：Obsidian 退出回写 `community-plugins.json`、Windows 文件锁与原子 rename 的极端情况仍需实机确认。

## 六、开发命令

> 所有命令在 `obsidian-plugin/` 目录执行。Node 版本要求 `>= 22.12.0`（见 `package.json` 的 `engines`）。

| 命令 | 作用 |
|---|---|
| `npm install` | 安装依赖（首次生成/更新 `node_modules`） |
| `npm run dev` | `vite build --watch`，监听构建到 `dist/` |
| `npm test` | `vitest run`（`tests/**/*.test.ts`，Node 环境） |
| `npm run test:watch` | `vitest` 监听模式 |
| `npm run typecheck` | `vue-tsc --noEmit`（检查 `.ts` + `.vue`，strict） |
| `npm run build` | `vite build`，产出 `dist/main.js`、`dist/styles.css`、`dist/manifest.json` |
| `npm run verify` | `npm run test && npm run typecheck && npm run build && node scripts/check-build.mjs`；集成/交付前必须通过 |
| `node scripts/check-build.mjs` | 对构建产物做静态校验（通常由 `verify` 自动调用） |
| `node scripts/install-to-vault.mjs --vault <path> [--dry-run] [--enable]` | 安装到库（见第五节） |

- `dist/` 是构建产物，已被 `.gitignore` 忽略；交付/安装前先执行 `npm run build` 或 `npm run verify`。
- `vite.config.mjs` 的 `build.lib.cssFileName` 固定为 `styles`（产物名必须是 `styles.css`，否则 Obsidian 不会加载）；`obsidian` 等由宿主提供，构建时外部化。
- **真实笔记回归（只读）**：`tests/markdown.test.ts` 优先读取环境变量 `LORE_TEST_NOTES_DIR` 指向的**临时副本**目录中的 `浮世地域集.md` / `恋爱请在世界毁灭后.md`，否则使用 `tests/fixtures/fushi.md` 与 `lianai.md` 副本；测试只读，不写回真实库。示例：`LORE_TEST_NOTES_DIR=<临时副本目录> npm test`。
- `scripts/check-build.mjs` 只做静态断言，不能替代真实 Obsidian 中的加载与交互验证。

## 七、data.json 数据说明与备份/冲突保护

### 1. 位置与结构

`data.json` 位于 **`<vault>/.obsidian/plugins/reverie-lore/data.json`**（Obsidian 的插件数据目录，通过 `loadData` / `saveData` 读写），**不会写入仓库笔记目录**。顶层结构：

```json
{
  "version": 1,
  "settings": { "settingsFolder": "设定", "backupEnabled": true, "...": "见设置表" },
  "meta": {
    "nodes": {
      "设定/浮世地域集.md#rl-a1b2c3": { "tags": ["国家"], "kind": "faction" }
    },
    "tagMeta": { "核心势力": { "createdAt": 1760000000000 } },
    "relations": [
      {
        "id": "rel_a1b2c3d4",
        "from": { "kind": "node", "docPath": "设定/浮世地域集.md", "blockId": "rl-a1b2c3" },
        "to": { "kind": "note", "path": "人物/某角色.md" },
        "label": "控制",
        "reverseLabel": "被控制",
        "description": "国家层面的实际掌控者"
      }
    ],
    "docs": { "设定/浮世地域集.md": { "titleMode": "none" } },
    "orphans": { "nodes": {}, "relations": {}, "docs": {} }
  },
  "ui": {
    "view": "write",
    "activeDocPath": "设定/浮世地域集.md",
    "activeBlockId": "rl-a1b2c3",
    "folded": { "设定/浮世地域集.md": ["b:rl-a1b2c3"] },
    "widths": { "nav": 220, "detail": 348 }
  }
}
```

| 字段 | 含义 |
|---|---|
| `version` | 数据版本，当前为 `1`。缺失或 `null` 按 `1` 处理；**`version > 1` 时插件进入只读错误状态，拒绝覆盖新版本数据** |
| `settings` | 设置项（见第三节设置表） |
| `meta.nodes` | 节点元数据，键为 `${docPath}#${blockId}`（`#` 取最后一个分隔）；值含 `tags`（去重、≤12 个、每个 ≤20 字）、`kind`（领域分类覆盖）、`imageUi`（图片显隐/宽度）。`heading` 只是兼容缓存，读取时忽略（Markdown 为真源） |
| `meta.tagMeta` | 标签库 `{ [标签名]: { createdAt } }`，可读取旧格式的数字时间戳 |
| `meta.relations` | 关联关系：`id`（`rel_` + 8 位 base36）、`from` / `to` 端点、`label`、`reverseLabel`、`description`、可选 `color` / `createdAt`。端点三种：`{ kind: 'node', docPath, blockId }`、`{ kind: 'set', docPath }`、`{ kind: 'note', path }`（任意 `.md` 笔记）。单向存储、双向展示 |
| `meta.docs` | 文档级持久状态：目前保存 `titleMode`（`lone-h1`：首个 H1 作为文档标题不进节点树；`none`：所有 H1 都是节点）。首次载入 `auto` 探测后固化，编辑不会隐式翻转 |
| `meta.orphans` | 外部删除设定笔记时，把该文档的节点元数据 / 关系 / `docs` 记录移入此处（带 `deletedAt`），便于恢复或后续清理；store 提供 `cleanupOrphanData()` API（当前界面没有对应按钮） |
| `ui` | 界面状态：当前视图、激活文档/节点（块 ID 或弱键）、目录范围、目录树折叠（`navFold`）、大纲/导图折叠（`folded`，键为 `b:<blockId>` 或弱键 `w:<hash>`）、列宽与列收起、导图方向/连线、检索词、引用面板开关与标签、滚动位置、导图视口、图谱的层级、材质与分范围视角（`orbitViews`）、前进/后退栈。按库持久化，重开恢复 |

**补充规则**

- `meta.nodes` 中无法解析的脏条目、端点非法或缺 `id` 的关系会在读取时丢弃并记录告警（显示在状态横幅「解析告警」）。
- 节点块 ID 写在 Markdown 行尾（`^rl-xxxxxx` 或已有块 ID 如 `^lingneng`），只在需要元数据 / 关系 / 双链端点时懒生成；一行绝不追加第二个块 ID。同一文档内重复块 ID 时，首个保留，后续节点降级为无块 ID 并给出告警。
- `data.json` 由 `LoreStore` 单写者维护（设置页、命令都经它保存），避免设置写入覆盖 `meta` / `ui`。
- Markdown 写回只发生在设定文件夹下的 `.md`，以及附件目录的二进制图片与插件目录的 `data.json` / 备份；新建文档路径会清洗非法字符并拒绝 `..` 逃逸。

### 2. 备份

- **首次写回前备份**：每个文档每个会话首次写回 Markdown 前，把磁盘原文快照保存到
  `<pluginDir>/<backupFolder>/<YYYYMMDD-HHmmss>/<docPath>`
  （默认 `<vault>/.obsidian/plugins/reverie-lore/backups/<时间戳>/设定/某设定集.md`，保留子目录结构；同一秒同名时追加 `-2` 等后缀）。
- 由设置项「首次写入前自动备份」控制（默认开启）。**开启时若备份失败，会中止写入并报 `saveError`，不会无备份覆盖原文。**
- 解决冲突选择「以本地覆盖」时，还会对磁盘当前内容额外备份一次。
- 备份是纯 Markdown 原文副本，可直接复制回原位恢复；插件不会自动删除它们。
- `data.json` 本身不做自动轮转备份。升级 / 迁移前建议手动把 `<vault>/.obsidian/plugins/reverie-lore/data.json` 复制到库外；安装脚本与升级操作不会修改或删除 `data.json`。

### 3. 冲突保护与外部修改

- **写入前 CAS 校验**：写回 Markdown 时比对磁盘内容的 hash 与上次读取 / 自身写入时的 `baseHash`；不一致则进入冲突，不自动覆盖。
- **自身写入回声抑制**：插件写入后记录内容 hash，收到 `modify` 事件时若磁盘内容与自身写入一致则忽略，不会重新解析或重置撤销栈 / UI。
- **无本地未保存修改时的外部修改**：自动重读并重新解析该文档，保留 `titleMode`，刷新索引 / 搜索 / 反向链接；解析失败时保留旧内存文档并报错，不丢当前视图。
- **有本地待写或未保存修改时的外部修改**：不覆盖、不静默重载。工作台顶部出现冲突条，提示「`<docPath>` 在外部被修改，本地修改尚未覆盖磁盘」，可选择：
  - **重新载入磁盘内容**：丢弃该文档本地未写回的修改，读取磁盘并重解析（不修改磁盘）；
  - **以本地覆盖**：先把磁盘当前内容备份，再以当前磁盘 hash 为基准写入本地内容；若期间又发生变化会重新进入冲突。
  - 文件在待写期间被外部删除时，同样提示冲突；可选择重载（放弃本地修改）或覆盖（重建文件）。
- **外部新建 / 删除 / 重命名**（限定在设定文件夹内）：
  - 新建：读取并解析、加入文档列表、水合并发元数据，不写回；
  - 删除：把该文档的节点元数据 / 关系 / 文档记录移入 `meta.orphans`，清理对应 UI 状态，不删除标签池；
  - 重命名：迁移 `meta.nodes` 键前缀、关系端点、`meta.docs`、`meta.orphans`、`ui` 中的路径。**插件不会批量改写正文里的 `[[旧名]]` 链接**（由 Obsidian 的「自动更新内部链接」设置负责）。
  - 附件目录的 `create / delete / rename` 只触发嵌入解析刷新（防抖约 300ms），不改文档结构。
- **版本保护**：`data.json` 的 `version` 高于当前插件支持的版本时，store 进入 `error` 只读状态，拒绝写回 Markdown 与保存设置，避免覆盖新版本数据。
- **安全边界**：只写设定文件夹下的 `.md`（以及附件目录、插件目录的 `data.json` / `backups`）；不写 `.obsidian` 的其它文件、不改其它笔记。渲染内容经过白名单清洗；外部链接只允许 `https?` 并交给 `window.open` 处理，不导入 `electron`。

### 4. 同步建议

`data.json` 在 `.obsidian/plugins/reverie-lore/` 下，**不随 `设定/*.md` 笔记一起被默认同步**。如果使用 Obsidian Sync / 网盘 / Git 多设备使用：

- 要么同时同步 `.obsidian/plugins/reverie-lore/data.json`（注意多端同时编辑可能产生冲突，建议先停用插件或手动合并）；
- 要么接受标签 / 关系 / UI 状态按设备独立，仅共享笔记正文；
- 无论哪种方式，建议在重要改动前手动备份 `data.json` 与 `backups/`。

## 八、关键快捷键

> 以下按键按 Windows / Linux 书写；代码中接受 `Ctrl` 或 `Meta`（macOS 的 Cmd）的地方，macOS 可用 Cmd 代替 Ctrl。焦点在输入框、`contenteditable` 可编辑区或输入法组合输入（IME）时，全局快捷键会避让。

| 场景 | 快捷键 | 行为 |
|---|---|---|
| 工作台 | `Alt+←` / `Alt+→` | 后退 / 前进（焦点不在可编辑区时） |
| 工作台 | `Esc` | 关闭最上层浮层、抽屉或窄栏引用面板，最后退出专注模式 |
| 节点大纲行内 | `Enter` | 在光标处拆分富文本并新建同级节点（heading 上会新建为首个子节点） |
| 节点大纲行内 | `Shift+Enter` | 新建批注或进入已有批注的末尾 |
| 节点大纲行内 | `Alt+Enter` | 正文软换行（写入 `<br>`） |
| 节点批注 | `Shift+Enter` / `Enter` | 在批注内换行 / 新建下一节点 |
| 节点批注 | `Esc` / 开头 `Backspace` | 返回正文末尾，空批注自动收起 |
| 大纲空节点 | `Backspace` / `Delete` | 删除节点，有下级、关联关系或批注时先确认 |
| 节点大纲行内 | `Tab` / `Shift+Tab` | 降级（成为上一兄弟的子节点）/ 升级 |
| 节点大纲行内 | `Alt+↑` / `Alt+↓` | 上移 / 下移（同兄弟交换；受标题层级与不变式约束） |
| 节点大纲行内 | 非空行首 `Backspace` | 合并到上一节点；无上一同级时尝试升级（标题 / 图片等不可合并） |
| 节点大纲行内 | `↑` / `↓` | 在首末视觉行跨节点移动，尽量保持横向位置 |
| 节点大纲行内 | `Ctrl+Z` / `Ctrl+Y` 或 `Ctrl+Shift+Z` | 撤销 / 重做（按当前文档历史） |
| 节点大纲行内 | `Ctrl+B` / `Ctrl+I` / `Ctrl+U` | 加粗 / 斜体 / 下划线 |
| 节点大纲行内 | 输入 `[[` | 打开双链选择器 |
| 目录检索框 | `↑` / `↓`、`Enter`、`Esc` | 移动命中、选中、清除筛选 |
| 链接选择器 | `↑` / `↓`、`Enter`、`Esc` / `Tab` | 选择候选、插入（无精确匹配时新建）、关闭 |
| 层级导图 | 滚轮 | 以光标为锚点缩放（按住 `Ctrl` 步进更大） |
| 层级导图 | 拖拽空白画布 | 平移 |
| 层级导图 | 卡片聚焦后 `Enter` / `F2`；`Space` | 进入内联编辑；选中卡片 |
| 层级导图编辑中 | `Ctrl+Enter` / `Esc` / `Enter` | 完成 / 取消 / 软换行 |
| 层级导图画布（非编辑） | `Ctrl+Z` / `Ctrl+Y`（或 `Ctrl+Shift+Z`） | 撤销 / 重做 |
| 列分隔条（聚焦时） | `←` / `→`、`Shift+←` / `Shift+→`、`Home`、`Enter` / `Space` | 调宽 ±10px / ±40px、复位宽度、收起或展开该列 |
| 浮层（标签 / 关系 / 链接 / 右键菜单 / Peek） | `Esc` 或点击外部 | 关闭（Peek 可点「固定预览」保持） |

## 九、已知限制与未验证项

**范围限制**

- 不包含原版「关系星系」（3D 轨道星图）；视觉导图只有层级导图。关系图谱作为独立的第三视图提供。
- 不包含「恍然梦」AI；不包含书架 / 正文 / 人物模块本体；人物等跨模块对象映射为仓库中任意 Markdown 笔记。
- 不提供「整篇规范化」按钮；只在节点被编辑时规范化该节点，未修改节点保留原始行。
- 在大纲调整图片宽度和显隐后，导图卡片沿用同一设置。原生 Markdown 编辑器仍使用原来的图片链接。
- 行内代码与数学公式不做特殊解析，按字面显示。
- `http://file/...` 等非 `https?` 外链不会作为可点击链接打开，只提示不支持。
- 全局标签池（创建标签）不进入单篇文档的撤销历史。
- 外部重命名笔记时，插件不批量改写正文里的 `[[旧名]]`（依赖 Obsidian 的链接更新设置）。
- `data.json` 保存在 `.obsidian` 内，默认不随笔记同步，多设备需自行处理同步与冲突。

**尚未在真实 Obsidian 中验证**

- 插件加载、视图挂载/卸载、命令与设置页在真实 Obsidian 中的实际行为；控制台是否零报错。
- `contenteditable` 的光标/选区/IME/剪切粘贴/快捷键在 Obsidian Electron 中的表现。
- 拖拽（大纲圆点、目录树、导图卡片）与自动滚动、浮层定位、窄屏抽屉的实际手感。
- 真实亮色 / 暗色 / 自定义主题下的外观与对比度（包括标签可读性、字体继承、窄屏布局）。
- 千条以上笔记的快速滚动、跳转和编辑应在目标设备上检查。大纲采用行窗口，目录和导图使用各自的折叠与布局逻辑。
- `isDesktopOnly: false` 下的移动端 WebView 行为（未测试）。
- 安装脚本在真实库上的写权限、Obsidian 退出回写配置、Windows 文件锁与原子替换的极端情况。
- Obsidian CLI 端到端（`plugin:reload` / `dev:errors` / 截图 / DOM）未执行；环境勘察时 CLI 不可用，需要用户先注册。

**功能上的已知取舍**

- 标题与列表的嵌套受 Markdown 可表达性约束（例如标题节点的父级只能是标题；`#` 标题之后的根级列表会被解析为标题子节点）。插件在结构动作提交前会校验并拒绝不可表达的移动 / 缩进 / 升级，并提示原因。
- 纯文本 / 粘贴以 `#` 开头的文本到列表目标时，heading 会按落点策略递归降级为列表项（`- # …`）以保留文本与层级，不会静默丢行。
- 浏览器在当前页面查找只能覆盖已挂载行。查找整篇内容请用工作台搜索或 Obsidian 原生搜索。未访问区域先估算行高，载入长段落或图片后滚动条长度可能略有变化。

## 十、工程结构与参考文档

```text
obsidian-plugin/
├─ manifest.json / package.json / tsconfig.json / vite.config.mjs / vitest.config.ts
├─ src/
│  ├─ main.ts                 插件入口：视图、Ribbon、命令、文件菜单、设置页、vault 诊断日志
│  ├─ settings.ts             设置模型、默认值、规范化、设置页工厂
│  ├─ core/                   纯逻辑（零 Obsidian / Vue / DOM 依赖）
│  │   ├─ block-id.ts / markdown-parse.ts / markdown-serialize.ts / inline-markdown.ts
│  │   ├─ tree.ts / move.ts / search.ts / layout.ts / nav-tree.ts / lore-layout.ts / kinds.ts / tags.ts / relations.ts / wikilinks.ts
│  │   └─ types.ts / contracts.ts / constants.ts / hash.ts / doc-path.ts / media.ts
│  ├─ store/
│  │   ├─ lore-store.ts       插件级单例 store：文档树、元数据、关系、UI、历史、动作
│  │   ├─ vault-io.ts         Obsidian Vault 适配器、防抖写回、CAS、备份、事件
│  │   ├─ history.ts          历史快照
│  │   └─ memory-adapter.ts   测试用内存适配器
│  ├─ view/
│  │   ├─ LoreView.ts / LoreShell.vue / HeaderBar.vue
│  │   ├─ NavPane.vue / NavNode.vue / WriteView.vue / WriteRow.vue / WriteToolbar.vue / InlineRichText.vue
│  │   ├─ MapView.vue / TreeMap.vue / Inspector.vue
│  │   ├─ ReferencesPane.vue / PeekPanel.vue / TagPanel.vue / RelationPanel.vue / RelationRows.vue / LinkPicker.vue / ContextMenu.vue
│  │   ├─ components/ (FloatingLayer / OIcon) 与 common/ (外链、链接点击、定位)
│  │   └─ SettingsTab.ts / plugin-services.ts / lore-context.ts
│  └─ styles/                 theme.css（主题令牌映射）与 main.css（基础/兜底样式）
├─ scripts/
│  ├─ check-build.mjs         构建产物静态校验
│  └─ install-to-vault.mjs    安全安装脚本（本文件第五节）
├─ tests/                     Vitest 单测与 fixtures（fushi.md / lianai.md）
└─ docs/
   ├─ CONTRACTS.md            工程契约：数据模型、接口、持久化安全红线、验收边界
   ├─ environment.md          环境勘察与安装脚本安全设计
   └─ reuse-map.md            桌面版复用勘察
```

- 完整方案：`../docs/08-Obsidian插件_20261225/Obsidian设定插件完整方案_20261225.md`
- 工程契约（数据模型 / 模块接口 / 安全红线 / 验证边界）：`docs/CONTRACTS.md`
- 环境与安装约束：`docs/environment.md`；桌面版复用勘察：`docs/reuse-map.md`
- 使用前请先阅读[第二节 验证状态](#二验证状态请先读)与[第九节 已知限制与未验证项](#九已知限制与未验证项)。
