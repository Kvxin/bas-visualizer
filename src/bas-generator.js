/**
 * Pure JavaScript BAS (Bilibili Animation Script) Bar Spectrum Generator
 * with precision seamless danmaku segmentation.
 *
 * Compatible with bilibili/bas (bas.js) runtime constraints:
 * - No '-' in dmid or def identifiers (bas.js parses animationName.split("-")[2])
 * - Single Serial (`then`) chain per element (avoids bas.js transform attribute conflict)
 * - Explicit `duration` on every def (triggers bas.js `-duration` DOM cleanup)
 * - Correct SVG viewBox aspect ratio on 16:9 stage (bas.js omits preserveAspectRatio="none")
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.BasSpectrumGenerator = factory();
  }
})(typeof self !== "undefined" ? self : globalThis, function () {
  "use strict";

  var STAGE_ASPECT = 16 / 9;

  var DEFAULT_CONFIG = {
    mode: "telescoping", // "telescoping" | "rotateX" | "led"
    layout: "bottom", // "bottom" | "mirror"
    bands: 24,
    fps: 10,
    areaLeft: 10, // %
    areaWidth: 80, // %
    baseY: 88, // % (for bottom: baseline Y; for mirror: center Y)
    maxHeight: 42, // %
    barGapRatio: 0.28, // fraction of pitch used as gap
    minLevel: 0.04, // floor ratio of maxHeight
    colorStart: "#56D9FF",
    colorEnd: "#FF6EC7",
    barAlpha: 1, // 0.1..1
    ledRows: 8,
    peakHold: true,
    thinEpsilon: 0.12, // thinning tolerance (% height or deg)
    splitMode: "maxChars", // "maxChars" | "duration"
    maxChars: 15000,
    chunkDurationSec: 3.0,
    overlapMs: 35,
    smartSnap: true,
  };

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
      clean =
        clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2];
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

  function buildBarColors(count, colorStart, colorEnd) {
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

  function computeBarGeometry(config, bands) {
    var pitch = config.areaWidth / bands;
    var barWidth = pitch * (1 - clamp(config.barGapRatio, 0, 0.7));
    var offset = (pitch - barWidth) * 0.5;
    var xs = new Array(bands);
    for (var i = 0; i < bands; i++) {
      xs[i] = config.areaLeft + i * pitch + offset;
    }
    return {
      barWidth: barWidth,
      xs: xs,
    };
  }

  function getBarHeightPct(analysis, frameIdx, bandIdx, config, maxH) {
    var raw = analysis.levels[frameIdx] ? analysis.levels[frameIdx][bandIdx] : 0;
    var v = clamp(raw, config.minLevel, 1);
    return v * maxH;
  }

  /**
   * Build an interpolated height sample at `endMs + effOverlapMs` so chunk k
   * glides past the seam at the exact linear velocity toward frame `endIdx + 1`.
   */
  function getTailSample(analysis, startIdx, endIdx, config, maxH) {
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

  function getFrameSequenceHeights(analysis, startIdx, endIdx, bandIdx, config, maxH, tailInfo) {
    var count = endIdx - startIdx + 1;
    var times = new Array(count + (tailInfo.hasTail ? 1 : 0));
    var heights = new Array(count + (tailInfo.hasTail ? 1 : 0));
    for (var i = 0; i < count; i++) {
      var idx = startIdx + i;
      times[i] = analysis.timestampsMs[idx];
      heights[i] = getBarHeightPct(analysis, idx, bandIdx, config, maxH);
    }
    if (tailInfo.hasTail) {
      var h0 = heights[count - 1];
      var h1 = getBarHeightPct(analysis, endIdx + 1, bandIdx, config, maxH);
      times[count] = tailInfo.endTimeMs;
      heights[count] = h0 + (h1 - h0) * tailInfo.ratio;
    }
    return { times: times, heights: heights };
  }

  /**
   * Emit a BAS Serial (`then`) chain from normalized keyframes:
   * keyframes = [{ t: ms, attrs: { ... }, easing?: "linear" }]
   * Guarantees every step has integer duration >= 1ms and sum(dt) === totalDurationMs.
   */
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

  /**
   * Thin a continuous single-value numeric timeline `[ { t, v, pinned? } ]`.
   * Preserves index 0, last index, any pinned index, and points with error > epsilon.
   */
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
      // Look ahead to check if all points between anchorIdx and i+1 stay within epsilon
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

  // ============================================================================
  // MODE 1: TELESCOPING BARS (continuous height, fixed width, zero masking)
  // ============================================================================

  /**
   * Compute (yPct, alpha) for a single telescoping tier at height h.
   * tierSpec: { tierH, threshold, maxH, direction: "up" | "down", baseY }
   */
  function evalTelescopingTierState(h, tierSpec) {
    var yPct;
    var alpha;
    if (tierSpec.threshold === 0) {
      // Base tier (0..tierH): pinned at baseline, smooth alpha ramp below tierH
      alpha = h >= tierSpec.tierH ? 1 : clamp(h / tierSpec.tierH, 0.08, 1);
      yPct = tierSpec.direction === "up" ? tierSpec.baseY - tierSpec.tierH : tierSpec.baseY;
      return { y: yPct, alpha: alpha };
    }
    var active = h > tierSpec.threshold;
    alpha = active ? 1 : 0;
    var clampedH = clamp(h, tierSpec.threshold, tierSpec.maxH);
    if (tierSpec.direction === "up") {
      yPct = tierSpec.baseY - clampedH;
    } else {
      yPct = tierSpec.baseY + clampedH - tierSpec.tierH;
    }
    return { y: yPct, alpha: alpha };
  }

  function tierYFromClampedH(clampedH, tierSpec) {
    if (tierSpec.direction === "up") {
      return tierSpec.baseY - clampedH;
    }
    return tierSpec.baseY + clampedH - tierSpec.tierH;
  }

  /**
   * Build piecewise-exact keyframes for one telescoping tier across `times` & `heights`.
   * Inserts exact 1ms visibility switch keyframes whenever height crosses `threshold`
   * and clamping keyframes when height crosses `maxH`.
   */
  function buildTelescopingTierKeyframes(times, heights, tierSpec, relBasePct, relScalePct, epsilon, hasTail) {
    var startT = times[0];
    var endT = times[times.length - 1];
    var tailIndex = hasTail ? times.length - 1 : -1;

    function toYAttr(absY) {
      return relScalePct ? ((absY - relBasePct) / relScalePct) * 100 : absY;
    }

    // Base tier (threshold === 0): only alpha varies if h < tierH
    if (tierSpec.threshold === 0) {
      var pts = [];
      for (var i = 0; i < times.length; i++) {
        var st = evalTelescopingTierState(heights[i], tierSpec);
        pts.push({
          t: times[i],
          v: st.alpha,
          pinned: i === 0 || i === times.length - 1 || i === tailIndex || (hasTail && i === times.length - 2),
        });
      }
      var thinned = thinScalarTrack(pts, 0.02);
      var kfs = [];
      var allOne = true;
      for (var j = 0; j < thinned.length; j++) {
        if (Math.abs(thinned[j].v - 1) > 0.01) allOne = false;
        kfs.push({
          t: thinned[j].t,
          attrs: { alpha: fmt(thinned[j].v, 2) },
          easing: "linear",
        });
      }
      return {
        initState: evalTelescopingTierState(heights[0], tierSpec),
        alwaysHidden: false,
        hasMotion: !allOne && kfs.length > 1,
        keyframes: kfs,
      };
    }

    var T = tierSpec.threshold;
    var M = tierSpec.maxH;
    var raw = [];

    function pushPoint(t, y, alpha, pinned) {
      if (raw.length > 0 && raw[raw.length - 1].t === t) {
        raw[raw.length - 1].y = y;
        raw[raw.length - 1].alpha = alpha;
        if (pinned) raw[raw.length - 1].pinned = true;
        return;
      }
      raw.push({ t: t, y: y, alpha: alpha, pinned: !!pinned });
    }

    var initSt = evalTelescopingTierState(heights[0], tierSpec);
    pushPoint(startT, initSt.y, initSt.alpha, true);

    for (var idx = 0; idx < times.length - 1; idx++) {
      var t0 = times[idx];
      var t1 = times[idx + 1];
      var h0 = heights[idx];
      var h1 = heights[idx + 1];
      var dt = t1 - t0;
      var pinEnd = idx + 1 === tailIndex || idx + 1 === times.length - 1 || (hasTail && idx + 1 === times.length - 2);

      if (dt <= 0) continue;

      var events = [];
      if (h0 !== h1) {
        if ((h0 <= T && h1 > T) || (h0 > T && h1 <= T)) {
          var fT = (T - h0) / (h1 - h0);
          events.push({ type: "T", frac: fT, rising: h1 > h0 });
        }
        if ((h0 < M && h1 > M) || (h0 > M && h1 < M)) {
          var fM = (M - h0) / (h1 - h0);
          events.push({ type: "M", frac: fM, rising: h1 > h0 });
        }
      }
      events.sort(function (a, b) {
        return a.frac - b.frac;
      });

      var cursorT = t0;
      for (var e = 0; e < events.length; e++) {
        var ev = events[e];
        var crossT = Math.round(t0 + ev.frac * dt);
        if (ev.type === "T") {
          var yThresh = tierYFromClampedH(T, tierSpec);
          if (ev.rising) {
            // Hold alpha=0 until crossing, then switch 0->1 in exact 1ms
            if (t1 - cursorT >= 2) {
              var swStart = Math.max(cursorT, Math.min(t1 - 1, crossT));
              if (swStart > cursorT) {
                pushPoint(swStart, yThresh, 0, true);
              }
              pushPoint(swStart + 1, yThresh, 1, true);
              cursorT = swStart + 1;
            }
          } else {
            // Slide down to T with alpha=1, then switch 1->0 in exact 1ms
            if (t1 - cursorT >= 2) {
              var swEnd = Math.max(cursorT + 1, Math.min(t1, crossT));
              if (swEnd - 1 > cursorT) {
                pushPoint(swEnd - 1, yThresh, 1, true);
              }
              pushPoint(swEnd, yThresh, 0, true);
              cursorT = swEnd;
            }
          }
        } else if (ev.type === "M") {
          if (crossT > cursorT && crossT < t1) {
            pushPoint(crossT, tierYFromClampedH(M, tierSpec), 1, true);
            cursorT = crossT;
          }
        }
      }

      var endSt = evalTelescopingTierState(h1, tierSpec);
      pushPoint(t1, endSt.y, endSt.alpha, pinEnd);
    }

    // Check if segment is hidden for the entire chunk
    var alwaysHidden = true;
    for (var r = 0; r < raw.length; r++) {
      if (raw[r].alpha > 0) {
        alwaysHidden = false;
        break;
      }
    }
    if (alwaysHidden) {
      return {
        initState: initSt,
        alwaysHidden: true,
        hasMotion: false,
        keyframes: [],
      };
    }

    // Thin redundant points while keeping alpha transitions and pinned boundaries exact
    var filtered = [raw[0]];
    var anchor = 0;
    for (var p = 1; p < raw.length - 1; p++) {
      var pt = raw[p];
      if (pt.pinned) {
        filtered.push(pt);
        anchor = p;
        continue;
      }
      var prev = raw[anchor];
      var nxt = raw[p + 1];
      if (pt.alpha !== prev.alpha || pt.alpha !== nxt.alpha) {
        filtered.push(pt);
        anchor = p;
        continue;
      }
      if (pt.alpha === 0 && prev.alpha === 0 && nxt.alpha === 0) {
        // Hidden throughout this span
        continue;
      }
      var span = nxt.t - prev.t;
      if (span <= 0) {
        filtered.push(pt);
        anchor = p;
        continue;
      }
      var maxYErr = 0;
      for (var q = anchor + 1; q <= p; q++) {
        var fracY = (raw[q].t - prev.t) / span;
        var interpY = prev.y + (nxt.y - prev.y) * fracY;
        var yErr = Math.abs(raw[q].y - interpY);
        if (yErr > maxYErr) maxYErr = yErr;
      }
      if (maxYErr > epsilon) {
        filtered.push(pt);
        anchor = p;
      }
    }
    filtered.push(raw[raw.length - 1]);

    // Convert to BAS keyframes, omitting unchanging attributes
    var outKfs = [{ t: filtered[0].t, attrs: {} }];
    var lastY = filtered[0].y;
    var lastA = filtered[0].alpha;

    for (var k = 1; k < filtered.length; k++) {
      var cur = filtered[k];
      var next = k + 1 < filtered.length ? filtered[k + 1] : null;
      var attrs = {};
      var yChanged = Math.abs(cur.y - lastY) > 0.004;
      var aChanged = cur.alpha !== lastA;
      var isFinal = k === filtered.length - 1;
      var mustHold =
        next !== null &&
        (next.alpha !== cur.alpha || Math.abs(next.y - cur.y) > 0.004);
      if (yChanged) {
        attrs.y = fmt(toYAttr(cur.y), 2) + "%";
        lastY = cur.y;
      }
      if (aChanged) {
        attrs.alpha = fmt(cur.alpha, 2);
        lastA = cur.alpha;
      }
      if (!yChanged && !aChanged && !mustHold && !(isFinal && outKfs.length > 1)) {
        continue;
      }
      outKfs.push({
        t: cur.t,
        attrs: attrs,
        hold: !yChanged && !aChanged,
        easing: "linear",
      });
    }

    return {
      initState: initSt,
      alwaysHidden: false,
      hasMotion: outKfs.length > 1,
      keyframes: outKfs,
    };
  }

  function compileTelescopingChunk(analysis, startIdx, endIdx, config, chunkIndex) {
    var bands = analysis.bands;
    var geom = computeBarGeometry(config, bands);
    var colors = buildBarColors(bands, config.colorStart, config.colorEnd);
    var startMs = analysis.timestampsMs[startIdx];
    var endMs = analysis.timestampsMs[endIdx];
    var tailInfo = getTailSample(analysis, startIdx, endIdx, config, config.maxHeight);
    var totalDurMs = endMs - startMs + tailInfo.effOverlapMs;
    var durStr = totalDurMs + "ms";
    var useParentWrapper = config.barAlpha < 0.999;

    var tiers = [];
    if (config.layout === "mirror") {
      var halfH = config.maxHeight * 0.5;
      var ovM = Math.min(0.2, halfH / 30);
      var uM = (halfH + 3 * ovM) / 4;
      var t2M = 2 * uM - ovM;
      // Upper half tiers (overlap by ovM to prevent 1px subpixel hairline seams)
      tiers.push({ key: "u0", tierH: uM, threshold: 0, maxH: uM, direction: "up", baseY: config.baseY });
      tiers.push({ key: "u1", tierH: uM, threshold: uM, maxH: t2M, direction: "up", baseY: config.baseY });
      tiers.push({ key: "u2", tierH: t2M, threshold: t2M, maxH: halfH, direction: "up", baseY: config.baseY });
      // Lower half tiers
      tiers.push({ key: "d0", tierH: uM, threshold: 0, maxH: uM, direction: "down", baseY: config.baseY });
      tiers.push({ key: "d1", tierH: uM, threshold: uM, maxH: t2M, direction: "down", baseY: config.baseY });
      tiers.push({ key: "d2", tierH: t2M, threshold: t2M, maxH: halfH, direction: "down", baseY: config.baseY });
    } else {
      var ovB = Math.min(0.2, config.maxHeight / 40);
      var uB = (config.maxHeight + 7 * ovB) / 8;
      var t2B = 2 * uB - ovB;
      var t3B = 4 * uB - 3 * ovB;
      tiers.push({ key: "0", tierH: uB, threshold: 0, maxH: uB, direction: "up", baseY: config.baseY });
      tiers.push({ key: "1", tierH: uB, threshold: uB, maxH: t2B, direction: "up", baseY: config.baseY });
      tiers.push({ key: "2", tierH: t2B, threshold: t2B, maxH: t3B, direction: "up", baseY: config.baseY });
      tiers.push({ key: "3", tierH: t3B, threshold: t3B, maxH: config.maxHeight, direction: "up", baseY: config.baseY });
    }

    var tierSeedDefs = [];
    var tierSeedByHeight = {};
    var defLines = [];
    var setLines = [];
    var parentOriginY = config.layout === "mirror" ? config.baseY - config.maxHeight * 0.5 : config.baseY - config.maxHeight;

    // Emit parent wrappers if barAlpha < 1 (for artifact-free group opacity)
    if (useParentWrapper) {
      defLines.push(
        'def text pw0{content="" x=' +
          fmt(geom.xs[0], 2) +
          "% y=" +
          fmt(parentOriginY, 2) +
          "% width=" +
          fmt(geom.barWidth, 2) +
          "% height=" +
          fmt(config.maxHeight, 2) +
          "% alpha=" +
          fmt(config.barAlpha, 2) +
          " duration=" +
          durStr +
          "}"
      );
      for (var bi = 1; bi < bands; bi++) {
        defLines.push("let pw" + bi + "=pw0{x=" + fmt(geom.xs[bi], 2) + "%}");
      }
    }

    var seqMaxH = config.layout === "mirror" ? config.maxHeight * 0.5 : config.maxHeight;

    // Group seed templates by distinct tier height
    for (var ti = 0; ti < tiers.length; ti++) {
      var hKey = fmt(tiers[ti].tierH, 3);
      if (!tierSeedByHeight[hKey]) {
        var vb = buildViewBox(geom.barWidth, tiers[ti].tierH);
        var seedName = "t" + tierSeedDefs.length;
        tierSeedByHeight[hKey] = seedName;
        tierSeedDefs.push({
          name: seedName,
          tierH: tiers[ti].tierH,
          vb: vb,
        });
      }
    }

    var emittedSeed = {};
    var seedInitState = {};

    for (var b = 0; b < bands; b++) {
      var seq = getFrameSequenceHeights(analysis, startIdx, endIdx, b, config, seqMaxH, tailInfo);
      var barX = geom.xs[b];
      var color = colors[b];

      for (var tIdx = 0; tIdx < tiers.length; tIdx++) {
        var tier = tiers[tIdx];
        var relBase = useParentWrapper ? parentOriginY : 0;
        var relScale = useParentWrapper ? config.maxHeight : 0;

        var result = buildTelescopingTierKeyframes(
          seq.times,
          seq.heights,
          tier,
          relBase,
          relScale,
          config.thinEpsilon,
          tailInfo.hasTail
        );

        if (result.alwaysHidden) continue;

        var objName = "b" + b + "_" + tier.key;
        var initYAttr = useParentWrapper
          ? ((result.initState.y - parentOriginY) / config.maxHeight) * 100
          : result.initState.y;
        var yStr = fmt(initYAttr, 2) + "%";
        var aStr = fmt(result.initState.alpha, 2);
        var xStr = fmt(barX, 2) + "%";
        var hKeyTier = fmt(tier.tierH, 3);
        var seedInfoName = tierSeedByHeight[hKeyTier];

        if (!emittedSeed[seedInfoName]) {
          // Define seed directly as the first concrete visible element to avoid dummy offscreen nodes
          var seedVb = null;
          for (var si = 0; si < tierSeedDefs.length; si++) {
            if (tierSeedDefs[si].name === seedInfoName) {
              seedVb = tierSeedDefs[si].vb;
              break;
            }
          }
          emittedSeed[seedInfoName] = objName;
          seedInitState[seedInfoName] = {
            parent: useParentWrapper ? "pw" + b : null,
            x: xStr,
            y: yStr,
            color: color,
            alpha: aStr,
          };
          var seedAttrs = [
            useParentWrapper ? 'parent="pw' + b + '" x=0%' : "x=" + xStr,
            "y=" + yStr,
            "width=" + fmt(geom.barWidth, 2) + "%",
            "height=" + fmt(tier.tierH, 2) + "%",
            'viewBox="' + seedVb.viewBox + '"',
            'd="' + seedVb.d + '"',
            "fillColor=" + color,
            "alpha=" + aStr,
            "duration=" + durStr,
          ];
          defLines.push("def path " + objName + "{" + seedAttrs.join(" ") + "}");
        } else {
          var baseRef = emittedSeed[seedInfoName];
          var baseInit = seedInitState[seedInfoName];
          var cloneAttrs = [];
          if (useParentWrapper) {
            if (baseInit.parent !== "pw" + b) cloneAttrs.push('parent="pw' + b + '"');
          } else if (baseInit.x !== xStr) {
            cloneAttrs.push("x=" + xStr);
          }
          if (baseInit.y !== yStr) cloneAttrs.push("y=" + yStr);
          if (baseInit.color !== color) cloneAttrs.push("fillColor=" + color);
          if (baseInit.alpha !== aStr) cloneAttrs.push("alpha=" + aStr);
          defLines.push("let " + objName + "=" + baseRef + "{" + cloneAttrs.join(" ") + "}");
        }

        if (result.hasMotion) {
          var chain = emitSerialChain(objName, result.keyframes, totalDurMs, "linear");
          if (chain) setLines.push(chain);
        }
      }
    }

    var code = defLines.join("\n") + (setLines.length ? "\n" + setLines.join("\n") : "");
    return {
      index: chunkIndex,
      dmid: "c" + chunkIndex,
      startIdx: startIdx,
      endIdx: endIdx,
      startMs: startMs,
      endMs: endMs,
      overlapMs: tailInfo.effOverlapMs,
      durationMs: totalDurMs,
      stime: startMs / 1000,
      charCount: code.length,
      code: code,
    };
  }

  // ============================================================================
  // MODE 2: ROTATEX 3D BARS (ultra-compact: 1 DefText + 1 DefPath per bar)
  // ============================================================================

  function heightToRotateXDeg(h, maxH) {
    var ratio = clamp(h / maxH, 0.02, 1);
    return (Math.acos(ratio) * 180) / Math.PI;
  }

  function compileRotateXChunk(analysis, startIdx, endIdx, config, chunkIndex) {
    var bands = analysis.bands;
    var geom = computeBarGeometry(config, bands);
    var colors = buildBarColors(bands, config.colorStart, config.colorEnd);
    var startMs = analysis.timestampsMs[startIdx];
    var endMs = analysis.timestampsMs[endIdx];
    var tailInfo = getTailSample(analysis, startIdx, endIdx, config, config.maxHeight);
    var totalDurMs = endMs - startMs + tailInfo.effOverlapMs;
    var durStr = totalDurMs + "ms";
    var vb = buildViewBox(geom.barWidth, config.maxHeight);
    var childY = config.layout === "mirror" ? "-50%" : "-100%";

    var defLines = [];
    var setLines = [];

    for (var b = 0; b < bands; b++) {
      var seq = getFrameSequenceHeights(analysis, startIdx, endIdx, b, config, config.maxHeight, tailInfo);
      var tailIndex = tailInfo.hasTail ? seq.times.length - 1 : -1;
      var degPts = [];
      for (var i = 0; i < seq.times.length; i++) {
        degPts.push({
          t: seq.times[i],
          v: heightToRotateXDeg(seq.heights[i], config.maxHeight),
          pinned:
            i === 0 ||
            i === seq.times.length - 1 ||
            i === tailIndex ||
            (tailInfo.hasTail && i === seq.times.length - 2),
        });
      }
      var degEpsilon = Math.max(0.2, config.thinEpsilon * 3);
      var thinned = thinScalarTrack(degPts, degEpsilon);
      var initDeg = fmt(thinned[0].v, 2);

      var pName = "p" + b;
      var rName = "r" + b;

      if (b === 0) {
        defLines.push(
          'def text p0{content="" x=' +
            fmt(geom.xs[0], 2) +
            "% y=" +
            fmt(config.baseY, 2) +
            "% width=" +
            fmt(geom.barWidth, 2) +
            "% height=" +
            fmt(config.maxHeight, 2) +
            "% rotateX=" +
            initDeg +
            " alpha=" +
            fmt(config.barAlpha, 2) +
            " duration=" +
            durStr +
            "}"
        );
        defLines.push(
          'def path r0{parent="p0" x=0% y=' +
            childY +
            " width=" +
            fmt(geom.barWidth, 2) +
            "% height=" +
            fmt(config.maxHeight, 2) +
            '% viewBox="' +
            vb.viewBox +
            '" d="' +
            vb.d +
            '" fillColor=' +
            colors[0] +
            " fillAlpha=1 duration=" +
            durStr +
            "}"
        );
      } else {
        defLines.push(
          "let " +
            pName +
            "=p0{x=" +
            fmt(geom.xs[b], 2) +
            "% rotateX=" +
            initDeg +
            "}"
        );
        defLines.push(
          "let " +
            rName +
            '=r0{parent="' +
            pName +
            '" fillColor=' +
            colors[b] +
            "}"
        );
      }

      if (thinned.length > 1) {
        var kfs = [{ t: thinned[0].t, attrs: {} }];
        for (var k = 1; k < thinned.length; k++) {
          kfs.push({
            t: thinned[k].t,
            attrs: { rotateX: fmt(thinned[k].v, 2) },
            easing: "linear",
          });
        }
        var chain = emitSerialChain(pName, kfs, totalDurMs, "linear");
        if (chain) setLines.push(chain);
      }
    }

    var code = defLines.join("\n") + (setLines.length ? "\n" + setLines.join("\n") : "");
    return {
      index: chunkIndex,
      dmid: "c" + chunkIndex,
      startIdx: startIdx,
      endIdx: endIdx,
      startMs: startMs,
      endMs: endMs,
      overlapMs: tailInfo.effOverlapMs,
      durationMs: totalDurMs,
      stime: startMs / 1000,
      charCount: code.length,
      code: code,
    };
  }

  // ============================================================================
  // MODE 3: LED SEGMENTED EQUALIZER (with optional Peak Hold)
  // ============================================================================

  /**
   * Compute full-track LED active row counts and peak row indices so chunk seams
   * preserve exact peak-hold decay state across chunks!
   */
  function precomputeLedTrack(analysis, config) {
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
            peakHoldTimer[b] = 0.22; // hold peak briefly before falling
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

  function compileLedChunk(analysis, startIdx, endIdx, config, chunkIndex, ledTrack) {
    var bands = analysis.bands;
    var geom = computeBarGeometry(config, bands);
    var startMs = analysis.timestampsMs[startIdx];
    var endMs = analysis.timestampsMs[endIdx];
    var tailInfo = getTailSample(analysis, startIdx, endIdx, config, config.maxHeight);
    var totalDurMs = endMs - startMs + tailInfo.effOverlapMs;
    var durStr = totalDurMs + "ms";

    var halfRows = ledTrack.halfRows;
    var halfH = config.layout === "mirror" ? config.maxHeight * 0.5 : config.maxHeight;
    var pitchY = halfH / halfRows;
    var cellH = pitchY * 0.72;
    var gapY = pitchY - cellH;
    var vb = buildViewBox(geom.barWidth, cellH);

    var cLow = parseHexColor(config.colorStart);
    var cHigh = parseHexColor(config.colorEnd);
    var rowColors = new Array(halfRows);
    for (var r = 0; r < halfRows; r++) {
      var t = halfRows <= 1 ? 0 : r / (halfRows - 1);
      rowColors[r] = toBasHex(lerpColor(cLow, cHigh, t));
    }

    var defLines = [];
    var setLines = [];
    var seedCellName = null;

    function isCellLit(frameIdx, bandIdx, rowIdx) {
      if (rowIdx < ledTrack.activeGrid[frameIdx][bandIdx]) return 1;
      if (config.peakHold && rowIdx === ledTrack.peakGrid[frameIdx][bandIdx]) return 1;
      return 0;
    }

    var dirs = config.layout === "mirror" ? ["u", "d"] : ["u"];

    for (var b = 0; b < bands; b++) {
      var barX = geom.xs[b];
      for (var rIdx = 0; rIdx < halfRows; rIdx++) {
        // Build alpha timeline across frames in this chunk
        var states = [];
        var anyLit = false;
        for (var f = startIdx; f <= endIdx; f++) {
          var lit = isCellLit(f, b, rIdx);
          if (lit) anyLit = true;
          states.push({ t: analysis.timestampsMs[f], a: lit });
        }
        if (tailInfo.hasTail) {
          // Hold end state through overlap tail for clean handoff
          states.push({ t: tailInfo.endTimeMs, a: states[states.length - 1].a });
        }

        if (!anyLit) continue;

        // Compress runs into crisp 25ms transitions
        var kfs = [{ t: states[0].t, attrs: { alpha: states[0].a } }];
        var lastA = states[0].a;
        for (var s = 1; s < states.length; s++) {
          var cur = states[s];
          var isFinal = s === states.length - 1;
          if (cur.a !== lastA) {
            var prevT = states[s - 1].t;
            var dt = cur.t - prevT;
            if (dt > 25) {
              kfs.push({ t: cur.t - 25, attrs: { alpha: lastA }, easing: "linear" });
            }
            kfs.push({ t: cur.t, attrs: { alpha: cur.a }, easing: "linear" });
            lastA = cur.a;
          } else if (isFinal && kfs.length > 1) {
            kfs.push({ t: cur.t, attrs: { alpha: lastA }, easing: "linear" });
          }
        }

        for (var di = 0; di < dirs.length; di++) {
          var dir = dirs[di];
          var cellY =
            dir === "u"
              ? config.baseY - (rIdx + 1) * pitchY + gapY * 0.5
              : config.baseY + rIdx * pitchY + gapY * 0.5;
          var cellName =
            config.layout === "mirror" ? "l" + b + "_" + dir + rIdx : "l" + b + "_" + rIdx;

          if (!seedCellName) {
            seedCellName = cellName;
            defLines.push(
              "def path " +
                cellName +
                "{x=" +
                fmt(barX, 2) +
                "% y=" +
                fmt(cellY, 2) +
                "% width=" +
                fmt(geom.barWidth, 2) +
                "% height=" +
                fmt(cellH, 2) +
                '% viewBox="' +
                vb.viewBox +
                '" d="' +
                vb.d +
                '" fillColor=' +
                rowColors[rIdx] +
                " fillAlpha=" +
                fmt(config.barAlpha, 2) +
                " alpha=" +
                states[0].a +
                " duration=" +
                durStr +
                "}"
            );
          } else {
            defLines.push(
              "let " +
                cellName +
                "=" +
                seedCellName +
                "{x=" +
                fmt(barX, 2) +
                "% y=" +
                fmt(cellY, 2) +
                "% fillColor=" +
                rowColors[rIdx] +
                " alpha=" +
                states[0].a +
                "}"
            );
          }

          if (kfs.length > 1) {
            var chain = emitSerialChain(cellName, kfs, totalDurMs, "linear");
            if (chain) setLines.push(chain);
          }
        }
      }
    }

    var code = defLines.join("\n") + (setLines.length ? "\n" + setLines.join("\n") : "");
    return {
      index: chunkIndex,
      dmid: "c" + chunkIndex,
      startIdx: startIdx,
      endIdx: endIdx,
      startMs: startMs,
      endMs: endMs,
      overlapMs: tailInfo.effOverlapMs,
      durationMs: totalDurMs,
      stime: startMs / 1000,
      charCount: code.length,
      code: code,
    };
  }

  // ============================================================================
  // CHUNK COMPILER DISPATCH & SEAMLESS SEGMENTATION
  // ============================================================================

  function compileChunk(analysis, startIdx, endIdx, rawConfig, chunkIndex, internalCtx) {
    var config = Object.assign({}, DEFAULT_CONFIG, rawConfig || {});
    if (config.mode === "rotateX") {
      return compileRotateXChunk(analysis, startIdx, endIdx, config, chunkIndex);
    }
    if (config.mode === "led") {
      var ledTrack =
        internalCtx && internalCtx.ledTrack
          ? internalCtx.ledTrack
          : precomputeLedTrack(analysis, config);
      return compileLedChunk(analysis, startIdx, endIdx, config, chunkIndex, ledTrack);
    }
    return compileTelescopingChunk(analysis, startIdx, endIdx, config, chunkIndex);
  }

  /**
   * Find the largest endIdx in [startIdx + 1, totalFrames - 1] whose compiled BAS code
   * fits inside `maxChars`, optionally snapping to a low-flux frame near the end of
   * the window for visually invisible segment handoffs.
   */
  function findBestEndIdxMaxChars(analysis, startIdx, config, chunkIndex, ctx) {
    var totalFrames = analysis.timestampsMs.length;
    var lo = startIdx + 1;
    var hi = totalFrames - 1;
    var bestEnd = lo;
    var bestChunk = compileChunk(analysis, startIdx, lo, config, chunkIndex, ctx);

    if (bestChunk.charCount > config.maxChars) {
      // Even a 1-frame slice exceeds maxChars; still return 1 frame to guarantee forward progress
      return { chunk: bestChunk, exceededLimit: true };
    }

    // Check if the rest of the song fits in one chunk
    var fullChunk = compileChunk(analysis, startIdx, hi, config, chunkIndex, ctx);
    if (fullChunk.charCount <= config.maxChars) {
      return { chunk: fullChunk, exceededLimit: false };
    }

    // Binary search for max endIdx <= maxChars
    bestEnd = lo;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      var cand = compileChunk(analysis, startIdx, mid, config, chunkIndex, ctx);
      if (cand.charCount <= config.maxChars) {
        bestEnd = mid;
        bestChunk = cand;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }

    // Smart low-flux snapping within the last 15% of frames in [startIdx + 1, bestEnd]
    if (config.smartSnap && bestEnd < totalFrames - 1 && bestEnd - startIdx >= 6) {
      var windowStart = Math.max(startIdx + 2, bestEnd - Math.max(2, Math.floor((bestEnd - startIdx) * 0.15)));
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
        var snappedChunk = compileChunk(analysis, startIdx, snapIdx, config, chunkIndex, ctx);
        if (snappedChunk.charCount <= config.maxChars) {
          bestChunk = snappedChunk;
        }
      }
    }

    return { chunk: bestChunk, exceededLimit: false };
  }

  /**
   * Split full audio analysis into seamless BAS danmaku chunks.
   */
  function generateSegmentedBas(analysis, rawConfig) {
    var config = Object.assign({}, DEFAULT_CONFIG, rawConfig || {});
    var totalFrames = analysis.timestampsMs.length;
    var ctx = {};
    if (config.mode === "led") {
      ctx.ledTrack = precomputeLedTrack(analysis, config);
    }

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
        // Optional smart snap around +/- 10% of target duration boundary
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
        var chunk = compileChunk(analysis, startIdx, endIdx, config, chunkIndex, ctx);
        chunks.push(chunk);
        startIdx = endIdx;
        chunkIndex++;
      }
    } else {
      while (startIdx < totalFrames - 1) {
        var res = findBestEndIdxMaxChars(analysis, startIdx, config, chunkIndex, ctx);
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

  function formatChunksForExport(result) {
    var chunks = result.chunks;
    var lines = [];
    lines.push("// BAS 音频柱状频谱分段导出");
    lines.push("// 模式: " + result.config.mode + " | 布局: " + result.config.layout + " | 频段: " + result.config.bands + " | FPS: " + result.config.fps);
    lines.push("// 总段数: " + result.stats.chunkCount + " | 最大单段字符数: " + result.stats.maxChunkChars + " | 总字符数: " + result.stats.totalChars);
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
    DEFAULT_CONFIG: DEFAULT_CONFIG,
    parseHexColor: parseHexColor,
    toBasHex: toBasHex,
    buildViewBox: buildViewBox,
    computeBarGeometry: computeBarGeometry,
    compileChunk: compileChunk,
    generateSegmentedBas: generateSegmentedBas,
    formatChunksForExport: formatChunksForExport,
  };
});
