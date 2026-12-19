"""Offline smoke tests. No Chrome profile, Harness login, model or network needed."""
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / "src"))

import deepseek_backend as backend
from native_host import LENGTH, MAX_REQUEST, serve
from summary_contract import HostError, compact, prepare, response

REQUEST = {
    "action": "summarize",
    "video": {"bvid": "BV1A4iXBGEnM", "title": "访谈 🎙️", "duration": 10},
    "segments": [{"id": 1, "start": 0.5, "end": 3.2, "text": "第一段\n原文"},
                 {"id": 3, "start": 5, "end": 9, "text": "保留原始编号。"}],
}
SECTION = {"title": "举例", "content": "详细展开",
           "references": [{"segment_id": 3, "description": "原始编号"}]}
ANSWER = {"core_idea": "观点。", "sections": [SECTION]}
SESSION = "session-offline-fixture"


def frame(value):
    payload = value if isinstance(value, bytes) else compact(value).encode()
    return LENGTH.pack(len(payload)) + payload


def unpack(data):
    frames = []
    while data:
        size, = LENGTH.unpack(data[:4])
        if size > len(data) - 4:
            raise AssertionError("truncated response")
        frames.append(json.loads(data[4:4+size].decode()))
        data = data[4+size:]
    return frames


def exchange(data):
    target = io.BytesIO()
    serve(io.BytesIO(data), target, backend.summarize_video)
    return unpack(target.getvalue())


class HostSmoke(unittest.TestCase):
    def setUp(self):
        self.runs = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(backend, "RUNS", self.runs))
        self.attach = self.enterContext(patch.object(backend, "attach", return_value=None))
        self.generate = self.enterContext(patch.object(backend, "generate", return_value={
            "summary": compact(ANSWER), "sessionId": SESSION, "verified": True,
        }))

    def test_utf8_and_repeated_frames(self):
        replies = exchange(frame(REQUEST) * 2)
        self.assertEqual(replies, [{"success": True, **ANSWER, "session_id": SESSION}] * 2)
        self.generate.assert_called_once()
        task = self.generate.call_args.args[1]
        self.assertIn(compact([1, "第一段\n原文"]), task)
        self.assertIn(compact([3, "保留原始编号。"]), task)
        self.assertNotIn("[2,", task)

    def test_invalid_payloads_do_not_call_harness(self):
        row = REQUEST["segments"][0]
        invalid = [dict(REQUEST, action="other"), dict(REQUEST, segments=[])]
        invalid += [dict(REQUEST, segments=[dict(row, **change)]) for change in
                    ({"id": True}, {"id": 0}, {"end": 11}, {"start": -1}, {"text": " "})]
        replies = exchange(frame(b"\xff") + frame(b"{") + b"".join(map(frame, invalid)))
        self.assertEqual(len(replies), len(invalid) + 2)
        for reply in replies:
            self.assertEqual(set(reply), {"success", "error"})
            self.assertFalse(reply["success"])
        for broken in [b"\x01", LENGTH.pack(5) + b"x", LENGTH.pack(MAX_REQUEST + 1)]:
            self.assertFalse(exchange(broken)[0]["success"])
        self.generate.assert_not_called()

    def test_bad_references_are_rejected_even_when_cached(self):
        ref = {"description": "错误引用", "segment_id": 2}  # In range by count, absent from input.
        self.generate.return_value["summary"] = compact(dict(ANSWER, sections=[dict(SECTION, references=[ref])]))
        for reply in exchange(frame(REQUEST) * 2):
            self.assertFalse(reply["success"])
            self.assertIn("segment_id", reply["error"])
        self.generate.assert_called_once()
        for bad in (True, 1.0, "1", -1, None):
            ref["segment_id"] = bad
            with self.assertRaises(HostError):
                response(compact(dict(ANSWER, sections=[dict(SECTION, references=[ref])])), {1}, SESSION)

    def test_output_schema_and_session_ownership(self):
        forged = dict(ANSWER, success=False, session_id="invented", extra="ignored")
        self.assertEqual(response("```json\n" + compact(forged) + "\n```", {3}, SESSION),
                         {"success": True, **ANSWER, "session_id": SESSION})
        for bad in ["not JSON", "[]", "{}", compact(dict(ANSWER, sections=[])),
                    compact(dict(ANSWER, sections=[dict(SECTION, references=[])]))]:
            with self.assertRaises(HostError):
                response(bad, {3}, SESSION)

    def test_dispatched_but_unconfirmed_request_is_not_retried(self):
        import hashlib
        task, _ = prepare(REQUEST)
        run = self.runs / hashlib.sha256(task.encode()).hexdigest()
        run.mkdir()
        (run / "audit.json").write_text("{}")
        self.assertFalse(exchange(frame(REQUEST))[0]["success"])
        self.generate.assert_not_called()


@unittest.skipUnless(sys.platform == "darwin" and backend.DSH.is_file(), "macOS Harness only")
class InstalledHostSmoke(unittest.TestCase):
    def test_registration_and_caller_in_private_home(self):
        with tempfile.TemporaryDirectory(prefix="host test ") as home:
            env = {"HOME": home, "PATH": "/usr/bin:/bin"}
            ext = "a" * 32
            subprocess.run([sys.executable, "-B", ROOT / "install.py", ext], env=env,
                           check=True, capture_output=True)
            manifest = Path(home) / "Library/Application Support/Google/Chrome/NativeMessagingHosts/com.ai_podcast.harness.json"
            info = json.loads(manifest.read_text())
            origin = f"chrome-extension://{ext}/"
            self.assertEqual(info["allowed_origins"], [origin])
            self.assertEqual(info["name"], "com.ai_podcast.harness")
            self.assertEqual(info["type"], "stdio")
            self.assertTrue(os.access(info["path"], os.X_OK))
            for caller, error in [(origin, "action"), ("chrome-extension://" + "b"*32 + "/", "来源")]:
                p = subprocess.run([info["path"], caller], input=frame({}), env=env,
                                   check=True, capture_output=True, timeout=10)
                reply, = unpack(p.stdout)
                self.assertFalse(reply["success"])
                self.assertIn(error, reply["error"])


if __name__ == "__main__":
    unittest.main()
