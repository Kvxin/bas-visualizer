/**
 * Polar / Radial Spectrum Effect Plugin for BasVisualizerEngine.
 * Supports:
 * - "bars": 3-tier radial telescoping rays (constant width, continuous height)
 * - "dots": ultra-compact radial floating capsules
 * - Optional symmetric mirroring & center Bass Pulse Ring
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    var engine = require("../visualizer-engine.js");
    module.exports = factory(engine);
  } else {
    factory(root.BasVisualizerEngine);
  }
})(typeof self !== "undefined" ? self : globalThis, function (Engine) {
  "use strict";

  var DEFAULT_POLAR_CONFIG = {
    polarStyle: "bars", // "bars" | "dots"
    polarSymmetric: true,
    polarCenterX: 50,
    polarCenterY: 50,
    polarInnerRadius: 15, // % of stage height
    polarMaxRay: 24, // % of stage height
    polarBassRing: true,
    polarRotationOffset: 0,
  };

  function mapSpokeToBand(spokeIdx, spokeCount, bands, symmetric) {
    if (!symmetric) {
      return Math.min(bands - 1, Math.floor((spokeIdx / spokeCount) * bands));
    }
    var half = Math.floor(spokeCount / 2);
    var distFromTop = Math.min(spokeIdx, spokeCount - spokeIdx);
    if (half <= 0) return 0;
    return Math.min(bands - 1, Math.round((distFromTop / half) * (bands - 1)));
  }

  function evalPolarTierState(h, tier, innerRadius) {
    if (tier.threshold === 0) {
      var alpha = h >= tier.tierH ? 1 : Engine.clamp(h / tier.tierH, 0.12, 1);
      return {
        y: -(innerRadius + tier.tierH),
        alpha: alpha,
      };
    }
    var active = h > tier.threshold;
    var clampedH = Engine.clamp(h, tier.threshold, tier.maxH);
    return {
      y: -(innerRadius + clampedH),
      alpha: active ? 1 : 0,
    };
  }

  function buildPolarTierKeyframes(times, heights, tier, innerRadius, epsilon, hasTail) {
    var startT = times[0];
    var tailIndex = hasTail ? times.length - 1 : -1;

    if (tier.threshold === 0) {
      var pts = [];
      for (var i = 0; i < times.length; i++) {
        var st0 = evalPolarTierState(heights[i], tier, innerRadius);
        pts.push({
          t: times[i],
          v: st0.alpha,
          pinned: i === 0 || i === times.length - 1 || i === tailIndex || (hasTail && i === times.length - 2),
        });
      }
      var thinned = Engine.thinScalarTrack(pts, 0.02);
      var kfs0 = [];
      var allOne = true;
      for (var j = 0; j < thinned.length; j++) {
        if (Math.abs(thinned[j].v - 1) > 0.01) allOne = false;
        kfs0.push({
          t: thinned[j].t,
          attrs: { alpha: Engine.fmt(thinned[j].v, 2) },
          easing: "linear",
        });
      }
      return {
        initState: evalPolarTierState(heights[0], tier, innerRadius),
        alwaysHidden: false,
        hasMotion: !allOne && kfs0.length > 1,
        keyframes: kfs0,
      };
    }

    var T = tier.threshold;
    var M = tier.maxH;
    var raw = [];

    function pushPt(t, y, alpha, pinned) {
      if (raw.length > 0 && raw[raw.length - 1].t === t) {
        raw[raw.length - 1].y = y;
        raw[raw.length - 1].alpha = alpha;
        if (pinned) raw[raw.length - 1].pinned = true;
        return;
      }
      raw.push({ t: t, y: y, alpha: alpha, pinned: !!pinned });
    }

    var initSt = evalPolarTierState(heights[0], tier, innerRadius);
    pushPt(startT, initSt.y, initSt.alpha, true);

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
          events.push({ type: "T", frac: (T - h0) / (h1 - h0), rising: h1 > h0 });
        }
        if ((h0 < M && h1 > M) || (h0 > M && h1 < M)) {
          events.push({ type: "M", frac: (M - h0) / (h1 - h0), rising: h1 > h0 });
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
          var yThresh = -(innerRadius + T);
          if (ev.rising) {
            if (t1 - cursorT >= 2) {
              var swStart = Math.max(cursorT, Math.min(t1 - 1, crossT));
              if (swStart > cursorT) {
                pushPt(swStart, yThresh, 0, true);
              }
              pushPt(swStart + 1, yThresh, 1, true);
              cursorT = swStart + 1;
            }
          } else {
            if (t1 - cursorT >= 2) {
              var swEnd = Math.max(cursorT + 1, Math.min(t1, crossT));
              if (swEnd - 1 > cursorT) {
                pushPt(swEnd - 1, yThresh, 1, true);
              }
              pushPt(swEnd, yThresh, 0, true);
              cursorT = swEnd;
            }
          }
        } else if (ev.type === "M") {
          if (crossT > cursorT && crossT < t1) {
            pushPt(crossT, -(innerRadius + M), 1, true);
            cursorT = crossT;
          }
        }
      }

      var endSt = evalPolarTierState(h1, tier, innerRadius);
      pushPt(t1, endSt.y, endSt.alpha, pinEnd);
    }

    var alwaysHidden = true;
    for (var r = 0; r < raw.length; r++) {
      if (raw[r].alpha > 0) {
        alwaysHidden = false;
        break;
      }
    }
    if (alwaysHidden) {
      return { initState: initSt, alwaysHidden: true, hasMotion: false, keyframes: [] };
    }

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
      if (pt.alpha === 0 && prev.alpha === 0 && nxt.alpha === 0) continue;
      var span = nxt.t - prev.t;
      if (span <= 0) {
        filtered.push(pt);
        anchor = p;
        continue;
      }
      var maxErr = 0;
      for (var q = anchor + 1; q <= p; q++) {
        var frac = (raw[q].t - prev.t) / span;
        var interp = prev.y + (nxt.y - prev.y) * frac;
        var err = Math.abs(raw[q].y - interp);
        if (err > maxErr) maxErr = err;
      }
      if (maxErr > epsilon) {
        filtered.push(pt);
        anchor = p;
      }
    }
    filtered.push(raw[raw.length - 1]);

    var outKfs = [{ t: filtered[0].t, attrs: {} }];
    var lastY = filtered[0].y;
    var lastA = filtered[0].alpha;

    for (var k = 1; k < filtered.length; k++) {
      var cur = filtered[k];
      var next = k + 1 < filtered.length ? filtered[k + 1] : null;
      var attrs = {};
      var yChg = Math.abs(cur.y - lastY) > 0.004;
      var aChg = cur.alpha !== lastA;
      var isFinal = k === filtered.length - 1;
      var mustHold =
        next !== null &&
        (next.alpha !== cur.alpha || Math.abs(next.y - cur.y) > 0.004);
      if (yChg) {
        attrs.y = Engine.fmt(cur.y, 2) + "%";
        lastY = cur.y;
      }
      if (aChg) {
        attrs.alpha = Engine.fmt(cur.alpha, 2);
        lastA = cur.alpha;
      }
      if (!yChg && !aChg && !mustHold && !(isFinal && outKfs.length > 1)) continue;
      outKfs.push({ t: cur.t, attrs: attrs, hold: !yChg && !aChg, easing: "linear" });
    }

    return {
      initState: initSt,
      alwaysHidden: false,
      hasMotion: outKfs.length > 1,
      keyframes: outKfs,
    };
  }

  function compilePolarChunk(analysis, startIdx, endIdx, config, chunkIndex) {
    var bands = analysis.bands;
    var spokeCount = bands;
    var colors = Engine.buildGradientColors(spokeCount, config.colorStart, config.colorEnd);
    var startMs = analysis.timestampsMs[startIdx];
    var endMs = analysis.timestampsMs[endIdx];
    var tailInfo = Engine.getTailSample(analysis, endIdx, config);
    var totalDurMs = endMs - startMs + tailInfo.effOverlapMs;
    var durStr = totalDurMs + "ms";

    var cx = config.polarCenterX;
    var cy = config.polarCenterY;
    var innerR = config.polarInnerRadius;
    var maxRay = config.polarMaxRay;

    var spokeW_H = Math.max(
      0.1,
      ((2 * Math.PI * innerR) / spokeCount) * (1 - Engine.clamp(config.barGapRatio, 0, 0.7))
    );
    var spokeW_X = spokeW_H / Engine.STAGE_ASPECT;
    var halfSpokeW_H = -spokeW_H * 0.5;

    var defLines = [];
    var setLines = [];

    // Precompute frame times & per-band ray heights
    var count = endIdx - startIdx + 1;
    var times = new Array(count + (tailInfo.hasTail ? 1 : 0));
    for (var i = 0; i < count; i++) {
      times[i] = analysis.timestampsMs[startIdx + i];
    }
    if (tailInfo.hasTail) times[count] = tailInfo.endTimeMs;

    function getBandRayHeights(bandIdx) {
      var hs = new Array(times.length);
      for (var fi = 0; fi < count; fi++) {
        var lvl = analysis.levels[startIdx + fi][bandIdx] || 0;
        hs[fi] = Engine.clamp(lvl, config.minLevel, 1) * maxRay;
      }
      if (tailInfo.hasTail) {
        var h0 = hs[count - 1];
        var h1 = Engine.clamp(analysis.levels[endIdx + 1][bandIdx] || 0, config.minLevel, 1) * maxRay;
        hs[count] = h0 + (h1 - h0) * tailInfo.ratio;
      }
      return hs;
    }

    // Center Bass Pulse Ring
    if (config.polarBassRing) {
      var bassPts = [];
      for (var fi = 0; fi < count; fi++) {
        var bVal = analysis.bass[startIdx + fi] || 0;
        bassPts.push({
          t: times[fi],
          v: 1 + bVal * 0.18,
          pinned: fi === 0 || fi === count - 1,
        });
      }
      if (tailInfo.hasTail) {
        var b0 = analysis.bass[endIdx] || 0;
        var b1 = analysis.bass[endIdx + 1] || 0;
        bassPts.push({
          t: tailInfo.endTimeMs,
          v: 1 + (b0 + (b1 - b0) * tailInfo.ratio) * 0.18,
          pinned: true,
        });
      }
      var thinnedBass = Engine.thinScalarTrack(bassPts, 0.008);
      var ringDiamH = innerR * 1.92;
      var ringDiamW = ringDiamH / Engine.STAGE_ASPECT;
      defLines.push(
        'def text plRP{content="" x=' +
          Engine.fmt(cx, 2) +
          "% y=" +
          Engine.fmt(cy, 2) +
          "% width=" +
          Engine.fmt(ringDiamW, 2) +
          "% height=" +
          Engine.fmt(ringDiamH, 2) +
          "% scale=" +
          Engine.fmt(thinnedBass[0].v, 3) +
          " alpha=" +
          Engine.fmt(config.barAlpha, 2) +
          " duration=" +
          durStr +
          "}"
      );
      defLines.push(
        'def path plR{parent="plRP" x=-50% y=-50% width=' +
          Engine.fmt(ringDiamW, 2) +
          "% height=" +
          Engine.fmt(ringDiamH, 2) +
          '% viewBox="0 0 100 100" d="M50 4A46 46 0 1 0 50 96A46 46 0 1 0 50 4Z" fillAlpha=0 borderColor=' +
          Engine.toBasHex(Engine.parseHexColor(config.colorStart)) +
          " borderWidth=3 duration=" +
          durStr +
          "}"
      );
      if (thinnedBass.length > 1) {
        var ringKfs = [{ t: thinnedBass[0].t, attrs: {} }];
        for (var rk = 1; rk < thinnedBass.length; rk++) {
          ringKfs.push({
            t: thinnedBass[rk].t,
            attrs: { scale: Engine.fmt(thinnedBass[rk].v, 3) },
            easing: "linear",
          });
        }
        var ringChain = Engine.emitSerialChain("plRP", ringKfs, totalDurMs, "linear");
        if (ringChain) setLines.push(ringChain);
      }
    }

    // Emit static rotated parent DefText arm for each spoke (56.25% x 100% => 1:1 pixel ratio)
    for (var s = 0; s < spokeCount; s++) {
      var angleDeg = Engine.fmt((s / spokeCount) * 360 + config.polarRotationOffset, 2);
      if (s === 0) {
        defLines.push(
          'def text plA0{content="" x=' +
            Engine.fmt(cx, 2) +
            "% y=" +
            Engine.fmt(cy, 2) +
            "% width=56.25% height=100% rotateZ=" +
            angleDeg +
            " alpha=" +
            Engine.fmt(config.barAlpha, 2) +
            " duration=" +
            durStr +
            "}"
        );
      } else {
        defLines.push("let plA" + s + "=plA0{rotateZ=" + angleDeg + "}");
      }
    }

    // Cache band heights
    var bandHeightsCache = {};
    function getCachedHeights(bIdx) {
      if (!bandHeightsCache[bIdx]) bandHeightsCache[bIdx] = getBandRayHeights(bIdx);
      return bandHeightsCache[bIdx];
    }

    if (config.polarStyle === "dots") {
      var dotH = Math.max(0.2, spokeW_H * 1.4);
      var dotVb = Engine.buildViewBox(spokeW_X, dotH);
      var seedDotName = null;
      var seedDotInit = null;

      for (var sIdx = 0; sIdx < spokeCount; sIdx++) {
        var bIdx = mapSpokeToBand(sIdx, spokeCount, bands, config.polarSymmetric);
        var hs = getCachedHeights(bIdx);
        var yPts = [];
        for (var fi2 = 0; fi2 < times.length; fi2++) {
          yPts.push({
            t: times[fi2],
            v: -(innerR + hs[fi2] + dotH * 0.5),
            pinned: fi2 === 0 || fi2 === times.length - 1 || (tailInfo.hasTail && fi2 === times.length - 2),
          });
        }
        var thinnedDot = Engine.thinScalarTrack(yPts, config.thinEpsilon);
        var dName = "plD" + sIdx;
        var y0Str = Engine.fmt(thinnedDot[0].v, 2) + "%";
        var col = colors[sIdx];
        var pName = "plA" + sIdx;

        if (!seedDotName) {
          seedDotName = dName;
          seedDotInit = { parent: pName, y: y0Str, color: col };
          defLines.push(
            "def path " +
              dName +
              '{parent="' +
              pName +
              '" x=' +
              Engine.fmt(halfSpokeW_H, 2) +
              "% y=" +
              y0Str +
              " width=" +
              Engine.fmt(spokeW_X, 2) +
              "% height=" +
              Engine.fmt(dotH, 2) +
              '% viewBox="' +
              dotVb.viewBox +
              '" d="' +
              dotVb.d +
              '" fillColor=' +
              col +
              " alpha=1 duration=" +
              durStr +
              "}"
          );
        } else {
          var attrsD = [];
          if (seedDotInit.parent !== pName) attrsD.push('parent="' + pName + '"');
          if (seedDotInit.y !== y0Str) attrsD.push("y=" + y0Str);
          if (seedDotInit.color !== col) attrsD.push("fillColor=" + col);
          defLines.push("let " + dName + "=" + seedDotName + "{" + attrsD.join(" ") + "}");
        }

        if (thinnedDot.length > 1) {
          var dotKfs = [{ t: thinnedDot[0].t, attrs: {} }];
          for (var dk = 1; dk < thinnedDot.length; dk++) {
            dotKfs.push({
              t: thinnedDot[dk].t,
              attrs: { y: Engine.fmt(thinnedDot[dk].v, 2) + "%" },
              easing: "linear",
            });
          }
          var dotChain = Engine.emitSerialChain(dName, dotKfs, totalDurMs, "linear");
          if (dotChain) setLines.push(dotChain);
        }
      }
    } else {
      // "bars" mode: 3 radial telescoping tiers with overlap margin to eliminate 1px seams
      var ovP = Math.min(0.2, maxRay / 30);
      var u = (maxRay + 3 * ovP) / 4;
      var t2P = 2 * u - ovP;
      var tiers = [
        { key: "0", tierH: u, threshold: 0, maxH: u },
        { key: "1", tierH: u, threshold: u, maxH: t2P },
        { key: "2", tierH: t2P, threshold: t2P, maxH: maxRay },
      ];
      var emittedSeed = {};
      var seedInit = {};
      var tierVbs = {};

      for (var ti = 0; ti < tiers.length; ti++) {
        var hKey = Engine.fmt(tiers[ti].tierH, 3);
        if (!tierVbs[hKey]) tierVbs[hKey] = Engine.buildViewBox(spokeW_X, tiers[ti].tierH);
      }

      for (var sp = 0; sp < spokeCount; sp++) {
        var bandI = mapSpokeToBand(sp, spokeCount, bands, config.polarSymmetric);
        var rayHs = getCachedHeights(bandI);
        var pArm = "plA" + sp;
        var spCol = colors[sp];

        for (var tIdx = 0; tIdx < tiers.length; tIdx++) {
          var tier = tiers[tIdx];
          var res = buildPolarTierKeyframes(
            times,
            rayHs,
            tier,
            innerR,
            config.thinEpsilon,
            tailInfo.hasTail
          );
          if (res.alwaysHidden) continue;

          var objName = "plB" + sp + "_" + tier.key;
          var yStr = Engine.fmt(res.initState.y, 2) + "%";
          var aStr = Engine.fmt(res.initState.alpha, 2);
          var hk = Engine.fmt(tier.tierH, 3);

          if (!emittedSeed[hk]) {
            emittedSeed[hk] = objName;
            seedInit[hk] = { parent: pArm, y: yStr, color: spCol, alpha: aStr };
            var vb = tierVbs[hk];
            defLines.push(
              "def path " +
                objName +
                '{parent="' +
                pArm +
                '" x=' +
                Engine.fmt(halfSpokeW_H, 2) +
                "% y=" +
                yStr +
                " width=" +
                Engine.fmt(spokeW_X, 2) +
                "% height=" +
                Engine.fmt(tier.tierH, 2) +
                '% viewBox="' +
                vb.viewBox +
                '" d="' +
                vb.d +
                '" fillColor=' +
                spCol +
                " alpha=" +
                aStr +
                " duration=" +
                durStr +
                "}"
            );
          } else {
            var baseRef = emittedSeed[hk];
            var base = seedInit[hk];
            var cl = [];
            if (base.parent !== pArm) cl.push('parent="' + pArm + '"');
            if (base.y !== yStr) cl.push("y=" + yStr);
            if (base.color !== spCol) cl.push("fillColor=" + spCol);
            if (base.alpha !== aStr) cl.push("alpha=" + aStr);
            defLines.push("let " + objName + "=" + baseRef + "{" + cl.join(" ") + "}");
          }

          if (res.hasMotion) {
            var chain = Engine.emitSerialChain(objName, res.keyframes, totalDurMs, "linear");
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

  var effectDef = {
    id: "polar",
    name: "极坐标频谱",
    description: "圆形放射频谱与低频脉冲环（16:9 像素等比圆）",
    defaultConfig: DEFAULT_POLAR_CONFIG,
    compileChunk: compilePolarChunk,
  };

  if (Engine && Engine.registerEffect) {
    Engine.registerEffect(effectDef);
  }
  return effectDef;
});
