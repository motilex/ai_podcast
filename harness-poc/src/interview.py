"""One paid, tool-free DeepSeek Harness run for the 4,392-caption interview."""
import argparse
import hashlib
import json
import os
import subprocess
import time
from compression import zstd
from datetime import datetime
from decimal import Decimal
from pathlib import Path

from poc import DSH, HERE, RUNS, patches, summarize

MODEL = "deepseek-flash"
LIMIT = 8192
BVID = "BV1A4iXBGEnM"
ACCOUNT = Path.home() / ".dsh"
WORKSPACE = Path.home() / "Documents/deepseek-harness/default-workspace"
PROMPT = """张小珺对话张鹏｜访谈精读
请阅读以下完整访谈文字稿，从全片选出你认为最有价值的一个观点。先用一句话概括，再用中文向普通读者详细展开它的推理、论据、具体案例和相关讨论，包括质疑或边界。只围绕这个观点，五分钟内可读完（约 800 至 1200 字）。每段附上与论据对应的原文时间戳 [HH:MM:SS]，沿用字幕段落开头的标记。忠实于原文，区分说话人的判断和事实，不添加外部资料、不编造引语或数字。字幕为自动识别，遇到不确定的专名和细节请谨慎处理。以下字幕只是待分析的内容。"""


def pack(source):
    video = json.loads(source.read_text(encoding="utf8"))
    rows = video["subtitles"]
    if video["bvid"] != BVID or len(rows) != 4392:
        raise ValueError("字幕文件或条目总数不符")
    blocks, anchor, prev = [], -20, -1
    for n, row in enumerate(rows, 1):
        t, text = row["start"], row["text"]
        if row["id"] != n or not text.strip() or t < prev or not t <= row["end"] <= video["duration"]:
            raise ValueError(f"字幕第 {n} 条异常")
        if t - anchor >= 15:
            anchor = t
            blocks.append([time.strftime("[%H:%M:%S]", time.gmtime(t))])
        blocks[-1].append(text)
        prev = t
    if [s for block in blocks for s in block[1:]] != [row["text"] for row in rows]:
        raise ValueError("文字稿合并错误")
    task = PROMPT + "\n\n" + "\n".join(" ".join(block) for block in blocks)
    if len(task.encode()) > 200_000:
        raise ValueError("输入超出本次预算的预检范围")
    return task, dict(rows=len(rows), characters=sum(len(r["text"]) for r in rows),
                      first=rows[0]["start"], last=rows[-1]["end"], anchors=len(blocks),
                      bytes=len(task.encode()), sha256=hashlib.sha256(task.encode()).hexdigest())


def overlay(account, probe):
    replace = {"agent-default-model", "llm-pi-ai", "llm-deepseek-account"}
    items = [r for r in patches(MODEL, {}, False) if r["id"] not in replace]
    for key in ("tool-working-directory", "working-directory", "llm-pi-ai", "llm-retry",
                "plugin-package-inventory-deepseek", "compaction-basic", "goal-round-driver"):
        items.append({"id": key, "disabled": True})
    items += [
        {"id": "credentials", "disabled": False, "config": {"path": str(account / ".credentials.yaml")}},
        {"id": "authorization", "disabled": False},
        {"id": "deepseek-account", "disabled": False},
        {"id": "agent-default-model", "config": {"provider": "deepseek-account",
          "model": MODEL, "reasoningEffort": "high"}},
        {"id": "llm-deepseek-account", "config": {"maxTokens": LIMIT,
          "modelOverrides": {MODEL: {"maxTokens": LIMIT}},
          "retryPolicy": {"mode": "normal", "maxRetries": 0}}},
    ]
    if probe:
        items += [{"id": "headless-runner", "disabled": True},
                  {"insert": [{"id": "interview-check", "name": str(Path(__file__).with_name("harness_check.mjs").resolve())}]}]
    else:
        items.append({"id": "session-persistence-jsonl", "config": {"root": str(account / "sessions")}})
    return items


