"""Adapter for the paid Harness PoC. The Chrome transport never sees credentials or logs."""
import fcntl
import hashlib
import json
import os
import subprocess
from pathlib import Path

from attach_interview import attach
from interview import ACCOUNT, LIMIT, MODEL, WORKSPACE, balance, check, command, environment, save, verify
from poc import DSH, summarize
from summary_contract import HostError, response

APP_DIR = Path.home() / "Library/Application Support/AI Podcast/Harness"
RUNS = APP_DIR / "runs"


def generate(run, task, digest):
    if not os.access(DSH, os.X_OK):
        raise HostError("未找到 DeepSeek Harness，请安装 macOS 桌面版")
    if not WORKSPACE.is_dir():
        raise HostError("请先在 DeepSeek Harness 中初始化默认工作区")
    try:
        info = check(run, ACCOUNT)  # No model runner in the account-check profile.
        if info["status"] == "signed-out":
            raise HostError("请先登录 DeepSeek Harness 桌面版")
        if info["status"] != "ready":
            raise HostError("无法查询 DeepSeek 账户，请检查网络和登录状态")
        if info["provider"] != "deepseek-account" or info["model"] != MODEL or info["limit"] != LIMIT:
            raise HostError("Harness 模型或输出上限与预期不符，未提交请求")
        if balance(info) <= 0:
            raise HostError("DeepSeek Harness 账户余额不足")
    except (OSError, RuntimeError, ValueError, KeyError, subprocess.SubprocessError):
        raise HostError("Harness 账户检查失败，请检查桌面版安装和登录状态") from None

    try:
        result = summarize(command(run, ACCOUNT, digest=digest), task, WORKSPACE, environment(run))
    except subprocess.TimeoutExpired:
        (run / "unconfirmed").touch()
        raise HostError("Harness 总结超时，已停止等待，未自动重试") from None
    except (SystemExit, OSError, ValueError, KeyError, subprocess.SubprocessError):
        # The legacy CLI exception can contain stderr, event data and parts of the transcript.
        raise HostError("Harness 未完成总结，请检查网络、余额和模型状态，未自动重试") from None
    try:
        verify(run, task, result)  # Correlate dispatch digest, persisted turn, text and session ID.
    except Exception:
        # Fail closed even if a future Harness release didn't run the audit hook.
        (run / "unconfirmed").touch()
        raise HostError("Harness 已返回，但持久化会话核验失败，已阻止重复付费") from None
    return {**result, "verified": True}


def register(run):
    """Desktop JSON storage has no process lock. Never force-close the app or edit it live."""
    try:
        with (RUNS / "workspace.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            if (run / "workspace.json").is_file():
                return True
            return attach(run) is not None
    except (OSError, ValueError, KeyError, RuntimeError, subprocess.SubprocessError):
        # The verified session is already in ~/.dsh/sessions. Registration can be retried offline.
        return False


def sync_sessions():
    """Retry desktop registration only. This path never calls generate()."""
    pending = [p.parent for p in RUNS.glob("*/result.json")
               if not (p.parent / "workspace.json").exists()]
    failed = sum(not register(run) for run in pending)
    print(f"新登记 {len(pending) - failed} 条，仍待登记 {failed} 条。")
    if failed:
        raise SystemExit("请完全退出 DeepSeek Harness 桌面版，并检查默认工作区后重新同步。")


def summarize_video(task, ids):
    digest = hashlib.sha256(task.encode("utf-8")).hexdigest()
    run = RUNS / digest
    run.mkdir(mode=0o700, parents=True, exist_ok=True)
    path = run / "result.json"
    # sendNativeMessage launches a separate process per request. A Python thread lock isn't enough.
    with (run / "request.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if path.exists():
            result = json.loads(path.read_text(encoding="utf-8"))
        elif (run / "audit.json").exists() or (run / "unconfirmed").exists():
            raise HostError("此输入已有提交记录但结果未确认，请检查 Harness 会话，已阻止重复付费")
        else:
            result = generate(run, task, digest)
            # Publish only completed turns. An interrupted process still leaves the exclusive audit.
            save(run, "result.part", result)
            (run / "result.part").replace(path)
    register(run)
    return response(result["summary"], ids, result["sessionId"])
