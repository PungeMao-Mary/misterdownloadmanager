# MDM 本地补丁分支维护与同步官方更新指南（UPDATE.md）

本仓库位于自定义补丁分支 `fix/safari-and-sniffing` 上，基于官方 `anefzaoui/misterdownloadmanager` 的 `main` 分支维护。
**只要把我们的改动保持在独立分支的独立 commit 上，每次官方主分支更新时，都可以通过 `git rebase origin/main`（或 `git merge origin/main`）把官方新功能平滑合进来。**

---

## 一、本分支包含的改动清单

| 类别 | 文件 | 说明 |
| --- | --- | --- |
| Safari 中文系统编码修复 | `extension/background.js` | 将 6 行代码中的裸非 ASCII 字符替换为纯 ASCII `\uXXXX` 转义（防止简体中文 macOS 下 Safari 按 GB18030 解码吞掉正则右括号 `]` 引发 `SyntaxError` 导致整个扩展瘫痪）。 |
| Safari / 嗅探请求头修复 | `extension/background.js` | 1. `sentWith`/`sentTo` 的 `extraHeaders` 改为 `FIREFOX || SAFARI ? ["requestHeaders"] : ["requestHeaders", "extraHeaders"]`，修复 Safari 抛错导致静默丢失请求头；<br>2. `downloadMedia()`（普通嗅探文件分支）补上 `referrer: sent.referer \|\| page` 与 `sentCookie: sent.cookie`；<br>3. `handOff()` 新增 `withSentCookie()`，把 `media`/`xmlhttprequest` 抓到的 Cookie 并入 `cookies` / `cookieJar`。 |
| IDM 风格悬浮按钮 + 嗅探兜底 | `extension/background.js`, `extension/video.js` | 1. `videoPlayed()` 接收页面 `performance.getEntriesByType("resource")` 及 `<video>/<audio>/<source>` 发现的 `.m3u8`/`.mpd`/音视频直链，统一入库并保留 `referer`/`origin`；<br>2. 当 `yt-dlp` 查询失败、无格式、`use-window`、`late` 或发现多个候选流时，直接返回 `candidates` 在悬浮按钮菜单里显示「已嗅探媒体」列表（**HLS/DASH 按时长降序排，避免 19 秒片头广告排在正片前面**）；<br>3. 新增 `sniff-url` / `sniff-download` 消息通道，点击菜单项直接走带请求头的引擎下载（支持 `ranged` 分片媒体）；<br>4. 放宽 `soundBox()` 对无 `controls` 属性但已有时长 >= 15s 的 `http(s)` `currentSrc` 的自定义音频播放器（如歌曲宝）的判定。 |
| 403 跨站 `Referer` 自动重试 | `crates/engine/src/download.rs` | 在 `FirstAsk::at()` 与 `probe_kept()` 中新增 `without_cross_site_referer()`：当服务器返回 HTTP `403` 且请求带有跨站 `Referer`（如歌曲宝请求酷我 CDN `kw-er.kuwo.cn` 被防盗链拒绝）时，自动去掉跨站 `Referer`/`Origin` 重试一次，且后续分段继续沿用去 `Referer` 的请求头。 |
| 真实 `m3u8` 清单被动捕获（绕过反爬蜜罐） | `extension/capture-m3u8.js`, `extension/video.js`, `extension/background.js`, `crates/ipc/src/lib.rs`, `crates/nmhost/src/main.rs`, `crates/tools/src/proc.rs`, `crates/app/src/app.rs`, `crates/app/src/videodlg.rs` | 1. 通过 `ext.scripting.registerContentScripts` 在 `world: "MAIN"` 动态注册只读脚本 `capture-m3u8.js`（不改 `manifest.json`，保持 Chrome 109 / Firefox 115 兼容），被动克隆 `fetch`/`XHR` 返回的真实 `#EXTM3U` 清单，将所有相对路径和 `URI="..."` 解析为绝对 `http(s)` 地址，并计算真实时长与分片数；<br>2. `background.js` 优先保留时长最长的捕获清单，跳过 `probe()` 二次请求（避免触发返回 200 假短广告的反爬蜜罐）；<br>3. 下载时经 `nmhost` 严格校验（必须 `#EXTM3U`、`<= 2 MiB`、仅允许 `http(s)` URI）后传给 `mdm-app`，落盘到 `tools_dir()/playlists/captured-*.m3u8`；<br>4. `proc::ytdlp()` 仅对 MDM 自身 `playlists/*.m3u8` 加上 `--enable-file-urls`，原生走 MDM 视频弹窗、`yt-dlp` 分片下载、进度条与 `ffmpeg` 封装，同时保留原站的 `Referer`/`Origin`/`Cookie`/`User-Agent`。 |
| 本地一键重打包脚本 | `tools/safari/rebuild-local.sh` | 一键校验（UTF-8 + GB18030 双重 `node --check`）、打包 `target/extension/safari`（含 `capture-m3u8.js`）、编译 `.appex`、替换到 `/Applications/Mister Download Manager.app`、重签外层 `.app` 并执行 `pluginkit -a`。 |
| BT 自动更新 Tracker 镜像回退与多源合并 | `crates/torrent/src/public_trackers.rs`, `crates/app/src/torrents.rs`, `crates/cli/src/lib.rs` | 为默认 `ngosang/trackerslist` 增加多镜像自动回退链（GitHub Raw → jsDelivr `ngosang` → `cf.trackerslist.com` → `trackerslist.com` → jsDelivr `XIU2/TrackersListCollection`），并支持换行/逗号/分号分隔的多源 URL 合并去重；抓取列表本身仍走 `own_net()`。 |
| App 内 BT 专用直连分流（绕过 TUN fake-IP） | `crates/engine/src/net.rs`, `crates/engine/src/dns.rs`, `crates/torrent/src/tracker_http.rs`, `crates/torrent/src/trackers.rs`, `crates/torrent/src/lib.rs`, `crates/app/src/settings.rs`, `crates/app/src/settingsnames.rs`, `crates/app/src/torrents.rs`, `crates/app/src/torrentdlg.rs`, `crates/cli/src/lib.rs`, `i18n/en.tsv` | 新增 `torrent_direct_route` 开关（**Torrent settings → Network → "Route torrents directly (bypass VPN/TUN)"**）：macOS 自动识别物理直连网卡（如 `en0`，跳过 `utun*`/`bridge*`/`lo*`）及其真实 DNS（过滤 `198.18.0.0/15` fake-IP，兜底 `223.5.5.5`/`119.29.29.29`）；通过 `IP_BOUND_IF` 绑定 BT socket 与 TCP:53 `DirectResolver`（不回退系统 DNS），启动时预解析 DHT bootstrap 节点，内存中将 `udp://` tracker 域名预解析为真实 IP（磁盘 `.torrent` 与 `info` hash 不变），HTTP/HTTPS/视频/浏览器下载仍保持系统路由不变。CLI `torrent-info`/`torrent-get` 同步遵守该设置。 |

