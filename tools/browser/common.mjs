// Shared by the browser tests: starts Chrome (set CHROME to its path on CI) and keeps screenshots out of the repo.
import puppeteer from "puppeteer-core";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
export const launch = () => puppeteer.launch({
  executablePath: process.env.CHROME || (process.platform === "win32" ? "C:/Program Files/Google/Chrome/Application/chrome.exe" : "/usr/bin/google-chrome"),
  headless: "new", args: process.env.CI ? ["--no-sandbox", "--disable-dev-shm-usage"] : [],
});
export const SHOTS = path.join(process.env.SHOTS || tmpdir(), "aceit-shots");
mkdirSync(SHOTS, { recursive: true });

// The site on http://localhost:8765, as every test expects. When nothing is serving it, this serves the project folder on 127.0.0.1:8765
// for as long as the test run lasts (call close() at the end). Answers { base, close }.
export async function ensureSite(port = 8765) {
  const base = `http://localhost:${port}`;
  try { const r = await fetch(`http://127.0.0.1:${port}/index.html`); if (r.ok) return { base, close: () => {} }; } catch {}
  const { createServer } = await import("node:http"), { readFile } = await import("node:fs/promises"), { fileURLToPath } = await import("node:url");
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp", ".jpg": "image/jpeg", ".gif": "image/gif", ".woff2": "font/woff2", ".webmanifest": "application/manifest+json", ".pdf": "application/pdf" };
  const server = createServer(async (req, res) => {
    const u = decodeURIComponent(new URL(req.url, "http://x").pathname), f = path.join(root, u === "/" ? "index.html" : u);
    if (!f.startsWith(root)) { res.writeHead(403).end(); return; }
    try { const body = await readFile(f); res.writeHead(200, { "content-type": TYPES[path.extname(f).toLowerCase()] || "application/octet-stream", "cache-control": "no-store" }).end(body); } catch { res.writeHead(404).end(); }
  });
  await new Promise((ok, no) => { server.once("error", no); server.listen(port, "127.0.0.1", ok); });
  return { base, close: () => new Promise((ok) => server.close(ok)) };
}
