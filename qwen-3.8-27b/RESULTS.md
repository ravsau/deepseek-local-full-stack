# Results — Qwen 3.8 27B (M3 Max, 128GB)

Engine bake-off for the **same model, same quant class, same prompt**, run one engine at a
time with every other model server stopped. 2026-08-14.

Scripts that produced these numbers are in [`bench/`](bench/). The winning launch config is
[`qwen3.8-27b-start-server.sh`](qwen3.8-27b-start-server.sh).

## TL;DR

**llama.cpp with MTP speculative decoding wins for agent work** — not because it decodes
fastest (MLX does, by 10%), but because it prefills **2× faster**, and prefill is what you
actually wait on when a coding agent sends a 12k-token system prompt every session.

Ollama, despite shipping the MTP variant of this model, measured **no faster than llama.cpp
with speculative decoding turned off** — it appears not to be getting the MTP uplift.

## Setup

- Machine: Apple M3 Max, 128GB, macOS 26.3
- Model: Qwen 3.8 27B (dense, 27.3B params, 262k context)
- Quants: `Q4_K_M` GGUF (Ollama + llama.cpp) · `4bit` MLX
- llama.cpp: homebrew build **9878** — supports the `qwen3.8` arch natively, no patched build needed
- Ollama: **0.32.12**, model `qwen3.8:27b-mtp-q4_K_M`
- mlx-lm: **0.31.3**, model `mlx-community/Qwen3.8-27B-4bit`
- Method: start server → warm request (weights resident) → timed request → stop server.
  Wired memory checked (~6GB) so no leaked-Metal-memory penalty.

## Decode speed — 300 tokens, temp 0

| Engine | Config | Gen tok/s | Time for 300 tok |
|--------|--------|-----------|------------------|
| MLX | no MTP (unsupported) | **19.2** | 15.6s |
| llama.cpp | **MTP on** (`--spec-type draft-mtp`) | **17.4** | 17.2s |
| llama.cpp | plain, no speculative | 7.4 | 41.3s |
| Ollama | MTP model, `/api/chat` | 7.0 | 44.0s |

MTP is doing real work in llama.cpp: **7.4 → 17.4 tok/s, a 2.4× uplift** from the same
weights. (Comparable to the ~+44% seen on Qwen 3.6 Q6.)

## Prefill speed — 12,658-token prompt

This is the metric that decides how an agent *feels*. Both engines were given an identical
~12.6k-token prompt and asked for 1 token.

| Engine | Prefill tok/s | Time to first token |
|--------|---------------|---------------------|
| llama.cpp (MTP) | **122** | 103.5s |
| MLX | 61 | 205.9s |

## What that means for a real agent turn

One turn = prefill a 12.6k-token system prompt + tools, then generate ~300 tokens:

| Engine | Prefill | Decode | **Total** |
|--------|---------|--------|-----------|
| llama.cpp (MTP) | 103.5s | 17.2s | **~121s** |
| MLX | 205.9s | 15.6s | **~221s** |

llama.cpp is **~1.8× faster end-to-end**, and MLX's 10% decode win is swamped by the 100s
it loses in prefill. Prompt caching makes later turns cheaper on both, but the first turn of
every session pays this cost.

## Gotchas found along the way

**1. `--draft-max` no longer exists in llama.cpp.** The first MTP benchmark silently measured
nothing because the server refused to start:

```
error while handling argument "--draft-max": the argument has been removed.
use --spec-draft-n-max or --spec-ngram-mod-n-max
```

MTP needs **both** `--spec-type draft-mtp` **and** `--spec-draft-n-max N`.

**2. ggml-org ships the MTP module as a separate file.** Unlike the Qwen 3.6 unsloth GGUF
(MTP embedded), here you must pass `-md mtp-Qwen3.8-27B-Q4_0.gguf` alongside the main model.

**3. You may not need a patched llama.cpp anymore.** Homebrew's build 9878 loads qwen3.8
natively. (The locally patched qwen3.5-fix tree never compiled `llama-server` anyway — only
`llama-cli`.)

**4. Ollama 0.32.12's `/v1/messages` endpoint 500s for agent harnesses.** The `qwen3.8`
renderer rejects any system message that isn't the first message:

```
level=ERROR source=routes.go:2684 msg="chat prompt error"
  error="system message must be at the beginning"
[GIN] | 500 | POST "/v1/messages?beta=true"
```

Claude Code injects system messages mid-conversation, so every turn after the first fails.
Older models (qwen3.5/3.6, `RENDERER qwen3.5`) are unaffected on the same Ollama version —
it's specific to the new `qwen3.8` renderer.

**5. `mlx_lm.server` rejects the `developer` role** with `404 "Unexpected message role."`
Pi sends `developer` (OpenAI's newer name for `system`), so it fails immediately. llama.cpp
accepts it fine.

**6. `ollama launch <harness> --model qwen3.8` fails** unless you use the *full* tag
(`qwen3.8:27b-mtp-q4_K_M`) or create an alias — bare names resolve to `:latest`, and
`--yes` would re-download a second copy rather than reuse the local blob.

## Not measured yet

- Draft acceptance rate for MTP (llama.cpp reports it in server logs — worth capturing)
- Deep-context decode (these are short-context runs; expect decay at 100k like Qwen 3.6)
- Peak RAM under load per engine
- Actual coding-task outcome (this was an engine bake-off, not a session run)
