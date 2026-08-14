# Qwen 3.8 27B — local engine bake-off

Not a coding session (yet) — this folder answers a narrower question first:
**which local engine actually runs Qwen 3.8 27B fastest on a 128GB Mac**, and what breaks
when you try to point a coding agent at it.

Full numbers and gotchas: **[RESULTS.md](RESULTS.md)**.
The prompt that kicked it off, and the prompts fed to the models: **[PROMPT.md](PROMPT.md)**.

## The short version

| | Winner | Why |
|---|---|---|
| Decode speed | MLX (19.2 tok/s) | 10% ahead of llama.cpp |
| Prefill speed | **llama.cpp + MTP (122 tok/s)** | 2× MLX |
| **Best for agents** | **llama.cpp + MTP** | ~1.8× faster per real turn |

Ollama measured 7.0 tok/s — the same as llama.cpp with speculative decoding **off** — so it
doesn't appear to be getting the MTP uplift it ships the weights for.

## Run it yourself

```bash
# 1. Get the GGUFs (main + MTP draft module + vision projector)
hf download ggml-org/Qwen3.8-27B-GGUF \
  Qwen3.8-27B-Q4_K_M.gguf mtp-Qwen3.8-27B-Q4_0.gguf mmproj-Qwen3.8-27B-Q8_0.gguf

# 2. Start the winning config
./qwen3.8-27b-start-server.sh        # llama.cpp + MTP on :8081

# 3. Reproduce the benchmarks (each starts/stops its own server)
python3 bench/bench2.py              # decode: llama.cpp+MTP vs MLX
python3 bench/bench3_prefill.py      # prefill: the metric that decides agent feel
```

`bench/bench.py` is the original 4-engine sweep (Ollama / MLX / llama.cpp plain / llama.cpp
MTP). Its MTP run is **known-broken** — it used the removed `--draft-max` flag — and it's kept
here only because its Ollama and llama.cpp-plain numbers are valid and reproducible.
`bench2.py` is the corrected version.

## Hooking it to Pi

```jsonc
// ~/.pi/agent/models.json
"llamacpp-qwen38": {
  "baseUrl": "http://127.0.0.1:8081/v1",
  "api": "openai-completions",
  "apiKey": "none",
  "models": [{ "id": "qwen3.8-27b-q4km", "contextWindow": 32768, "reasoning": true }]
}
```

```bash
pi --provider llamacpp-qwen38 --model qwen3.8-27b-q4km
```

llama.cpp accepts Pi's `developer` role directly. `mlx_lm.server` does **not** — it returns
`404 "Unexpected message role."` and needs a shim that rewrites `developer` → `system`.
That alone is a good reason to prefer the llama.cpp path for agent work.
