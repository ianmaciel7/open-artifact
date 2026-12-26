# Page（自由页面）

[English](page.md) · [所有 Artifact 类型](../artifact-types.zh-CN.md)

**Page** 是一张自由的 HTML 页面：Agent 自己写的一份完整文档，存成 Artifact 文件夹里的 `index.html`，它要加载的文件放在旁边。打开后是一张可以直接使用、也可以评论的本地实时页面。适合其他类型都不合适的小型交互内容：小部件或小工具、计算器、小游戏、解释页，以及能记住大家操作的投票、清单或报名表。

> **什么时候不用 Page：** 演示文稿用 [Slides](slides.zh-CN.md)，需要反复打磨的 UI 设计或落地页用 [Design](design.zh-CN.md)，基于数据的看板用 [Data](data.zh-CN.md)，文档用 [Docs](docs.zh-CN.md)，电子表格用 [Sheets](sheets.zh-CN.md)，动画短片用 [Motion](motion.zh-CN.md)。

## 核心功能

- **整张页面由你决定**：没有模板、框架或构建步骤。页面的 `<title>` 就是 Artifact 的标题。
- **按声明开放运行时能力**：页面通过 `window.openArtifacts.use("db")`（`window.claude` 是同一个对象，为 claude.ai 写的页面可以照常运行）取得小型共享数据库、文件上传、给访问者保存的文件、当前访问者、打开页面之间的实时消息、评论、你的某个模型来源（`sample`）和你的连接器里的工具（`mcp`）。只开放 Agent 声明过的能力，模型和连接器还要你亲自允许。
- **实时**：`index.html` 或能力声明变化时，所有打开的视图都会重新加载；数据库写入会立即出现在每个视图里。
- **页面文件的版本（在本机）**：每次对页面执行 `Artifact publish`，都会在 `<root>/history/` 里保存一份页面文件的版本（先记下自上个版本以来磁盘上的变化，例如 Agent 自己的修改，再记下这次发布写入的内容；一次发布就是一个版本）。`open-artifacts history <root>` 从新到旧列出这些版本，`open-artifacts history <root> show <n> <path>` 打印某个文件在版本 `n` 时的内容，`open-artifacts history <root> restore <n> [path…]` 把它恢复成一个新版本，因此恢复本身也可以撤销。只保存页面自己的文件：大家通过页面写在 `db/` 下的数据、评论以及文件夹的内部记录都不会被回退。如果恢复无法完成，它会说明原因，并让文件保持原样；如果恢复已经完成，但之后无法删除它的隐藏暂存文件夹，它会以警告说明，并给出该文件夹的位置。页面中无法读取的文件（没有权限、磁盘错误）绝不会被记成已删除：这一版本会被跳过，发布照常完成，在文件能被读取之前恢复会被拒绝。这些版本只留在本机：页面的 zip（下载的和发布时发送的）不包含 `history/`。页面上暂时还没有历史视图，页面自己在浏览器里写入的内容不会被记录，托管站点也不保存页面的版本。
- **评论**：与其他类型一样默认开启：可以评论的人都会看到评论按钮，评论线程保存在页面旁边，由 Agent 回复。声明 `comments: false` 会去掉这个按钮；声明 `comments: true` 还会让页面自己的脚本使用这些线程（`use("comments")`）。在评论模式下（评论按钮或 Alt+C；按 Esc 退出），如果页面没有自己放置锚点，指针下的元素会被框出，旁边显示它的名称和尺寸（`button "Save" · 120×32`）；点击即对它评论，Agent 会收到这个名称，以及元素的选择器、尺寸、点击位置在元素内的比例和视口大小。不在评论模式时，页面自己的点击不受影响。
- **检查模式**：页面获得焦点时按 Alt+I 即可开关，任何页面都可用（按 Esc 退出）。指针下的元素会以蓝框标出，旁边显示它的名称、尺寸以及到父元素各边的距离（`button "Save" · 120×32 · ↑16 ←24 →24 ↓8 to parent`），距离以红色参考线画出，父元素以虚线框出。检查时按 G 可显示或隐藏覆盖视口的布局网格：宽度 1024 px 起为 12 列、24 px 间距和边距，600 px 起为 8 列（16 px），更窄时为 4 列，另有 8 px 基线；角落的说明会写出当前规格。Alt+I 在所有页面上都被保留，无论是否有人在检查：焦点不在文本框内时，页面收不到这个组合键，所以页面自己的快捷键请改用其他键（对可以评论的人，Alt+C 同样被保留，除非页面声明 `comments: false`；对所有者，带 Dev 面板的页面上也是如此）。检查时，页面还会让出 G 和 Esc（在文本框内除外）；页面自行处理的 Esc（调用了 `preventDefault()`）不会结束检查。页面的点击仍归页面自己，不保存任何内容；检查时重新加载的页面会回到检查模式。
- **Dev 面板（未回答的问题，以及所有者的回答和笔记）**：默认关闭，只有制品通过声明 `dev` 才会开启（在 `Artifact` publish 时传 `capabilities: {"dev": true}`；它不是页面的能力，页面本身得不到任何东西）。开启后，制品的所有者会在顶栏中 **Share** 和**聊天**旁边看到 **Dev** 按钮（没有这条顶栏时，按钮在页面外框的角落）。点击后打开停靠在页面旁边的面板：页面会变窄，但不会被遮住（位于右侧，初始宽 420 px）。面板边缘可以拖动，也可以用方向键、Home 和 End 调整，范围为 320 到 1200 px，且不超过窗口宽度的 60%（双击恢复为 420）；面板没有调整外观的按钮：文字和列表会随面板宽度自动调整（常用宽度及以下为 13 px，最大宽度时为 15 px）。宽度、标签页以及是否打开，都会在该浏览器中按制品保存，重新加载页面时保持原样。窗口窄于 760 px 时，面板占满整个宽度并覆盖页面，直到按下 **Ver o app** 或 Esc 关闭；此时重新加载页面，面板不会自动打开。面板顶部的 **Abrir em outra janela** 会把整个面板移到单独的浏览器窗口，方便放在第二块屏幕上：所有标签页都能在那里使用，数据同样实时更新，页面则恢复完整宽度。此时 **Dev** 按钮会换成另一个图标，点击后把该窗口切换到最前面；**Comentar na página** 仍然可用：在该窗口中按下它，再到页面窗口中点击要评论的位置。关闭该窗口，或点击其中的 **Voltar para o lado da página**，面板就会回到页面旁边。该窗口属于打开它的页面：离开或重新加载页面时它会关闭，面板随之回到页面旁边。它的地址是 `about:blank`。无法打开窗口时（浏览器拦截了弹出窗口，或在不打开新窗口的 Open Artifacts Desktop 中），面板会说明情况并留在原处。Dev 面板和聊天窗格一次只打开一个：打开其中一个会关闭另一个，聊天中正在输入的内容在再次打开时仍然保留（已发送的不会保留）。面板列出页面数据库里未回答的问题（`duvidas` 集合中有问题 `q` 且没有 `answer` 的文档；回答指非空白的文本、`true`/`false` 或数字，包括 `0`），按 `order` 排序。每条是一张卡片：问题、代理的把握程度（`conf`：`certo`、`provavel` 或 `chute`）、折叠在 **Ver explicação** 后面的提问原因（`why`），以及并排的选项（`options`），推荐的选项（`rec`）用 *recomendo* 一词标出。`kind` 为 `recado` 的文档是一条消息而不是问题：它的卡片改为三个快捷回答 **Pode seguir**、**Não** 和 **Depois**，没有输入框。问题下方的 **Esperando você** 只读地列出代理等待所有者处理的工作。两者的总数显示在 **Para você** 旁边和 **Dev** 按钮上（面板关闭时也显示）；无法读取的数字不计入。打开它不会写入任何内容。如果制品还声明了 `db`，并且它的规则允许所有者写这个问题，那么每个 `options` 选项都是一个按钮，另有一个输入框用于填写其他回答（**Enviar**，或 Ctrl/⌘+Enter；最多 4000 个字符）：两种方式都只把 `answer` 和 `answeredAt`（服务器时间，毫秒）写入该文档，随后重新读取列表。选中现成的回答后会等待四秒才发送，因为已回答的问题无法重新打开：**Desfazer** 可以撤回，选择另一个会取代它，开始填写其他回答会让它停止。键盘焦点在卡片内时，这四秒不计时，卡片上还会有 **Enviar agora**，可以立即发送。只有当它的 **Desfazer** 仍在视野内时才会自动发送：如果面板被关闭、切换到其他标签页、列表重新读取失败、卡片被滚动出视野，或窗口被隐藏，它就不会发送，而是在卡片中保持选中，并提供 **Enviar**。离开页面不会发送仍在等待的回答。未能写入的回答会在其卡片中说明（即使期间面板已关闭），在重试可能有用时提供 **Tentar de novo**。输入的内容只会通过按钮或快捷键发送。焦点在卡片内时，按 1 到 9 可选择现成的回答。期间已被修改或回答的问题不会被覆盖：面板会说明情况并重新读取列表。其他问题只能查看，需在页面自己的面板里回答。面板有四个标签页，首次打开时显示第一个 **Para você**（上述问题），之后显示上次关闭时所在的标签页。**Comentários** 供所有者查看自己指出的页面问题，也可以继续写：每条评论（文本，最多 4000 个字符；**Enviar comentário**，或 Ctrl/⌘+Enter）成为 `dev_notes` 集合中的一个新文档 `{text, photos, status: "new", createdAt}`。如果制品还声明了 `assets`，每条评论最多可附 10 张图片（PNG、JPEG、GIF 或 WebP，每张不超过 20 MB），可通过 **Adicionar foto**、粘贴或拖放到面板或页面上的输入框添加：发送评论时才上传，`photos` 保存它们的资源 id；没有 `assets` 时面板会说明，文字仍可发送。面板顶部的 **Comentar na página** 在每个标签页都可用（页面没有声明 `comments: true` 时也可按 Alt+C），像在白板上一样直接在页面上写评论：下一次点击（或在获得焦点的元素上按 Enter；Esc 取消）会在该处打开输入框，Enter 发送（Shift+Enter 换行），面板打开期间该处会留有图钉。在发送或放弃之前，页面的链接和按钮不起作用。点击图钉会打开该评论的卡片，显示图片和进展；点击列表中的评论会把页面滚动到对应位置并打开同一张卡片，如果该位置已不存在，卡片会说明。窗口较窄时面板会暂时让开。声明中无需 `comments`，这些也不是页面的评论：只有所有者能看到。`place` 保存元素的选择器 `path`、元素内的点（`x`、`y`，0 到 1）、简短的 `label` 和供代理阅读的 `detail`。所有者无需刷新即可看到每条的进展：*Nova*（新）、*Vista*（已看到）、*Em conserto*（修复中）或 *Consertada*（已修复），以及代理对它的简短理解（**Entendi assim**）和所做的处理（**O que foi feito**）。代理用平常的数据工具把 `status`（`seen`、`fixing` 或 `fixed`）、`understood`、`done` 和 `statusAt` 写入该文档；`fixed` 的笔记会移到折叠的历史记录中。没有声明 `db`，或其规则不允许所有者写 `dev_notes` 时，标签页只显示笔记，并说明为什么没有输入框。无论 `db` 规则怎么写，笔记都只属于所有者：低于所有者级别的人无法通过页面自己的数据库调用读取、新建、修改或删除笔记，在站点上编辑者的代理也不能写入。这不能阻止两种情况：拥有所有者级别的站点管理员，以及所有者打开页面时页面自身的脚本（它以所有者身份运行）。**Andamento** 只读地显示代理的工作：`andamento` 集合中带有 `title` 且 `status` 为 `voce`、`fazendo`、`fila` 或 `feito` 的文档，每条显示 `who` 和 `updatedAt`，点开卡片后显示 `detail`。把面板拉宽后（拖动其边缘；窗口约需 1340 px 或更宽），它是四列看板：**Na fila**、**Fazendo**、**Esperando você**、**Feito**。较窄时，有内容的各组上下排列，**Feito** 默认收起。每组先显示五条（**Feito** 为最近完成的五条），其余点 **Ver mais**。不能拖动卡片：由代理更新自己的工作。标签页还显示代理上次读取所有者留言的时间（`meta/leitura` 文档，`{at, by}`）。服务器只把它给同一位查看者，并遵守同样的 `db` 规则；这个标签页不写入任何内容。**Plano** 把同样的工作和问题显示为一条路径，从已完成到计划中。每张卡片是一个点，带有图标和文字状态：*Feito*（`feito`，仅代表工作状态，并不意味着测试已验证或所有者已批准）、*Dúvida*（`voce`）、*Em execução*（`fazendo`）或 *Planejado*（`fila`）。所有问题都在同一个点 **Perguntas** 中，因为没有文档说明某个问题属于哪张卡片；只要还有未回答的问题，它就是 *Dúvida*；否则显示 *Sem perguntas pendentes*。顶部的 *Atenção · N pontos em aberto* 统计未回答的问题和 `voce` 状态的卡片，为零时不显示。点按一个点会在原处进入它：**Dúvida do agente**（它的未回答问题，用与 **Para você** 相同的卡片和限制回答）、**Respostas registradas**（最近 50 条回答，不代表批准）和 **Rascunho do que o agente entendeu**（卡片的 `detail`）。按 **Voltar** 或 Esc 返回路径，在面板的单独窗口中也一样。两点之间的连线表示顺序，不是依赖关系。一条路径最多显示 200 张卡片：超过时会保留所有已完成的卡片和所有等待所有者的卡片（等待所有者的卡片占满时，至少保留最近完成的一张），优先省去进行中和计划中的卡片，并说明省去了多少张。无论有没有问题，按钮都会出现。打开时焦点移到面板；在面板内按 Esc 关闭，焦点回到按钮。只有所有者能看到它，而且只在制品是私有的时候：编辑者、查看者、评论者、不是该制品所有者的站点管理员、通过分享链接进入的访客和匿名访问者都不会看到这个按钮；只要制品是公开的或通过链接分享（制品自己的链接，或它所在文件夹的链接），任何人都看不到，包括所有者。在这些情况下服务器都会拒绝读取这份列表和写入回答；从声明中去掉 `dev` 会再次关闭面板，页面本身不受影响。本机自己的视图属于所有者，所以会显示面板；页面的快照永远不会显示。如果面板逐页读取时问题发生了变化，它会从头重新读取整个列表，因此不会有问题重复出现或被跳过。面板在打开时被收回，它显示过的内容会被清除，焦点回到页面。面板的文字目前是葡萄牙语。
- **也能放到站点上**：发布到站点（自建 Node 站点或 Cloudflare）的页面，对分享到的每个人都能运行，每人各有一个自己的页面主机；数据库、评论和上传的文件与这台电脑双向同步。

