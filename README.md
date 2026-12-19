# B 站字幕与总结

在 Chrome 侧边栏读取 Bilibili 视频已有的字幕，导出带时间戳的文字稿，或用 DeepSeek Harness 生成分节总结。读到想核对的观点时，点击引用时间，播放器就会跳到对应的那句原话。

v1.2.0 的 [扩展目录](./extension/) 已包含[本地英文转写模块](./extension/asr/README.md)和 WebAssembly 运行库。请直接加载完整目录，无需构建或安装 Python 来运行 Whisper。只有点击总结、没有可复用的缓存且确认无独立字幕时，扩展才启动本地转写。首次使用需联网下载模型。

| 想做什么 | 需要准备什么 |
| --- | --- |
| 预览字幕，导出 TXT 或 JSON | Chrome 116 及以上。直接加载扩展，无需构建 |
| 生成总结，点击引用回看原片 | 另需 macOS、DeepSeek Harness 桌面版和 Python 3.14 及以上版本 |

> [!IMPORTANT]
> **预览和导出不调用模型。** 点击「总结视频」后，命中扩展总结缓存将直接展示。需要生成新总结时，本机 Harness 会收到视频信息和当前分 P 的完整文字稿，在其缓存未命中时发送给 DeepSeek，可能产生费用。

## 先导出一份字幕

