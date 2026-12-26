# Design System（设计系统）

[English](design-system.md) · [所有 Artifact 类型](../artifact-types.zh-CN.md)

**Design System** 将品牌规范、前端代码库、设计稿或品牌素材整理成一套结构化、可浏览、可编辑的本地**品牌手册**，同时作为唯一事实来源，供 **Design**、**Slides**、**Data** 和 **Motion** 作品直接安装复用。

> **什么时候不用 Design System：** 不适合做一次性页面草图或自由排版的 HTML 样式指南（请用 [Design](design.zh-CN.md)）。

## 核心功能

- **多主题设计令牌（Tokens）与对比度检查**：在 `project/tokens.json` 中统一管理 `color`（支持 Light/Dark 等多主题并自动检查 WCAG 对比度）、`type`（字体文件、字体栈、文字样式分组）、`spacing`、`radius`、`shadow` 以及自定义令牌族（`opacity`、`zIndex`、`motion` 等）。
- **活的品牌手册**：支持 `project/README.md` 与最多 24 篇额外 Markdown 规范章节，顶部配有可视化封面（`components/Cover/preview.html`）。
- **实时组件预览与 Props 文档**：通过 `components/<Comp>/preview.html`、组件指南 `README.md` 和 TypeScript 类型文件 `<Comp>.d.ts` 展示真实可交互组件及属性表，底层加载本地组件包（`components/bundle.js` + `bundle.css`）。实时调整 Props 时若组件抛出错误，预览会显示该错误；换用下一组 Props 即可重新渲染，已被替换的 Props 产生的错误不会显示。普通的 Props 修改会保留组件自身的状态。组件包没有导出该组件时，预览不渲染，而是说明原因：`window.<namespace>` 未设置、其中没有该组件（并列出已有的名称），或导出的不是 React 组件（例如一个字符串，否则会被渲染成普通 HTML 元素）。
- **品牌素材库分组管理**：在 `project/assets/<Group>/` 下按组整理 Logo、图标、插图、视频和 PDF，支持自定义网格平铺大小（`xl` 到 `xs`）。
- **自动生成派生文件**：每次保存（或运行 `open-artifacts generate`）都会自动根据 `tokens.json` 重新生成 `tokens.css`、`manifest.json`、`api/` 卡片和 README 使用说明块，保持单一事实来源。`tokens.json` 无法解析时，`tokens.css`、`api/tokens.md` 和 README 保持描述上一次可解析的令牌（`generate` 会说明原因并以 1 退出）。
- **从真实来源提取**：支持直接从前端代码仓库、设计工具导出文件或品牌资产目录提取精确令牌、字体和组件，也可从零快速起步。
- **跨作品安装复用**：其他作品（`design`、`slides`、`data`、`motion`）安装该设计系统后，编辑器的颜色/文字选择器、字体与组件都会与品牌保持同步。

## 用户怎么用

### 创建设计系统
```text
/open-artifacts design-system 从 ./src 提取我们的品牌令牌、字体和 React 组件库
/open-artifacts design-system 基于这些 Logo 和视觉规范为 Acme 创建一套品牌手册
```

不经 Agent：在首页点 **设计系统**（Design System）图块，会从空白开始并直接打开。欢迎页上的「Start by hand」会带你到各个分区，自己添加颜色、字体、间距和素材。

