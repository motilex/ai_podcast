# 视频总结

![ClipNotes 的像素小助手带着 00:42 的时间戳空降到城市上空](./docs/images/cover.svg)

**「我记得他讲过这件事……到底在第几分钟？」**

用 **ClipNotes** 在 Chrome 侧边栏读 B 站字幕，让 DeepSeek Harness 把长视频整理成中文分节笔记。想听原话，点一下引用时间戳就能「空降」回去。

[安装扩展](#安装扩展) · [导出字幕](#导出已有字幕) · [配置总结](#启用视频总结可选) · [架构](#项目架构) · [隐私](#数据与权限)

| ![播放器弹出 CC 字幕](./docs/images/read.svg) | ![像素小助手在笔记本上划重点](./docs/images/notes.svg) | ![鼠标点击时间戳 00:42](./docs/images/seek.svg) |
| :--- | :--- | :--- |
| **字幕就位**<br>打开视频，点扩展图标。无需手动开启播放器字幕。 | **划个重点**<br>点「总结视频」生成中文笔记。关掉侧栏也能继续。 | **一键空降**<br>悬停在引用上看原文，点时间戳回听原话和上下文。 |

> [!NOTE]
> **这里展示的是开发分支的 ClipNotes。** 像素侧栏和本次转写优化尚未发布。[正式版 v1.2.0](https://github.com/motilex/ai_podcast/tree/v1.2.0) 仍显示「B 站字幕与总结」。两者的清单版本号均为 `1.2.0`，请通过扩展名称和加载目录区分。

<details>
<summary>看看实际侧栏 · 系统浅色与深色模式</summary>

两张截图来自同一段[圆桌访谈](https://www.bilibili.com/video/BV1haUTz5E2N/)。扩展读到了 428 条中文 CC 字幕，可以直接导出文字稿。

<p align="center">
  <img width="42%" src="./docs/images/sidebar-light.png" alt="浅色侧栏，显示中文字幕预览、导出和总结按钮">
  <img width="42%" src="./docs/images/sidebar-dark.png" alt="深色侧栏，同一视频的字幕预览、缓存状态和操作提示">
</p>

</details>

## 开始前

扩展优先读取 B 站已有的字幕，包括可用的翻译字幕。没有独立字幕时，当前的本机转写模型**只适合英语原声**。

| 想做什么 | 需要准备什么 |
| --- | --- |
| 预览已有字幕，导出 TXT 或 JSON | Chrome 116 及以上，直接加载扩展，无需构建 |
| 转写无字幕英文视频 | 点击「总结视频」触发转写。首次使用需从 Hugging Face 下载约 79 MB 的 Whisper Base.en 模型 |
| 生成总结，点击引用回看原片 | 另需 macOS、DeepSeek Harness 桌面版和支持 `compression.zstd` 的 Python 3.14 及以上版本 |

> [!IMPORTANT]
> **预览已有字幕和导出文字稿不会调用付费模型。** Whisper 在本机转写，音频不会上传。点击「总结视频」后，如果扩展和 Harness 都没有可复用的总结，Harness 会将视频标题、BV 号、时长和当前分 P 的完整文字稿发送给 DeepSeek 的 `deepseek-flash`。费用按登录账号的费率和实际用量计算。

## 安装扩展

1. 登录有仓库访问权限的 GitHub 账号，[下载正式版 v1.2.0 源码包](https://github.com/motilex/ai_podcast/archive/refs/tags/v1.2.0.zip)并解压到长期保留的目录。若要体验截图里的 ClipNotes，可改用[开发分支源码包](https://github.com/motilex/ai_podcast/archive/refs/heads/codex/sidepanel-refresh.zip)。已有目标版本的 Git 工作目录可跳过下载。
2. 在 Chrome 地址栏打开 `chrome://extensions/`，开启「开发者模式」。
3. 点击「加载已解压的扩展程序」，选择源码中的 [`extension/`](./extension/) 目录。核对扩展卡片上的名称。正式版显示「B 站字幕与总结」，开发版显示「ClipNotes」。

所选目录应直接包含 [`manifest.json`](./extension/manifest.json) 和[本地转写模块](./extension/asr/README.md)，请保留其中的 `asr/vendor/` 运行库。运行 Whisper 无需安装 Python 或配置 `asr-poc/`。

### 重新加载或切换版本

- **原目录更新**时，等后台任务结束，关闭侧边栏，在 `chrome://extensions/` 的原扩展卡片上点击「重新加载」。回到视频页，再点工具栏图标。此次界面更新保留了缓存格式，扩展 ID 不变时可继续使用原有缓存和 Harness 授权。
- **换目录**时，先停用旧副本，再加载目标目录，只保留一个副本启用。扩展 ID 改变后，新副本有独立的缓存，使用总结功能前需按下文重新授权 Harness。

### 侧边栏使用技巧（仅限未发布的 ClipNotes）

- 像素侧栏跟随系统切换浅色和深色，中文正文使用系统字体。启用「减少动态效果」后，装饰动画和过渡会关闭。分段进度条显示当前阶段的进度，总量未知时显示条纹。
- 小贴士随字幕、转写和总结状态更新。点击「换一条」，或用 Tab 选中它再按回车，即可手动切换。进度刷新不会重置当前提示。
- 生成总结后，可在「核心观点」旁查看章节和引用数量。点击「查看总结」可直接回到已有结果，不会再次请求模型。

## 导出已有字幕

1. 打开[示例访谈](https://www.bilibili.com/video/BV1A4iXBGEnM/)或其他普通视频。选好分 P，点击工具栏中的扩展图标。无需先打开播放器字幕或刷新页面。
2. 在侧边栏核对标题、分 P、字幕来源和首条字幕，点击「导出 TXT」或「导出 JSON」。

文件按 `BV号-P序号` 命名。以[多分 P 视频的第 2 集](https://www.bilibili.com/video/BV1qW4y1a7fU/?p=2)为例，导出文件为 `BV1qW4y1a7fU-P2.txt` 或 `BV1qW4y1a7fU-P2.json`。

- **TXT** 适合阅读和做笔记。每条字幕都有起止时间，精确到毫秒。
- **JSON** 适合后续处理。文件包含视频信息和 `subtitles` 数组。每条字幕保留编号 `id`、开始秒数 `start`、结束秒数 `end` 和原文 `text`。

## 启用视频总结（可选）

以下步骤适用于 macOS 上的 Google Chrome。

1. 将 DeepSeek Harness 安装到 `/Applications`，登录桌面版并初始化默认工作区。确认 `python3` 提供 `compression.zstd` 模块。
2. 在 `chrome://extensions/` 找到当前启用的扩展（ClipNotes 或正式版「B 站字幕与总结」），复制它的 32 位扩展 ID。
3. 在仓库根目录运行以下命令，将示例中的 32 个 `a` 替换为刚才复制的 ID。

   ```sh
   python3 -B harness-poc/install.py aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
   ```

4. 回到视频页，点击「总结视频」。完成后，侧边栏会显示核心观点和分节内容。将鼠标停在引用上可查看文字稿原文，点击即可跳转。

安装器只授权指定的扩展 ID。更换扩展目录后请核对 ID，更新本机程序或更换 ID 后重新运行安装命令。桌面会话同步与缓存机制见 [Harness 使用说明](./harness-poc/README.md)。

### 视频没有独立字幕时

**请先确认原声是英语。** Whisper Base.en 只支持英语，不会自动判断原声语言。中文等其他语言可能被转写成与原意无关的英文，即使生成了中文总结，内容也不可靠。若 B 站提供可用的中文字幕，扩展可直接读取。

1. 看到「B 站未提供当前分 P 的独立字幕」后，点击「总结视频」。扩展会再次查找字幕，确认仍然没有可用字幕时才下载音轨并开始本地转写。
2. 保持 Chrome 运行。侧边栏会显示音轨下载、模型加载、解码和转写进度。首次下载的模型文件会缓存在浏览器中。
3. 转写完成后，扩展先保存文字稿，再自动请求总结。当前版本没有单独的「仅转写」按钮。如果总结失败，仍可导出已保存的文字稿。再次点击「总结视频」会复用这份文字稿。

在**未发布的开发版**中，公开音轨通过校验并收到可读响应后，模型加载可与音轨下载和解码同时进行。成功转写后，同一后台页面会保留一个空闲模型最多 60 秒供下一次任务复用。模型文件缓存、已加载的模型和每个分 P 的文字稿缓存各自独立。

## 项目架构

![从 B 站视频页到侧栏的完整流程，包含分 P 缓存、字幕读取、本机英文转写、文字稿导出、Harness 总结和引用跳转](./docs/images/architecture.svg)

[查看大图](./docs/images/architecture.svg) · [后台任务](./extension/lib/jobs.js) · [字幕选择](./extension/lib/bilibili.js) · [本地转写](./extension/asr/README.md) · [本机通信](./harness-poc/README.md#chrome-native-messaging-v01)

**引用为什么能跳回原句？** 每条字幕或转写片段都有编号和起止时间。模型返回引用的片段编号，[扩展](./extension/lib/harness.js)用它查找本机保存的时间戳。编号有效也不能保证总结准确，点回原片就能核对上下文。

## 后台任务和缓存

- 打开侧边栏时先确认当前视频及分 P 的身份和访问权限，再检查扩展的 IndexedDB。缓存按 BV 号和 CID 隔离，并校验数据版本、时长及条目。已有总结直接展示，只有文字稿时点击总结会直接交给 Harness。
- 尚无缓存时，扩展依次利用 `dm/view`、`player/wbi/v2` 和播放器的 `subtitle/web/view` 清单（JSON 或 Protobuf）。优先选可识别的原语言字幕，再考虑人工 CC 和翻译轨。CC 没有原语言标记时无法保证所选语言就是原声。侧边栏标注实际来源和语种。
- 清单均为空时，扩展会检查当前页已加载的字幕资源，并在前台页面再观察 500 毫秒。仅接受路径能核对稿件和分 P 的文件。不会切换播放设置或监听全部浏览活动。若预览没有字幕，点击总结时会重新检查，避免漏掉刚加载的字幕。只有确认没有独立字幕时才调用 ASR。无法判断时会提示登录、网络、限流或解析错误。
- 任务按当前分 P 去重。切换标签页或关闭侧边栏不会停止任务，回到原页重新打开即可查看进度。百分比对应当前阶段，进度未知时不显示数值。完成时会请求 Chrome 桌面通知，实际显示取决于系统权限。关闭整个浏览器后不保证继续。
- 可点击「取消任务」中止转写或断开本机端口。已经发送的付费请求可能仍会产生费用。扩展不会自动重发失败请求。文字稿在发送前保存，失败或取消后可以复用。
- 「清除当前缓存」删除本扩展保存的当前分 P 的文字稿、来源、视频信息、总结及会话编号。其他分 P、模型文件、Harness 自己的缓存与桌面会话不受影响。

## 已知限制与常见问题

| 遇到的情况 | 处理方法 |
| --- | --- |
| 无字幕视频的语言与音轨 | 本地转写仅支持有公开 DASH AAC 音轨的普通视频，当前模型只识别英语。画面中压制的字幕或译文无法直接提取。 |
| 长视频转写较慢 | 扩展会下载整个分 P 的音轨并在本机解码。时长越长，所需内存和处理时间通常越多。可以关闭侧边栏，退出 Chrome 可能中断任务。 |
| B 站后来补充了字幕 | 若仍显示旧文字稿，可先导出备份，点击「清除当前缓存」后再点「重新检查」。这也会清除该分 P 在扩展中保存的总结。 |
| 提示需要登录或无权读取页面 | 在同一浏览器登录 B 站，重新点击扩展图标，再点「重新检查」。无需复制 Cookie。 |
| 找不到本机 Harness 或扩展未获授权 | 核对桌面应用的安装位置和扩展 ID，重新运行安装命令。字幕导出仍可使用。 |
| 字幕过长或总结超时 | 本机程序会检查含提示词和文字稿的序列化输入。超过 205,000 字节时会停止发送，不会截断，仍可导出文字稿。超时后先检查 Harness 会话，避免重复提交。 |
| 总结中有疑问 | 自动字幕可能识别错专名或数字。点击对应引用回听原片，核对上下文。 |

## 数据与权限

- 通过 `activeTab` 和 `scripting` 识别当前页、核对已加载的资源并跳转。浏览器在请求 B 站 API 时管理会话。扩展不直接读取或保存 Cookie。临时字幕地址和完整音频仅用于处理，不写入扩展的文字稿缓存。
- [离屏文档](https://developer.chrome.com/docs/extensions/reference/api/offscreen)调度任务，提供 Web Worker 和音频解码环境。Service Worker 接入本机端口和系统通知。ASR 会话规则 122 仅对扩展自身发往 bilivideo.com 及其子域的 HTTPS GET 音轨请求设置 B 站来源，模型权重从 Hugging Face 获取，执行代码随扩展分发。
- `sidePanel` 用于展示字幕和总结。`nativeMessaging` 用于把标题、BV 号、时长和字幕条目交给本机程序。请求中不含页面 URL、Cookie 或临时字幕地址。
- 本机程序将运行记录与总结缓存在 `~/Library/Application Support/AI Podcast/Harness/runs/`。Harness 在 `~/.dsh/sessions/` 保存包含完整输入和回复的会话。清除扩展缓存不会删除这些文件。分享问题报告前，请移除私人字幕、会话、账单和凭据。

## 开发与验证

[扩展源码](./extension/)负责字幕读取、导出和引用跳转。[本机程序](./harness-poc/)负责请求校验、模型调用和会话管理。两者使用 `com.ai_podcast.harness` 通信。

开发版的[像素素材板](./docs/pixel-board.html)可直接用浏览器打开。播放器、字幕气泡、小助手、字标和原生 `<progress>` 样式均在 [`extension/pixels/`](./extension/pixels/) 中，无需安装字体或构建工具。

<details>
<summary>展开离线回归、命令行导出与 Chrome 测试步骤</summary>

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

### 在 Chrome 验证真实英文转写

Chrome 149 及以上版本可运行 [chrome-smoke.mjs](./scripts/chrome-smoke.mjs)。以下命令在独立的 Chrome 配置中直接加载仓库的 `extension/`，使用[约 65 秒的英文演讲 P28](https://www.bilibili.com/video/BV1U441197iJ/?p=28) 和真实 Whisper 模型。测试需要联网，结束后删除测试浏览器配置和导出文件。

```sh
node scripts/chrome-smoke.mjs --real-asr
```

脚本在点击前阻断测试浏览器内的总结端口和本机通信。它先取消一次音轨下载，再检查实际转写进度、文字稿写入、重建离屏文档后的缓存恢复和 JSON/TXT 导出。测试中的 `ASR smoke stopped before Harness` 表示已在付费调用前按预期停止。若样本新增字幕或分 P 变动，先核对样本。

### 校验字幕与模拟测试

下方两种模拟测试仅使用移除了本机通信权限的独立扩展副本。`--mock-asr` 还会模拟转写，用于验证取消和关闭侧边栏后恢复进度。正式扩展不加载这些测试文件。

```sh
node scripts/verify.mjs exports/BV1A4iXBGEnM-P1.json
node scripts/chrome-smoke.mjs "https://www.bilibili.com/video/BV1A4iXBGEnM/" --mock-summary
node scripts/chrome-smoke.mjs --mock-asr
```

</details>
