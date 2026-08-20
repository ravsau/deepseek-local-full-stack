/**
 * placeholder.js — local, dependency-free thumbnail fallback.
 * Produced when the user opts OUT of Codex image gen, or when the Codex
 * image call fails/times out. No network, no API.
 */

const fs = require("node:fs");
const path = require("node:path");

/** Escape text for safe embedding in SVG. */
function esc(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Wrap title lines to ~22 chars for a 1200x675 thumbnail. */
function wrap(text, max) {
  const words = String(text).split(/\s+/);
  const lines = [];
  let line = "";
  for (const w of words) {
    if ((line + " " + w).trim().length > max) {
      if (line) lines.push(line);
      line = w;
    } else {
      line = (line + " " + w).trim();
    }
  }
  if (line) lines.push(line);
  return lines.slice(0, 3);
}

/**
 * Render a 1280x720 placeholder thumbnail from a title text.
 * @param {string} title
 * @param {string} outPath absolute path
 * @returns {string} outPath
 */
function renderPlaceholder(title, outPath) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const lines = wrap(title || "Untitled", 22);
  const fontSizesByCount = { 1: 96, 2: 74, 3: 56 };
  const fontSize = fontSizesByCount[lines.length] || 56;
  const lineHeight = fontSize * 1.05;
  const blockH = lines.length * lineHeight;
  const startY = 360 - blockH / 2 + fontSize;

  const textEls = lines
    .map((ln, i) =>
      `<text x="640" y="${startY + i * lineHeight}" fill="#ffffff" ` +
      `font-family="Arial, Helvetica, sans-serif" font-size="${fontSize}" ` +
      `font-weight="900" text-anchor="middle">${esc(ln)}</text>`
    )
    .join("");

  const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">` +
     `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">` +
     `<stop offset="0" stop-color="#0f172a"/><stop offset="1" stop-color="#4338ca"/>` +
     `</linearGradient></defs>` +
     `<rect width="1280" height="720" fill="url(#g)"/>` +
     `<text x="40" y="70" fill="#93c5fd" font-family="Arial" font-size="28" ` +
     `font-weight="700" letter-spacing="2">THUMBNAIL PLACEHOLDER</text>` +
     textEls +
       `</svg>`;

  fs.writeFileSync(outPath, svg);
  return outPath;
}

module.exports = { renderPlaceholder };