### 浏览、编辑与跨作品复用
- **键盘导航**：在导航列表中选中分区后按 Enter，将焦点移到该分区。在导航或内容中，可按 Control+F6（Mac 为 Command+F6）在当前分区和对应导航项之间切换。
- **搜索**：在导航的搜索框中输入（Ctrl+K，Mac 为 Command+K），可查找令牌、文字样式、组件、品牌手册分区、素材和文件。组件可按名称、所在分组（包括 **Components** 和 **Pages**）、摘要、卡片副标题，以及其类型声明中的 Props 和变体查找；通过 Prop 找到的结果会注明是哪一个（`Components · variant: ghost`）。名称与输入完全一致的结果排在最前，其次是名称包含输入内容的结果，最后是仅在说明中提到它的条目。最多列出 80 条结果；超出时会显示共匹配了多少条。按 Enter 打开第一条结果，或用方向键选择；用键盘选中结果后会打开其所在分区并将焦点移入。
- **组件分组**：组件（Components）视图按 `<!-- @dsCard group="…" -->` 分组（未标记的组件归入 **Components**，页面归入 **Pages**）。有多个分组时，点分组标题即可收起或展开（Enter/空格，或 ←/→）。导航里 **Components** 旁的箭头会列出各分组、数量和组件，并提供 **Expand all** 和 **Collapse all**（只有一个分组时不显示这两项，该分组也不会收起）；选中某一项会滚动到它，搜索结果位于收起的分组时会自动展开。该状态按作品记在当前浏览器中。
- **选中的组件**：点击组件卡片或其在导航中的条目即可选中它（用于 **Send to agent** 和 **Ask agent**）。组件以名称识别，因此一旦有更改将其重命名或删除，选中状态就会立即清除，**Send to agent** 以及告知 Agent 你正在查看的内容也不再提到它。它不会转移到其他组件，即使名称相近，或之后以旧名称新增的组件也不会。将它移到其他分组时仍保持选中。由于名称是唯一的识别依据，若同一次更改在删除该组件的同时把它的名称给了另一个组件（例如同时把 `Button` 改名、把 `Toggle` 改名为 `Button`），则无法与“没有变化”区分：选中状态会保留，指向现在使用该名称的组件。
- **实时调整令牌**：在页面中直接修改颜色（支持 hex/oklch 等）、查看明暗主题对比度、调整字号和间距，或拖入新的品牌素材。页面无法保留的颜色或阴影值（不是颜色、引用不存在的令牌或令牌自身，或形成循环引用；阴影则是未通过页面纯文本值检查的内容，例如含有 `var()` 的值）不会被保存，即使 `tokens.json` 中已有该值也是如此：页面会说明原因，`tokens.json` 保持不变。阴影只按文本检查，因此浏览器无法绘制的阴影仍可能被保存。间距、圆角及其他刻度值同理：页面会连同令牌一起丢弃的值不会被保存，页面会说明该类别接受什么值（间距和圆角必须是长度，例如 `16px` 或 `1.5rem`，或 `0`；圆角也可以是 `full`；其他刻度值必须是数字或纯文本；任何刻度值都不能使用 `var()` 或 `url()`）。被拒绝或为空的值不会留在输入框中：输入框会重新显示已保存的值。
- **组件摘要**：组件的摘要（显示在“组件”中的卡片上、搜索结果里以及 `manifest.json` 中）取自其 `README.md` 正文的第一句。标题、front matter、注释、代码块（围栏式，或以四个空格或一个制表符缩进）、表格（有无首尾竖线均可）、只含图片的行以及链接引用定义（`[guide]: https://…`）会被跳过，链接只显示其文字（引用式链接、地址中含括号的链接也是如此），图片不计入，反引号中的代码保留原样（`<Button>` 仍为 `<Button>`），因此 `## Usage` 或链接地址不会出现在摘要里。
- **“完成设置”会先确认**：在关闭了编辑的系统上（`editing: "off"`），所有者点击 **完成设置（Finish setting up）** 时，页面会先说明：这会请 Agent 重新整理文件，撤销无法还原；系统自带的导航或交互页面可能无法恢复原样；若要保留副本，请先复制该设计系统。点“取消”则不会发送任何内容。一次确认只发送一次请求：请求发送途中按钮显示“Sending…”，对话框不会再次打开；若发送失败，按钮恢复，只有再次确认才会重新发送。确认的那一刻，页面会再次检查查看者仍是所有者、已连接 Agent、编辑仍处于关闭状态且编辑权限未被收回，否则不发送任何内容。
- **撤销自己的编辑**：编辑会自动保存。撤销（Mac 上 Command+Z，其他系统 Control+Z）和重做（Shift+Command+Z 或 Control+Y）只还原你自己的步骤：之后 Agent 或其他查看者做出的修改会保留。若该修改与这一步改的是同一个令牌、键或同几行，则不做任何更改，页面会提示原因。对同一字段的连续快速编辑算作一步；撤销之后做出的编辑总是单独的一步。
- **保存失败时**：页面会保留你的编辑并再次尝试保存，每次等待的时间更长。在 Open Artifacts 应用中，顶栏会显示正在重新连接；标题菜单中的 **立即保存**（Save now）会立即保存（若已有保存正在进行，则在它结束后保存）。在这次保存等待或进行期间再次选择它，不会另外增加保存。即使失败的保存只包含页面自行生成的文件（如 `tokens.css`），也可以使用它。
- **在文件视图中编辑文本表格**：扩展名为 `.csv` 或 `.tsv`（不区分大小写）的项目文件会在现有的纯文本编辑器中打开，并遵守原有的编辑权限。这不会打开电子表格网格，也不会转换文件格式。
- **在其他作品中复用**：创建幻灯片、界面设计、数据看板或动画时，只需告诉 Agent“使用我们的 Acme 设计系统”。
- **哪个设计系统生效**：幻灯片、界面设计、数据看板或动画中安装的每个设计系统都会生效。在界面设计中，“主题”标签的 **Design system for the agent** 选择器可以指定某个设计系统，或“**不使用设计系统**”（No design system），供智能体使用（见[界面设计](design.zh-CN.md)）；它只告诉智能体，编辑器中所有已安装的设计系统仍然生效。幻灯片、数据看板和动画目前还没有选择器。选择按这台设备上的浏览器配置文件（browser profile）保存，每个作品分开保存，不会发送到服务器：使用同一个浏览器配置文件的任何人都会看到同一个选择，换一台设备或换一个浏览器配置文件则从默认设置开始。如果所选设计系统已不再安装在该作品中，会回到默认设置并忘掉这个选择，之后重新安装它也不会恢复。如果浏览器无法保存选择（存储空间已满或被阻止），在关闭页面之前这个选择仍然有效，但不会在重新加载后保留。
- **与代码同步**：若系统标记为代码同步模式（`"editing": "code"`），请修改源代码后让 Agent 重新同步（或点击 **Resync from code**）。Agent 会告诉你上次读取的是哪个仓库，询问这次要读取哪个，并在运行仓库的安装或构建之前单独征得你的同意。
- **较新版本的系统保持原样**：若设计系统的索引版本高于当前 Open Artifacts 能读取的版本（`v` 大于 3），页面以只读方式打开，`open-artifacts check` 将其报告为错误，`open-artifacts generate` 不做任何修改。请先更新 Open Artifacts 再编辑。
- **页面打开期间失去编辑权限**：主机因为你已不能编辑这个设计系统而拒绝保存时，页面会变为只读，并说明上次保存之后的改动没有保存；在重新打开页面之前，它一直保持只读。之后索引又允许编辑（例如 Agent 先关闭再打开 `editing`）也不会恢复编辑权限；保存被拒绝时若正打开或正在查看某个早期版本，离开该版本后页面同样保持只读。在本机上，每次保存都会重新确认该设计系统是否仍可写入：若页面打开期间它变为只读（由更新版本的 Open Artifacts 写入），下一次保存会立即被拒绝，所有者和编辑者都是如此。若当时无法得到答复，保存同样会被拒绝，不会保存任何内容（`503 unavailable`，稍后再试）；页面打开后守护进程已答复过、之后却找不到该设计系统时，或在尚未答复前另一项检查仍在进行中却返回“未找到”时（因此两次重叠的 CLI 检查可能短暂返回 `503`，顺序重试即可），同样如此；多个答复交错时，以最新的一次为准，即使最新的一次未能得到答复。读取不受影响；仅由命令行提供、没有 Open Artifacts 守护进程的设计系统，保存方式与以前相同。
- **每个素材路径只对应一个上传**：若 `design-system.json` 中有多条上传记录指向同一素材路径（同一分组的两个条目，或分组记录与 `blobs` 记录），且上传 id 不同，`open-artifacts check` 会将其报告为错误，而不是悄悄选用其中一条。在只保留一条记录之前，页面、`manifest.json` 和实际提供的文件都使用素材视图列出的第一条记录。指向同一上传的多条记录没有问题；`project/` 下该路径上的文件始终优先。
- **下载原始文件**：由 Open Artifacts 替你保存下载时（所有者，在你自己的电脑上），以文件形式保存在 `project/assets/` 下的素材只会按页面为它列出的字节（其 SHA-256）保存。若该文件在页面列出之后被改过，则不会保存任何内容，并有提示说明；等它同步后再试一次即可。
- **先看移除会影响什么**：移除素材前，“移除”对话框会列出仍引用它的文件（品牌手册、组件预览以及页面已读取的其他文件；索引和自动生成的文件不计在内），让你知道哪些引用会失效。以下写法都算作引用：素材的路径（`assets/Logos/mark.svg`，位于句末也算）、相对于该文件所在文件夹的路径（`assets/Logos/README.md` 中的 `mark.svg`）；原样书写或按页面构造 URL 的方式编码（`A&B.svg` 写作 `A%26B.svg`）都算。上传素材的 `/_blob/<id>` 地址不会列出：移除素材只会删掉它的记录，该地址仍然可用（删除上传文件本身是另一步操作，只要还有文件引用它就会被拒绝）。解析后指向其他文件的路径不算（`assets/Other/assets/Logos/mark.svg`、`mark.svgé`），完整 URL 只有页面自己的 `…/project/<路径>` 形式才算。在代码中拼接出来的路径，或省略了部分文件夹的路径，不会被找到。
- **评论迭代**：在令牌、组件或规范段落上留评论并点击 **Send to agent**。
- **选择字体**：在排版（Typography）分区中，字体选择器会列出设计系统的字体、本机已安装的字体和 Google Fonts 目录。如果目录无法加载，选择器会显示错误和**重试**（Retry）按钮；设计系统字体和已安装字体仍可选择，当前字体不会更改。 离线时未能加载的字体预览，可以在重新打开选择器时再次尝试加载。令牌中使用的 Google 字体族若样式表加载失败（例如离线时），不会被视为已加载：下一次令牌变更时会重新查找该字体族，并在页面和组件预览中再次链接。不会自动反复重试。
- **上传字体文件**：在排版分区上传、或拖到欢迎页上的字体，会先读取文件内容再添加。浏览器无法加载的文件（已损坏、不完整、存成 `.woff2` 的 HTML 错误页、ZIP 压缩包）不会被添加，并会提示原因。授权标志（OpenType `OS/2` 表的 `fsType`）禁止嵌入的字体也不会被添加，因为设计系统会把字体提供给使用它的每个页面和导出。TrueType、OpenType 和 WOFF 文件（无论是否压缩）都会读取这些标志，WOFF2 文件则不会：WOFF2 字体的授权仍为“未知”，所以添加之前，页面会请你确认它的授权允许你使用并嵌入它。**确认并添加**会以仅创建方式添加它（不会覆盖期间出现的文件），并将你的确认绑定到该文件的精确字节（`tokens.json` 中它的 `type.fonts` 条目同时带有 `"licenseConfirmed": true` 和 `"licenseConfirmedSha256"`）；**不添加**则不会添加，并会按当前文件列表重新校验其余待添加文件，同时提示它的授权未经确认。它的授权仍显示为未知。你的确认只针对问题中列出的文件：如果同一次上传中另一个 WOFF2 文件之后才需要确认（例如问题打开期间，它所重复的字体被删除了），页面也会就那个文件再问你。用不同字节替换 WOFF2 文件会使之前的确认失效，直到你确认新字节为止。重新上传缺失文件并确认时，会把匹配的 `type.fonts` 条目显式重新绑定到新的 SHA-256。把 WOFF2 字体复制进来的智能体也必须先问你：`open-artifacts check` 会把缺少任一字段、仅有旧版 `licenseConfirmed: true` 而无 `licenseConfirmedSha256`、仅有摘要、字节不匹配，或在本地目录检查时无法读取文件头或哈希的 WOFF2 字体报告为错误（页面的 Files 视图及无磁盘读取器的托管检查仍保持静默）。与 `fonts/` 中已有字体内容相同的文件不会以新名字重复添加；扩展名与实际格式不符的字体会以正确的扩展名保存。

