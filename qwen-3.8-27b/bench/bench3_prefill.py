#!/usr/bin/env python3
"""Prefill benchmark: the metric that actually decides how a coding agent feels.

Decode tok/s is what everyone quotes, but an agent harness sends a huge system
prompt + tool schemas on every turn. If prefill is slow you stare at a blank
screen for minutes before the first token, regardless of decode speed.

Sends a ~6k-token prompt, asks for 1 token, and times it.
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

# ~6k tokens of realistic agent-ish context
PARA = ("You are a coding assistant with access to tools. The repository contains "
        "a Python service that ingests events, validates them against a schema, "
        "and writes them to a queue. Handle errors carefully and never drop data. ")
BIG = PARA * 300
RESULTS = []


def log(m):
    print(f"[{time.strftime('%H:%M:%S')}] {m}", flush=True)


def kill_all():
    for pat in ["mlx_lm.server", "llama-server", "ollama serve"]:
        subprocess.run(["pkill", "-f", pat], capture_output=True)
    time.sleep(5)


def post(url, payload, timeout=3600):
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


def measure(engine, url, model):
    # warm (small) so weights are resident
    post(url, {"model": model, "max_tokens": 1,
               "messages": [{"role": "user", "content": "hi"}]})
    log("warm; sending big prompt")
    t0 = time.time()
    d = post(url, {"model": model, "max_tokens": 1, "temperature": 0,
                   "messages": [{"role": "user", "content": BIG + "\n\nReply with just: DONE"}]})
    dt = time.time() - t0
    pt = d.get("usage", {}).get("prompt_tokens", 0)
    RESULTS.append({"engine": engine, "prompt_tokens": pt, "prefill_s": round(dt, 1),
                    "prefill_tok_per_s": round(pt / max(dt, 1e-6), 1)})
    log(f"RESULT {engine}: {pt} prompt tok in {dt:.1f}s = {pt/max(dt,1e-6):.0f} tok/s prefill")


log("=== llama.cpp + MTP prefill ===")
kill_all()
p = subprocess.Popen(
    ["llama-server", "-m", GGUF, "-md", MTP, "--port", "8081", "-c", "16384",
     "-ngl", "99", "-ngld", "99", "-fa", "on", "--cache-type-k", "f16",
     "--cache-type-v", "f16", "--spec-type", "draft-mtp", "--spec-draft-n-max", "2",
     "--jinja", "--no-webui"],
    stdout=open(f"{SCRATCH}/bench3_llamacpp.log", "w"), stderr=subprocess.STDOUT)
try:
    if wait("http://127.0.0.1:8081/health", 600, "ok"):
        measure("llama.cpp (MTP)", "http://127.0.0.1:8081/v1/chat/completions", "q")
    else:
        log("llama.cpp FAILED to start")
except Exception as e:
    log(f"llama.cpp failed: {e}")
finally:
    p.send_signal(signal.SIGTERM)
    kill_all()

log("=== MLX prefill ===")
p = subprocess.Popen([f"{HOME}/.local/bin/mlx_lm.server", "--model",
                      "mlx-community/Qwen3.8-27B-4bit", "--port", "8080"],
                     stdout=open(f"{SCRATCH}/bench3_mlx.log", "w"), stderr=subprocess.STDOUT)
try:
    if wait("http://127.0.0.1:8080/v1/models", 300):
        measure("MLX", "http://127.0.0.1:8080/v1/chat/completions",
                "mlx-community/Qwen3.8-27B-4bit")
    else:
        log("MLX FAILED to start")
except Exception as e:
    log(f"MLX failed: {e}")
finally:
    p.send_signal(signal.SIGTERM)
    kill_all()

json.dump(RESULTS, open(f"{SCRATCH}/bench3_results.json", "w"), indent=1)
print("\n" + "=" * 60)
for r in RESULTS:
    print(f"{r['engine']:<20}{r['prompt_tokens']:>7} tok{r['prefill_s']:>8}s"
          f"{r['prefill_tok_per_s']:>9} tok/s")
print("=" * 60)
