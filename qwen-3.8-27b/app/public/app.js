// app.js — thumbGen frontend. The browser never talks to a model: it only
// calls the local server, which shells out to `codex exec`.

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

const EXAMPLES = [
  "how I cut my AWS bill 40% without slowing anything down",
  "building a local AI agent that never touches the cloud",
  "I replaced my $300/mo stack with open source",
  "why your SaaS is bleeding money and how I fixed it",
];

// ---------- setup status ----------
async function checkSetup () {
  try {
    const r = await fetch("/api/health");
    const d = await r.json();
    const b = $("#codex-banner");
    b.hidden = false;
    if (d.codex) {
      b.className = "banner ok";
      b.textContent = "✓ codex exec detected — titles & thumbnails will generate locally.";
    } else {
      b.className = "banner bad";
      b.innerHTML =
       "codex not found on PATH. Install the <code>codex</code> CLI and run " +
       "<code>codex login</code> once. thumbGen won't fall back to any hosted API.";
       }
       } catch { /* server not up yet — ignore */ }
     }

// ---------- tiny toast ----------
let toastTimer;
function toast (html, kind = "") {
  const t = $("#status");
   t.className = "toast " + kind;
  t.innerHTML = html;
  t.hidden = false;
   clearTimeout(toastTimer);
  if (kind !== "busy") toastTimer = setTimeout(() => (t.hidden = true), 4500);
}

// ---------- title generation ----------
async function generateTitles () {
  const idea = $("#idea").value.trim();
  if (!idea) {
   $("#idea").focus();
   toast("Enter a video idea first.", "err");
   return;
  }

  const btn = $("#genBtn");
  btn.disabled = true;
   btn.textContent = "Thinking…";
  $("#genAllBtn").hidden = true;
   $("#results").innerHTML = "";
  $("#empty").style.display = "none";
  toast("Asking <code>codex exec</code> for 9 ranked titles… · one read-only call", "busy");

  try {
    const t0 = performance.now();
    const res = await fetch("/api/generate-titles", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ idea }),
      });
    const d = await res.json();
    const secs = ((performance.now() - t0) / 1000).toFixed(1);

    if (!d.ok) {
      toast(`Couldn't generate: ${esc(d.error || "unknown error")}${d.detail ? `<br><span style="opacity:.7">${esc(String(d.detail).slice(0, 300))}</span>` : ""}`, "err");
      return;
    }

    toast(`✓ ${d.count} titles ranked by score · ${secs}s · one <code>codex exec</code> call`, "ok");
    renderTitles(d.titles);
     $("#genAllBtn").hidden = false;
   } catch (e) {
    toast(`Request failed: ${esc(e.message)}`, "err");
   } finally {
    btn.disabled = false;
    btn.textContent = "Generate 9 titles →";
   }
}

// ---------- render ----------
function renderTitles (titles) {
  const wrap = $("#results");
  wrap.innerHTML = "";
  titles.forEach((t) => wrap.appendChild(buildCard(t)));
}

function buildCard (t) {
  const pct = Math.round((t.score / 10) * 100);
  const card = document.createElement("div");
  card.className = "card" + (t.rank === 1 ? " top" : "");
  card.dataset.title = t.title;
  card.dataset.rank = t.rank;
  card.innerHTML =
      `<div class="rank ${t.rank === 1 ? "r1" : ""}">${t.rank}<span class="score">${t.score}.0/10</span></div>
      <div class="card-body">
        <div>
          <span class="title-txt">${esc(t.title)}</span>
          <button class="copy" title="Copy title">⧉ copy</button>
        </div>
        ${t.reason ? `<div class="reason">${esc(t.reason)}</div>` : ""}
        <div class="scorebar"><i style="width:0"></i></div>
      </div>
      <div class="thumb-slot">
        <div class="slot-label">Thumbnail</div>
        <div class="empty-slot">No thumbnail yet<br><button class="thumb-btn make">＋ Create thumbnail</button></div>
      </div>`;

  // animate score bar
  requestAnimationFrame(() => {
    const bar = card.querySelector(".scorebar > i");
    if (bar) bar.style.width = pct + "%";
   });

  card.querySelector(".copy").addEventListener("click", (e) => {
    navigator.clipboard?.writeText(t.title);
    e.target.textContent = "✓ copied";
    setTimeout(() => (e.target.textContent = "⧉ copy"), 1200);
   });

  const make = card.querySelector(".make");
  make.addEventListener("click", () => makeThumbnail(t, make, card));

  return card;
}

