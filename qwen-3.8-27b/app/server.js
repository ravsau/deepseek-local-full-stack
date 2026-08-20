/**
 * server.js — full-stack "video title → 9 titled thumbnails" app.
 *
 * LLM + image generation both go through `codex exec` via codex.js.
 * No hosted LLM/image API, no SDK, no API key, zero npm dependencies.
 */

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const { checkCodex, runText, runImage, extractJsonArray } = require("./codex.js");
const { renderPlaceholder } = require("./placeholder.js");

const PORT = process.env.PORT || 4321;
const PUBLIC_DIR = path.join(__dirname, "public");
const THUMBS_DIR = path.join(__dirname, "thumbnails");
fs.mkdirSync(THUMBS_DIR, { recursive: true });

// ---------------------------------------------------------------------------
// Prompt builders (the "task" lives in these system-instruction strings).
// ---------------------------------------------------------------------------

function titlesPrompt(idea) {
  return [
     `You are a sharp YouTube title strategist. Video idea: "${idea}".`,
     "Generate EXACTLY 9 title candidates for this idea.",
     "For each title assign an integer 'score' from 1-10 (higher is better) that",
     "combines curiosity, clarity, watchability, and search intent, plus a one-line 'reason'.",
     "Output ONLY a JSON array of 9 objects, no prose, no markdown, no code fences.",
     "Each object: { \"title\": string, \"score\": number, \"reason\": string }.",
     "Sort the array by score descending. No other output. Just the JSON array.",
   ].join(" ");
}

function imagePromptForTitle(title) {
  return [
     `Create a high-contrast YouTube thumbnail for a video titled: "${title}".`,
     "Bold, simple, 1-2 clear subjects, strong lighting, room for a large text overlay,",
     "no text actually drawn in the image, 16:9 composition, punchy and clickable.",
  ].join(" ");
}

// ---------------------------------------------------------------------------
// Request helpers
// ---------------------------------------------------------------------------

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > 1024 * 1024) {
        reject(new Error("body too large"));
        req.destroy();
        return;
       }
      data += c;
     });
   req.on("end", () => {
      try {
       resolve(data ? JSON.parse(data) : {});
      } catch {
       reject(new Error("invalid JSON body"));
      }
     });
    req.on("error", reject);
   });
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { "content-type": "application/json; charset=utf-8" });
  res.end(body);
}

// ---------------------------------------------------------------------------
// Routes: title generation
// ---------------------------------------------------------------------------

async function handleGenerateTitles(req, res, body) {
  const idea = String(body?.idea || "").trim();
  if (!idea) return sendJson(res, 400, { ok: false, error: 'Missing "idea". Provide a video idea to title.' });

  const available = checkCodex();
  if (!available) {
    return sendJson(res, 503, {
      ok: false,
      error:
        "codex CLI not found. Install `codex` and run `codex login` once " +
        "(ChatGPT plan or API key). App will not fall back to any hosted API.",
      setup: "https://github.com/openai/codex",
    });
  }

  const text = await runText(titlesPrompt(idea));

  if (!text.ok) {
    return sendJson(res, text.error && /not found/i.test(text.error) ? 503 : 502, {
       ok: false,
       error: text.error || "codex text generation failed",
       detail: text.stderr || text.stdout,
      });
   }

   const arr = extractJsonArray(text.stdout);
   if (!arr || arr.length === 0) {
     return sendJson(res, 502, {
       ok: false,
       error: "Could not parse 9 titles from codex output.",
       detail: text.stdout.slice(0, 1500),
     });
   }

   // Normalize, clamp, and RE-RANK in code (don't trust the model's ordering).
   const titles = arr
     .map((t, i) => {
       const title = String(t?.title || "").trim();
       let score = Number(t?.score);
       if (!Number.isFinite(score)) score = 0;
       score = Math.max(1, Math.min(10, score));
       return {
         id: `t${i + 1}-${crypto.randomBytes(3).toString("hex")}`,
         title,
         score,
         reason: String(t?.reason || "").trim(),
       };
     })
     .filter((t) => t.title.length > 0);

   // Guaranteed ranking: higher score first, tie-break by original order.
   titles.sort((a, b) => b.score - a.score);
   titles.forEach((t, i) => (t.rank = i + 1));

  sendJson(res, 200, { ok: true, idea, count: titles.length, titles, raw: text.stdout });
}

// ---------------------------------------------------------------------------
// Routes: thumbnail generation
// ---------------------------------------------------------------------------

