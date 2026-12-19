"""Register the completed interview in the existing desktop workspace while the UI is closed."""
import argparse
import json
import os
import subprocess
from pathlib import Path
from interview import ACCOUNT, DSH, WORKSPACE, environment, overlay, save


def attach(run):
    """Register a verified session or defer it while the desktop host is running."""
    run = run.resolve()
    info = json.loads((run / "result.json").read_text())
    sid = info["sessionId"]
    if not info["verified"] or sid != json.loads((run / "audit.json").read_text())["sessionId"]:
        raise ValueError("未完成模型输入校验")
    # Don't run concurrently with a desktop host. The JSON storage has no cross-process lock.
    processes = subprocess.check_output(["/bin/ps", "-A", "-o", "comm="], text=True)
    if "/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness" in processes.splitlines():
        return None
    storage = ACCOUNT / "storages"
    def registry():
        return json.loads((storage / "workspace.json").read_text())
    before = registry()
    if not before["global"]["initialized"] or before["global"].get("pending"):
        raise ValueError("工作区尚未就绪")
    disabled = {"headless-runner", "llm-deepseek-account", "credentials", "authorization", "deepseek-account"}
    config = [item for item in overlay(ACCOUNT, False) if item["id"] not in disabled]
    config.extend({"id": name, "disabled": True} for name in sorted(disabled))
    config += [{"id": "storage-json", "config": {"root": str(storage)}},
               {"insert": [{"id": "workspace", "name": "@deepseek-ai/dsh-workspace"},
                           {"id": "interview-attach",
                            "name": str(Path(__file__).with_name("harness_attach.mjs").resolve()),
                            "config": {"sessionId": sid, "workspace": str(WORKSPACE)}}]}]
    save(run, "attach.yml", config)
    cmd = [DSH, "headless", "--patch", run / "attach.yml", "register"]
    result = subprocess.run(cmd, env=environment(run), cwd=run, timeout=25, capture_output=True, text=True)
    if result.returncode or not result.stdout.strip():
        raise RuntimeError("Harness 工作区登记失败")
    after = registry()
    for key, old in before["tables"]["workspaces"].items():
        if old["path"] == str(WORKSPACE):
            new = after["tables"]["workspaces"][key]
            if sid not in old["sessionIds"]:
                old["sessionIds"].insert(0, sid)
            old["updatedAt"] = new["updatedAt"]
    if before != after:
        raise ValueError("工作区变化超出预期，需检查")
    report = json.loads(result.stdout.strip().splitlines()[-1])
    save(run, "workspace.json", report)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run", type=Path)
    args = parser.parse_args()
    os.umask(0o077)
    report = attach(args.run)
    if report is None:
        raise SystemExit("请先关闭桌面应用再登记会话")
    print(report)


if __name__ == "__main__":
    main()
