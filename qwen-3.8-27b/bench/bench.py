#!/usr/bin/env python3
"""Benchmark qwen3.8-27b across Ollama / MLX / llama.cpp, one engine at a time.

Each engine: start server -> wait ready -> warm load -> timed run -> stop server.
Streaming is used so we can separate prefill (time-to-first-token) from decode.
"""
import json
import os
import signal
import subprocess
import sys
import time
import urllib.request
import urllib.error

HOME = os.path.expanduser("~")
SCRATCH = "/private/tmp/claude-502/-Users-saurav-air/ae5c3645-4b12-4b2d-abe5-e5b627ad2368/scratchpad"
GGUF_DIR = None
for root, dirs, files in os.walk(f"{HOME}/.cache/huggingface/hub/models--ggml-org--Qwen3.8-27B-GGUF/snapshots"):
    if any(f.startswith("Qwen3.8-27B-Q4_K_M") for f in files):
        GGUF_DIR = root
        break
GGUF = f"{GGUF_DIR}/Qwen3.8-27B-Q4_K_M.gguf"
MTP = f"{GGUF_DIR}/mtp-Qwen3.8-27B-Q4_0.gguf"

PROMPT = (
    "Write a Python function called `merge_intervals` that takes a list of "
    "[start, end] intervals, merges all overlapping ones, and returns the "
    "result sorted by start. Include a docstring and handle the empty case. "
    "Then briefly explain the time complexity."
)
MAX_TOKENS = 300
RESULTS = []


def log(msg):
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


def wait_http(url, timeout=600, want=None):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            with urllib.request.urlopen(url, timeout=5) as r:
                body = r.read().decode()
                if want is None or want in body:
                    return True
        except Exception:
            pass
        time.sleep(3)
    return False


def stream_bench(url, payload, headers=None):
    """POST streaming chat completion; return (ttft, total, n_tokens)."""
    data = json.dumps(payload).encode()
    h = {"content-type": "application/json"}
    if headers:
        h.update(headers)
    req = urllib.request.Request(url, data=data, headers=h, method="POST")
    t0 = time.time()
    ttft = None
    n = 0
    with urllib.request.urlopen(req, timeout=1800) as r:
        for line in r:
            line = line.strip()
            if not line or not line.startswith(b"data:"):
                continue
            chunk = line[5:].strip()
            if chunk == b"[DONE]":
                break
            try:
                d = json.loads(chunk)
            except Exception:
                continue
            delta = (d.get("choices") or [{}])[0].get("delta") or {}
            piece = delta.get("content") or delta.get("reasoning_content") or ""
            if piece:
                if ttft is None:
                    ttft = time.time() - t0
                n += 1
    return ttft or (time.time() - t0), time.time() - t0, n


def kill_all():
    for pat in ["mlx_lm.server", "llama-server", "ollama serve", "ollama runner"]:
        subprocess.run(["pkill", "-f", pat], capture_output=True)
    subprocess.run(["osascript", "-e", 'quit app "Ollama"'], capture_output=True)
    time.sleep(5)


def record(name, ttft, total, ntok, note=""):
    gen_time = max(total - ttft, 1e-6)
    tps = ntok / gen_time if ntok else 0
    RESULTS.append({"engine": name, "ttft": ttft, "total": total,
                    "tokens": ntok, "tok_per_s": tps, "note": note})
    log(f"RESULT {name}: TTFT {ttft:.1f}s | total {total:.1f}s | {ntok} tok | {tps:.1f} tok/s {note}")


# ---------------- 1. OLLAMA ----------------
def bench_ollama():
    log("=== OLLAMA ===")
    kill_all()
    p = subprocess.Popen(["ollama", "serve"], stdout=open(f"{SCRATCH}/bench_ollama.log", "w"),
                         stderr=subprocess.STDOUT)
    try:
        if not wait_http("http://127.0.0.1:11434/api/version", 120):
            log("ollama failed to start")
            return
        log("ollama up, warming model...")
        body = json.dumps({"model": "qwen3.8:27b-mtp-q4_K_M", "stream": False,
                           "messages": [{"role": "user", "content": "hi"}],
                           "options": {"num_predict": 1}}).encode()
        req = urllib.request.Request("http://127.0.0.1:11434/api/chat", data=body,
                                     headers={"content-type": "application/json"})
        urllib.request.urlopen(req, timeout=1800).read()
        log("warm; running timed prompt (native api for exact metrics)")
        body = json.dumps({"model": "qwen3.8:27b-mtp-q4_K_M", "stream": False,
                           "messages": [{"role": "user", "content": PROMPT}],
                           "options": {"num_predict": MAX_TOKENS, "temperature": 0}}).encode()
        req = urllib.request.Request("http://127.0.0.1:11434/api/chat", data=body,
                                     headers={"content-type": "application/json"})
        t0 = time.time()
        d = json.loads(urllib.request.urlopen(req, timeout=1800).read())
        total = time.time() - t0
        pe = d.get("prompt_eval_duration", 0) / 1e9
        ev = d.get("eval_duration", 1) / 1e9
        ec = d.get("eval_count", 0)
        record("Ollama (MTP)", pe, total, ec, f"[native: {ec/max(ev,1e-6):.1f} tok/s decode]")
    except Exception as e:
        log(f"ollama bench failed: {e}")
    finally:
        subprocess.run(["ollama", "stop", "qwen3.8:27b-mtp-q4_K_M"], capture_output=True)
        p.send_signal(signal.SIGTERM)
        kill_all()
        log("ollama stopped")