// ---------- thumbnail ----------
async function makeThumbnail (t, btn, card) {
  const useCodex = $("#useCodex").checked;
  btn.disabled = true;
   btn.dataset.busy = "1";
  btn.innerHTML = `<span class="spinner"></span> ${useCodex ? "Generating…" : "Building…"}`;

  try {
    const res = await fetch("/api/generate-thumbnail", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: t.title, useCodex }),
      });
    const d = await res.json();
    const slot = card.querySelector(".thumb-slot");

    if (!d.ok) {
      resetBtn(btn, useCodex);
      const note = makeNote("✗ " + (d.error || "failed"), "ph");
      slot.appendChild(note);
      return;
     }

    const img = document.createElement("img");
    img.className = "thumb-img";
    img.loading = "lazy";
    img.alt = "Thumbnail for: " + t.title;
    img.src = d.url;
    const note = makeNote(
      d.source === "codex"
        ? `<span class="tag-codex">via codex $imagegen</span>${d.note ? " — " + esc(d.note) : ""}`
        : `<span class="tag-ph">local placeholder</span>${d.note ? " — " + esc(d.note) : ""}`,
      d.source === "codex" ? "codex" : "ph");
    slot.appendChild(img);
    slot.appendChild(note);
    // make the (now "Another") button sit under the image
    resetBtn(btn, useCodex, true);
    slot.appendChild(btn);
   } catch (e) {
    resetBtn(btn, useCodex);
    const note = makeNote("✗ " + esc(e.message), "ph");
    card.querySelector(".thumb-slot").appendChild(note);
   }
}

function resetBtn (btn, useCodex, again = false) {
  delete btn.dataset.busy;
  btn.disabled = false;
   btn.textContent = again ? "↻ Another" : "＋ Create thumbnail";
}

function makeNote (html, kind) {
  const n = document.createElement("div");
  n.className = "thumb-note";
  n.innerHTML = html;
  return n;
}

// ---------- bulk: thumbnails for all ----------
async function genAll () {
  const cards = [...$$("#results .card")];
  if (!cards.length) return;
  const useCodex = $("#useCodex").checked;
  $("#genAllBtn").disabled = true;
   $("#genAllBtn").innerHTML = `<span class="spinner"></span> Working…`;
  toast(`${cards.length} thumbnails queued${useCodex ? " via codex (slow — ~1 min each)" : " (placeholders)"}`, "busy");

  for (const card of cards) {
    const title = card.dataset.title;
    if (!card.dataset.busy) {
      const btn = card.querySelector(".thumb-btn");
      await makeThumbnail({ title }, btn, card);
       }
    }

  $("#genAllBtn").disabled = false;
   $("#genAllBtn").textContent = "Make thumbnails for all 9";
  toast("Done with all thumbnails.", "ok");
}

// ---------- helpers ----------
function esc (s) {
   return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
}

// ---------- wire up ----------
document.addEventListener("DOMContentLoaded", () => {
  checkSetup();

  // example chips
  const ex = $("#examples");
  EXAMPLES.forEach((txt) => {
    const c = document.createElement("button");
    c.className = "chip";
    c.textContent = "“" + txt + "”";
    c.addEventListener("click", () => {
       $("#idea").value = txt;
       $("#idea").focus();
      });
       ex.appendChild(c);
     });

  $("#idea")
   .addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") generateTitles();
   });

   $("#genBtn").addEventListener("click", generateTitles);
   $("#genAllBtn").addEventListener("click", genAll);
});