### 把 claude.ai 上的设计系统搬过来

在 claude.ai 上做的设计系统，用的就是这个类型自己的格式（`project/design-system.json`、`tokens.json`、`README.md`、`components/`、`assets/`），所以 Open Artifacts 能在本机复制一份。先在 claude.ai 上把设计系统分享给任何拿到链接的人，再从它的 Share 菜单复制链接（`https://claude.ai/artifact/<id>`）。然后把链接贴给你的 Agent（“导入这个：https://claude.ai/artifact/…”），或者运行：

```bash
open-artifacts import https://claude.ai/artifact/<id>                      # 放进你的 Open Artifacts 文件夹
open-artifacts import https://claude.ai/artifact/<id> --folder ./brand     # 放进你指定的文件夹
```

不用 Agent 的话，把链接粘贴到首页 **+** 菜单里的**从链接导入…**（`open-artifacts open`；Open Artifacts Desktop 里在标签栏的 **+** 菜单里，或者用**文件 > 从链接导入…**），再点**复制一份**：副本放进你的 Open Artifacts 文件夹并打开。有素材没带过来时，对话框会在打开副本之前先说明是哪个，点**打开**再打开它。别的类型的 claude.ai 作品会在对话框里被拒绝，对话框也会说明 Claude 文档、表格、白板和数据看板该怎么搬过来。

