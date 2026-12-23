# 分享到网上：daemon 的路由和它调用的服务

[English](share-service.md)

`open-artifacts share` 和 `open-artifacts account`（[把作品分享到网上](../sharing.zh-CN.md)）背后的东西：Shell 或命令行驱动的 daemon 路由、它发出的事件、它保存的内容，以及它调用的分享服务的 HTTP API；还有怎样从分享的复制链接做出副本（`Artifact import`、`open-artifacts import <复制链接>`）。类型在 `packages/protocol/src/share.ts`；客户端在 `packages/daemon/src/web-share*.ts`，副本在 `packages/daemon/src/share-copy.ts`。

## daemon 的路由

每个路由都是 daemon 上的 `/api/open-artifacts.<name>`（`WEB_SHARE_ROUTES`）。它们属于用户本人：

- **谁可以调用：**命令行（daemon 令牌），以及 daemon 自己的 Shell 和主页。来自其他任何源的请求（包括作品页面）一律 `403` 拒绝。
- **agent：**请求带 `X-Open-Artifacts-Agent`（在 agent 会话里运行的命令）时，`webshare.signin`、`.start`、`.update`、`.stop` 和 `.settings` 被拒绝（`403 not_granted`）。没有任何 MCP 工具能到达它们。
- **关闭时：**关闭分享到网上时（`sharing.enabled` 为 false，或它未设置时旧的 `share.enabled` 为 false），除 `.account`、`.status`、`.signout`、`.signin.wait` 和 `.signin.cancel` 外，其余路由都回答 `403 share_disabled`。
- **方法：**`.account`、`.status`、`.facts` 和 `.list` 用 `GET`；其余用 `POST`，正文为 JSON。用错方法回答 `405`。
- **失败**是 `{ code, message, fix?, current? }`。服务的错误码原样透传；它附带的字段（`limit`、`value`、`missing`、`retry_after` 等）放在 `current` 里。
- **日志：**登录、退出、分享、更新、停止和修改设置，每次都写一行 `audit:`，注明是谁请求的。令牌不会出现在任何日志行或回答里。

| 路由 | 请求 | 回答 |
| --- | --- | --- |
| `webshare.account` | `GET [?endpoint=&fresh=1]` | `WebShareAccountView`：`enabled`、`endpoint`、`signedIn`、`user`、`device`、正在等待的 `signIn`；带 `fresh=1` 时还有服务返回的 `limits` 和 `usage`。 |
| `webshare.signin` | `{ endpoint?, browse?, app? }` | `WebShareSignInStart`：`user_code`、`verification_uri`、`verification_uri_complete`、`expires_in`、`opened`。daemon 打开页面（除非 `browse: false`）并轮询；设备码不会离开 daemon。 |
| `webshare.signin.wait` | `{ endpoint?, ms? }` | `{ status: "done", user }` 或 `{ status: "pending" }`；被拒绝（`denied`）或验证码过期（`expired`）作为错误返回。 |
| `webshare.signin.cancel` | `{ endpoint? }` | `{ cancelled }` |
| `webshare.signout` | `{ endpoint? }` | `{ endpoint, signedOut, revoked }`：服务有回应就在那边吊销，本机无论如何都会忘掉。 |
| `webshare.status` | `GET ?id=` | `WebShareStatusView`：本机保存的 `share`（或 `null`）、正在进行或最近一次上传的 `progress`、`auto`（`on`、`next_at`、`last_error`、`code`）。 |
| `webshare.facts` | `GET ?id=` | `WebShareFacts`：会发送的文件数和字节数、`left_out`（历史、评论、Dev 面板笔记、agent、隐藏、无法提供）、`can_share` 及 `refusal`、`viewer`、`limits`、`terms_url`、`privacy_url`。确认界面显示的就是这些。 |
| `webshare.start` | `{ id, allow_copy?, title? }` | 第一个版本提交后的 `WebShareStatusView`。如果作品的分享被下架、之后又被服务恢复，新版本会发到那个分享上（`POST /shares/<id>/contents`），所以链接不变：恢复成 `pending`（文件已经没了）时，它随这个版本上线；恢复成 `live`（文件还在）时，先像 `webshare.refresh` 那样把分享收回来，这次是它的一个新版本（给了 `allow_copy` 就一并发给它）。 |
| `webshare.update` | `{ id }` | 新版本提交后的 `WebShareStatusView`。 |
| `webshare.stop` | `{ id }` | `share: null` 的 `WebShareStatusView`。 |
| `webshare.settings` | `{ id, auto?, allow_copy?, title? }` | `WebShareStatusView`。`auto` 保存在本机；`allow_copy` 和 `title` 发给服务。 |
| `webshare.refresh` | `{ id }` | 带 `remote`（服务那边的分享）的 `WebShareStatusView`。在那边已停止或被移除的分享，本机会忘掉，`ended` 说明它是怎么结束的。对被下架的分享（`ended.status: "removed"`），会再问一次服务：服务在文件没了之后恢复它时，`remote.status` 是 `pending`。本机还记着、服务却答复 `pending` 的分享（这边没有询问时被下架、又在文件没了之后被恢复），在本机也这样结束：`share` 为 `null`，`ended.status` 为 `removed`，`remote.status` 为 `pending`，`webshare.start` 会把文件发到那个分享上。文件还在、恢复成 `live` 时，会把它收回来：按服务的答复重新记下 `share`（链接、版本、标题、复制设置、`visibility`、`live_url`；还是这台电脑最后发的版本时保留那个版本的摘要，否则 `behind` 为 true），`ended` 为 `null`，原来开着的自动更新重新启用。 |
| `webshare.list` | `GET [?all=1&endpoint=]` | `{ endpoint, shares }`：用户的分享，每个带 `artifact`（本机对应的作品，或 `null`）。 |

