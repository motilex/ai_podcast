# DeepSeek Harness 字幕总结验证

在仓库根目录执行 `cd harness-poc`，以下命令均在该目录下运行。浏览器接入请看 [Chrome Native Messaging v0.1](#chrome-native-messaging-v01)。浏览器首次提交有效总结请求或访谈脚本显式使用 `--paid-once` 时会向 DeepSeek 提交全文，可能产生费用。安装和离线冒烟不调用付费模型。

## 完整访谈与桌面续聊

[interview.py](src/interview.py) 专用于 `BV1A4iXBGEnM` 的 4,392 条字幕。需要带有 `compression.zstd` 的 Python 环境。默认命令只校验本地 JSON 中的视频编号、字幕顺序、时间和正文，输出合并后的输入统计和摘要值。它不访问账号、不调用模型，也不需要下载本地权重。

```sh
# 将参数替换为已有导出文件的实际路径。导出文件不随 Git Worktree 复制。
python3 -B src/interview.py /path/to/BV1A4iXBGEnM-P1.json
```

使用账号时需要安装 DeepSeek Harness，并已在桌面端登录。验证使用的命令行程序位于 `/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh`。

- **付费总结**需显式添加 `--paid-once`。脚本通过 [harness_check.mjs](src/harness_check.mjs) 检查账号和模型限制，通过 [harness_once.mjs](src/harness_once.mjs) 校验全文并限制本次运行的模型调用。完整字幕和提示词会发送到 DeepSeek，会话保存在当前用户的 Harness 历史中。运行目录为 `runs/<视频编号>-<日期>/`。另一个 Worktree 不共享此目录，重复运行仍可能产生费用。
- **桌面会话登记**是独立的写入操作。关闭桌面应用后，[attach_interview.py](src/attach_interview.py) 接受已通过校验的运行目录，借助 [harness_attach.mjs](src/harness_attach.mjs) 更新桌面工作区。重新打开应用后可继续对话。本次验证未实现已打开窗口的实时刷新。

## 本地模型与短稿

[poc.py](src/poc.py) 在 Apple Silicon macOS、Python 3 和 DeepSeek Harness 0.2.2-rc.1 上验证。它使用本地 Qwen2.5 0.5B Instruct Q4_K_M 和 llama.cpp b13501，不读取个人 Harness 账号，不调用收费模型。

首次运行时，`sh src/setup.sh` 会下载并校验模型和推理程序，写入本模块的 `runtime/`。如果已有配套的 `runtime/`，可直接运行第二条命令。

```sh
sh src/setup.sh
python3 -B src/poc.py
```

终端先输出 JSON，再显示 Harness Web 的临时本机访问地址。用浏览器打开完整地址，选择“视频总结”工作区中的“请用一句中文概括这段文字稿”。按 Ctrl+C 关闭两个服务。请勿分享带访问令牌的网址。

```sh
# 指定 UTF-8 文字稿和指令，只获取 JSON
python3 -B src/poc.py --transcript ./src/sample.txt --prompt '用一句话概括。' --no-web

# 关闭之前的服务后，将 RUN_ID 设为返回的 runId 再打开原对话
python3 -B src/poc.py --open "$RUN_ID"
```

每次本地短稿任务单独使用 `runs/<runId>/dsh/`。脚本通过应用自带的 dsh headless --json 从标准输入提交任务，确认 final 事件表示完成后保存 sessionId 和 summary 到 result.json。dsh web 首次启动时从同一目录发现会话。日常桌面版使用自己的历史，不会显示这个隔离会话。不要同时用两个进程打开同一份历史。

模型进程和本地接口参数在 [src/local_model.py](src/local_model.py)。Harness 使用命令行 --patch 临时加载自定义提供方。模型仅监听回环地址，鉴权值随机生成，仅通过进程环境传递。测试窗口为 8192 tokens，只针对短稿。

## 本地验证数据

[src/sample.txt](src/sample.txt) 是本地短稿的默认示例文字稿。脚本根据自身路径定位同一模块下的 `runtime/` 和 `runs/`。前者存放模型与推理程序，后者存放原文、会话、运行参数和日志。两个目录均已在本模块的 `.gitignore` 中排除。请将真实文字稿、总结和会话留在本地。

## Chrome Native Messaging v0.1

`com.ai_podcast.harness` 适用于 macOS 上的 Google Chrome。安装前请在 DeepSeek Harness 桌面版中登录并初始化默认工作区。当前沿用上面验证过的安装路径、默认工作区和 Python 3.14 以上版本的 `compression.zstd`。安装不需要 API Key、Node.js、本地模型或管理员权限。

### 安装与更新

在 `chrome://extensions` 打开开发者模式，复制目标扩展的 32 位 ID。在 `harness-poc/` 运行下列命令，将示例 ID 换成真实 ID。更新代码或扩展 ID 后再次执行即可。

```sh
python3 -B install.py aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
```

安装器将运行所需的源码复制到 `~/Library/Application Support/AI Podcast/Harness/host/`。启动器固定使用执行安装时的 Python，Chrome 无需依赖终端 PATH。注册清单位于 `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.ai_podcast.harness.json`，只允许指定扩展。重新安装保留会话和缓存。

### 调用约定

扩展需要 `nativeMessaging` 权限。直接调用 `chrome.runtime.sendNativeMessage("com.ai_podcast.harness", request)` 并等待最终结果。使用 `connectNative` 时每帧也只返回一次。按 [Chrome Native Messaging 协议](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging?hl=zh-cn)，每帧使用 4 字节本机字节序无符号长度和 UTF-8 JSON。标准输出仅写响应帧。请求上限 64 MiB，响应上限 1 MiB。

```json
{
  "action": "summarize",
  "video": {"bvid": "BV1A4iXBGEnM", "title": "张小珺对话张鹏", "duration": 8693},
  "segments": [{"id": 1, "start": 0.5, "end": 3.2, "text": "字幕内容"}]
}
```

```json
{
  "success": true,
  "core_idea": "一句话核心观点",
  "sections": [{"title": "小标题", "content": "展开内容", "references": [{"segment_id": 1, "description": "引用说明"}]}],
  "session_id": "session-xxxxx"
}
```

错误只返回 `{"success":false,"error":"具体错误信息"}`。宿主校验非空字幕、时间范围及顺序（秒）和从 1 开始的不重复整数 ID。每条字幕按原始 ID 和原文传给模型，扩展用 ID 回查本地时间。每节必须有有效引用，缺失或虚构的 ID 会触发错误。程序只能验证 ID 是否存在，无法自动判定语义是否完全支持该观点。会话 ID 来自实际的 Harness 运行记录。请把模型输出当作普通文本显示。

### 付费、去重与续聊

首次有效请求会把视频信息和全部字幕发送给已登录账号的 `deepseek-flash`，按账号费率计费。沿用 PoC 的只读模式、禁用工具及自动重试、8192 Token 输出上限和 210,000 字节消息保护。预检为系统消息预留了空间，序列化指令超过 205,000 字节会直接报错，无静默截断。不要在扩展端自动重发失败请求。

相同模型输入按 SHA-256 加锁并复用结果，包含重复点击和跨进程调用。如果已提交但结果无法确认，会阻止重复计费。验证失败的返回内容也不会触发自动修复调用。运行记录与总结缓存在 `~/Library/Application Support/AI Podcast/Harness/runs/`，完整输入和回复保存在 `~/.dsh/sessions/`。这些目录可能含私人内容，请勿提交。

桌面版关闭时，宿主会尝试将新会话登记到默认工作区。应用正在运行时不会强制退出或并发改写工作区。若未在侧栏看到新会话，请完全退出桌面版，运行以下命令后重新打开。此命令只补登记已验证的会话，不调用模型。

```sh
"$HOME/Library/Application Support/AI Podcast/Harness/com.ai_podcast.harness" --sync
```

### 离线冒烟

```sh
python3 -B test_native.py
```

测试使用模拟返回和临时目录。在安装了 Harness 的 macOS 上还会验证临时注册清单、启动器与来源限制。不会访问真实账号、注册到当前 Chrome 或发送付费请求。
