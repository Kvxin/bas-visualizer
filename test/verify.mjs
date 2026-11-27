import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { execFileSync } from "node:child_process";
import os from "node:os";
import { createRequire } from "node:module";
import { buildSingleHtml } from "../scripts/build-single-html.mjs";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, "..");

const AudioAnalyzer = require(path.join(ROOT, "src", "audio-analyzer.js"));
const BasGenerator = require(path.join(ROOT, "src", "bas-generator.js"));
const ZipWriter = require(path.join(ROOT, "src", "zip-writer.js"));
const Engine = require(path.join(ROOT, "src", "visualizer-engine.js"));
require(path.join(ROOT, "src", "effects", "polar-effect.js"));
require(path.join(ROOT, "src", "effects", "beat-stroke-effect.js"));

function createBasSandbox() {
  const warnings = [];
  const headChildren = [];

  const mockDocument = {
    hidden: false,
    createElement(tag) {
      return {
        tagName: tag.toUpperCase(),
        style: {},
        styleSheet: null,
        childNodes: [],
        attributes: {},
        setAttribute(k, v) {
          this.attributes[k] = v;
        },
        appendChild(node) {
          this.childNodes.push(node);
        },
        get innerHTML() {
          return this._innerHTML || "";
        },
        set innerHTML(val) {
          this._innerHTML = val;
        },
      };
    },
    createTextNode(txt) {
      return { nodeType: 3, textContent: txt };
    },
    querySelector(sel) {
      if (sel === "head") {
        return {
          appendChild(node) {
            headChildren.push(node);
          },
        };
      }
      return null;
    },
    getElementById() {
      return {
        offsetWidth: 1920,
        offsetHeight: 1080,
        appendChild() {},
      };
    },
    addEventListener() {},
  };

  const sandbox = {
    console: {
      log: (...args) => warnings.push(args.map(String).join(" ")),
      info: () => {},
      warn: (...args) => warnings.push(args.map(String).join(" ")),
      error: (...args) => warnings.push("ERROR: " + args.map(String).join(" ")),
    },
    navigator: {
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0",
      platform: "Win32",
      maxTouchPoints: 0,
    },
    document: mockDocument,
    Worker: undefined,
    requestAnimationFrame: () => 0,
    performance: { now: () => Date.now() },
    Date,
    Math,
    Object,
    Array,
    Number,
    String,
    Boolean,
    Error,
    RegExp,
    parseInt,
    parseFloat,
    isNaN,
    setTimeout,
    clearTimeout,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;

  const jqCode = fs.readFileSync(path.join(ROOT, "src", "jq-shim.js"), "utf8");
  const basCode = fs.readFileSync(path.join(ROOT, "bas.js"), "utf8");

  vm.createContext(sandbox);
  vm.runInContext(jqCode, sandbox, { filename: "jq-shim.js" });
  vm.runInContext(basCode, sandbox, { filename: "bas.js" });

  assert.equal(typeof sandbox.BasDanmaku, "function", "BasDanmaku must load cleanly");
  return { sandbox, warnings };
}

function parseAndPretreatWithRealBas(runtime, chunk) {
  const { sandbox, warnings } = runtime;
  const beforeWarnCount = warnings.length;

  const bas = new sandbox.BasDanmaku({
    container: { offsetWidth: 1920, offsetHeight: 1080, appendChild() {} },
    easing: "linear",
    visible: true,
    timeSyncFunc: () => 0,
  });

  let parsedDm = null;
  let parseErr = null;
  bas.parse({
    danmaku: {
      dmid: chunk.dmid,
      stime: chunk.stime,
      text: chunk.code,
    },
    success(dm) {
      parsedDm = dm;
    },
    error(err) {
      parseErr = err;
    },
  });

  assert.equal(parseErr, null, `bas.js parse error in ${chunk.dmid}: ${parseErr}`);
  assert.ok(parsedDm, `parsedDm missing for ${chunk.dmid}`);
  assert.ok(parsedDm.defs.length > 0, `defs empty for ${chunk.dmid}`);

  bas.pretreatDanmaku(parsedDm, false);

  const newWarnings = warnings.slice(beforeWarnCount);
  const conflictWarnings = newWarnings.filter((w) => w.includes("attribute conflict"));
  assert.equal(
    conflictWarnings.length,
    0,
    `Unexpected BAS attribute conflict in ${chunk.dmid}: ${conflictWarnings.join(" | ")}`
  );
  const shadowWarnings = newWarnings.filter((w) => w.includes("will be shadowed"));
  assert.equal(
    shadowWarnings.length,
    0,
    `Unexpected BAS duplicate variable shadow in ${chunk.dmid}: ${shadowWarnings.join(" | ")}`
  );

  return parsedDm;
}

function getEffectiveValueAtSeam(parsedDm, defObj, seamSec) {
  const attrs = Object.assign({}, defObj.attrs);
  const chain = parsedDm.def2set[defObj.name] || [];
  for (const step of chain) {
    if (step.name.endsWith("-duration")) continue;
    const stepEnd = step.delay + step.duration;
    if (stepEnd <= seamSec + 1e-4) {
      Object.assign(attrs, step.valueEnd);
    }
  }
  return attrs;
}

function toRawNumeric(val) {
  if (val && typeof val === "object" && "value" in val) return val.value;
  return val;
}

function stripChunkPrefix(name) {
  return String(name || "").replace(/^c\d+_/, "");
}

function assertNoSlowGhostAlphaSwitches(parsed, label) {
  const tierRe = /^(?:c\d+_)?(?:b\d+_(?:[123]|[ud][12])|plB\d+_[12])$/;
  for (const def of parsed.defs) {
    if (!tierRe.test(def.name)) continue;
    let prevAlpha = toRawNumeric(def.attrs.alpha) ?? 1;
    const steps = parsed.def2set[def.name] || [];
    for (const step of steps) {
      if (step.name.endsWith("-duration")) continue;
      const endAlpha =
        step.valueEnd && step.valueEnd.alpha !== undefined
          ? toRawNumeric(step.valueEnd.alpha)
          : prevAlpha;
      if (Math.abs(endAlpha - prevAlpha) > 0.1) {
        assert.ok(
          step.duration <= 0.002 + 1e-6,
          `${label} ${def.name} has slow ghost alpha fade (${prevAlpha}->${endAlpha}) over ${Math.round(step.duration * 1000)}ms`
        );
      }
      prevAlpha = endAlpha;
    }
  }
}

function verifyResult(runtime, tcName, result, cfg, requireUniqueNamesAcrossChunks) {
  assert.ok(result.chunks.length >= 2, `${tcName}: expected >=2 chunks, got ${result.chunks.length}`);

  const seenGlobalDefs = new Set();
  const parsedChunks = [];
  for (let i = 0; i < result.chunks.length; i++) {
    const chunk = result.chunks[i];
    assert.ok(!chunk.dmid.includes("-"), `dmid must not contain '-': ${chunk.dmid}`);
    if (cfg.splitMode === "maxChars") {
      assert.ok(
        chunk.charCount <= cfg.maxChars,
        `${tcName} chunk ${i} exceeded maxChars: ${chunk.charCount} > ${cfg.maxChars}`
      );
    }

    const parsed = parseAndPretreatWithRealBas(runtime, chunk);
    assertNoSlowGhostAlphaSwitches(parsed, `${tcName} chunk ${i}`);
    parsedChunks.push(parsed);

    const expectedDurMs = chunk.endMs - chunk.startMs + chunk.overlapMs;
    for (const def of parsed.defs) {
      assert.ok(!def.name.includes("-"), `def name must not contain '-': ${def.name}`);
      if (requireUniqueNamesAcrossChunks) {
        assert.ok(
          !seenGlobalDefs.has(def.name),
          `${tcName} duplicate def name across chunks: ${def.name}`
        );
        seenGlobalDefs.add(def.name);
      }
      assert.equal(
        Math.round(def.attrs.duration),
        expectedDurMs,
        `${tcName} chunk ${i} def ${def.name} duration mismatch`
      );
    }
  }

  for (let i = 0; i < result.chunks.length - 1; i++) {
    const curr = result.chunks[i];
    const next = result.chunks[i + 1];
    assert.equal(next.startIdx, curr.endIdx, `${tcName}: startIdx != prev endIdx`);
    assert.equal(next.startMs, curr.endMs, `${tcName}: startMs != prev endMs`);
    assert.ok(Math.abs(next.stime - curr.endMs / 1000) < 1e-9, `${tcName}: stime discontinuity`);

    const currParsed = parsedChunks[i];
    const nextParsed = parsedChunks[i + 1];
    const seamSec = (curr.endMs - curr.startMs) / 1000;

    const currDefMap = new Map(currParsed.defs.map((d) => [stripChunkPrefix(d.name), d]));
    const nextDefMap = new Map(nextParsed.defs.map((d) => [stripChunkPrefix(d.name), d]));

    for (const [baseName, nextDef] of nextDefMap.entries()) {
      const currDef = currDefMap.get(baseName);
      if (!currDef) {
        const selfAlpha = toRawNumeric(nextDef.attrs.alpha) ?? 1;
        const parentBase = nextDef.attrs.parent ? stripChunkPrefix(nextDef.attrs.parent) : null;
        const parentAlpha =
          parentBase && nextDefMap.has(parentBase)
            ? toRawNumeric(nextDefMap.get(parentBase).attrs.alpha) ?? 1
            : 1;
        assert.ok(
          selfAlpha === 0 || parentAlpha === 0,
          `${tcName} seam ${i}->${i + 1} ${baseName} appeared out of nowhere with selfAlpha=${selfAlpha}, parentAlpha=${parentAlpha}`
        );
        continue;
      }

      const currEndAttrs = getEffectiveValueAtSeam(currParsed, currDef, seamSec);

      if (currDef.type === "DefText") {
        for (const prop of ["y", "rotateX", "rotateZ", "scale", "alpha"]) {
          const vA = toRawNumeric(currEndAttrs[prop]);
          const vB = toRawNumeric(nextDef.attrs[prop]);
          if (vA === undefined && vB === undefined) continue;
          const nA = vA ?? (prop === "scale" || prop === "alpha" ? 1 : 0);
          const nB = vB ?? (prop === "scale" || prop === "alpha" ? 1 : 0);
          assert.ok(
            Math.abs(nA - nB) <= 0.06,
            `${tcName} seam ${i}->${i + 1} ${baseName} ${prop} mismatch: ${nA} vs ${nB}`
          );
        }
      } else if (currDef.type === "DefPath") {
        const yA = toRawNumeric(currEndAttrs.y);
        const yB = toRawNumeric(nextDef.attrs.y);
        const aA = toRawNumeric(currEndAttrs.alpha) ?? 1;
        const aB = toRawNumeric(nextDef.attrs.alpha) ?? 1;
        assert.ok(
          Math.abs(yA - yB) <= 0.06,
          `${tcName} seam ${i}->${i + 1} ${baseName} y mismatch: ${yA} vs ${yB}`
        );
        assert.ok(
          Math.abs(aA - aB) <= 0.05,
          `${tcName} seam ${i}->${i + 1} ${baseName} alpha mismatch: ${aA} vs ${aB}`
        );
      }
    }
  }
}

function runSuite() {
  console.log("1) Synthesizing 12s demo audio & running FFT analysis...");
  const demo = AudioAnalyzer.synthesizeDemoPCM(44100, 12);
  assert.equal(demo.samples.length, 44100 * 12);

  const analysis10 = AudioAnalyzer.analyzeAudioSamples(demo.samples, demo.sampleRate, {
    bands: 24,
    fps: 10,
  });
  assert.equal(analysis10.durationMs, 12000);
  assert.equal(analysis10.timestampsMs[0], 0);
  assert.equal(analysis10.timestampsMs[analysis10.timestampsMs.length - 1], 12000);

  const runtime = createBasSandbox();

  // Check registered effects
  const registeredIds = Engine.listEffects().map((e) => e.id);
  for (const id of ["bar", "polar", "beat_stroke"]) {
    assert.ok(registeredIds.includes(id), `Missing registered effect: ${id}`);
  }

  // Check beat detection on 128 BPM demo track
  const detectedBeats = Engine.detectBeatOnsets(analysis10, { sensitivity: 1.32, minBeatGapMs: 380 });
  assert.ok(detectedBeats.length >= 6, `Expected >=6 detected beats on 12s 128BPM demo, got ${detectedBeats.length}`);
  console.log(`   Beat detector found ${detectedBeats.length} beats on 12s demo track.`);

  // Part A: Untouched Bar Spectrum core backward-compatibility cases
  const legacyCases = [
    {
      name: "legacy: telescoping + bottom + maxChars 10000",
      cfg: { mode: "telescoping", layout: "bottom", bands: 24, fps: 10, splitMode: "maxChars", maxChars: 10000, overlapMs: 35 },
    },
    {
      name: "legacy: telescoping + mirror + maxChars 12000",
      cfg: { mode: "telescoping", layout: "mirror", bands: 20, fps: 10, baseY: 50, splitMode: "maxChars", maxChars: 12000, overlapMs: 35 },
    },
    {
      name: "legacy: telescoping + barAlpha 0.75",
      cfg: { mode: "telescoping", layout: "bottom", bands: 16, fps: 10, barAlpha: 0.75, splitMode: "maxChars", maxChars: 12000, overlapMs: 35 },
    },
    {
      name: "legacy: rotateX + bottom + maxChars 8000",
      cfg: { mode: "rotateX", layout: "bottom", bands: 24, fps: 10, splitMode: "maxChars", maxChars: 8000, overlapMs: 35 },
    },
    {
      name: "legacy: rotateX + mirror + duration 2.5s",
      cfg: { mode: "rotateX", layout: "mirror", bands: 24, fps: 10, baseY: 50, splitMode: "duration", chunkDurationSec: 2.5, overlapMs: 40 },
    },
    {
      name: "legacy: led + bottom + peakHold + maxChars 12000",
      cfg: { mode: "led", layout: "bottom", bands: 16, fps: 10, ledRows: 8, peakHold: true, splitMode: "maxChars", maxChars: 12000, overlapMs: 35 },
    },
  ];

  for (const tc of legacyCases) {
    console.log(`2) Testing [${tc.name}] via BasSpectrumGenerator...`);
    const tcAnalysis =
      tc.cfg.bands === analysis10.bands && tc.cfg.fps === analysis10.fps
        ? analysis10
        : AudioAnalyzer.analyzeAudioSamples(demo.samples, demo.sampleRate, {
            bands: tc.cfg.bands,
            fps: tc.cfg.fps,
          });
    const result = BasGenerator.generateSegmentedBas(tcAnalysis, tc.cfg);
    verifyResult(runtime, tc.name, result, tc.cfg);
    console.log(`   PASS: ${result.chunks.length} chunks, maxChunk=${result.stats.maxChunkChars} chars.`);
  }

  // Part B: New Generic Visualizer Engine Effects
  const engineCases = [
    {
      name: "engine: bar telescoping + bottom + unique names + maxChars 10000",
      cfg: { effect: "bar", barMode: "telescoping", layout: "bottom", bands: 24, fps: 10, splitMode: "maxChars", maxChars: 10000, overlapMs: 35 },
    },
    {
      name: "engine: bar led + peakHold + unique names + maxChars 12000",
      cfg: { effect: "bar", barMode: "led", layout: "bottom", bands: 16, fps: 10, ledRows: 8, peakHold: true, splitMode: "maxChars", maxChars: 12000, overlapMs: 35 },
    },
    {
      name: "engine: polar + bars + bassRing + maxChars 12000",
      cfg: { effect: "polar", polarStyle: "bars", polarBassRing: true, bands: 24, fps: 10, splitMode: "maxChars", maxChars: 12000, overlapMs: 35 },
    },
    {
      name: "engine: polar + dots + symmetric + maxChars 8000",
      cfg: { effect: "polar", polarStyle: "dots", polarSymmetric: true, polarBassRing: true, bands: 24, fps: 10, splitMode: "maxChars", maxChars: 8000, overlapMs: 35 },
    },
    {
      name: "engine: beat_stroke + both (arcs + waves) + maxChars 12000",
      cfg: { effect: "beat_stroke", strokeStyle: "both", bands: 24, fps: 10, splitMode: "maxChars", maxChars: 12000, overlapMs: 35 },
    },
    {
      name: "engine: composite (bar rotateX + overlayBeatStroke) + maxChars 14000",
      cfg: { effect: "bar", barMode: "rotateX", overlayBeatStroke: true, bands: 20, fps: 10, splitMode: "maxChars", maxChars: 14000, overlapMs: 35 },
    },
    {
      name: "engine: unrestricted full-stage edge (areaWidth 100, areaLeft 0, maxHeight 100, baseY 100)",
      cfg: { effect: "bar", barMode: "rotateX", areaWidth: 100, areaLeft: 0, maxHeight: 100, baseY: 100, bands: 16, fps: 10, splitMode: "maxChars", maxChars: 12000, overlapMs: 35 },
    },
    {
      name: "engine: unrestricted oversized (areaWidth 110, areaLeft -5, maxHeight 120, baseY 105)",
      cfg: { effect: "bar", barMode: "telescoping", areaWidth: 110, areaLeft: -5, maxHeight: 120, baseY: 105, bands: 12, fps: 10, splitMode: "maxChars", maxChars: 12000, overlapMs: 35 },
    },
  ];

  for (const tc of engineCases) {
    console.log(`3) Testing [${tc.name}] via BasVisualizerEngine...`);
    const tcAnalysis =
      tc.cfg.bands === analysis10.bands && tc.cfg.fps === analysis10.fps
        ? analysis10
        : AudioAnalyzer.analyzeAudioSamples(demo.samples, demo.sampleRate, {
            bands: tc.cfg.bands,
            fps: tc.cfg.fps,
          });
    const result = Engine.generateSegmentedBas(tcAnalysis, tc.cfg);
    verifyResult(runtime, tc.name, result, tc.cfg, true);

    const packedTxt = Engine.formatChunksForExport(result);
    assert.equal(
      packedTxt,
      result.chunks.map((c) => c.code).join("\n\n"),
      `${tc.name}: default packed TXT must contain only pure clean BAS chunks`
    );
    assert.ok(!packedTxt.includes("#") && !packedTxt.includes("====") && !packedTxt.includes("//"), `${tc.name}: default packed TXT must have no #, ====, or //`);

    // Verify clean full-track BAS (single file, zero duplicate names, zero comments)
    const full = Engine.compileFullTrackBas(tcAnalysis, tc.cfg);
    assert.ok(!full.code.includes("#") && !full.code.includes("====") && !full.code.includes("//"), `${tc.name}: full-track clean BAS must have no #, ====, or //`);
    const fullParsed = parseAndPretreatWithRealBas(runtime, {
      dmid: "full0",
      stime: 0,
      code: full.code,
    });
    assertNoSlowGhostAlphaSwitches(fullParsed, `${tc.name} fullTrack`);
    const fullDeclSet = new Set();
    for (const d of fullParsed.defs) {
      assert.ok(!fullDeclSet.has(d.name), `${tc.name}: duplicate name in full-track BAS: ${d.name}`);
      fullDeclSet.add(d.name);
    }

    const commentedTxt = Engine.formatChunksForExport(result, { withComments: true });
    assert.ok(!commentedTxt.includes("#") && !commentedTxt.includes("===="), `${tc.name}: commented TXT must not contain # or ====`);
    assert.ok(
      commentedTxt.includes("// BAS") &&
        commentedTxt.includes(`// 弹幕 1/${result.chunks.length} | stime=${result.chunks[0].startMs}ms`),
      `${tc.name}: commented TXT must use // comments with millisecond stime`
    );
    assert.equal(result.chunks[0].stimeMs, result.chunks[0].startMs, `${tc.name}: stimeMs mismatch`);

    // Verify per-segment files & ZIP archive packaging
    const segFiles = Engine.buildSegmentFiles(result);
    assert.equal(segFiles.length, result.chunks.length, `${tc.name}: segment file count mismatch`);
    for (let si = 0; si < segFiles.length; si++) {
      const expectedHeader = `// 开始时间: ${result.chunks[si].startMs}ms\n`;
      assert.ok(
        segFiles[si].content.startsWith(expectedHeader),
        `${tc.name}: file ${segFiles[si].name} missing startMs header comment`
      );
      assert.equal(
        segFiles[si].content,
        expectedHeader + result.chunks[si].code + "\n",
        `${tc.name}: file ${segFiles[si].name} body mismatch`
      );
    }

    if (tc.name.includes("bar telescoping")) {
      const zipBytes = ZipWriter.createZipUint8Array(segFiles);
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bas-zip-test-"));
      const zipPath = path.join(tmpDir, "segments.zip");
      const outDir = path.join(tmpDir, "extracted");
      try {
        fs.writeFileSync(zipPath, zipBytes);
        execFileSync(
          "powershell.exe",
          [
            "-NoProfile",
            "-Command",
            `Expand-Archive -LiteralPath '${zipPath}' -DestinationPath '${outDir}' -Force`,
          ],
          { stdio: "pipe" }
        );
        const extractedNames = fs.readdirSync(outDir).sort();
        assert.equal(extractedNames.length, segFiles.length, "Extracted ZIP file count mismatch");
        for (let si = 0; si < segFiles.length; si++) {
          const content = fs.readFileSync(path.join(outDir, segFiles[si].name), "utf8");
          assert.equal(content, segFiles[si].content, `Extracted file ${segFiles[si].name} content mismatch`);
        }
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    }
    console.log(`   PASS: ${result.chunks.length} unique chunks (max=${result.stats.maxChunkChars} chars) + full-track clean BAS (${full.charCount} chars, 0 duplicates) + ZIP verified.`);
  }
}

function verifySingleFileHtml() {
  console.log("4) Verifying standalone single-file index.html (no server required)...");
  const indexPath = path.join(ROOT, "index.html");
  const html = fs.readFileSync(indexPath, "utf8");

  assert.ok(!fs.existsSync(path.join(ROOT, "server.js")), "server.js should be removed");
  assert.ok(
    !/<script[^>]+src=/i.test(html),
    "Standalone index.html must not contain external <script src=...> tags"
  );
  assert.ok(
    !/<link[^>]+rel=["']?stylesheet/i.test(html),
    "Standalone index.html must not contain external stylesheet <link> tags"
  );

  const expectedHtml = buildSingleHtml(ROOT);
  assert.equal(html, expectedHtml, "index.html is out of sync with build-single-html.mjs");

  const scripts = [];
  const re = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    scripts.push(m[1]);
  }
  assert.equal(scripts.length, 9, `Expected 9 inlined script modules, got ${scripts.length}`);

  // Simulate opening index.html directly via file:// where inline Blob Workers throw SecurityError
  const warnings = [];
  const mockDocument = {
    hidden: false,
    createElement(tag) {
      return {
        tagName: tag.toUpperCase(),
        style: {},
        styleSheet: null,
        childNodes: [],
        attributes: {},
        setAttribute(k, v) {
          this.attributes[k] = v;
        },
        appendChild(node) {
          this.childNodes.push(node);
        },
        get innerHTML() {
          return this._innerHTML || "";
        },
        set innerHTML(val) {
          this._innerHTML = val;
        },
      };
    },
    createTextNode(txt) {
      return { nodeType: 3, textContent: txt };
    },
    querySelector(sel) {
      if (sel === "head") return { appendChild() {} };
      return null;
    },
    getElementById() {
      return { offsetWidth: 1920, offsetHeight: 1080, appendChild() {} };
    },
    addEventListener() {},
  };

  const sandbox = {
    console: {
      log: (...a) => warnings.push(a.map(String).join(" ")),
      info: () => {},
      warn: (...a) => warnings.push(a.map(String).join(" ")),
      error: (...a) => warnings.push("ERROR: " + a.map(String).join(" ")),
    },
    location: { protocol: "file:", href: "file:///E:/grepo/bas/index.html" },
    navigator: {
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0",
      platform: "Win32",
      maxTouchPoints: 0,
    },
    document: mockDocument,
    Worker: function BlockedFileWorker() {
      throw new Error("SecurityError: Failed to construct 'Worker' from file:// origin");
    },
    requestAnimationFrame: () => 0,
    performance: { now: () => Date.now() },
    Date,
    Math,
    Object,
    Array,
    Float32Array,
    Uint8Array,
    Uint16Array,
    Uint32Array,
    Int16Array,
    DataView,
    ArrayBuffer,
    TextEncoder,
    Number,
    String,
    Boolean,
    Error,
    RegExp,
    parseInt,
    parseFloat,
    isNaN,
    setTimeout,
    clearTimeout,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;

  vm.createContext(sandbox);
  // Execute the 8 library/engine modules directly from index.html (index 8 is DOM bootstrap app.js)
  for (let i = 0; i < 8; i++) {
    vm.runInContext(scripts[i], sandbox, { filename: `index.html#script-${i}` });
  }
  // Syntax-check app.js inline block as well
  new vm.Script(scripts[8], { filename: "index.html#script-8-app" });
  assert.ok(
    scripts[8].includes('window.location.protocol === "file:"') &&
      scripts[8].includes("state.bas.workerDisabled = true"),
    "app.js must disable BasDanmaku workers on file:// protocol"
  );

  assert.equal(typeof sandbox.BasDanmaku, "function");
  assert.equal(typeof sandbox.BasAudioAnalyzer, "object");
  assert.equal(typeof sandbox.BasSpectrumGenerator, "object");
  assert.equal(typeof sandbox.BasZipWriter, "object");
  assert.equal(typeof sandbox.BasVisualizerEngine, "object");

  const demo = sandbox.BasAudioAnalyzer.synthesizeDemoPCM(44100, 3);
  const analysis = sandbox.BasAudioAnalyzer.analyzeAudioSamples(demo.samples, demo.sampleRate, {
    bands: 12,
    fps: 10,
  });
  const res = sandbox.BasVisualizerEngine.generateSegmentedBas(analysis, {
    effect: "bar",
    barMode: "telescoping",
    splitMode: "maxChars",
    maxChars: 12000,
  });
  assert.ok(res.chunks.length >= 1, "Single HTML bundle produced no chunks");

  const bas = new sandbox.BasDanmaku({
    container: { offsetWidth: 1920, offsetHeight: 1080, appendChild() {} },
    easing: "linear",
    visible: true,
    timeSyncFunc: () => 0,
  });
  bas.workerDisabled = true;
  let ok = false;
  bas.parse({
    danmaku: { dmid: res.chunks[0].dmid, stime: res.chunks[0].stime, text: res.chunks[0].code },
    success(dm) {
      bas.pretreatDanmaku(dm, false);
      ok = dm.defs.length > 0;
    },
    error(err) {
      throw new Error("Single-HTML file:// BAS parse failed: " + err);
    },
  });
  assert.ok(ok, "Single-HTML file:// BAS parse/pretreat failed");

  const segFiles = sandbox.BasVisualizerEngine.buildSegmentFiles(res);
  const zipBytes = sandbox.BasZipWriter.createZipUint8Array(segFiles);
  assert.ok(zipBytes.length > 0 && zipBytes[0] === 0x50 && zipBytes[1] === 0x4b, "ZIP header invalid");

  console.log(
    `   PASS: standalone index.html (${(Buffer.byteLength(html, "utf8") / 1024).toFixed(1)} KB, 0 external assets, file:// mode verified).`
  );
}

runSuite();
verifySingleFileHtml();
console.log("ALL VERIFICATION CHECKS PASSED.");