`id` 是作品 id 或它的 URL。`start`、`update` 和 `stop` 在工作完成后才回答；运行期间的进度以事件发出。

### 事件

在库事件流上（Shell 和主页；适配器收不到）：

| 事件 | 时机 |
| --- | --- |
| `{ type: "webshare/progress", id, progress }` | 上传的每个阶段（`listing`、`uploading`、`committing`、`done`、`failed`），以及发送文件的过程中。 |
| `{ type: "webshare/account" }` | 登录或退出了：重新读取 `webshare.account`。 |

作品的视图（`ArtifactView.webShare`）带 `{ url, updated_at, auto, allow_copy }` 或 `null`。`url` 是读者能打开它的地址：没有自己页面的分享（`visibility: "folder"`，它自己的链接返回 404）给的是它在本机第一个收录它的共享文件夹里的地址。

### 保存的内容

| 位置 | 内容 |
| --- | --- |
| 作品的记录（`share`） | `ArtifactWebShare`：`id`、`url`、`endpoint`、`content_id`、`updated_at`、`allow_copy`、`auto`。 |
| `share-accounts.json`（权限 `0600`） | 按 endpoint：令牌、用户、设备、登录时间。 |
| `share-pending.json` | 还没提交的首次分享：daemon 启动时会在服务那边删除它们。 |
| `share-ended.json`（权限 `0600`） | 按作品记录不是由这台电脑停止的分享（`WebShareStatusView.ended`，加上端点和分享 id；被下架（`removed`）的还记着当时记录里的分享，服务把它恢复上线时用来收回，以及当时因此不再放它的快照文件夹，分享收回后它们重新放进它），直到作品再次分享、停止分享，或分享被收回。 |

## 服务的 API

客户端使用协议 `1`，位于 `<endpoint>/api/v1` 下。正文是 JSON；失败是 `{ "error": { "code", "message", … } }`。除 `meta` 和设备相关调用外，每个调用都带 `Authorization: Bearer <token>`。从不跟随重定向。客户端自己拼出的地址只有一个：管理这个人所有分享的页面 `<endpoint>/account`（**管理所有分享**）。

