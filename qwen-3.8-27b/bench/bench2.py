#!/usr/bin/env python3
"""Round 2: llama.cpp with CORRECT MTP flags + MLX with robust (non-stream) timing.

Round 1 mistakes this fixes:
  - `-md X --draft-max N` : --draft-max was removed from llama.cpp.
    MTP needs `--spec-type draft-mtp --spec-draft-n-max N`.
  - MLX measured via SSE parsing, which returned 0 tokens.
    Now uses a non-streaming request and the server's own usage counts.
"""
import json, os, signal, subprocess, time, urllib.request

HOME = os.path.expanduser("~")
SCRATCH = os.path.dirname(os.path.abspath(__file__))
SNAP = None
for root, dirs, files in os.walk(
        f"{HOME}/.cache/huggingface/hub/models--ggml-org--Qwen3.8-27B-GGUF/snapshots"):
    if any(f.startswith("Qwen3.8-27B-Q4_K_M") for f in files):
        SNAP = root
        break
GGUF = f"{SNAP}/Qwen3.8-27B-Q4_K_M.gguf"
MTP = f"{SNAP}/mtp-Qwen3.8-27B-Q4_0.gguf"

PROMPT = (
    "Write a Python function called `merge_intervals` that takes a list of "
    "[start, end] intervals, merges all overlapping ones, and returns the "
    "result sorted by start. Include a docstring and handle the empty case. "
    "Then briefly explain the time complexity."
)
MAX_TOKENS = 300
RESULTS = []


def log(m):
    print(f"[{time.strftime('%H:%M:%S')}] {m}", flush=True)


def kill_all():
    for pat in ["mlx_lm.server", "llama-server", "ollama serve"]:
        subprocess.run(["pkill", "-f", pat], capture_output=True)
    time.sleep(5)


def post(url, payload, timeout=1800):
    req = urllib.request.Request(url, data=json.dumps(payload).encode(),
                                 headers={"content-type": "application/json"}, method="POST")
    return json.loads(urllib.request.urlopen(req, timeout=timeout).read())


def wait(url, timeout, want=None):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            b = urllib.request.urlopen(url, timeout=5).read().decode()
            if want is None or want in b:
                return True
        except Exception:
            pass
        time.sleep(3)
    return False


def record(engine, total, ntok, note=""):
    tps = ntok / max(total, 1e-6)
    RESULTS.append({"engine": engine, "total_s": round(total, 1), "tokens": ntok,
                    "tok_per_s": round(tps, 1), "note": note})
    log(f"RESULT {engine}: {total:.1f}s | {ntok} tok | {tps:.1f} tok/s {note}")


def bench_llamacpp_mtp():
    log("=== llama.cpp + MTP (correct flags) ===")
    kill_all()
    cmd = ["llama-server", "-m", GGUF, "-md", MTP, "--port", "8081",
           "-c", "8192", "-ngl", "99", "-ngld", "99", "-fa", "on",
           "--cache-type-k", "f16", "--cache-type-v", "f16",
           "--spec-type", "draft-mtp", "--spec-draft-n-max", "2",
           "--jinja", "--no-webui"]
    log(" ".join(cmd))
    p = subprocess.Popen(cmd, stdout=open(f"{SCRATCH}/bench2_llamacpp_mtp.log", "w"),
                         stderr=subprocess.STDOUT)
    try:
        if not wait("http://127.0.0.1:8081/health", 600, "ok"):
            log("FAILED to start — see bench2_llamacpp_mtp.log")
            return
        post("http://127.0.0.1:8081/v1/chat/completions",
             {"model": "q", "max_tokens": 1, "messages": [{"role": "user", "content": "hi"}]})
        log("warm; timed run")
        t0 = time.time()
        d = post("http://127.0.0.1:8081/v1/chat/completions",
                 {"model": "q", "max_tokens": MAX_TOKENS, "temperature": 0,
                  "messages": [{"role": "user", "content": PROMPT}]})
        total = time.time() - t0
        ct = d.get("usage", {}).get("completion_tokens", 0)
        record("llama.cpp (MTP)", total, ct)
    except Exception as e:
        log(f"failed: {e}")
    finally:
        p.send_signal(signal.SIGTERM)
        kill_all()
        log("stopped")


def bench_mlx():
    log("=== MLX (fixed measurement) ===")
    kill_all()
    p = subprocess.Popen([f"{HOME}/.local/bin/mlx_lm.server", "--model",
                          "mlx-community/Qwen3.8-27B-4bit", "--port", "8080"],
                         stdout=open(f"{SCRATCH}/bench2_mlx.log", "w"), stderr=subprocess.STDOUT)
    try:
        if not wait("http://127.0.0.1:8080/v1/models", 300):
            log("FAILED to start")
            return
        log("warming (loads weights)")
        post("http://127.0.0.1:8080/v1/chat/completions",
             {"model": "mlx-community/Qwen3.8-27B-4bit", "max_tokens": 1,
              "messages": [{"role": "user", "content": "hi"}]})
        log("warm; timed run")
        t0 = time.time()
        d = post("http://127.0.0.1:8080/v1/chat/completions",
                 {"model": "mlx-community/Qwen3.8-27B-4bit", "max_tokens": MAX_TOKENS,
                  "temperature": 0, "messages": [{"role": "user", "content": PROMPT}]})
        total = time.time() - t0
        ct = d.get("usage", {}).get("completion_tokens", 0)
        record("MLX (no MTP)", total, ct)
    except Exception as e:
        log(f"failed: {e}")
    finally:
        p.send_signal(signal.SIGTERM)
        kill_all()
        log("stopped")


if __name__ == "__main__":
    kill_all()
    bench_llamacpp_mtp()
    bench_mlx()
    kill_all()
    json.dump(RESULTS, open(f"{SCRATCH}/bench2_results.json", "w"), indent=1)
    print("\n" + "=" * 60)
    for r in RESULTS:
        print(f"{r['engine']:<22}{r['total_s']:>8}s{r['tokens']:>7} tok{r['tok_per_s']:>8} tok/s")
    print("=" * 60)
