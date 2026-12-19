#!/usr/bin/env python3
"""Install and register com.ai_podcast.harness for one macOS Chrome extension."""
import argparse
import json
import os
import re
import shlex
import sys
from pathlib import Path
from tempfile import NamedTemporaryFile

NAME = "com.ai_podcast.harness"
SRC = Path(__file__).resolve().parent / "src"
FILES = ("native_host.py", "summary_contract.py", "deepseek_backend.py", "poc.py",
         "interview.py", "attach_interview.py", "harness_once.mjs",
         "harness_check.mjs", "harness_attach.mjs")


def write_file(path, body, mode=0o600):
    with NamedTemporaryFile(dir=path.parent, delete=False) as temp:
        temp.write(body)
        os.fchmod(temp.fileno(), mode)
    os.replace(temp.name, path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("extension_id", help="chrome://extensions 中本扩展的 32 位 ID")
    args = parser.parse_args()
    if not re.fullmatch("[a-p]{32}", args.extension_id):
        parser.error("扩展 ID 应为 32 个 a 至 p 的小写字母")
    if sys.platform != "darwin":
        parser.error("当前安装脚本适用于 macOS 上的 Google Chrome")
    try:
        from compression import zstd  # noqa: F401  (needed for session verification)
    except ImportError:
        parser.error("请使用带有 compression.zstd 的 Python 3.14 或更新版")
    sys.path.insert(0, str(SRC))
    from deepseek_backend import APP_DIR, DSH
    if not os.access(DSH, os.X_OK):
        parser.error("请先将 DeepSeek Harness 安装到 /Applications")

    os.umask(0o077)
    app = APP_DIR / "host"
    app.mkdir(mode=0o700, parents=True, exist_ok=True)
    for name in FILES:
        write_file(app / name, (SRC / name).read_bytes())
    # Chrome starts the executable with a minimal PATH. Quote paths and pin the interpreter.
    origin = f"chrome-extension://{args.extension_id}/"
    launcher = APP_DIR / NAME
    cmd = shlex.join([sys.executable, "-E", "-s", "-S", "-B", "-X", "utf8",
                      str(app / "native_host.py"), origin])
    write_file(launcher, ('#!/bin/sh\nexec ' + cmd + ' "$@"\n').encode(), 0o700)

    directory = Path.home() / "Library/Application Support/Google/Chrome/NativeMessagingHosts"
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    manifest = directory / (NAME + ".json")
    data = {"name": NAME, "description": "AI Podcast DeepSeek Harness",
            "path": str(launcher), "type": "stdio", "allowed_origins": [origin]}
    write_file(manifest, (json.dumps(data, indent=2) + "\n").encode())
    print(f"已注册 {NAME}\n{manifest}\n只允许 {origin}\n退出桌面版后可同步会话\n{shlex.quote(str(launcher))} --sync")


if __name__ == "__main__":
    main()
