"""com.ai_podcast.harness — Chrome Native Messaging, one final reply per input frame."""
import json
import os
import struct
import sys

from summary_contract import HostError, compact, prepare

LENGTH = struct.Struct("=I")  # unsigned, 32 bits, native byte order
MAX_REQUEST = 64 * 1024 * 1024
MAX_RESPONSE = 1024 * 1024


def failure(message):
    return {"success": False, "error": message}


def write_reply(stream, obj):
    body = compact(obj).encode("utf-8")
    if len(body) > MAX_RESPONSE:
        body = compact(failure("总结超过 Chrome 的 1 MiB 响应限制")).encode()
    stream.write(LENGTH.pack(len(body)) + body)
    stream.flush()


def serve(source, target, backend):
    # stdin.buffer is a blocking buffered stream. read(n) waits for n bytes or EOF.
    while True:
        header = source.read(LENGTH.size)
        if not header:
            return
        if len(header) != LENGTH.size:
            write_reply(target, failure("请求长度头不完整"))
            return
        size, = LENGTH.unpack(header)
        if size > MAX_REQUEST:
            write_reply(target, failure("请求超过 Chrome 的 64 MiB 限制"))
            return
        payload = source.read(size)
        if len(payload) != size:
            write_reply(target, failure("请求正文不完整"))
            return
        try:
            request = json.loads(payload.decode("utf-8"))
        except (ValueError, RecursionError):
            write_reply(target, failure("需要有效的 UTF-8 JSON 请求"))
            continue
        try:
            task, ids = prepare(request)
            reply = backend(task, ids)
        except HostError as exc:
            reply = failure(str(exc))
        except Exception:
            # Never forward child stderr, subtitle contents, filesystem paths or credentials.
            reply = failure("本地 Harness 服务异常，请检查安装和本地目录权限")
        write_reply(target, reply)


def main():
    os.umask(0o077)
    # The installer supplies the expected origin. Chrome supplies the actual origin.
    if len(sys.argv) == 3 and sys.argv[2] == "--sync":
        from deepseek_backend import sync_sessions
        sync_sessions()
        return
    if len(sys.argv) != 3 or sys.argv[1].removesuffix("/") != sys.argv[2].removesuffix("/"):
        write_reply(sys.stdout.buffer, failure("调用来源与注册的 Chrome 扩展不符"))
        return
    from deepseek_backend import summarize_video
    serve(sys.stdin.buffer, sys.stdout.buffer, summarize_video)


if __name__ == "__main__":
    try:
        main()
    except BrokenPipeError:
        pass  # Chrome closed the port; the saved run still guards against a second charge.
