"""Send a transcript to Harness and continue its persisted session in Harness Web."""
import argparse
import json
import os
import subprocess
import sys
import uuid
from pathlib import Path

HERE = Path(__file__).resolve().parent
RUNS = HERE.parent / "runs"
DSH = Path("/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh")
PERSONA = "你是中文视频助手。根据用户提供的文字稿回答问题。"


def patches(model, provider, web):
    # These are CLI overlays for this process only. No edits to ~/.dsh.
    disabled = "session-title-llm session-log-deepseek session-telemetry-otel llm-deepseek llm-deepseek-account"
    if not web:
        disabled += (" agent-instructions tool-bash tool-pwsh tool-jobs tool-fs tool-fs-search"
                     " tool-skill tool-subagent-control tool-subagent tool-subagent-fork"
                     " tool-workflow tool-todo tool-goal tool-web")
    items = [{"id": name, "disabled": True} for name in disabled.split()]
    items += [
        {"id": "llm-pi-ai", "config": {"providers": {"poc-local": provider}}},
        {"id": "agent-default-model", "config": {"provider": "poc-local", "model": model}},
        {"id": "system-prompt", "config": {"includeHarnessIdentity": False,
          "includeRuntimeContext": False, "personaPrefix": PERSONA}},
    ]
    if web:
        # Tool-free standard preset for the Web UI when resuming the CLI session.
        persona = {"id": "persona", "name": "@deepseek-ai/dsh-persona",
                   "config": {"prefix": PERSONA, "complete": True, "includeRuntimeContext": False}}
        items.append({"id": "preset-standard", "config": {"id": "standard", "order": 1,
                                                          "plugins": [persona]}})
    return items


def summarize(command, task, cwd, env):
    response = subprocess.run(
        [*command, "--permission-mode", "read-only", "--json", "-"], input=task,
        capture_output=True, text=True, cwd=cwd, env=env, timeout=180)
    events = [json.loads(line) for line in response.stdout.splitlines() if line.strip()]
    final = events[-1] if events else {}
    if (response.returncode or final.get("type") != "final"
            or (final.get("reason") or {}).get("kind") != "completed"
            or not final.get("text", "").strip()):
        raise SystemExit(f"Harness 未完成请求。\n{response.stderr}\n{events[-3:]}")
    return {"sessionId": final["sessionId"], "summary": final["text"]}


def main():
    from local_model import local_model

    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--transcript", type=Path, default=HERE / "sample.txt")
    ap.add_argument("--prompt", default="请用一句中文概括这段文字稿的主要内容。")
    mode = ap.add_mutually_exclusive_group()
    mode.add_argument("--open", metavar="RUN_ID", type=uuid.UUID, help="重新打开已有验证会话")
    mode.add_argument("--no-web", action="store_true", help="只输出 JSON，随后停止模型")
    args = ap.parse_args()
    os.umask(0o077)
    run = RUNS / str(args.open or uuid.uuid4())
    result = run / "result.json"
    if args.open and not result.is_file():
        ap.error("未找到该次验证记录")
    cwd = run / "视频总结"
    cwd.mkdir(parents=True, exist_ok=bool(args.open))
    env = {"PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "HOME": str(run),
           "DSH_HOME": str(run / "dsh"), "DSH_PERMISSION_MODE": "read-only",
           "LANG": "zh_CN.UTF-8"}
    with local_model(run, env) as (model, provider, auth):
        env.update(auth)

        def command(profile):
            overlay = run / f"{profile}.patch.yml"
            overlay.write_text(json.dumps(patches(model, provider, profile == "web"),
                                          ensure_ascii=False, indent=2), encoding="utf-8")
            return [DSH, profile, "--patch", overlay]

        if not args.open:
            transcript = args.transcript.read_text(encoding="utf-8").strip()
            if not transcript or not args.prompt.strip():
                ap.error("文字稿和 Prompt 不能为空")
            task = f"{args.prompt}\n\n{transcript}"
            answer = summarize(command("headless"), task, cwd, env)
            data = json.dumps({"runId": run.name, "model": model, **answer}, ensure_ascii=False)
            result.write_text(data + "\n", encoding="utf-8")
            print(data, flush=True)
        if not args.no_web:
            print(f"会话目录 {run}\n按 Ctrl+C 关闭本地服务。", file=sys.stderr)
            subprocess.run([*command("web"), "--host", "127.0.0.1", "--port", "0", "--no-open"],
                           cwd=cwd, env=env, check=True)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
