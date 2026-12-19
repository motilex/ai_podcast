# 用本机 DeepSeek Harness 总结短稿

在 Apple Silicon macOS、Python 3 和 DeepSeek Harness 0.2.2-rc.1 上验证。只需 Python 标准库。本 PoC 使用本地 Qwen2.5 0.5B Instruct Q4_K_M 和 llama.cpp b13501，不读取个人 Harness 账号，不调用收费模型。

在仓库根目录执行 `cd harness-poc`，以下命令均在该目录下运行。请先确认已安装 DeepSeek Harness，命令行程序位于 `/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh`。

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

每次新任务单独使用 `runs/<runId>/dsh/`。脚本通过应用自带的 dsh headless --json 从标准输入提交任务，确认 final 事件表示完成后保存 sessionId 和 summary 到 result.json。dsh web 首次启动时从同一目录发现会话。日常桌面版使用自己的历史，不会显示这个隔离会话。不要同时用两个进程打开同一份历史。

模型进程和本地接口参数在 [src/local_model.py](src/local_model.py)。Harness 使用命令行 --patch 临时加载自定义提供方。模型仅监听回环地址，鉴权值随机生成，仅通过进程环境传递。测试窗口为 8192 tokens，只针对短稿。

[src/sample.txt](src/sample.txt) 是默认示例文字稿。脚本根据自身路径定位同一模块下的 `runtime/` 和 `runs/`。前者存放模型与推理程序，后者存放原文、会话、运行参数和日志。两个目录均已在本模块的 `.gitignore` 中排除。请将真实文字稿、总结和会话留在本地。

后续 Chrome 可通过 Native Messaging 注册仅接受本扩展的本机程序，接收文字稿和指令，调用 summarize 并按 Chrome 消息格式返回结果。此 PoC 未注册浏览器组件。