1. 在仓库首页选择 **Code → Download ZIP** 并解压，或用 Git 克隆仓库。请保留本地目录，Chrome 会从这里加载扩展。
2. 在 Chrome 地址栏打开 `chrome://extensions/`，开启「开发者模式」。
3. 点击「加载已解压的扩展程序」，选择仓库里的 [`extension/`](./extension/) 目录。该目录直接包含 [`manifest.json`](./extension/manifest.json)。
4. 打开[示例访谈](https://www.bilibili.com/video/BV1A4iXBGEnM/)或其他普通视频。选好分 P，点击工具栏中的「B 站字幕与总结」。无需先打开播放器字幕或刷新页面。
5. 在侧边栏核对标题、分 P 和首条字幕，点击「导出 TXT」或「导出 JSON」。

文件按 `BV号-P序号` 命名。以[多分 P 视频的第 2 集](https://www.bilibili.com/video/BV1qW4y1a7fU/?p=2)为例，导出文件为 `BV1qW4y1a7fU-P2.txt` 或 `BV1qW4y1a7fU-P2.json`。

- **TXT** 适合阅读和做笔记。每条字幕都有起止时间，精确到毫秒。
- **JSON** 适合后续处理。文件包含视频信息和 `subtitles` 数组。每条字幕保留编号 `id`、开始秒数 `start`、结束秒数 `end` 和原文 `text`。

## 启用视频总结（可选）

以下步骤适用于 macOS 上的 Google Chrome。

1. 将 DeepSeek Harness 安装到 `/Applications`，登录桌面版并初始化默认工作区。确认 `python3` 提供 `compression.zstd` 模块。
2. 在 `chrome://extensions/` 找到「B 站字幕与总结」，复制它的 32 位扩展 ID。
3. 在仓库根目录运行以下命令，将示例中的 32 个 `a` 替换为刚才复制的 ID。

   ```sh
   python3 -B harness-poc/install.py aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
   ```

4. 回到视频页，点击「总结视频」。如果没有独立字幕，扩展会自动调用本地语音识别。侧边栏会显示核心观点和分节内容。将鼠标停在引用上可查看文字稿原文，点击即可跳转。

安装器只授权指定的扩展 ID。更换扩展目录后请核对 ID，更新本机程序或更换 ID 后重新运行安装命令。桌面会话同步与缓存机制见 [Harness 使用说明](./harness-poc/README.md)。

## 后台任务和缓存

- 打开侧边栏时先确认当前视频及分 P 的身份和访问权限，再检查扩展的 IndexedDB。缓存按 BV 号和 CID 隔离，并校验数据版本、时长及条目。已有总结直接展示，只有文字稿时点击总结会直接交给 Harness。
- 尚无缓存时，扩展依次利用 `dm/view`、`player/wbi/v2` 和播放器的 `subtitle/web/view` 清单（JSON 或 Protobuf）。优先选可识别的原语言字幕，再考虑人工 CC 和翻译轨。CC 没有原语言标记时无法保证所选语言就是原声。侧边栏标注实际来源和语种。
- 清单均为空时，扩展会检查当前页已加载的字幕资源，并在前台页面再观察 500 毫秒。仅接受路径能核对稿件和分 P 的文件。不会切换播放设置或监听全部浏览活动。若预览没有字幕，点击总结时会重新检查，避免漏掉刚加载的字幕。只有确认没有独立字幕时才调用 ASR。无法判断时会提示登录、网络、限流或解析错误。
- 任务按当前分 P 去重。切换标签页或关闭侧边栏不会停止任务，回到原页重新打开即可查看进度。百分比对应当前阶段，进度未知时不显示数值。完成时会请求 Chrome 桌面通知，实际显示取决于系统权限。关闭整个浏览器后不保证继续。
- 可点击「取消任务」中止转写或断开本机端口。已经发送的付费请求可能仍会产生费用。扩展不会自动重发失败请求。文字稿在发送前保存，失败或取消后可以复用。
- 「清除当前缓存」删除本扩展保存的当前分 P 的文字稿、来源、视频信息、总结及会话编号。其他分 P、模型文件、Harness 自己的缓存与桌面会话不受影响。

## 支持范围与常见问题

| 遇到的情况 | 处理方法 |
| --- | --- |
| 没有独立字幕 | 仅处理有权观看的公开普通视频。ASR 模块当前使用英文 Whisper Base.en，首次需下载约 79 MB 模型。识别的是原声，无法还原画面中压制的译文。 |
| 提示需要登录或无权读取页面 | 在同一浏览器登录 B 站，重新点击扩展图标，再点「重新检查」。无需复制 Cookie。 |
| 找不到本机 Harness 或扩展未获授权 | 核对桌面应用的安装位置和扩展 ID，重新运行安装命令。字幕导出仍可使用。 |
| 字幕过长或总结超时 | 超出单次输入上限时，程序会提示并停止发送，仍可导出文字稿。超时后先检查 Harness 会话，避免重复提交。 |
| 总结中有疑问 | 自动字幕可能识别错专名或数字。点击对应引用回听原片，核对上下文。 |

## 数据与权限

- 通过 `activeTab` 和 `scripting` 识别当前页、核对已加载的资源并跳转。浏览器在请求 B 站 API 时管理会话。扩展不读取或保存 Cookie、临时字幕地址或完整音频。
- [离屏文档](https://developer.chrome.com/docs/extensions/reference/api/offscreen)调度任务，提供 Web Worker 和音频解码环境。Service Worker 接入本机端口和系统通知。ASR 会话规则 122 仅对扩展自身发往 bilivideo.com 及其子域的 HTTPS GET 音轨请求设置 B 站来源，模型权重从 Hugging Face 获取，执行代码随扩展分发。
- `sidePanel` 用于展示字幕和总结。`nativeMessaging` 用于把标题、BV 号、时长和字幕条目交给本机程序。请求中不含页面 URL、Cookie 或临时字幕地址。
- 本机程序会缓存总结，Harness 会保存会话。相同输入可复用已有结果。分享问题报告前，请移除私人字幕、会话、账单和凭据。

## 开发与验证

[扩展源码](./extension/)负责字幕读取、导出和引用跳转。[本机程序](./harness-poc/)负责请求校验、模型调用和会话管理。两者使用 `com.ai_podcast.harness` 通信。

在仓库根目录运行离线测试。第一条命令需要 Node.js 22 或更高版本，第二条需要支持 `compression.zstd` 的 Python。两组测试均不发送付费请求。

```sh
node --test
python3 -B harness-poc/test_native.py
```

命令行也可直接导出公开视频的字幕。以下命令会访问 B 站，将文件写入 `exports/`，不复用浏览器登录会话，也不会覆盖已有的同名文件。

```sh
node scripts/export.mjs "https://www.bilibili.com/video/BV1A4iXBGEnM/"
```

命令行保留原语言 AI 字幕导出模式。可用 [verify.mjs](./scripts/verify.mjs) 将 JSON 和同名 TXT 与 B 站原始字幕逐条比较。

### 正式 ASR 冒烟测试

Chrome 149 及以上版本可运行 [chrome-smoke.mjs](./scripts/chrome-smoke.mjs)。以下命令在独立的 Chrome 配置中直接加载仓库的 `extension/`，使用[约 65 秒的英文演讲 P28](https://www.bilibili.com/video/BV1U441197iJ/?p=28) 和真实 Whisper 模型。测试需要联网，结束后删除测试浏览器配置和导出文件。

```sh
node scripts/chrome-smoke.mjs --real-asr
```

脚本在点击前阻断测试浏览器内的总结端口和本机通信。它先取消一次音轨下载，再检查实际转写进度、文字稿写入、重建离屏文档后的缓存恢复和 JSON/TXT 导出。测试中的 `ASR smoke stopped before Harness` 表示已在付费调用前按预期停止。若样本新增字幕或分 P 变动，先核对样本。

### 其他开发测试

下方两种模拟测试仅使用移除了本机通信权限的独立扩展副本。`--mock-asr` 还会模拟转写，用于验证取消和关闭侧边栏后恢复进度。正式扩展不加载这些测试文件。

```sh
node scripts/verify.mjs exports/BV1A4iXBGEnM-P1.json
node scripts/chrome-smoke.mjs "https://www.bilibili.com/video/BV1A4iXBGEnM/" --mock-summary
node scripts/chrome-smoke.mjs --mock-asr
```