## 使用方法（用户）

```text
/open-artifacts page 一个做菜用的计量单位换算器
/open-artifacts page 一个能记住每个人选择的团队午餐投票
/open-artifacts page 一个用 emoji 卡片的翻牌记忆小游戏
```

也可以直接用自然语言（"做个小工具""做个小游戏"）：不写类型词时，如果其他类型都不合适，Agent 的 quickstart 会推荐 `page`。

### 把 claude.ai 上的网页搬过来

Claude 在 claude.ai 上不按类型做出的网页（HTML 作品）是一个自成一体的文档，所以 Open Artifacts 能在本机把它复制成一个 page 作品。先在 claude.ai 上把网页分享给任何拿到链接的人，再从它的 Share 菜单复制链接（`https://claude.ai/artifact/<id>`）。然后把链接贴给你的 Agent（“导入这个：https://claude.ai/artifact/…”），或者运行：

```bash
open-artifacts import https://claude.ai/artifact/<id>                      # 放进你的 Open Artifacts 文件夹
open-artifacts import https://claude.ai/artifact/<id> --folder ./quiz      # 放进你指定的文件夹
```

不用 Agent 的话，把链接粘贴到首页 **+** 菜单里的**从链接导入…**（`open-artifacts open`；Open Artifacts Desktop 里在标签栏的 **+** 菜单里，或者用**文件 > 从链接导入…**），再点**复制一份**：副本放进你的 Open Artifacts 文件夹并打开。有东西没带过来时，对话框会在打开副本之前先说明是什么，点**打开**再打开它。别的类型的 claude.ai 作品会在对话框里被拒绝，对话框也会说明 Claude 文档、表格、白板和数据看板该怎么搬过来。

