"""Start one private, CPU-only OpenAI-compatible model for the Harness PoC."""
import http.client
import secrets
import socket
import subprocess
import time
from contextlib import contextmanager
from pathlib import Path

RUNTIME = Path(__file__).resolve().parents[1] / "runtime"
SERVER = RUNTIME / "llama-b13501/llama-server"
WEIGHTS = RUNTIME / "qwen.gguf"
MODEL = "qwen2.5-0.5b-instruct"
HOST = "127.0.0.1"


@contextmanager
def local_model(run, env):
    if not SERVER.is_file() or not WEIGHTS.is_file():
        raise SystemExit("缺少本地模型或运行库，请先运行 src/setup.sh。")
    with socket.socket() as sock:
        sock.bind((HOST, 0))
        port = sock.getsockname()[1]
    key = secrets.token_hex(24)
    args = [SERVER, "-m", WEIGHTS, "--alias", MODEL, "--offline", "--no-webui",
            "--host", HOST, "--port", str(port), "--device", "none", "-ngl", "0",
            "-np", "1", "-c", "8192", "--temp", "0", "--no-context-shift"]
    log = run / "llama.log"
    with log.open("w") as out, subprocess.Popen(
        args, cwd=run, stdout=out, stderr=out, env={**env, "LLAMA_API_KEY": key}
    ) as proc:
        try:
            for _ in range(180):
                if proc.poll() is not None:
                    raise SystemExit(f"本地模型启动失败，见 {log}")
                conn = http.client.HTTPConnection(HOST, port, timeout=1)
                try:
                    conn.request("GET", "/health")
                    if conn.getresponse().status == 200:
                        break
                except (OSError, http.client.HTTPException):
                    pass
                finally:
                    conn.close()
                time.sleep(0.25)
            else:
                raise SystemExit(f"本地模型启动超时，见 {log}")
            provider = {
                "displayName": "本地 Qwen", "api": "openai-completions",
                "apiKeyEnv": "POC_LOCAL_KEY", "baseURL": f"http://{HOST}:{port}/v1",
                "models": [{"id": MODEL, "name": "Qwen2.5 0.5B 本地", "input": ["text"],
                            "contextWindow": 8192, "maxTokens": 512, "reasoningEfforts": False}],
                "compat": {"supportsDeveloperRole": False, "maxTokensField": "max_tokens"},
                "retryPolicy": {"mode": "normal", "maxRetries": 0},
            }
            yield MODEL, provider, {"POC_LOCAL_KEY": key}
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