| 调用 | 作用 |
| --- | --- |
| `GET /meta` | `protocol`、`viewers`（运行时版本）、`types`、`limits`（`share_bytes`、`file_bytes`、`files`）、`share_origin`、`terms_url`、`privacy_url`。一个修订用不低于它运行时版本的最低查看器显示，没有就用最新的；客户端只在 `viewers` 为空时拒绝，服务知道自己的查看器显示不了某个运行时时回答 `viewer_too_new`。 |
| `POST /device/start` | 设备批准：`device_code`、`user_code`、`verification_uri(_complete)`、`expires_in`、`interval`。 |
| `POST /device/token` | 轮询：`200` 带令牌，`428` 等待中，`410` 已过期，`403` 被拒绝。 |
| `GET /me`、`POST /device/revoke` | 账号的限额和用量；让这台电脑退出登录。 |
| `POST /shares` | 新分享及其第一份内容：`201 { share, content }`，包括内容的 `upload_url` 和还需要的文件。 |
| `POST /shares/<id>/contents` | 新版本。sha256 和当前版本相同的文件由服务复制，不再上传。 |
| `PUT <upload_url>/<path>` | 一个文件，带 `x-oa-sha256`。最多同时 6 个；连接断开、服务器失败、`rate_limited`（按 `retry-after` 等待）、`checksum_mismatch` 和超时都会重试。 |
| `PUT …/preview` | 不超过 1 MiB 的 PNG 或 JPEG（只在作品有这两种格式之一的最新缩略图时发送）。 |
| `POST …/commit` | 让这个版本上线。`incomplete` 会列出 `missing` 的文件，补发后再提交一次。 |
| `GET`、`PATCH`、`DELETE /shares/<id>`；`GET /shares[?all=1]` | 读取、修改（`title`、`allow_copy`、`live_url`、`visibility`）、停止、列出。 |
| `POST /folders`、`GET /folders[?all=1]`、`GET`、`PATCH`、`DELETE /folders/<id>`、`PUT /folders/<id>/items` | 共享文件夹：见[共享文件夹](#共享文件夹)。 |

用户在同一站点上把快照换成实时作品、快照页面应跳转过去时，客户端发送 `live_url`（站点实时源上的地址）；换回快照时发送 `null`。早于这个字段的服务回答 `400 invalid_request`：客户端让分享保持原样，并说明它的链接仍显示快照。服务返回的 `live_url` 会和分享一起保存在本机。

清单列出每个文件的 `path`、`size` 和 `sha256`，上传文件还有 `source` 和 `content_type`；它从不包含本机上的路径。上传文件的认法和类型服务器一样：`_blobs/<id>.<ext>`，或旁边有记录文件 `_blobs/<id>.json` 的裸文件 `_blobs/<id>`（`<id>` 是 32 个小写十六进制字符）。它列在 `_blob/<id>`，`source` 是它在文件夹里的路径，`content_type` 是类型服务器提供它时用的媒体类型（小写、不带参数）：`<id>.<ext>` 按扩展名；裸文件用记录里的 `contentType`，但只限白板接受的类型（PNG、JPEG、WebP、GIF、MP4、WebM、QuickTime），其他情况、包括记录读不出来时，都是 `application/octet-stream`。`_blobs/` 里的其他文件（裸上传文件的记录、同一个 id 的第二个文件）列在各自原来的路径上，所以一个 id 在 `_blob/<id>` 上不会有两个文件。以下路径会被拒绝（客户端会把它排除）：为空或超过 512 字节（UTF-8）；以 `/` 开头或结尾；有空的、`.` 或 `..` 段，或以点开头的段；含反斜杠或控制字符；以 `_oa/` 或 `_share/` 开头（不分大小写）。小写并做 Unicode NFC 后相同的两个路径不能同时分享。

## 共享文件夹

这台电脑作品库里的文件夹，可以作为一个链接、连同里面的一切，分享到接收文件夹的服务（它的发现文档声明 `snapshot.folders`；这时 `GET /me` 带 `limits.folders` 和 `usage.folders`）（`folders.share*`，见 [Harness API](harness-api.zh-CN.md#分享文件夹)）。客户端：

1. 把结构里在那里还没有分享的每个作品，用带 `visibility: "folder"` 的 `POST /shares` 上传：它没有自己的页面（页面、复制链接和播放器都回 404），只能在它所在的文件夹里打开。已经在那里分享过的作品原样沿用。作品记录把这个分享存为它的 `share`，带 `visibility: "folder"`，所以更新它和自动更新都和普通分享一样。
2. 发送结构：第一次用 `POST /folders`（`WebFolderCreate`：`title`、`description`、`home`（一个分享 id）、`folders`（每个子文件夹的 `key`，即库文件夹 id，它的 `name` 和父文件夹的 `key`）、`items`（每个作品的 `share` 和它所在文件夹的 `key`）），之后用 `PATCH /folders/<id>`（`title`、`description`、`home`）和 `PUT /folders/<id>/items`（整个结构）。服务已经没有的文件夹（`not_found`，或者不是 live 时的 `conflict`）会重新建。
3. 忘掉服务结束的东西：`PUT …/items` 和 `DELETE /folders/<id>` 回答 `{ folder, revoked }`，即不再在任何 live 文件夹里、又没有自己页面的分享；客户端把它们从作品记录里清掉。

文件夹的链接是 `<share origin>/f/<id>`，里面的作品是 `<share origin>/f/<id>/<share id>`。保存的是 `folders.json` 里文件夹的记录（`FolderRecord.shares[<site>]`：服务上的文件夹 id 和 URL、`members`（作品 id → 分享 id）、`folders`（key → 名字）、`excluded`、`sent`（上次发送的内容）、`auto`、`allow_copy`）。有了自己链接的分享（`PATCH` `visibility: "link"`）在它的文件夹停止分享后仍保留；用 `keepInFolders` 停掉的分享回到 `visibility: "folder"`。作品自己的分享被彻底停掉后，此后那个服务上的文件夹分享都不再放它（`excluded`）。

服务的拒绝原样传出：`quota_exceeded`（`limit: "folders"`），`too_large`（`limit` 为 `folder_items`、`folder_folders` 或 `folder_depth`；`WEB_FOLDER_LIMITS`：50 个文件夹、500 个作品、200 个子文件夹、8 层），带 `share` 的 `not_found` 或 `conflict`。

## 复制链接

所有者允许复制的分享有一个复制链接 `<分享页面>/copy`（`https://openartifacts.net/a/<id>/copy`，`<id>` 是 20 个 `[a-z0-9]` 字符）。分享页面上的**复制一份**（英文界面是 Make a copy）把它放在一段提示里，让人粘贴到装有 Open Artifacts 的 agent 应用里。没有 Open Artifacts 的人打开这个链接，会得到一段纯文本，说明它是什么、怎样做副本；Open Artifacts 读的是 `<分享页面>/copy.json`：

```json
{ "share": "<id>", "url": "<分享页面>", "title": "…", "type": "slides", "updated_at": "…",
  "content": "https://<content id>.openartifacts.net", "manifest": "https://<content id>.openartifacts.net/_share/manifest.json" }
```

或者一个失败：`not_found`（`404`：没有这个分享，或它不在上线状态）、`removed`（`410`：被服务下架）、`copy_not_allowed`（`403`：所有者关闭了复制）。

客户端做的事（`fetchSharedCopy`；`parseWebShareCopyLink` 解析链接）：

1. 它接受 `<分享页面>/copy`、`<分享页面>/copy.json` 或分享页面本身，结尾有没有斜杠都行，查询串和片段会被忽略；任何 `https` 主机都可以，纯 `http` 只限回环主机。其他的都是 `invalid_argument`。它从链接自己的源读取 `copy.json`。
2. `content` 必须是 `https` 源（纯 `http` 只限回环主机），`manifest` 必须是它上面的地址。客户端先读清单，再从 `content` 按各自的 `path`（每一段都做百分号编码）读每个文件，同时最多 6 个，带 `sec-fetch-dest: empty`（浏览器会当作页面显示的路径，内容源只回应这样的请求），并把每个文件的大小和 sha256 与清单核对。
3. 不跟随任何重定向（`download_failed`），除了请求本身什么都不发：没有令牌，没有 cookie。每个回答都有时间限制（`copy.json` 和清单各 30 秒，每个文件两分钟：`timeout`），副本也有限制（65,534 个文件，单个文件 256 MiB，总共 1,472 MiB：`too_large`）。对不上的文件是 `checksum_mismatch`。任何失败都会停止复制，什么都不写。
4. 文件写到它们在文件夹里的路径（有 `source` 用 `source`，否则用 `path`；列在多个地址上的同一个上传文件只写一次），再加一个 `.artifact.json`，写着清单的 `type`，以及给出时把 `type_release` 写成 `release`。然后这个文件夹按导入作品压缩包的方式加进来：同样的检查，这台电脑上得有能打开它的类型（`type_missing`），一个新 id。分享自身的东西一样不带：副本没有 `share` 记录、历史和评论。daemon 日志里有一行 `audit:`，写明链接、分享页面和是谁要求的。

两个入口：

| 入口 | 请求 | 答复 |
| --- | --- | --- |
| `Artifact {action: "import", source, folder?, location?, open?}` | 工具调用（类别 `write`；需要 `create`）。`open: "now"`（默认）在调用方的应用里显示副本；`"never"` 不打开。 | 和创建的答复一样：`url`、`root`、`view_url`、`title`、`type`、`files`、`bytes`、`copied_from`（分享页面），显示了时有 `open`，以及 `note`、`next`。副本归这个会话。 |
| `artifacts.import` | `POST` JSON `{ url, folder? }`（`open-artifacts import <复制链接> [--folder <dir>]`）；和导入压缩包一样，来自页面源的请求会被拒绝。 | `201`，带作品的视图、`files`、`bytes` 和 `copied_from`。 |

站点的托管 MCP 对 `Artifact import` 回答 `unsupported`：副本要在想要它的那个人的电脑上做。

这两个入口也接受 claude.ai 上分享的设计画布、幻灯片、设计系统或网页的链接（`https://claude.ai/artifact/<id>`），这和任何分享服务都无关：复制哪些东西见
[Design](../types/design.zh-CN.md#把-claudeai-上的设计搬过来)、[Slides](../types/slides.zh-CN.md#把-claudeai-上的幻灯片搬过来)、
[Design System](../types/design-system.zh-CN.md#把-claudeai-上的设计系统搬过来)和[Page](../types/page.zh-CN.md#把-claudeai-上的网页搬过来)，怎么复制见架构参考（`docs/references/architecture.md`）。

测试使用运行在 `127.0.0.1` 上的假服务（`e2e/lib/fake-share-server.mjs`）；没有任何测试调用真实服务。
