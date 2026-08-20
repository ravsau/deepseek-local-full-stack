/**
 * codex.js — the ONLY place this app talks to a model.
 *
 * No hosted LLM/image API, no SDK, no API key. We shell out to the local
 * `codex` CLI as a child process. The user logged into `codex` once (ChatGPT
 * plan or API key); that auth lives in the CLI, never in this code.
 *
 * Rules enforced here (see README "Gotchas"):
 *   1. Prereq: codex installs & login — surfaced via checkCodex(), no API fallback.
 *   2. Injection safety: the prompt is ONE argv element (array form), never a shell string.
 *   3. Sandbox scope: read-only for text; workspace-write only when saving an image.
 *   4. Cost control: image gen is the caller's explicit opt-in; callers fall back on error.
 *   5. One call per request: short-lived child process, never a long-lived session.
 */

const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const READONLY_TIMEOUT_MS = 120_000; // 2 min — 9 titles + ranking
const IMAGE_TIMEOUT_MS = 600_000; // 10 min — image gen is slow

/** True if the `codex` binary is on PATH. */
function checkCodex() {
  const r = spawnSync("codex", ["--version"], {
    stdio: "ignore",
    timeout: 15_000,
  });
  // ENOENT (missing binary) → false; anything that ran → true (we don't trust exit code).
  if (r.error && /ENOENT/.test(String(r.error.code || r.error.message))) return false;
  return r.status === 0 || r.status === null;
}

/**
 * Run a text generation: read-only sandbox, prompt as a single argv element.
 * Resolves the model's final answer parsed from stdout.
 * @param {string} prompt
 * @returns {Promise<{ ok: boolean, stdout: string, stderr: string, error?: string, code?: number|null }>}
 */
function runText(prompt) {
  return new Promise((resolve) => {
    const args = [
      "exec",
      "--skip-git-repo-check",
      "--sandbox",
      "read-only",
      "-C",
      ".",
      prompt, // <-- single argv element, never concatenated into a shell string
    ];
    try {
      const out = execFileSync("codex", args, {
        encoding: "utf8",
        timeout: READONLY_TIMEOUT_MS,
        // Feed /dev/null so codex never blocks waiting for interactive stdin.
        input: "",
        maxBuffer: 16 * 1024 * 1024,
      });
      resolve({ ok: true, stdout: out.trim(), stderr: "", code: 0 });
      return;
    } catch (err) {
      // execFileSync throws on non-zero exit / timeout / ENOENT.
      const isMissing = /ENOENT/.test(String(err.code || err.message));
      const timedOut = err.signal === "SIGTERM" || err.killed;
      resolve({
        ok: false,
        stdout: (err.stdout || "").toString().trim(),
        stderr: (err.stderr || "").toString().trim(),
        code: err.code,
        error: isMissing
          ? "codex CLI not found on PATH. Install & run `codex login` once."
          : timedOut
             ? "codex text call timed out."
             : `codex exited ${err.status ?? "non-zero"}`,
      });
    }
  });
}

/**
 * Run image generation via $imagegen, workspace-write sandbox.
 * The model writes the image to disk; we read the file back. No image bytes
 * come over stdout — only status text.
 * @param {string} imagePrompt  what the image should depict
 * @param {string} outPath      absolute path the image is saved to
 * @returns {Promise<{ ok: boolean, outPath?: string, stderr: string, error?: string }>}
 */
function runImage(imagePrompt, outPath) {
  const dir = path.dirname(outPath);
  return new Promise((resolve) => {
    fs.mkdirSync(dir, { recursive: true });
    const args = [
      "exec",
      "--skip-git-repo-check",
      "--sandbox",
      "workspace-write",
      "-C",
      dir, // <-- land the file exactly where the app reads it
      `$imagegen ${imagePrompt}; save it to ${path.basename(outPath)}`,
    ];
    try {
      const errOut = execFileSync("codex", args, {
        encoding: "utf8",
        timeout: IMAGE_TIMEOUT_MS,
        input: "",
        maxBuffer: 16 * 1024 * 1024,
        stdio: [process.stdout, "pipe", "pipe"], // capture stderr only; keep model chatter off the request log
      });
      // Success = the file actually appeared on disk, not the exit code alone.
      if (fs.existsSync(outPath) && fs.statSync(outPath).size > 0) {
        resolve({ ok: true, outPath, stderr: "" });
      } else {
        resolve({
          ok: false,
          outPath,
          stderr: errOut.toString().trim() || "no file written",
          error: "codex did not write an image file.",
        });
      }
      return;
    } catch (err) {
      const isMissing = /ENOENT/.test(String(err.code || err.message));
      const timedOut = err.signal === "SIGTERM" || err.killed;
      resolve({
        ok: false,
        outPath,
        stderr: (err.stderr || "").toString().trim(),
        error: isMissing
          ? "codex CLI not found on PATH."
          : timedOut
             ? "codex image call timed out."
             : `codex exited ${err.status ?? "non-zero"}`,
      });
    }
  });
}

/**
 * Pull a JSON array out of possibly-noisy model output.
 * Handles ```json fences, preamble prose, and a single top-level array.
 * @param {string} raw
 * @returns {Array<any>|null}
 */
function extractJsonArray(raw) {
  if (!raw) return null;
  let s = raw.trim();
  // strip code fences
  s = s.replace(/```(?:json)?/gi, "").replace(/```/g, "").trim();
  // first '[' → last ']'
  const start = s.indexOf("[");
  const end = s.lastIndexOf("]");
  if (start !== -1 && end !== -1 && end > start) s = s.slice(start, end + 1);
  try {
    const parsed = JSON.parse(s);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

module.exports = { checkCodex, runText, runImage, extractJsonArray, READONLY_TIMEOUT_MS, IMAGE_TIMEOUT_MS };