# ---------------- 2. MLX ----------------
def bench_mlx():
    log("=== MLX ===")
    kill_all()
    p = subprocess.Popen([f"{HOME}/.local/bin/mlx_lm.server", "--model",
                          "mlx-community/Qwen3.8-27B-4bit", "--port", "8080"],
                         stdout=open(f"{SCRATCH}/bench_mlx.log", "w"), stderr=subprocess.STDOUT)
    try:
        if not wait_http("http://127.0.0.1:8080/v1/models", 300):
            log("mlx failed to start")
            return
        log("mlx up, warming (first request loads weights)...")
        stream_bench("http://127.0.0.1:8080/v1/chat/completions",
                     {"model": "mlx-community/Qwen3.8-27B-4bit", "max_tokens": 1,
                      "stream": True, "messages": [{"role": "user", "content": "hi"}]})
        log("warm; running timed prompt")
        ttft, total, n = stream_bench(
            "http://127.0.0.1:8080/v1/chat/completions",
            {"model": "mlx-community/Qwen3.8-27B-4bit", "max_tokens": MAX_TOKENS,
             "temperature": 0, "stream": True,
             "messages": [{"role": "user", "content": PROMPT}]})
        record("MLX (no MTP)", ttft, total, n)
    except Exception as e:
        log(f"mlx bench failed: {e}")
    finally:
        p.send_signal(signal.SIGTERM)
        kill_all()
        log("mlx stopped")


# ---------------- 3. LLAMA.CPP ----------------
def bench_llamacpp(use_mtp):
    name = "llama.cpp (MTP)" if use_mtp else "llama.cpp (plain)"
    log(f"=== {name} ===")
    kill_all()
    cmd = ["llama-server", "-m", GGUF, "--port", "8081", "-c", "8192",
           "-ngl", "99", "--jinja", "--no-webui"]
    if use_mtp:
        cmd += ["-md", MTP, "--draft-max", "3", "--draft-min", "1", "-ngld", "99"]
    p = subprocess.Popen(cmd, stdout=open(f"{SCRATCH}/bench_llamacpp.log", "w"),
                         stderr=subprocess.STDOUT)
    try:
        if not wait_http("http://127.0.0.1:8081/health", 600, want="ok"):
            log(f"{name} failed to start/load")
            return
        log("llama.cpp up, warming...")
        stream_bench("http://127.0.0.1:8081/v1/chat/completions",
                     {"model": "q", "max_tokens": 1, "stream": True,
                      "messages": [{"role": "user", "content": "hi"}]})
        log("warm; running timed prompt")
        ttft, total, n = stream_bench(
            "http://127.0.0.1:8081/v1/chat/completions",
            {"model": "q", "max_tokens": MAX_TOKENS, "temperature": 0, "stream": True,
             "messages": [{"role": "user", "content": PROMPT}]})
        record(name, ttft, total, n)
    except Exception as e:
        log(f"{name} bench failed: {e}")
    finally:
        p.send_signal(signal.SIGTERM)
        kill_all()
        log(f"{name} stopped")


if __name__ == "__main__":
    log(f"GGUF: {GGUF}")
    log(f"prompt: {len(PROMPT)} chars, max_tokens={MAX_TOKENS}")
    kill_all()
    bench_ollama()
    bench_mlx()
    bench_llamacpp(False)
    bench_llamacpp(True)
    kill_all()
    print("\n" + "=" * 78)
    print(f"{'ENGINE':<22}{'TTFT(s)':>10}{'TOTAL(s)':>10}{'TOKENS':>9}{'TOK/S':>9}  NOTE")
    print("=" * 78)
    for r in sorted(RESULTS, key=lambda x: -x["tok_per_s"]):
        print(f"{r['engine']:<22}{r['ttft']:>10.1f}{r['total']:>10.1f}"
              f"{r['tokens']:>9}{r['tok_per_s']:>9.1f}  {r['note']}")
    print("=" * 78)
    json.dump(RESULTS, open(f"{SCRATCH}/bench_results.json", "w"), indent=1)
