# B 站字幕与总结

在 Chrome 侧边栏读取 Bilibili 视频的 AI 字幕，导出带时间戳的文字稿，或用 DeepSeek Harness 生成分节总结。读到想核对的观点时，点击引用时间，播放器就会跳到对应的那句原话。

本文对应 [v1.1.0](https://github.com/motilex/ai_podcast/tree/v1.1.0)。如果只想导出字幕，安装扩展即可。

| 想做什么 | 需要准备什么 |
| --- | --- |
| 预览字幕，导出 TXT 或 JSON | Chrome 116 及以上。直接加载扩展，无需构建 |
| 生成总结，点击引用回看原片 | 另需 macOS、DeepSeek Harness 桌面版和 Python 3.14 及以上版本 |

> [!IMPORTANT]
> **导出字幕不调用模型。** 点击「总结视频」后，本机程序会先检查缓存。需要生成新总结时，它会把视频信息和当前分 P 的完整字幕发送给 DeepSeek，可能产生费用。

## 先导出一份字幕

1. 在仓库首页选择 **Code → Download ZIP** 并解压，或用 Git 克隆仓库。请保留本地目录，Chrome 会从这里加载扩展。
2. 在 Chrome 地址栏打开 `chrome://extensions/`，开启「开发者模式」。
3. 点击「加载已解压的扩展程序」，选择仓库里的 [`extension/`](./extension/) 目录。该目录直接包含 [`manifest.json`](./extension/manifest.json)。
4. 打开[示例访谈](https://www.bilibili.com/video/BV1A4iXBGEnM/)或其他有 AI 字幕的普通视频。选好分 P，点击工具栏中的「B 站字幕与总结」。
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

4. 回到视频页，等字幕加载完成后点击「总结视频」。侧边栏会显示核心观点和分节内容。将鼠标停在引用上可查看字幕原文，点击即可跳转。

安装器只授权指定的扩展 ID。更换扩展目录后请核对 ID，更新本机程序或更换 ID 后重新运行安装命令。桌面会话同步与缓存机制见 [Harness 使用说明](./harness-poc/README.md)。

## 支持范围与常见问题

| 遇到的情况 | 处理方法 |
| --- | --- |
| 没有可用字幕 | 仅支持公开普通视频当前分 P 已有的原语言 AI 字幕。人工字幕、自动翻译、锁定字幕和画面中的硬字幕不适用。当前版本不会转录音频。 |
| 提示需要登录或无权读取页面 | 在同一浏览器登录 B 站并刷新视频页，重新点击扩展图标，再点「重新获取」。无需复制 Cookie。 |
| 找不到本机 Harness 或扩展未获授权 | 核对桌面应用的安装位置和扩展 ID，重新运行安装命令。字幕导出仍可使用。 |
| 字幕过长或总结超时 | 超出单次输入上限时，程序会提示并停止发送，仍可导出文字稿。超时后先检查 Harness 会话，避免重复提交。 |
| 总结中有疑问 | 自动字幕可能识别错专名或数字。点击对应引用回听原片，核对上下文。 |

## 数据与权限

- 读取字幕时，扩展通过 `activeTab` 和 `scripting` 访问当前视频页。浏览器负责 B 站登录会话，扩展不读取或保存 Cookie。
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

要核对导出内容，可用 [verify.mjs](./scripts/verify.mjs) 将 JSON 和同名 TXT 与 B 站原始字幕逐条比较。要检查侧边栏和引用跳转，可在 Chrome 149 及以上版本运行 [chrome-smoke.mjs](./scripts/chrome-smoke.mjs)。它会打开真实视频页，`--mock-summary` 会模拟本机程序的回复。

```sh
node scripts/verify.mjs exports/BV1A4iXBGEnM-P1.json
node scripts/chrome-smoke.mjs "https://www.bilibili.com/video/BV1A4iXBGEnM/" --mock-summary
```
