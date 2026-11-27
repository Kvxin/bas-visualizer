/**
 * Pluggable BAS Audio Visualizer Engine & Generic Seamless Segmenter.
 * Wraps the untouched Bar Spectrum core (src/bas-generator.js) and provides
 * an effect registry, shared BAS/SVG math helpers, beat-onset detection,
 * cross-effect overlay compositing, and seamless danmaku chunking.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    var baseGen = require("./bas-generator.js");
    module.exports = factory(baseGen);
  } else {
    root.BasVisualizerEngine = factory(root.BasSpectrumGenerator);
  }
})(typeof self !== "undefined" ? self : globalThis, function (BasSpectrumGenerator) {
  "use strict";

  var STAGE_ASPECT = 16 / 9;

  var ENGINE_DEFAULT_CONFIG = Object.assign(
    {},
    BasSpectrumGenerator ? BasSpectrumGenerator.DEFAULT_CONFIG : {},
    {
      effect: "bar", // "bar" | "polar" | "beat_stroke"
      barMode: "telescoping", // "telescoping" | "rotateX" | "led"
      overlayBeatStroke: false,
      uniqueChunkPrefix: true,
    }
  );

  var effectsRegistry = Object.create(null);
  var effectsOrder = [];

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function fmt(num, digits) {
    if (digits === undefined) digits = 2;
    var factor = Math.pow(10, digits);
    var rounded = Math.round(num * factor) / factor;
    if (Object.is(rounded, -0)) rounded = 0;
    var str = rounded.toFixed(digits);
    if (str.indexOf(".") !== -1) {
      str = str.replace(/\.?0+$/, "");
    }
    return str === "-0" ? "0" : str;
  }

  function parseHexColor(hexStr) {
    var clean = String(hexStr || "#56D9FF").replace(/^#|^0x/i, "");
    if (clean.length === 3) {
      clean = clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2];
    }
    var num = parseInt(clean, 16);
    if (!Number.isFinite(num)) return 0x56d9ff;
    return num & 0xffffff;
  }

  function toBasHex(num) {
    return "0x" + (num & 0xffffff).toString(16).toUpperCase().padStart(6, "0");
  }

  function lerpColor(c1, c2, t) {
    t = clamp(t, 0, 1);
    var r1 = (c1 >> 16) & 255;
    var g1 = (c1 >> 8) & 255;
    var b1 = c1 & 255;
    var r2 = (c2 >> 16) & 255;
    var g2 = (c2 >> 8) & 255;
    var b2 = c2 & 255;
    var r = Math.round(r1 + (r2 - r1) * t);
    var g = Math.round(g1 + (g2 - g1) * t);
    var b = Math.round(b1 + (b2 - b1) * t);
    return (r << 16) | (g << 8) | b;
  }

  function buildGradientColors(count, colorStart, colorEnd) {
    var c1 = parseHexColor(colorStart);
    var c2 = parseHexColor(colorEnd);
    var out = new Array(count);
    for (var i = 0; i < count; i++) {
      var t = count <= 1 ? 0 : i / (count - 1);
      out[i] = toBasHex(lerpColor(c1, c2, t));
    }
    return out;
  }

  function buildViewBox(widthPct, heightPct) {
    var vw = Math.max(16, Math.round(widthPct * 16 * 2));
    var vh = Math.max(9, Math.round(heightPct * 9 * 2));
    return {
      vw: vw,
      vh: vh,
      viewBox: "0 0 " + vw + " " + vh,
      d: "M0 0H" + vw + "V" + vh + "H0Z",
    };
  }

  function getTailSample(analysis, endIdx, config) {
    var totalFrames = analysis.timestampsMs.length;
    var endMs = analysis.timestampsMs[endIdx];
    if (endIdx >= totalFrames - 1 || config.overlapMs <= 0) {
      return {
        effOverlapMs: 0,
        endTimeMs: endMs,
        hasTail: false,
        ratio: 0,
      };
    }
    var nextMs = analysis.timestampsMs[endIdx + 1];
    var dtNext = nextMs - endMs;
    if (dtNext <= 0) {
      return {
        effOverlapMs: 0,
        endTimeMs: endMs,
        hasTail: false,
        ratio: 0,
      };
    }
    var effOverlapMs = Math.min(Math.round(config.overlapMs), dtNext);
    if (effOverlapMs < 1) {
      return {
        effOverlapMs: 0,
        endTimeMs: endMs,
        hasTail: false,
        ratio: 0,
      };
    }
    return {
      effOverlapMs: effOverlapMs,
      endTimeMs: endMs + effOverlapMs,
      hasTail: true,
      ratio: effOverlapMs / dtNext,
    };
  }

  function emitSerialChain(name, keyframes, totalDurationMs, defaultEasing) {
    if (!keyframes || keyframes.length <= 1) return "";
    var lines = [];
    var prevT = keyframes[0].t;
    var emitted = 0;

    for (var i = 1; i < keyframes.length; i++) {
      var kf = keyframes[i];
      var isLast = i === keyframes.length - 1;
      var dt = Math.round(kf.t - prevT);
      if (isLast) {
        dt = Math.round(keyframes[0].t + totalDurationMs - prevT);
      }
      if (dt < 1) dt = 1;

      var attrParts = [];
      for (var k in kf.attrs) {
        if (!Object.prototype.hasOwnProperty.call(kf.attrs, k)) continue;
        attrParts.push(k + "=" + kf.attrs[k]);
      }
      if (attrParts.length === 0 && !kf.hold && !isLast) continue;

      var prefix = emitted === 0 ? "set " : "then set ";
      var effEasing = kf.easing || defaultEasing;
      var easingPart = effEasing && effEasing !== "linear" ? ',"' + effEasing + '"' : "";
      lines.push(prefix + name + "{" + attrParts.join(" ") + "}" + dt + "ms" + easingPart);
      prevT += dt;
      emitted++;
    }
    return lines.join("\n");
  }

  function thinScalarTrack(points, epsilon) {
    if (points.length <= 2) return points;
    var out = [points[0]];
    var anchorIdx = 0;

    for (var i = 1; i < points.length - 1; i++) {
      var curr = points[i];
      if (curr.pinned) {
        out.push(curr);
        anchorIdx = i;
        continue;
      }
      var next = points[i + 1];
      var a = points[anchorIdx];
      var spanT = next.t - a.t;
      if (spanT <= 0) {
        out.push(curr);
        anchorIdx = i;
        continue;
      }
      var maxErr = 0;
      for (var k = anchorIdx + 1; k <= i; k++) {
        var frac = (points[k].t - a.t) / spanT;
        var interp = a.v + (next.v - a.v) * frac;
        var err = Math.abs(points[k].v - interp);
        if (err > maxErr) maxErr = err;
      }
      if (maxErr > epsilon) {
        out.push(curr);
        anchorIdx = i;
      }
    }
    out.push(points[points.length - 1]);
    return out;
  }

  /**
   * Detect beat/drum onsets from `analysis.bass` and `analysis.flux` using adaptive local thresholding.
   */
  function detectBeatOnsets(analysis, options) {
    var opts = options || {};
    var sensitivity = clamp(opts.sensitivity != null ? opts.sensitivity : 1.32, 1.02, 2.5);
    var minBeatGapMs = Math.max(120, opts.minBeatGapMs != null ? opts.minBeatGapMs : 380);
    var maxBeats = opts.maxBeats != null ? opts.maxBeats : 160;
    var frameCount = analysis.timestampsMs.length;
    if (frameCount < 3) return [];

    var score = new Float32Array(frameCount);
    var maxScore = 1e-6;
    for (var f = 0; f < frameCount; f++) {
      var s = (analysis.bass[f] || 0) * 0.65 + (analysis.flux[f] || 0) * 2.2;
      score[f] = s;
      if (s > maxScore) maxScore = s;
    }
    for (var f2 = 0; f2 < frameCount; f2++) {
      score[f2] /= maxScore;
    }

    var radius = Math.max(2, Math.round((analysis.fps || 10) * 0.45));
    var beats = [];
    var lastBeatMs = -Infinity;

    for (var i = 0; i < frameCount; i++) {
      var curScore = score[i];
      if (curScore < 0.18) continue;

      var prevScore = i > 0 ? score[i - 1] : 0;
      var nextScore = i < frameCount - 1 ? score[i + 1] : 0;
      if (curScore < prevScore || curScore < nextScore) continue;

      var sum = 0;
      var cnt = 0;
      var wLo = Math.max(0, i - radius);
      var wHi = Math.min(frameCount - 1, i + radius);
      for (var w = wLo; w <= wHi; w++) {
        sum += score[w];
        cnt++;
      }
      var localAvg = cnt > 0 ? sum / cnt : 0;
      var timeMs = analysis.timestampsMs[i];

      if (curScore >= localAvg * sensitivity && timeMs - lastBeatMs >= minBeatGapMs) {
        var levels = analysis.levels[i];
        var peakBand = 0;
        var peakVal = -1;
        if (levels) {
          for (var b = 0; b < levels.length; b++) {
            if (levels[b] > peakVal) {
              peakVal = levels[b];
              peakBand = b;
            }
          }
        }
        beats.push({
          frameIdx: i,
          timeMs: timeMs,
          strength: clamp(curScore, 0.2, 1),
          bandPeakIdx: peakBand,
        });
        lastBeatMs = timeMs;
        if (beats.length >= maxBeats) break;
      }
    }

    return beats;
  }

  function registerEffect(effectDef) {
    if (!effectDef || !effectDef.id || typeof effectDef.compileChunk !== "function") {
      throw new Error("Invalid BAS visualizer effect definition");
    }
    if (!effectsRegistry[effectDef.id]) {
      effectsOrder.push(effectDef.id);
    }
    effectsRegistry[effectDef.id] = effectDef;
    return effectDef;
  }

  function getEffect(id) {
    return effectsRegistry[id] || null;
  }

  function listEffects() {
    return effectsOrder.map(function (id) {
      var ef = effectsRegistry[id];
      return {
        id: ef.id,
        name: ef.name || ef.id,
        description: ef.description || "",
      };
    });
  }

  function prefixChunkIdentifiers(code, prefix) {
    if (!code || !prefix) return code;
    var declared = Object.create(null);
    var defRe = /(?:^|\n)def\s+(?:text|path|button)\s+([A-Za-z_][A-Za-z0-9_]*)\b/g;
    var letRe = /(?:^|\n)let\s+([A-Za-z_][A-Za-z0-9_]*)\s*=/g;
    var m;
    while ((m = defRe.exec(code)) !== null) declared[m[1]] = true;
    while ((m = letRe.exec(code)) !== null) declared[m[1]] = true;

    return code
      .replace(
        /(^|\n)def\s+(text|path|button)\s+([A-Za-z_][A-Za-z0-9_]*)\b/g,
        function (_, lead, kind, id) {
          return lead + "def " + kind + " " + prefix + id;
        }
      )
      .replace(
        /(^|\n)let\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([A-Za-z_][A-Za-z0-9_]*)\b/g,
        function (_, lead, id, baseRef) {
          return (
            lead +
            "let " +
            prefix +
            id +
            "=" +
            (declared[baseRef] ? prefix + baseRef : baseRef)
          );
        }
      )
      .replace(
        /(^|\n)(then\s+)?set\s+([A-Za-z_][A-Za-z0-9_]*)(\s*\{)/g,
        function (_, lead, thenPart, id, brace) {
          return (
            lead +
            (thenPart || "") +
            "set " +
            (declared[id] ? prefix + id : id) +
            brace
          );
        }
      )
      .replace(/parent="([A-Za-z_][A-Za-z0-9_]*)"/g, function (full, id) {
        return declared[id] ? 'parent="' + prefix + id + '"' : full;
      });
  }

  function prepareLedTrack(analysis, config) {
    var totalFrames = analysis.timestampsMs.length;
    var bands = analysis.bands;
    var halfRows =
      config.layout === "mirror"
        ? Math.max(2, Math.round(config.ledRows / 2))
        : Math.max(3, Math.round(config.ledRows));

    var activeGrid = new Array(totalFrames);
    var peakGrid = new Array(totalFrames);
    var currentPeak = new Float32Array(bands);
    var peakHoldTimer = new Float32Array(bands);

    for (var f = 0; f < totalFrames; f++) {
      var actRow = new Uint8Array(bands);
      var pkRow = new Int16Array(bands);
      var dtSec = f === 0 ? 0 : (analysis.timestampsMs[f] - analysis.timestampsMs[f - 1]) / 1000;

      for (var b = 0; b < bands; b++) {
        var norm = clamp(analysis.levels[f][b], config.minLevel, 1);
        var lit = Math.max(1, Math.round(norm * halfRows));
        actRow[b] = lit;

        if (config.peakHold) {
          if (lit - 1 >= currentPeak[b]) {
            currentPeak[b] = lit - 1;
            peakHoldTimer[b] = 0.22;
          } else {
            if (peakHoldTimer[b] > 0) {
              peakHoldTimer[b] -= dtSec;
            } else {
              currentPeak[b] = Math.max(lit - 1, currentPeak[b] - dtSec * 4.5);
            }
          }
          pkRow[b] = Math.round(currentPeak[b]);
        } else {
          pkRow[b] = -1;
        }
      }
      activeGrid[f] = actRow;
      peakGrid[f] = pkRow;
    }

    return {
      halfRows: halfRows,
      activeGrid: activeGrid,
      peakGrid: peakGrid,
    };
  }

  // Register built-in Bar Spectrum adapter wrapping untouched src/bas-generator.js
  if (BasSpectrumGenerator) {
    registerEffect({
      id: "bar",
      name: "柱状频谱",
      description: "伸缩倍增 / 3D 压扁 / 分段 LED 柱状均衡器",
      defaultConfig: BasSpectrumGenerator.DEFAULT_CONFIG,
      prepareTrack: function (analysis, config) {
        var barCfg = Object.assign({}, config, {
          mode: config.barMode || config.mode || "telescoping",
        });
        if (barCfg.mode === "led") {
          return { ledTrack: prepareLedTrack(analysis, barCfg) };
        }
        return {};
      },
      compileChunk: function (analysis, startIdx, endIdx, config, chunkIndex, trackCtx) {
        var barCfg = Object.assign({}, config, {
          mode: config.barMode || config.mode || "telescoping",
        });
        return BasSpectrumGenerator.compileChunk(
          analysis,
          startIdx,
          endIdx,
          barCfg,
          chunkIndex,
          trackCtx
        );
      },
    });
  }

  function resolveEffectiveConfig(rawConfig) {
    var effectId = (rawConfig && rawConfig.effect) || "bar";
    var ef = getEffect(effectId);
    var efDefaults = ef && ef.defaultConfig ? ef.defaultConfig : {};
    var overlayEf = getEffect("beat_stroke");
    var overlayDefaults = overlayEf && overlayEf.defaultConfig ? overlayEf.defaultConfig : {};
    return Object.assign({}, ENGINE_DEFAULT_CONFIG, overlayDefaults, efDefaults, rawConfig || {});
  }

  function prepareEffectContexts(analysis, config) {
    var mainEf = getEffect(config.effect || "bar");
    if (!mainEf) {
      throw new Error("Unknown visualizer effect: " + config.effect);
    }
    var mainCtx = mainEf.prepareTrack ? mainEf.prepareTrack(analysis, config) : {};
    var overlayEf = null;
    var overlayCtx = null;
    if (config.overlayBeatStroke && config.effect !== "beat_stroke") {
      overlayEf = getEffect("beat_stroke");
      if (overlayEf) {
        overlayCtx = overlayEf.prepareTrack ? overlayEf.prepareTrack(analysis, config) : {};
      }
    }
    return {
      mainEf: mainEf,
      mainCtx: mainCtx,
      overlayEf: overlayEf,
      overlayCtx: overlayCtx,
    };
  }

  function compileCompositeChunk(analysis, startIdx, endIdx, config, chunkIndex, ctxPack) {
    var mainChunk = ctxPack.mainEf.compileChunk(
      analysis,
      startIdx,
      endIdx,
      config,
      chunkIndex,
      ctxPack.mainCtx
    );
    var mergedCode = mainChunk.code;
    if (ctxPack.overlayEf) {
      var overlayChunk = ctxPack.overlayEf.compileChunk(
        analysis,
        startIdx,
        endIdx,
        config,
        chunkIndex,
        ctxPack.overlayCtx
      );
      if (overlayChunk && overlayChunk.code) {
        mergedCode = mergedCode + "\n" + overlayChunk.code;
      }
    }
    if (config.uniqueChunkPrefix !== false) {
      mergedCode = prefixChunkIdentifiers(mergedCode, "c" + chunkIndex + "_");
    }
    return Object.assign({}, mainChunk, {
      stimeMs: mainChunk.startMs,
      code: mergedCode,
      charCount: mergedCode.length,
    });
  }

  function findBestEndIdxMaxChars(analysis, startIdx, config, chunkIndex, ctxPack) {
    var totalFrames = analysis.timestampsMs.length;
    var lo = startIdx + 1;
    var hi = totalFrames - 1;
    var bestEnd = lo;
    var bestChunk = compileCompositeChunk(analysis, startIdx, lo, config, chunkIndex, ctxPack);

    if (bestChunk.charCount > config.maxChars) {
      return { chunk: bestChunk, exceededLimit: true };
    }

    var fullChunk = compileCompositeChunk(analysis, startIdx, hi, config, chunkIndex, ctxPack);
    if (fullChunk.charCount <= config.maxChars) {
      return { chunk: fullChunk, exceededLimit: false };
    }

    bestEnd = lo;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      var cand = compileCompositeChunk(analysis, startIdx, mid, config, chunkIndex, ctxPack);
      if (cand.charCount <= config.maxChars) {
        bestEnd = mid;
        bestChunk = cand;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }

    if (config.smartSnap && bestEnd < totalFrames - 1 && bestEnd - startIdx >= 6) {
      var windowStart = Math.max(
        startIdx + 2,
        bestEnd - Math.max(2, Math.floor((bestEnd - startIdx) * 0.15))
      );
      var minFlux = Infinity;
      var snapIdx = bestEnd;
      for (var i = windowStart; i <= bestEnd; i++) {
        var f = analysis.flux[i];
        if (f < minFlux) {
          minFlux = f;
          snapIdx = i;
        }
      }
      if (snapIdx !== bestEnd) {
        var snappedChunk = compileCompositeChunk(analysis, startIdx, snapIdx, config, chunkIndex, ctxPack);
        if (snappedChunk.charCount <= config.maxChars) {
          bestChunk = snappedChunk;
        }
      }
    }

    return { chunk: bestChunk, exceededLimit: false };
  }

  function compileChunk(analysis, startIdx, endIdx, rawConfig, chunkIndex, trackCtx) {
    var config = resolveEffectiveConfig(rawConfig);
    var ctxPack = trackCtx || prepareEffectContexts(analysis, config);
    return compileCompositeChunk(analysis, startIdx, endIdx, config, chunkIndex, ctxPack);
  }

  function compileFullTrackBas(analysis, rawConfig) {
    var config = resolveEffectiveConfig(
      Object.assign({}, rawConfig || {}, {
        overlapMs: 0,
        uniqueChunkPrefix: false,
      })
    );
    var ctxPack = prepareEffectContexts(analysis, config);
    var endIdx = analysis.timestampsMs.length - 1;
    var chunk = compileCompositeChunk(analysis, 0, endIdx, config, 0, ctxPack);
    return {
      config: config,
      code: chunk.code,
      charCount: chunk.code.length,
      durationMs: analysis.durationMs,
    };
  }

  function generateSegmentedBas(analysis, rawConfig) {
    var config = resolveEffectiveConfig(rawConfig);

    // Preserve legacy unprefixed delegation only when uniqueChunkPrefix is explicitly false
    if (
      config.uniqueChunkPrefix === false &&
      config.effect === "bar" &&
      !config.overlayBeatStroke &&
      BasSpectrumGenerator
    ) {
      var barCfg = Object.assign({}, config, {
        mode: config.barMode || config.mode || "telescoping",
      });
      var baseRes = BasSpectrumGenerator.generateSegmentedBas(analysis, barCfg);
      return {
        config: Object.assign({}, config, baseRes.config, { effect: "bar" }),
        chunks: baseRes.chunks,
        stats: baseRes.stats,
      };
    }

    var ctxPack = prepareEffectContexts(analysis, config);
    var totalFrames = analysis.timestampsMs.length;
    var chunks = [];
    var startIdx = 0;
    var chunkIndex = 0;
    var anyExceeded = false;

    if (config.splitMode === "duration") {
      var targetDurMs = Math.max(500, Math.round(config.chunkDurationSec * 1000));
      while (startIdx < totalFrames - 1) {
        var startMs = analysis.timestampsMs[startIdx];
        var targetEndMs = startMs + targetDurMs;
        var endIdx = startIdx + 1;
        while (endIdx < totalFrames - 1 && analysis.timestampsMs[endIdx] < targetEndMs) {
          endIdx++;
        }
        if (config.smartSnap && endIdx < totalFrames - 1 && endIdx - startIdx >= 6) {
          var searchLo = Math.max(startIdx + 2, endIdx - 2);
          var searchHi = Math.min(totalFrames - 1, endIdx + 2);
          var minF = Infinity;
          var bestS = endIdx;
          for (var s = searchLo; s <= searchHi; s++) {
            if (analysis.flux[s] < minF) {
              minF = analysis.flux[s];
              bestS = s;
            }
          }
          endIdx = bestS;
        }
        var chunk = compileCompositeChunk(analysis, startIdx, endIdx, config, chunkIndex, ctxPack);
        chunks.push(chunk);
        startIdx = endIdx;
        chunkIndex++;
      }
    } else {
      while (startIdx < totalFrames - 1) {
        var res = findBestEndIdxMaxChars(analysis, startIdx, config, chunkIndex, ctxPack);
        if (res.exceededLimit) anyExceeded = true;
        chunks.push(res.chunk);
        startIdx = res.chunk.endIdx;
        chunkIndex++;
      }
    }

    var maxChunkChars = 0;
    var totalChars = 0;
    for (var i = 0; i < chunks.length; i++) {
      if (chunks[i].charCount > maxChunkChars) maxChunkChars = chunks[i].charCount;
      totalChars += chunks[i].charCount;
    }

    return {
      config: config,
      chunks: chunks,
      stats: {
        chunkCount: chunks.length,
        maxChunkChars: maxChunkChars,
        totalChars: totalChars,
        withinLimit: !anyExceeded && maxChunkChars <= config.maxChars,
        durationMs: analysis.durationMs,
      },
    };
  }

  function formatTimeSec(sec) {
    var m = Math.floor(sec / 60);
    var s = sec - m * 60;
    return m + ":" + (s < 10 ? "0" : "") + s.toFixed(2);
  }

  function buildSegmentFiles(result) {
    var chunks = result.chunks || [];
    var padLen = Math.max(3, String(chunks.length).length);
    var files = [];
    for (var i = 0; i < chunks.length; i++) {
      var c = chunks[i];
      var numStr = String(i + 1).padStart(padLen, "0");
      var filename = numStr + "_" + c.startMs + "ms.txt";
      var content = "// 开始时间: " + c.startMs + "ms\n" + c.code + "\n";
      files.push({
        name: filename,
        startMs: c.startMs,
        endMs: c.endMs,
        charCount: c.charCount,
        content: content,
      });
    }
    return files;
  }

  function formatChunksForExport(result, options) {
    var chunks = result.chunks;
    var withComments = Boolean(options && options.withComments);

    if (!withComments) {
      return chunks
        .map(function (c) {
          return c.code;
        })
        .join("\n\n");
    }

    var cfg = result.config || {};
    var ef = getEffect(cfg.effect || "bar");
    var efLabel = ef ? ef.name : cfg.effect;
    var lines = [];
    lines.push("// BAS 音频可视化全量分段打包导出");
    lines.push(
      "// 特效: " +
        efLabel +
        (cfg.overlayBeatStroke && cfg.effect !== "beat_stroke"
          ? " (+鼓点描边)"
          : "") +
        " | 频段: " +
        cfg.bands +
        " | FPS: " +
        cfg.fps
    );
    lines.push(
      "// 几何位置: X=" +
        cfg.areaLeft +
        "% | 最大宽度=" +
        cfg.areaWidth +
        "% | 基准Y=" +
        cfg.baseY +
        "% | 最大幅度/高度=" +
        cfg.maxHeight +
        "%"
    );
    lines.push(
      "// 总段数: " +
        result.stats.chunkCount +
        " | 最大单段字符数: " +
        result.stats.maxChunkChars +
        " | 总字符数: " +
        result.stats.totalChars
    );
    lines.push("");

    for (var i = 0; i < chunks.length; i++) {
      var c = chunks[i];
      lines.push(
        "// 弹幕 " +
          (i + 1) +
          "/" +
          chunks.length +
          " | stime=" +
          c.startMs +
          "ms (" +
          c.startMs +
          "ms -> " +
          c.endMs +
          "ms) | duration=" +
          c.durationMs +
          "ms | overlap=" +
          c.overlapMs +
          "ms | chars=" +
          c.charCount
      );
      lines.push(c.code);
      lines.push("");
    }
    return lines.join("\n");
  }

  return {
    STAGE_ASPECT: STAGE_ASPECT,
    DEFAULT_CONFIG: ENGINE_DEFAULT_CONFIG,
    clamp: clamp,
    fmt: fmt,
    parseHexColor: parseHexColor,
    toBasHex: toBasHex,
    lerpColor: lerpColor,
    buildGradientColors: buildGradientColors,
    buildViewBox: buildViewBox,
    getTailSample: getTailSample,
    emitSerialChain: emitSerialChain,
    thinScalarTrack: thinScalarTrack,
    detectBeatOnsets: detectBeatOnsets,
    registerEffect: registerEffect,
    getEffect: getEffect,
    listEffects: listEffects,
    prefixChunkIdentifiers: prefixChunkIdentifiers,
    compileChunk: compileChunk,
    compileFullTrackBas: compileFullTrackBas,
    generateSegmentedBas: generateSegmentedBas,
    buildSegmentFiles: buildSegmentFiles,
    formatChunksForExport: formatChunksForExport,
  };
});
