# ![视频总结](./docs/images/cover.svg)

## 安装扩展（Chrome 116+）

1. [下载 ClipNotes（main）](https://github.com/motilex/ai_podcast/archive/refs/heads/main.zip)，解压并保留文件夹。需要旧版可下载 [v1.2.0「B 站字幕与总结」](https://github.com/motilex/ai_podcast/archive/refs/tags/v1.2.0.zip)。
2. 打开 `chrome://extensions/` → 开启「开发者模式」→「加载已解压的扩展程序」→ 选 **`extension/`**。只启用一个版本。
3. 打开 B 站视频，点扩展图标，即可免费导出已有字幕（TXT 或 JSON）。

## AI 总结（可选，仅 macOS）

1. 安装 Python 3.14+（含 `compression.zstd`）和 DeepSeek Harness（放入 `/Applications`），登录并初始化默认工作区。
2. 用扩展卡片上的 32 位 ID 替换下方的 `ID`，在项目根目录（含 `harness-poc/`）打开终端运行。

   ```sh
   python3 -B harness-poc/install.py ID
   ```

3. 回到视频页，点「总结视频」。点击中文总结里的时间戳即可回看原片。

> 生成新总结会将视频信息和当前分 P 的完整文字稿发给 DeepSeek，**按用量计费**。<br>无字幕时仅支持**英语原声**。首次下载约 79 MB 的模型，音频在本机转写，不上传。

[MIT 许可证](./LICENSE) · [第三方许可](./extension/asr/README.md#第三方许可)

<!-- AI 维护参考见 docs/AI_CONTEXT.txt -->
