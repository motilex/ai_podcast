# Chrome 本地英文语音识别 PoC

## 全片实测

[孙宇晨访谈 BV1S9UBz8EFj](https://www.bilibili.com/video/BV1S9UBz8EFj/) 的完整音轨经 Chrome 本地识别，生成 **966 条**带时间戳的英文文字。原视频页面标注 01:15:41，独立音轨实长 01:15:40.395。本次只处理这一个视频，没有读取字幕或下载画面。

| 项目 | 修正后单次全片实测 |
| --- | --- |
| 设备 | MacBook Air，Apple M5，16 GB 统一内存，macOS 27.2.1 |
| 推理环境 | 无头 Chrome 159.0.8154.108，WebAssembly，CPU 4 线程 |
| 运行库 | Transformers.js 3.8.1，ONNX Runtime Web 1.22.0-dev.20250409-89f8206ba4 |
| 模型 | [Xenova/whisper-base.en](https://huggingface.co/Xenova/whisper-base.en)，ONNX Q8，权重 76.91 MB |
| 独立音轨 | 48,908,715 字节，AAC，48 kHz 双声道 |
| B 站元数据查询 | 0.316 秒 |
| 音频下载 | 12.534 秒 |
| 音轨检查与分段封装 | 0.719 秒 |
| Chrome 本地读取与解码 | 8.235 秒 |
| 模型加载 | 0.543 秒 |
| 全片纯识别 | 440.673 秒，实时速度的 10.30 倍 |
| 总耗时 | 465.208 秒 |
| Chrome 进程树采样峰值 RSS | 3521.1 MiB |

模型已在本地。总耗时从请求视频信息开始，至 JSON 和 TXT 导出完成，含浏览器启停。加载包含本地读取和初始化 WASM。纯识别累计各段从 PCM 就绪到生成文字和时间戳的时间，含分窗、特征提取与模型推理。内存每 2 秒采样一次，只统计本次独立 Chrome 及其子进程的 RSS 之和，共享页可能重复计算。

## 复跑全片

在项目根目录使用 Node.js 22+、macOS 版 Chrome、curl、FFmpeg 和 ffprobe。本机已备好模型及浏览器运行库。新工作树首次运行前先执行 `sh asr-poc/prepare.sh` 下载并校验依赖。

```sh
node asr-poc/run.mjs --full
```

默认写入 `asr-poc/full-run/`，再次运行会更新同名文件。也可在 `--full` 后指定其他输出目录。模型、音频及默认输出目录已由 Git 忽略。

- [segments.json](./full-run/segments.json) 仅含 `segments` 数组。每条包括从 1 开始的整数 `id`、相对原片起点的秒数 `start` 和 `end`、英文 `text`。
- [transcript.txt](./full-run/transcript.txt) 每行一条，时间精度为毫秒。
- [metrics.json](./full-run/metrics.json) 保存计时、音轨、内存和条目数。[result.json](./full-run/result.json) 另含原始识别窗口，窗口内的时间戳相对各自起点。

[audio.mjs](./audio.mjs) 选取 DASH 中带宽最高的公开 AAC 音轨，核对流类型和时长。FFmpeg 仅重新封装为约 5 分钟一段的 M4A。[run.mjs](./run.mjs) 在 127.0.0.1 临时提供文件，结束后清理整条音轨、分段音频和临时 Chrome 配置。无需付费 API 或加载插件。

[browser.js](./browser.js) 只加载一次 Whisper，依次解码为 16 kHz 单声道，并保留文件末尾待识别的样本，连同下一段一起切分。每个窗口在第 14 至 18 秒间选较安静的位置结束，尾段最长 21 秒。本次 284 个连续窗口覆盖 4540.394188 秒。

抽查发现说话人切换时，模型可能只输出窗口开头的文字。程序在输出为空时重试。对于超过 10 秒的窗口，如果最后 5 秒以上没有文字，或平均每秒不到一个词，也会重试。重试时从中部较安静的位置切成两段，分别用同一模型识别，时间戳取实际音频边界。本次在 00:00:31.700、00:06:50.850 和 00:42:20.700 开始的 3 个窗口触发重试，耗时已计入纯识别时间。第一次的输出保留在 `initialChunks` 字段。

[segments.mjs](./segments.mjs) 将窗口内时间转为全片时间。59 处越界结束时间按窗口末尾截断。另有 3 条没有结束时间，使用所在窗口末尾。若出现倒序或重叠，则用该窗口的起止时间保留整段原文（本次 0 处）。首条开始于 00:00:00.000，末条为音乐标记，止于 01:15:34.590，模型已处理到音轨结束。时间戳表示识别出的语音区间，文字未经人工校订，部分专名、数字和断句仍可能有误。

## 原 5 分钟样本

[原始 M4A](./BV1S9UBz8EFj-10m-15m.m4a) 对应同一视频的 10:00 至 15:00。此前实测 300.011 秒音频的加载耗时 0.560 秒，纯识别耗时 21.022 秒，得到 [64 条英文文字](./results/transcript.txt) 和[原始结果](./results/result.json)。这个样本的时间戳从 0 开始，回到原片时加 10 分钟。

已有该本地样本时，可使用 `node asr-poc/run.mjs` 复跑短片，输出到 `asr-poc/latest-run/`。全片命令无需短片文件。