---

## 二、同步官方主分支更新的标准流程

> **前提**：先确认本仓库是 shallow clone（如之前 `--depth 1` 克隆的），首次拉取历史前可以执行一次 `git fetch --unshallow origin`（可选，方便 Git 更好计算三方合并基准）。

### 1. 拉取官方最新代码并备份当前补丁分支

```bash
cd ~/Desktop/misterdownloadmanager

# 如果之前是浅克隆，建议先补全历史（只需一次）
# git fetch --unshallow origin

# 确保工作区干净
git status

# 给当前补丁分支打个日期备份分支（出问题随时回退）
git branch backup/safari-patch-$(date +%Y%m%d) fix/safari-and-sniffing

# 拉取官方最新 main
git fetch origin main
git checkout main
git merge --ff-only origin/main
```

### 2. 把我们的补丁重放到最新官方 `main` 上

```bash
git checkout fix/safari-and-sniffing
git rebase main
```

如果出现冲突（最常见于 `extension/background.js` 或 `extension/video.js`）：

1. 运行 `git status` 查看冲突文件；
2. 打开冲突文件，搜索 `<<<<<<<` / `=======` / `>>>>>>>`，**保留官方新功能 + 保留我们的补丁逻辑**；
3. 如果官方已经修掉了某一项（例如官方也排除了 `SAFARI` 的 `extraHeaders` 或也转义了非 ASCII 正则），直接采用官方版本即可；
4. 解决完后检查并继续：
   ```bash
   node --check extension/background.js
   node --check extension/video.js
   git add extension/background.js extension/video.js
   git rebase --continue
   ```
   如果想放弃本次 rebase 回到原状：
   ```bash
   git rebase --abort
   ```