- 副本是这台电脑上的一个新 page 作品，按网页的 `<title>` 命名（没有标题时叫 `claude-page`）；交给 Agent 做的话，它会为你打开。改它不会改动 claude.ai 上的任何东西。
- 网页必须公开分享，也就是分享给任何拿到链接的人；否则副本会被拒绝（`not_found`）。请它的所有者这样分享一下。
- 搬过来的：claude.ai 提供的那份文档，作为副本的 `index.html`，但去掉了 claude.ai 塞进去的运行时（紧跟在 `<head>` 后面、从 `<!-- frame-runtime -->` 到 `<!-- /frame-runtime -->` 的那一段）。网页自己没写 `<head>` 时，保留 claude.ai 给它包上的那个。它从 claude.ai 上传素材里加载的图片和文件（`/_blob/<id>`）会变成副本自己的上传；claude.ai 上已经没有的会被略过，答复里会写明是哪个。在这里，网页用的是这台电脑的运行时：`window.claude` 和 `window.openArtifacts` 是同一个对象。
- 不搬的：网页在 claude.ai 上声明的能力、它存在那里的数据，以及评论。调用 `use()` 的网页，在这里声明能力之前，每个能力拿到的都是 `null`：答复会用一条说明讲清楚，由 Agent 声明网页需要的能力（见 [`capabilities` 参数](#capabilities-参数)）。
- claude.ai 通过它的运行时提供给网页的字体不会带过来：用这些字体的文字会换成别的字体显示。
- 能这样复制的有网页、[设计画布](design.zh-CN.md#把-claudeai-上的设计搬过来)、[幻灯片](slides.zh-CN.md#把-claudeai-上的幻灯片搬过来)和[设计系统](design-system.zh-CN.md#把-claudeai-上的设计系统搬过来)。Claude 文档、表格、白板和数据看板会被拒绝（`unsupported`）：它们的内容留在 claude.ai 上，链接分享出来的只是 Claude 的编辑器。答复会说明改用什么办法搬过来（见 [Docs](docs.zh-CN.md)、[Sheets](sheets.zh-CN.md)、[Whiteboard](whiteboard.zh-CN.md)、[Data](data.zh-CN.md)）。别的作品也会被拒绝，答复会说明它是什么。
- `https://claude.ai/code/artifact/<id>` 和网页的内容地址（`https://<uuid>.frame.claudeusercontent.com/…`）也可以；`#` 后面和 `?` 后面的部分会被忽略。
- 不会发出你的任何东西：不用登录，不带 cookie。任何一步失败都不会写下任何东西。claude.ai 要求做只有浏览器才能通过的验证时，这次就复制不了（`download_failed`），过一会儿再试。

## 使用方法（Agent）

- **类型 ID**：`page`（`type_url: "open-artifacts://type/page"`）
<a id="任务"></a>
- **任务**：任何类型的作品都有自己的任务，编号为 `T-1`、`T-2`……，每个有标题、状态（`aberta` 未开始、`fazendo` 进行中、`feita` 已完成）、创建者和历史。Agent 在改动作品之前先开一个任务，工作时在上面评论，做完就结束它，都用 `ArtifactComments`（`task_create`、`task_comment`、`task_finish`、`task_reopen`、`task_list`）；Agent 的第一条评论会把任务从 `aberta` 变成 `fazendo`。
  - 历史由服务器写，和改动在同一次写入里，带有之前和之后的状态。没有任何工具或页面能修改或删除其中一条，发布和同步也不能写这个文件。能直接改动存放作品的那台电脑上的文件的人，仍然可以在那里改它。
  - 每条历史都写明服务器所知的操作者：所有者、其他人，或某个 Agent 连接以及它属于谁。Agent 自称的名字（`as`）只是旁边的一个标签，不会取代前者。
  - 能编辑作品的人可以改任务；能评论的人可以读；其他人什么也得不到。给别人的副本和归档不带任务。
  - 在 Dev 面板（`dev`）里，**Andamento** 顶部列出它们：**Nova tarefa** 新建，点开任务可以看到历史，**Comentar**、**Concluir**、**Reabrir** 对它操作，**Feitas** 收起已完成的。没有这个面板的作品目前只能通过工具使用任务。
  - 已发布的作品，任务由站点保存：已连接电脑上的 Agent 写到站点上，本机自己的视图只显示它们。第一次发布会把作品已有的任务一起带上。
- **存储方式**：文件夹本身。`<root>/index.html` 是页面，旁边的其他文件按相对地址提供。`<root>/db/` 是数据库（每个文档一个 JSON 文件），`<root>/_blobs/` 是上传的文件，`<root>/comments.json` 是评论，`<root>/_tasks.json` 是[任务](#任务)。声明的能力保存在 Artifact 记录和 `<root>/.artifact.json` 里。
- **运行方式**：由 `frame-host` 以页面模式提供，每个 Artifact 有自己的源（`<id>.frame.localhost`）。类型文件夹里没有 `index.html`，清单中写的是 `openArtifacts.style: "page"`。
- **来自 claude.ai**：claude.ai 上公开分享的网页，用 `Artifact {action: "import", source: "https://claude.ai/artifact/<id>"}` 就能变成一个 page 作品，不声明任何能力。结果的 `notes` 说网页要用能力时，声明它用到的那些（`Artifact {action: "publish", url, capabilities: {…}}`）；有素材没搬过来时，`notes` 也会写明（见[把 claude.ai 上的网页搬过来](#把-claudeai-上的网页搬过来)）。

### 工作流与命令

| 任务 | 守护进程下（MCP 工具） |
| --- | --- |
| 创建并声明能力 | `Artifact {action: "publish", type_url: "open-artifacts://type/page", title, capabilities: {"db": true}, open: "after_first_write"}` |
| 写页面 | 用文件工具写入 `root`，或 `Artifact {action: "publish", url, files: {"index.html": "…"}}` |
| 修改能力声明 | `Artifact {action: "publish", url, capabilities: {…}}`（可以不带 files） |
| 读写数据库 | `ArtifactData {action: "list" \| "get" \| "set" \| "batch", url, …}` |
| 看一眼页面 | `Artifact {action: "call", url, name: "snapshot", args: {width?, height?, scheme?}}` |
| 回复评论 | `ArtifactComments` |

Page 没有独立的类型 CLI：页面需要守护进程来提供。

### `capabilities` 参数

| 传入 | 含义 |
| --- | --- |
| 不传 | 保留当前声明。 |
| `{}` | 不声明任何能力：只剩 `artifact` 和 `permissions`。仍然可以评论。 |
| `{"comments": false}` | 这个页面没有评论按钮。 |
| `{"db": true, "assets": {}}` | 从此以后的完整能力集合（替换之前的声明）。 |

`capabilities` 只适用于 page 类型的 Artifact，其他类型会返回 `invalid_argument`。值为 `true` 或一个选项对象（`false` 表示不声明；`comments: false` 还会去掉评论按钮）。`publish` 的结果会在 `capabilities` 中回显声明，并在 `notes` 中指出在本机只会返回错误的能力（`tts`、`paste`，以及只写了 `true` 的 `mcp`）、本机没有配置的已声明连接器，或不存在的能力。

本机提供的能力：`db`、`artifact`、`assets`、`downloads`、`comments`、`user`、`room`、`permissions`、`network`、`sample`、`mcp`。声明 `sample` 后，`await sample(prompt)` 请用户的某个模型来源写一段内容；用户要先在第一次调用弹出的对话框里允许这个页面，在此之前调用会以 `not_granted` 拒绝。`{"sample": {"images": true}}` 还允许调用带上图片，页面这一侧会先把图片缩小再发出。`permissions.state('sample')` 告诉页面能否不经询问直接调用，`permissions.request('sample')` 在调用前先询问，`permissions.manage()` 打开用户的 AI 模型面板；面板里同一分钟、同一错误码的拒绝合成一行，显示 ×N。写的时候仍能读文件的 Agent 应用命令行（Codex、Cursor）一次只能允许给一个页面，也从不默认选它。在站点上，`sample` 用的是看的人自己的 key：在同一个对话框里添加，存在他的浏览器里；设了 `OA_SAMPLE=off` 的站点返回 `tools_unavailable`（见[放到站点上](../hosting.zh-CN.md#调用模型的页面和编辑器)）。按工具逐个声明 `mcp` 后（`{"mcp": {"servers": [{"server": "github", "tools": ["search_issues"]}]}}`，Agent 应用借出的连接器写成 `host:<name>`），`mcp.callTool(server, tool, input)` 调用你配置的连接器里的工具；还有 `listTools`、`describeTool`、`watchTool`（定时轮询，从不询问）和 `invalidate`，只读工具的结果可以在当前视图里缓存。每个连接器在第一次调用时由你允许，只对这个作品有效；对话框会列出页面声明的工具。连接器没有标成只读的工具，每次调用都要你看过完整参数和它的大小后确认（只这一次、总是允许这个工具，或允许所有声明的工具）；参数超过 64 KB 的调用不弹对话框，直接以 `bad_request` 拒绝。一个作品同时只开一个确认框。焦点默认在“不允许”上，拒绝时调用以 `not_granted` 失败；点了“不允许”后的 30 秒内，同一个工具再调用会直接拒绝，不再询问。一个作品同时最多跑 4 个连接器调用，另有 16 个排队，每小时最多 3600 次；超出时以 `rate_limited` 拒绝。这时面板改名为 **AI 模型和连接器**：列出页面可以用的连接器和调用次数（从不记录参数或结果），并提供 **停止允许**。`permissions.state('mcp:<server>')` 不询问就能告诉页面结果。站点上不提供连接器，每次调用都以 `server_not_connected` 失败。声明 `network` 后，`await network.origins()` 返回宿主允许该类型访问的外部源，内置 page 类型返回空数组。数据库快照只读，同一监听器连续收到的快照会复用内容未变的文档对象。每个能力的用法见 `artifact-types/page/artifact-type/reference/capabilities.md`，旁边附有 TypeScript 声明。

### 在站点上

站点运行页面时（它的 Link `hello` 带 `features.pages`），页面可以发布过去：`open-artifacts publish <id>`、自动发布，或者在
用户允许 Agent 发布时用 `Artifact share {cloud}`。旧版站点、或单域名模式（`OA_CONTENT_SAME_SITE`）的站点会以 `unsupported`
拒绝，页面留在本机。Cloudflare 站点和 Node 站点一样运行页面（见 [Page 作品](../hosting-cloudflare.zh-CN.md#page-作品)）。

- **在哪里运行**：作品的内容主机提供内层外壳（`art-<id>.<内容域名>/page/<页面令牌>/`），内层外壳再把页面放在这个访问者自己的
  页面主机 `art-<id>--<opaque>.<内容域名>` 上。页面主机只读地提供页面的文件；所有写入和能力调用都经过内层外壳。
- **权限级别**：查看者只读；评论者还能评论；编辑者还能写数据库和页面文件（frame 级别 `admin`）；所有者什么都能做。`db` 规则
  和本机一样生效。访客会标记为访客；页面能知道的名字和邮箱只限 `user` 声明允许的范围。
- **同步什么**：`index.html` 和旁边的文件、`db/`、`comments.json`、`_blobs/`，双向同步。能力声明单独同步：在本机改的会推到
  站点，所有者在站点上改的（站点的 MCP，只有所有者能改）会同步回来；打开的页面会按新声明重新加载。
- **网络**：由站点的 `OA_PAGE_NETWORK` 统一决定：`self`（默认）只能访问页面自己的源；`https` 还能访问任意 https 源，这时
  `network.origins()` 返回 `["https:"]`。`OA_PAGE_CDN_ORIGINS` 列出还可以加载脚本、样式表和字体的 CDN 源（默认不设）。
  在这台电脑上，内置 page 类型不按这套策略运行，所以从 CDN 加载的页面在本机能用，到站点上不一定能用。
- **站点上没有的**：快照（图片）和其他类型一样，在这台电脑上从工作副本生成。连接站点 MCP 的 agent 得到的是一个地址，用自己的浏览器打开（[见下文](#在站点上给地址不给图片)）。

### Agent 须知

1. 写成一份自包含的文档：CSS 和脚本内联，或放在旁边的文件里；CDN 可能加载不到。
   写入页面的任何 `.html` 文件时，返回的 `notes` 会按源列出它从其他站点加载的脚本、ES 模块（包括 import map 和内联
   `import`）和样式表，以及没有确切版本的地址（`@latest`、只有主版本号、没有版本）：固定为 `name@1.2.3`，或者把许可允许分发的副本放在页面旁边。
   地址只显示源和路径（不含查询参数、片段或用户信息）。在站点上，托管 MCP 的写入也返回同样的 notes，并列出站点允许的 CDN（`OA_PAGE_CDN_ORIGINS`）
   以及 HTML 从中加载、却不在其中的源。不在列表中的 HTTPS 源只有在页面可以访问任何 HTTPS 源时（`OA_PAGE_NETWORK=https`）才会在那里加载；
   普通的 `http://` 源在站点上无论如何都不可用，notes 也会这样说明。站点的 notes 每个文件最多只读取前 1 MB。这些 notes 只是把 HTML 当作文本读取得出的保守提示，不是完整性检查：确切版本号不能证明
   服务器返回的字节（`integrity` 哈希才能），代码在运行时加载的内容、CSS `@import`、字体和图片也不会被看到。
2. 写上 `<title>`。
3. 用 `await window.openArtifacts.use(name)` 获取每个能力，并处理返回 `null` 的情况。
4. 需要长期保存或共享的状态放在 `db`，不要放在 `localStorage`。
5. 不要自己写 `.artifact.json`、`db/`、`history/`、`comments.json` 或以 `.`、`_` 开头的文件。
6. 页面里调用 `artifact.publish(html)` 时，只有在该视图加载后没有别人改过页面才会替换 `index.html`（否则返回 `conflict`）；之后所有视图都会重新加载。页面把自己的 `outerHTML` 发回来时，服务端注入 `<head>` 的运行时不会写进文件。
7. 要做设计：页面没有任何默认样式。写页面前先读类型自带的 `artifact-type/reference/design.md`（从主题和真实内容出发，颜色和字体写成 token 并配一套深色值，用系统字体或放在页面旁的字体文件，360px 宽也能用，加载完就是完整的，加载中和空状态都要设计）；画图示前读 `diagrams.md`，画图表前读 `charts.md`。
8. 交付前看一眼：`Artifact {action: "call", url, name: "snapshot", args: {width: 400, height: 900, scheme: "dark"}}` 返回页面的一张 PNG 的路径（见下文）；再读一次页面存下的数据，`name: "info"` 可以列出它的文件和能力声明。

### 页面截图（`snapshot`）

`Artifact {action: "call", url, name: "snapshot", args?}` 在本机用无头 Chrome 把页面画出来，返回 `{image, width, height, scheme, bytes, outline, problems, note}`；`image` 是 `<root>/_agent/snapshots/` 下一张 PNG 的路径（保留最近 20 张）。`outline` 列出这个视口里页面的主要部分（页眉、区块、标题、表格、表单、图片、按钮），每项带位置、大小、字体样式和文字；`problems` 列出人会看到的毛病：脚本错误、页面能横向滚动、文字被所在的框截掉。页面外壳没有回答时两项都不给。所有页面型类型的作品都有这个动作，包括你自己做的类型。

| 参数 | 取值 | 默认 |
| --- | --- | --- |
| `width` | 320 到 3840 | 1440 |
| `height` | 240 到 2160 | 900 |
| `scheme` | `light` 或 `dark`（页面的 `prefers-color-scheme`） | `light` |

- **只读。** 截图是一个独立的访问者，看到的页面和你看到的一样：能读数据库、文件和评论，所有写入都会被拒绝。加载时就写数据的页面（访问计数、初始化数据），截图里显示的是写入被拒，而你自己打开时看到的是写入成功。
- **别人看不到它。** 它不会出现在其他打开的视图的参与者里，不会让它们重新加载，不会唤醒智能体；截图文件不会被页面访问到，也不会进入归档、副本或同步到站点。
- **不会一直等。** 页面画好后才拍；没有 `index.html` 的作品拍到的是空状态，8 秒内没启动的页面拍到的是“页面未启动”卡片。
- **只在本机。** 需要 Chrome、Chromium 或 Edge（可用 `OPEN_ARTIFACTS_CHROME` 指定）；没有时返回 `unsupported`。发布到站点的页面用本机的工作副本来画；站点不生成图片。

#### 在站点上：给地址，不给图片

连接站点 MCP 的 agent 用同一个调用得到 `{page_url, expires_at, expires_in, width, height, scheme?, read_only, next, shows, note}`。它用自己的浏览器打开 `page_url`，自己设置窗口大小和明暗主题，然后查看。页面没有 `check`：没有浏览器的 agent 读文件、运行 `info`，并说明自己没有看过页面。

| | |
| --- | --- |
| 谁能拿到 | 有 `artifacts.read` 的 agent 连接，而且它的人是页面的所有者或编辑者。查看者和评论者得到 `not_granted`；发布到站点的类型的作品得到 `unsupported`。 |
| 多久有效 | 5 分钟，没有宽限，对这个地址和它加载页面的页面主机都一样。这个人不再是编辑者或所有人被登出时立刻失效；agent 的连接被撤销后 10 秒内失效。 |
| 能读什么 | 只有这一个页面：它的文件、页面知道 id 的上传文件，以及 `view` 访客能读的数据库行。留给 `interact`、`admin`、所有者或某个人的行不会出现。 |
| 页面看到的是谁 | 一个 `view` 级别的匿名访客。不知道是谁要的地址，也不知道还有谁能打开或正打开着页面。 |
| 永远不能 | 写数据库、上传、发布、改名、评论、向房间或 agent 发消息、调用模型或连接器、打开事件流、打开别的作品。 |

拿到地址的人在它失效前都能读到这些内容，所以 agent 不要把它给别人。响应带 `Cache-Control: no-store` 和 `X-Robots-Tag: noindex`。页面自己的脚本和任何查看者打开时一样运行，CSP 和沙盒也相同：在 `OA_PAGE_NETWORK=https` 的站点上，它们可以访问别的网站。

### 设计指引

类型在 `artifact-type/reference/` 里（和 `capabilities.md` 放在一起）带了三份简短的指引，智能体在页面需要时读取：

| 文件 | 内容 |
| --- | --- |
| `design.md` | 这个请求需要多少设计、从主题出发、token 和明暗两套主题、不依赖远程字体的字体方案、一直到手机宽度的布局、首屏以及加载中、空、无法保存三种状态、供人操作的页面、动效、文案、生成页面常见的几种套路、修改已有页面。 |
| `diagrams.md` | 什么时候值得画图、画什么（机制、方案之间的差别、带说明的箭头），以及怎样手写跟随主题的内联 SVG。 |
| `charts.md` | 到底要不要用图表、每种目的对应的形式、统一且诚实的刻度、图形标记、按用途配色并在颜色之外再给一个信号、悬停与无障碍、不依赖远程库的画法。 |

这些都可以直接点名要求（“别那么模板化”“加一张流程图”“按天画出投票数”）。

### 发送评论给智能体

页面可调用 `comments.onSendToAgent(fn)` 注册监听器，按注册顺序执行。返回 `{ handled: true, reply }` 会在页面内完成这次发送。返回 `{ reply }` 会让评论按通常流程交给智能体。所有监听器都未处理时，保留首个有效回复（最多 500 个 UTF-8 字节），空白字符串会跳过。智能体收到的和讨论串里保存的都只是用户原话，页面不能附加内容。

### 在 ES 模块中导入能力

页面模块可以按名称导入能力。声明了数据库后，即可同步构造文档或集合引用。

```js
import db from '/_/openartifacts:db';
import use, { at } from '/_/openartifacts:use';

if (db.available) {
  const doc = db.collection('votes').doc('first');
  const stop = doc.onSnapshot(snapshot => render(snapshot.data()));
  window.addEventListener('pagehide', stop, { once: true });
}
const room = await use('room');
if (room.available) room.on('vote', renderVote);
```

`at(name)` 同步返回一个可复用的引用，默认导出的 `use(name)` 等待 frame 握手后返回同一引用。`available` 表示当前查看者能否使用声明的能力，调用不可用的能力会以 `not_granted` 拒绝。`sample` 是唯一本身就是函数的引用：`import sample from '/_/openartifacts:sample'` 在握手前也可以直接 `await sample(prompt)`（以及 `sample.json(...)`），调用会等到授权后再执行。可以用 `/_/openartifacts:db@0.2.92` 或 `at('db', {contract: '0.2.92'})` 指定契约，版本须与当前宿主提供的一致。页面原有的 `window.openArtifacts.use(name)` 仍返回能力命名空间或 `null`。

改名前写的页面照常工作：`/_/openartifact:<name>` 导入的模块和 `/_/openartifacts:<name>` 是同一个，`window.openArtifact`
和 `window.openArtifacts` 是同一个对象。

TypeScript 页面可以从 `@openartifactsai/server-sdk/frame/imports` 导入 `at` 和默认导出的 `use`。要在浏览器中直接使用这个包名，在页面的模块脚本前加上 import map，让它和页面模块地址指向宿主的同一份实现。

```html
<script type="importmap">
{"imports":{"@openartifactsai/server-sdk/frame/imports":"/_/openartifacts:use"}}
</script>
```

使用 `db.collection()` 等同步方法前先检查 `ref.available`。SDK 类型包含只读数据库快照，以及房间事件中可能为 `null` 的发送者身份。将注入的运行时传给页面组件时，可以从 `@openartifactsai/server-sdk/frame/page-api` 导入 `FramePageRuntime` 类型。


### 实验性的局部草稿预览

开发中的静态草稿宿主（#389）仅接受具有显式唯一目标 ID 的惰性 body 片段。它在禁用脚本和网络的独立 iframe 中预览叶子文本和十六进制颜色，不保存或重新加载正式作品。不支持的标记和外部依赖将被拒绝。正常发布、截图、权限及版本契约不变；目前尚未向用户或 MCP 开放草稿动作。