- 副本是这台电脑上的一个新 design-system 作品，按设计系统的标题命名（没有标题时叫 `claude-design-system`）；交给 Agent 做的话，它会为你打开。改它不会改动 claude.ai 上的任何东西。这里的其他作品可以像安装别的设计系统一样安装它。
- 设计系统必须公开分享，也就是分享给任何拿到链接的人；否则副本会被拒绝（`not_found`）。请它的所有者这样分享一下。
- 搬过来的：设计系统项目里的全部文件（`design-system.json`、`tokens.json`、README 和各规范章节、`components/`、`assets/` 等），以及这些文件里写到的上传素材（比如 `design-system.json` 以上传形式保存的 Logo 和字体），它们会变成副本自己的上传。claude.ai 上已经没有的素材会被略过，答复里会写明是哪个。
- 不搬的：评论、作品存的数据（claude.ai 只给登录的人看）、claude.ai 编辑器自己的文件。
- 能这样复制的有设计系统、[设计画布](design.zh-CN.md#把-claudeai-上的设计搬过来)、[幻灯片](slides.zh-CN.md#把-claudeai-上的幻灯片搬过来)和[网页](page.zh-CN.md#把-claudeai-上的网页搬过来)。Claude 文档、表格、白板和数据看板会被拒绝（`unsupported`）：它们的内容留在 claude.ai 上，链接分享出来的只是 Claude 的编辑器。答复会说明改用什么办法搬过来（见 [Docs](docs.zh-CN.md)、[Sheets](sheets.zh-CN.md)、[Whiteboard](whiteboard.zh-CN.md)、[Data](data.zh-CN.md)）。别的作品也会被拒绝，答复会说明它是什么。
- `https://claude.ai/code/artifact/<id>` 和设计系统的内容地址（`https://<uuid>.frame.claudeusercontent.com/…`）也可以；`#` 后面和 `?` 后面的部分会被忽略。
- 不会发出你的任何东西：不用登录，不带 cookie。任何一步失败都不会写下任何东西。claude.ai 要求做只有浏览器才能通过的验证时，这次就复制不了（`download_failed`），过一会儿再试。

## Agent 怎么用

- **类型 ID**：`design-system`（`type_url: "open-artifacts://type/design-system"`）
- **存储结构**：项目文件位于 `<root>/project/`：
  - `project/design-system.json` — 索引文件（`v: 3`、`layout: "files"`、`createdOnFiles`、`title`、`namespace`、`libraries`、`groups`、`assetGroups`、`lastChange`）。**务必最后再写此文件。**
  - `project/tokens.json` — 列表结构的令牌文件（每个族为 `{"tokens": [{"name","value","usage"}]}`，`type` 使用 `fonts`/`families`/`groups`）。*注意：若输入是 W3C DTCG 键值映射格式，必须先转换为列表结构。*
  - `project/README.md`（及可选 `*.md` 章节）— 品牌手册；不要改动 `<!-- open-artifacts:usage -->` 自动生成块内部。保存时只替换完整的块（开始与结束标记各占一行，且不在代码围栏或缩进代码块内）；缺少结束标记的开始标记之后的文字会原样保留，`check` 会对此给出警告。若 README 中有未闭合的代码围栏，保存时会原样保留 README（否则生成块会落入围栏内），`check` 会一直警告，直到围栏闭合。生成块使用 README 自身的换行符写入（CRLF 的 README 仍保持 CRLF）。已发布系统中没有标记的生成尾部（一条 `---` 分隔线，后接 `## Consuming this system (generated — do not edit)`）只会被移除到第一个未标注为生成内容的 `#` 或 `##` 标题为止，其后的说明会保留。
  - `project/components/<Comp>/` — `preview.html`、`README.md`、`<Comp>.d.ts`，以及 `components/bundle.js`、`bundle.css`、`index.d.ts`、`lib/*.js` 和 `components/Cover/preview.html`。
  - `project/assets/<Group>/<file>` 与 `project/fonts/<file>` — 优先保存为真实文件而非上传项，便于其他作品安装时完整复制。
  - **自动生成文件（禁止手写）**：`tokens.css`、`manifest.json`、`api/*` 卡片。过时的组件或资源组卡片，仅当上一个 `manifest.json` 在 `cards` 中记录了它（上次生成写入的卡片，各附其文本的 SHA-256）且此后未被修改时才会被移除；`api/` 下的其他文件（例如随导入系统带来的说明，即使使用了卡片的名称，如 `api/components/Notes.md` 或 `api/assets/Logos-2.md`；被人编辑过的卡片；`cards` 出现之前的卡片）会保留。索引没有标记时（清理前的旧版系统）不会生成任何内容。
- **来自 claude.ai**：claude.ai 上公开分享的设计系统，用 `Artifact {action: "import", source: "https://claude.ai/artifact/<id>"}` 就能变成一个 design-system 作品；有素材没搬过来时，结果的 `notes` 会写明（见[把 claude.ai 上的设计系统搬过来](#把-claudeai-上的设计系统搬过来)）。

### 常用工作流与命令

| 操作 | daemon 下（MCP 工具） | 独立 CLI（`artifact-types/design-system/scripts/cli.mjs`） |
| --- | --- | --- |
| 创建 | `Artifact {action: "publish", type_url: "open-artifacts://type/design-system", title, open: "after_first_write"}` | `open-artifacts open <root> --type design-system --title "<名称>" --json` |
| 生成派生文件 | `Artifact {action: "call", url, name: "generate"}` | `open-artifacts generate <root>` |
| 上传素材到分组 | `Artifact {action: "call", url, name: "upload", args: {file, group}}` | `open-artifacts upload <root> <file> --group <Group>` |
| 校验 | `Artifact {action: "call", url, name: "check"}` | `open-artifacts check <root>` |

### Agent 关键规则
1. 修改时**只在最后写一次 `project/design-system.json`**，且写入前先重新读取最新版本，避免覆盖用户在页面中新增的改动或素材，并同步更新 `lastChange`。
2. 切勿手写 `tokens.css`、`manifest.json`、`api/*` 等派生文件，交由打开的页面或 `generate` 自动生成。
3. `tokens.json` 中避免使用 `var()`、`calc()`、`color-mix()` 或命名色（如 `red`、`transparent`），否则会被解析器丢弃；务必运行 `check` 检查是否有令牌被丢弃。它还会指出文字样式中未被读取的 `lineHeight`、`fontWeight` 或 `letterSpacing`（例如 `lineHeight: "normal"`）。
4. 从代码库或设计工具导入前，先阅读 `artifact-types/design-system/reference/from-code.md` 或 `from-design-tool.md`。
5. `libraries` 里没有 `file` 的 `react` 或 `react-dom`，只有写成 16 到 18 的精确版本（如 `18.3.1`）时，页面才会从固定版本的 CDN 构建加载。写成版本范围、标签或其他主版本时什么都不加载，`check` 会报错；其他版本的 React 请作为文件放在 `components/lib/` 下。
6. 无法解析为 JavaScript 的 `components/bundle.js`（构建失败或中途停止）会被 `check` 报为错误并给出行号：预览和使用方将加载不到其中任何组件。请在临时文件夹中构建，构建成功后再复制组件包，这样构建失败时会保留上一个可用的组件包。检查只解析组件包，从不运行它。如果解析器因组件包语法以外的原因失败，`check` 会警告无法验证该组件包，而不是让它通过。静态 `import`/`export` 属于单独的“no import or export”错误；动态 `import()` 是允许的，即使单独占一行。

完整格式、封面与组件打包规范见 [artifact-types/design-system/SKILL.md](../../artifact-types/design-system/SKILL.md) 及 `artifact-types/design-system/reference/`。