### 3. 检查是否引入了新的裸非 ASCII 代码字符（防 Safari 复发）

每次合并官方更新后，务必跑一次扫描：

```bash
python3 - <<'EOF'
for fn in ["extension/background.js"]:
    text = open(fn, "r", encoding="utf-8").read()
    bad = [(i, l) for i, l in enumerate(text.splitlines(), 1)
           if any(ord(c) > 127 for c in l) and not l.lstrip().startswith("//")]
    if bad:
        print(f"[警告] {fn} 存在裸非 ASCII 代码行:")
        for i, l in bad:
            print(f"  L{i}: {l[:120]}")
    else:
        print(f"[OK] {fn} 无裸非 ASCII 代码行")
EOF
```

如果官方新代码里又加入了裸非 ASCII 字符（比如中文标点、破折号、省略号、箭头等），在提交前改成 `\uXXXX` 转义即可。

### 4. 更新官方 App 本体 + 重新打补丁打包 Safari 扩展

- **如果官方发布了新版本的 `Mister Download Manager.app`**：
  1. 先把官方新版 `.app` 覆盖安装到 `/Applications/Mister Download Manager.app`；
  2. 先备份新版原装 `.appex`（不要沿用旧版本的 `nmhost`）：
     ```bash
     cp -R "/Applications/Mister Download Manager.app/Contents/PlugIns/Mister Download Manager.appex" \
       "$HOME/Desktop/mdm-safari-appex-orig.appex"
     ```
  3. 运行本地重建脚本（会自动沿用新版 `.app` 里的 `CFBundleShortVersionString` 和 `misterdownloadmanager-nmhost`）：
     ```bash
     bash tools/safari/rebuild-local.sh
     ```
- **如果只改了 JS 没升级 App 本体**：直接运行：
  ```bash
  bash tools/safari/rebuild-local.sh
  ```

### 5. 在 Safari 中生效（重要）

1. **必须重启 Safari（⌘Q 退出再打开）**，让 Safari 加载重新签名后的 `.appex`；
2. 进入 **Safari → 设置 → 开发者**，重新勾选 **允许未签名的扩展**；
3. 进入 **Safari → 设置 → 扩展**，确认 **Mister Download Manager** 已勾选且拥有全部网站访问权限；
4. 重启后确认：
   - 扩展设置页没有红字 `SyntaxError` / `onConnect` 报错；
   - 工具栏图标正常显示（鼠标悬停提示“已连接到 Mister Download Manager”）；
   - 打开 `~/Library/Application Support/misterdownloadmanager/logs/mdm.log` 可看到 `nmhost` 通信记录。

---

## 三、常见问题速查

- **改完 JS 但工具栏图标消失**：一定是只重签了 `.appex` 没重签外层 `.app`。跑 `bash tools/safari/rebuild-local.sh` 会自动重签外层并执行 `codesign --verify --deep --strict`。
- **Safari 提示 `nested code is modified or invalid`**：同上，外层 `.app` 必须重新执行 `codesign --force --sign - "/Applications/Mister Download Manager.app"`。
- **想一键回滚到原版 `.appex`**：
  ```bash
  APP="/Applications/Mister Download Manager.app"
  rm -rf "$APP/Contents/PlugIns/Mister Download Manager.appex"
  cp -R "$HOME/Desktop/mdm-safari-appex-0.6.1-orig.appex" "$APP/Contents/PlugIns/Mister Download Manager.appex"
  codesign --force --sign - "$APP"
  pluginkit -a "$APP/Contents/PlugIns/Mister Download Manager.appex"
  ```
- **遇到新版本需要改 Rust 核心（`crates/`）**：用 `cargo build --release -p mdm-app -p mdm-nmhost` 编译后替换二进制（`Contents/MacOS/misterdownloadmanager`、`Contents/MacOS/misterdownloadmanager-nmhost` 和 `.appex` 里的 `nmhost`）再跑 `bash tools/safari/rebuild-local.sh` 重签即可。
- **反爬 `m3u8` 临时清单清理**：捕获到的本地清单保存在 `~/Library/Application Support/misterdownloadmanager/tools/playlists/captured-*.m3u8`（纯文本，几 KB 到几百 KB），可随时手动清空。
- **可选：合并后跑扩展自测**：
  ```bash
  node tools/extension/test.mjs
  ```
