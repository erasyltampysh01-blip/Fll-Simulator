// Builds the whole simulator into ONE html file that opens straight from disk
// (double-click, no server, no Node.js on the target computer).
//   node tools/build_single.mjs [out.html]
// JS and CSS are inlined; files from public/ (parts, models, mat image) are
// embedded as base64 and served to fetch() and <img> by a small shim.
import { build } from "vite";
import react from "@vitejs/plugin-react";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const root = path.resolve(import.meta.dirname, "..");
const out = path.resolve(process.argv[2] ?? path.join(root, "FLL-симулятор.html"));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fll-single-"));

await build({
  root,
  configFile: false,
  plugins: [react()],
  base: "./",
  logLevel: "warn",
  build: {
    outDir: tmp,
    emptyOutDir: true,
    copyPublicDir: false,
    assetsInlineLimit: 100_000_000,
    cssCodeSplit: false,
    modulePreload: false,
    chunkSizeWarningLimit: 100_000,
    rolldownOptions: { output: { codeSplitting: false } },
  },
});

const files = [];
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else files.push(p);
  }
};
walk(path.join(root, "public"));
const embedded = {};
for (const f of files) embedded[path.relative(path.join(root, "public"), f).split(path.sep).join("/")] = fs.readFileSync(f).toString("base64");

const shim = `(() => {
  const DATA = JSON.parse(document.getElementById("fll-assets").textContent);
  const MIME = { webp: "image/webp", png: "image/png", jpg: "image/jpeg", json: "application/json", bin: "application/octet-stream" };
  const cache = {};
  const find = (url) => {
    let p;
    try { p = decodeURIComponent(new URL(url, location.href).pathname); } catch { return null; }
    for (const k in DATA) if (p === "/" + k || p.endsWith("/" + k)) return k;
    return null;
  };
  const bytes = (k) => {
    if (!cache[k]) { const s = atob(DATA[k]); const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i); cache[k] = b; }
    return cache[k];
  };
  const type = (k) => MIME[k.split(".").pop()] || "application/octet-stream";
  const blobs = {};
  const blobUrl = (k) => (blobs[k] ??= URL.createObjectURL(new Blob([bytes(k)], { type: type(k) })));
  const realFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    const k = find(url);
    if (k) return Promise.resolve(new Response(init && init.method === "HEAD" ? null : bytes(k), { status: 200, headers: { "Content-Type": type(k) } }));
    if (location.protocol === "file:" && !/^(blob|data|https?):/.test(url)) return Promise.resolve(new Response(null, { status: 404 }));
    return realFetch(input, init);
  };
  const desc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
  Object.defineProperty(HTMLImageElement.prototype, "src", {
    get() { return desc.get.call(this); },
    set(v) { const k = typeof v === "string" && !/^(blob|data):/.test(v) ? find(v) : null; desc.set.call(this, k ? blobUrl(k) : v); },
    configurable: true,
  });
})();`;

let html = fs.readFileSync(path.join(tmp, "index.html"), "utf8");
const assetsDir = path.join(tmp, "assets");
const read = (ref) => fs.readFileSync(path.join(tmp, ref.replace(/^\.\//, "")), "utf8");
// Inline CSS and the single JS bundle (no "</script" may appear inside).
html = html.replace(/<link rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/g, (_, href) => `<style>${read(href)}</style>`);
let mainJs = "";
html = html.replace(/<script type="module"[^>]*src="([^"]+)"[^>]*><\/script>/g, (_, src) => {
  mainJs = read(src).replace(/<\/script/gi, "<\\/script");
  return "";
});
if (!mainJs) throw new Error("main script not found in built index.html");
const leftovers = fs.readdirSync(assetsDir).filter((f) => f.endsWith(".js"));
if (leftovers.length > 1) throw new Error("bundle was split into several chunks: " + leftovers.join(", "));
const assetsJson = JSON.stringify(embedded);
html = html.replace(
  "</body>",
  () => `<script type="application/json" id="fll-assets">${assetsJson}</script>\n<script>${shim}</script>\n<script type="module">${mainJs}</script>\n</body>`,
);
fs.writeFileSync(out, html);
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${out}  ${(fs.statSync(out).size / 1048576).toFixed(1)} MB, ${files.length} embedded files`);