function makePlaceholder(title, id) {
  const filename = `placeholder-${id}.svg`;
  const outPath = path.join(THUMBS_DIR, filename);
  renderPlaceholder(title, outPath);
  return { url: `/thumbnails/${filename}`, extension: "svg" };
}

async function handleGenerateThumbnail(req, res, body) {
  const title = String(body?.title || "").trim();
  const useCodex = body?.useCodex === true; // explicit opt-in (cost control, gotcha #4)
  if (!title) return sendJson(res, 400, { ok: false, error: 'Missing "title".' });

  const id = crypto.randomBytes(6).toString("hex");

  // Opt-in path: only when the user checked "use Codex image gen".
  if (useCodex) {
    const available = checkCodex();
    if (available) {
       const outPath = path.join(THUMBS_DIR, `codex-${id}.png`);
       const img = await runImage(imagePromptForTitle(title), outPath);
       if (img.ok) {
         return sendJson(res, 200, {
           ok: true,
           source: "codex",
           url: `/thumbnails/codex-${id}.png`,
           title,
           note: "Generated via codex $imagegen (workspace-write sandbox).",
          });
       }
      // Fall through to local placeholder on failure/timeout.
      const ph = makePlaceholder(title, id);
      return sendJson(res, 200, {
         ok: true,
         source: "placeholder",
         url: ph.url,
        title,
        note: `Codex image call failed (${img.error || "timeout"}). Serving local placeholder.`,
         detail: img.stderr,
      });
    }
    return sendJson(res, 503, {
      ok: false,
      source: "codex",
      error: "Codex image gen requested but codex CLI not found. Install & `codex login`.",
    });
  }

  // Default / opt-out: cheap local placeholder, no codex spend.
  const ph = makePlaceholder(title, id);
  sendJson(res, 200, {
    ok: true,
    source: "placeholder",
    url: ph.url,
    title,
    note: "Local placeholder (Codex image gen off). Check 'use Codex' to spend real image gen.",
  });
}

// ---------------------------------------------------------------------------
// Static + image serving
// ---------------------------------------------------------------------------

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".json": "application/json",
};

function serveStatic(res, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const type = MIME[ext] || "application/octet-stream";
  fs.readFile(filePath, (err, data) => {
    if (err) {
       res.writeHead(404, { "content-type": "text/plain" });
       res.end("Not found");
       return;
    }
   res.writeHead(200, { "content-type": type });
   res.end(data);
  });
}

function serveThumbnail(res, name) {
  // Path-traversal guard: only the basename inside THUMBS_DIR.
  const safe = path.basename(name);
  const filePath = path.join(THUMBS_DIR, safe);
  if (!filePath.startsWith(THUMBS_DIR)) {
    res.writeHead(400);
    return res.end("bad path");
  }
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { "content-type": "text/plain" });
      return res.end("Not found");
    }
    serveStatic(res, filePath);
  });
}

// ---------------------------------------------------------------------------
// HTTP server
// ---------------------------------------------------------------------------

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const pathname = url.pathname;

  if (pathname === "/" || pathname === "/index.html") {
    return serveStatic(res, path.join(PUBLIC_DIR, "index.html"));
  }
  if (pathname === "/style.css") return serveStatic(res, path.join(PUBLIC_DIR, "style.css"));
  if (pathname === "/app.js") return serveStatic(res, path.join(PUBLIC_DIR, "app.js"));

  if (pathname === "/api/health") {
    return sendJson(res, 200, { ok: true, codex: checkCodex(), ts: Date.now() });
  }

  if (pathname === "/api/generate-titles" && req.method === "POST") {
    readJsonBody(req)
      .then((body) => handleGenerateTitles(req, res, body))
      .catch((e) => sendJson(res, 400, { ok: false, error: e.message }));
    return;
  }

  if (pathname === "/api/generate-thumbnail" && req.method === "POST") {
    readJsonBody(req)
      .then((body) => handleGenerateThumbnail(req, res, body))
      .catch((e) => sendJson(res, 400, { ok: false, error: e.message }));
    return;
  }

  if (pathname.startsWith("/thumbnails/")) {
   return serveThumbnail(res, decodeURIComponent(pathname.slice("/thumbnails/".length)));
  }

  res.writeHead(404, { "content-type": "text/plain" });
  res.end("Not found. Try / — video title + thumbnail generator.");
});

server.listen(PORT, () => {
  const codex = checkCodex();
  console.log(`\n  thumbGen running:  http://localhost:${PORT}`);
  console.log(`  LLM + image gen via codex exec.  codex available: ${codex ? "yes ✓" : "NO ✗ (run 'codex login')"}\n`);
});
