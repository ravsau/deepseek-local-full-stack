# The prompts behind this benchmark

Two different prompts matter here, and it's worth keeping them separate: the one **I typed
at the agent** to kick the whole thing off, and the one the benchmark **sends to the models**.

## 1. The starting prompt (what I asked the agent to do)

Verbatim, typos and all:

> stop all of the servers runnign models for now.. and one by one.. ollma, mlxlm and gguf..
> run benchmark with similar propt to see which is the fastest. one after anotehr and clsoe
> server afetr easch one is done

That's the whole spec. The important constraints are in there:

- **"stop all of the servers running models"** — no engine gets to compete for memory or GPU
  with another. This turned out to matter: an earlier ad-hoc MLX measurement of 14.8 tok/s was
  taken while other models were resident, and a stray `llama-cli` process left over from a
  test was quietly eating ~14% of RAM until it was found and killed.
- **"one by one"** and **"close server after each one is done"** — every engine gets the whole
  machine. The scripts in [`bench/`](bench/) enforce this: each starts its own server, warms it,
  measures, then kills it before the next engine loads.
- **"similar prompt"** — same prompt text, same `max_tokens`, same `temperature: 0` everywhere,
  so the numbers are actually comparable.

Everything in [RESULTS.md](RESULTS.md) came out of that one line.

## 2. The benchmark prompts (what the models were asked)

**Decode test** (`bench/bench2.py`) — a small, realistic coding task, 300 tokens, temp 0:

> Write a Python function called `merge_intervals` that takes a list of [start, end]
> intervals, merges all overlapping ones, and returns the result sorted by start. Include
> a docstring and handle the empty case. Then briefly explain the time complexity.

**Prefill test** (`bench/bench3_prefill.py`) — a ~12.6k-token prompt, generating only 1 token,
so the timing is essentially pure prefill:

> You are a coding assistant with access to tools. The repository contains a Python service
> that ingests events, validates them against a schema, and writes them to a queue. Handle
> errors carefully and never drop data.

repeated 300× to simulate the system prompt + tool schemas a coding agent sends on every turn.

The prefill test was added *after* the decode numbers came in, because decode alone gave a
misleading answer — MLX "won" on decode but is the slower engine to actually work with. See
[RESULTS.md](RESULTS.md#what-that-means-for-a-real-agent-turn).

> Note: this is an engine bake-off, not one of the [standard coding sessions](../PROMPT.md).
> The repo's canonical "build a title + thumbnail generator" task isn't used here.
