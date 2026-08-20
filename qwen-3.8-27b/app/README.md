# Video Title + Thumbnail Generator

Give a video idea → get **9 titles, ranked by a 1–10 score**, and generate a
thumbnail for any of them. The "LLM" and "image generation" are both done by
shelling out to the local **`codex exec`** CLI as a child process.

> **No hosted LLM/image API. No SDK. No API key in code.** All model access is
> via the local `codex` CLI, which the user logged into **once**. Auth lives in
> the CLI; this app's code never touches credentials.
>
> Zero npm dependencies — runs on the Node built-in HTTP server. Fully offline
> except for the `codex` calls themselves.

## Prerequisite

1. Install the `codex` CLI.
2. Log in **once**: `codex login` (ChatGPT plan, or an API key in the CLI).

The app detects the `codex` binary at startup and surfaces a clear setup message
in the UI if it's missing. It **does not fall back to any hosted API**.

## Run

```bash
node server.js
# open http://localhost:4321   (set PORT to change)
```

## Usage

1. Type a video idea.
2. (Optional) check *"Generate thumbnails with codex image gen"* — **opt-in**
   because image gen spends real Codex usage. Unchecked = a cheap local
   placeholder thumbnail instead.
3. **Generate 9 titles** → you get 9 titles ranked by score with a reason each.
4. On any card, **Generate thumbnail** → an image appears for that title.

## How it works

```
┌──────────────┐   POST /api/generate-titles    ┌──────────────────────┐
│  Browser      │  ───────────────────────────►   │  server.js          │
│  (vanilla JS) │                                 │  (node:http, zero    │
│               │  ◄───────────────────────────    │   deps)            │
└──────────────┘     9 ranked titles (JSON)       └─────────┬──────────┘
                                                            │ 1× codex exec
                                          read-only sandbox│
                                                            ▼
                                                       ┌─────────┐
                                                       │ codex   │  text → JSON:
                                                       │  exec   │  [{title,score,reason}]×9
                                                       └─────────┘

┌──────────────┐  POST /api/generate-thumbnail {title, useCodex}
│  Browser      │  ───────────────────────────►  server.js
│  (on button)  │                                 │
│               │  ◄───────────────────────────    │  if useCodex: 1× codex exec
└──────────────┘   image URL + source tag          │   workspace-write, $imagegen → thumbnails/
                                                  │  else / on failure:
                                                  └──── local placeholder SVG ────┐
                                                                                 ▼
                                                                          thumbnails/placeholder-*.svg
   (served back as <img src="/thumbnails/…">)
```

## Enforced guarantees (the series "gotchas")

| # | Rule | Where |
|---|------|-------|
| 1 | **Prereq** — `codex` must be installed & logged in; missing it surfaces a setup message, no API fallback | `codex.js::checkCodex`, banner in UI |
| 2 | **Injection safety** — the prompt is a **single argv element** of a subprocess arg list, never interpolated into a shell string | `codex.js::runText/runImage` (`execFileSync`) |
| 3 | **Sandbox scope** — `read-only` for text; `workspace-write` **only** for image gen; `-C <dir>` so files land where the app reads them | both functions in `codex.js` |
| 4 | **Cost control** — image gen is gated behind an explicit opt-in checkbox; on failure/timeout it falls back to a local placeholder | checkbox in UI + `handleGenerateThumbnail` |
| 5 | **One call per request** — a fresh short-lived `codex exec` child process per request, no long-lived session | one `execFileSync` per handler call |

## Files

| File | Role |
|------|------|
| `server.js` | HTTP server, routes, prompt builders, ranking/normalization. Zero deps. |
| `codex.js` | The single choke point to `codex exec`. No API, no SDK, injection-safe. |
| `placeholder.js` | Local, dependency-free thumbnail fallback (no network). |
| `public/index.html`, `public/app.js`, `public/style.css` | Frontend. |
| `thumbnails/` | Output dir for generated images (codex-written `codex-*.png`, fallback `placeholder-*.svg`). |

## Design notes

- **Ranking is enforced in code, not trusted:** the model is *asked* to sort, but
  the server re-sorts by score (tie-break by original order) and renumbers ranks,
  so the order you see is deterministic.
- **Parsing is defensive:** `extractJsonArray` strips markdown fences / preamble
  and extracts the JSON array, so a model that adds prose still parses.
- **Image success is verified on disk**, not by exit code alone: the file must
  exist and be non-empty, otherwise we serve the placeholder.
- **Path-traversal guard:** thumbnail serving only ever returns a `basename`
  inside `thumbnails/`.
