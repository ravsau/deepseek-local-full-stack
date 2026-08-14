#!/bin/zsh
# Qwen3.8-27B Q4_K_M (MTP) via llama.cpp — the fastest local setup measured for this model
# on an M3 Max/128GB (17.4 tok/s vs 7.4 without MTP, and vs 7.0 on Ollama).
#
# MTP needs BOTH --spec-type draft-mtp AND --spec-draft-n-max. The old
# `-md file --draft-max N` form is GONE: llama.cpp errors with
#   "the argument has been removed. use --spec-draft-n-max"
# Unlike the Qwen 3.6 unsloth GGUF (MTP weights embedded), ggml-org ships the
# MTP module as a SEPARATE file, so -md is still required to point at it.
#
# Requires a recent llama.cpp (homebrew build 9878+ supports the qwen3.8 arch
# natively — no patched build needed).
# f16 KV cache = Metal fast path. Do NOT add --no-mmap on Mac.
# If slow: check `vm_stat | grep wired` — force-killed Metal procs leak wired memory.
set -e

SNAP=$(echo $HOME/.cache/huggingface/hub/models--ggml-org--Qwen3.8-27B-GGUF/snapshots/*)
MODEL="$SNAP/Qwen3.8-27B-Q4_K_M.gguf"
DRAFT="$SNAP/mtp-Qwen3.8-27B-Q4_0.gguf"
PORT=8081

exec llama-server \
  -m "$MODEL" \
  -md "$DRAFT" \
  --alias qwen3.8-27b-q4km-mtp \
  --port $PORT \
  --host 127.0.0.1 \
  -c 32768 \
  -ngl 99 \
  -ngld 99 \
  -fa on \
  -np 1 \
  --cache-type-k f16 \
  --cache-type-v f16 \
  --spec-type draft-mtp \
  --spec-draft-n-max 2 \
  --temp 0.6 --top-p 0.95 --top-k 20 --min-p 0.0 \
  --jinja