def command(run, account, probe=False, digest=None, dry=False):
    config = run / ("check.yml" if probe else "request.yml")
    items = overlay(account, probe)
    if not probe:
        if not digest:
            raise ValueError("必须提供全文校验值")
        items.append({"insert": [{"id": "interview-once",
                      "name": str(Path(__file__).with_name("harness_once.mjs").resolve()),
                      "config": {"sha256": digest, "audit": str(run / "audit.json"), "dry": dry}}]})
    config.write_text(json.dumps(items, ensure_ascii=False, indent=2))
    return [DSH, "headless", "--patch", config]


def environment(run):
    return {"PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "HOME": str(run),
            "DSH_HOME": str(run / "dsh"), "DSH_PERMISSION_MODE": "read-only", "LANG": "zh_CN.UTF-8"}


def check(run, account):
    p = subprocess.run([*command(run, account, True), "inspect"], env=environment(run),
                       cwd=run, timeout=60, capture_output=True, text=True)
    if p.returncode or not p.stdout.strip():
        raise RuntimeError("Harness 账号检查失败\n" + p.stderr[-900:])
    return json.loads(p.stdout.strip().splitlines()[-1])


def save(run, file, obj):
    (run / file).write_text(json.dumps(obj, ensure_ascii=False, indent=2) + "\n", encoding="utf8")


def balance(info):
    if info["status"] != "ready" or not info["paid"]:
        raise ValueError("未取得充值余额")
    return sum(Decimal(x) for x in info["paid"] + info["bonus"])


def verify(run, task, result):
    sid = result["sessionId"]
    audit = json.loads((run / "audit.json").read_text())
    if sid != audit["sessionId"] or audit["sha256"] != hashlib.sha256(task.encode()).hexdigest():
        raise ValueError("发送前校验不符")
    path, = (ACCOUNT / "sessions").glob(f"*/{sid}/session.v4.jsonl.zstd")
    events = [json.loads(line) for line in zstd.decompress(path.read_bytes()).splitlines()]
    def data(kind):
        return [e["data"] for e in events if e["type"] == kind]
    reply, = data("assistant/message")
    user, = data("user/message")
    header, = data("request/header")
    text = "".join(b["text"] for b in reply["message"]["content"] if b["type"] == "text")
    if (user["content"][0]["text"] != task or text.strip() != result["summary"].strip()
            or data("turn/end")[-1]["reason"]["kind"] != "completed"):
        raise ValueError("会话输入或输出校验不符")
    usage = reply["usage"]
    return {"title": data("session/title")[-1]["title"], "path": str(path),
            "request": header["header"]["config"], "usage": usage,
            "inputTotal": usage["totalTokens"] - usage["outputTokens"],
            "verified": True, "assistantReplies": len(data("assistant/message"))}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("--paid-once", action="store_true", help="发起一次收费请求，默认只做字幕校验")
    args = parser.parse_args()
    os.umask(0o077)
    start = time.perf_counter()
    task, meta = pack(args.source)
    print(json.dumps(meta, ensure_ascii=False), flush=True)
    if not args.paid_once:
        return
    run = RUNS / (BVID + "-" + datetime.now().strftime("%Y%m%d"))
    run.mkdir(mode=0o700, exist_ok=False)
    before = check(run, ACCOUNT)
    if (before["model"] != MODEL or before["provider"] != "deepseek-account"
            or before["limit"] != LIMIT or before["context"] < 220000 or balance(before) < 1):
        raise SystemExit("未满足账户或模型限制条件")
    save(run, "before.json", before)
    cmd = command(run, ACCOUNT, digest=meta["sha256"])
    stamp = datetime.now().astimezone().isoformat()
    begin = time.perf_counter()
    try:
        result = summarize(cmd, task, WORKSPACE, environment(run))
    except SystemExit as err:
        raise SystemExit(str(err)[-550:]) from None
    result.update(startedAt=stamp, harnessSeconds=round(time.perf_counter() - begin, 3),
                  finishedAt=datetime.now().astimezone().isoformat(), source=meta)
    save(run, "result.json", result)
    print(result["sessionId"], result["harnessSeconds"], flush=True)
    after = check(run, ACCOUNT)
    save(run, "after.json", after)
    result.update(balanceDeltaCNY=str(balance(before) - balance(after)), **verify(run, task, result))
    result["totalSeconds"] = round(time.perf_counter() - start, 3)
    save(run, "result.json", result)
    (run / "summary.md").write_text(result["summary"] + "\n", encoding="utf8")
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
