import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_FILES = [
  "src/jq-shim.js",
  "bas.js",
  "src/audio-analyzer.js",
  "src/bas-generator.js",
  "src/zip-writer.js",
  "src/visualizer-engine.js",
  "src/effects/polar-effect.js",
  "src/effects/beat-stroke-effect.js",
  "src/app.js",
];

function escapeInlineStyle(css) {
  return css.replace(/<\/style/gi, "<\\/style");
}

function escapeInlineScript(js) {
  return js.replace(/<\/script/gi, "<\\/script");
}

export function buildSingleHtml(rootDir) {
  const template = fs.readFileSync(path.join(rootDir, "src", "template.html"), "utf8");
  const css = fs.readFileSync(path.join(rootDir, "styles.css"), "utf8");

  const inlineStyle = `<style>\n${escapeInlineStyle(css)}\n  </style>`;
  const inlineScripts = SCRIPT_FILES.map((relPath) => {
    const code = fs.readFileSync(path.join(rootDir, relPath), "utf8");
    return `  <script data-module="${relPath}">\n${escapeInlineScript(code)}\n  </script>`;
  }).join("\n");

  if (!template.includes("<!-- INLINE_STYLE -->")) {
    throw new Error("Missing <!-- INLINE_STYLE --> placeholder in src/template.html");
  }
  if (!template.includes("<!-- INLINE_SCRIPTS -->")) {
    throw new Error("Missing <!-- INLINE_SCRIPTS --> placeholder in src/template.html");
  }

  return template
    .replace("<!-- INLINE_STYLE -->", () => inlineStyle)
    .replace("<!-- INLINE_SCRIPTS -->", () => inlineScripts);
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const html = buildSingleHtml(rootDir);
  const outPath = path.join(rootDir, "index.html");
  fs.writeFileSync(outPath, html, "utf8");
  console.log(
    `Built standalone single-file HTML: ${outPath} (${(Buffer.byteLength(html, "utf8") / 1024).toFixed(1)} KB)`
  );
}
