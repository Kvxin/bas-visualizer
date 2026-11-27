/**
 * Beat-Triggered Stroke Growth Effect Plugin for BasVisualizerEngine.
 * Uses the user's two signature BAS stroke-growth techniques:
 * 1) "arc": binary-doubling rotating circular arc rings (seed + 5.625, 11.25, 22.5, 45, 90, 180 deg)
 * 2) "wave": 6-segment quadratic bezier sequential stroke reveal
 *
 * Supports exact cross-seam time-clipping so beat animations starting in chunk k
 * continue seamlessly into chunk k+1 with identical math state at chunk boundaries.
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

  var DEFAULT_BEAT_STROKE_CONFIG = {
    strokeStyle: "both", // "both" | "arc" | "wave"
    beatSensitivity: 1.32,
    minBeatGapMs: 380,
    strokeBorderWidth: 3.5,
    strokeDurationMs: 950,
  };

  // Exact SVG arc endpoints for center (50, 50), radius 44, starting at (50, 6)
  var ARC_DEGREES = [5.625, 11.25, 22.5, 45, 90, 180];
  var ARC_PATHS = ARC_DEGREES.map(function (deg) {
    var rad = (deg * Math.PI) / 180;
    var ex = 50 + 44 * Math.sin(rad);
    var ey = 50 - 44 * Math.cos(rad);
    return "M50 6A44 44 0 0 1 " + Engine.fmt(ex, 4) + " " + Engine.fmt(ey, 4);
  });

  // 6-segment quadratic bezier wave (viewBox="0 0 132 54")
  var WAVE_SEGMENTS = [
    "M6 27Q16 7 26 7",
    "M26 7Q36 7 46 27",
    "M46 27Q56 47 66 47",
    "M66 47Q76 47 86 27",
    "M86 27Q96 7 106 7",
    "M106 7Q116 7 126 27",
  ];

  /**
   * Clip a piecewise-linear multi-attribute timeline `[{ t, attrs: { k: num }, pinned? }]`
   * to `[clipStartMs, clipEndMs]` while strictly pinning `seamMs` (if inside) and `clipEndMs`.
   */
  function clipMultiAttrTimeline(points, clipStartMs, clipEndMs, seamMs) {
    var keys = Object.keys(points[0].attrs);

    function evalAt(t) {
      if (t <= points[0].t) return Object.assign({}, points[0].attrs);
      var last = points[points.length - 1];
      if (t >= last.t) return Object.assign({}, last.attrs);
      for (var i = 0; i < points.length - 1; i++) {
        var p0 = points[i];
        var p1 = points[i + 1];
        if (t >= p0.t && t <= p1.t) {
          var span = p1.t - p0.t;
          var frac = span > 0 ? (t - p0.t) / span : 0;
          var out = {};
          for (var ki = 0; ki < keys.length; ki++) {
            var k = keys[ki];
            out[k] = p0.attrs[k] + (p1.attrs[k] - p0.attrs[k]) * frac;
          }
          return out;
        }
      }
      return Object.assign({}, last.attrs);
    }

    var clipped = [{ t: clipStartMs, attrs: evalAt(clipStartMs), pinned: true }];

    for (var i = 0; i < points.length; i++) {
      var pt = points[i];
      if (pt.t > clipStartMs && pt.t < clipEndMs) {
        clipped.push({ t: pt.t, attrs: Object.assign({}, pt.attrs), pinned: !!pt.pinned });
      }
    }

    if (seamMs > clipStartMs && seamMs < clipEndMs) {
      // Insert exact seam point if not already present
      var existsSeam = clipped.some(function (p) {
        return p.t === seamMs;
      });
      if (!existsSeam) {
        clipped.push({ t: seamMs, attrs: evalAt(seamMs), pinned: true });
      }
    }

    clipped.push({ t: clipEndMs, attrs: evalAt(clipEndMs), pinned: true });
    clipped.sort(function (a, b) {
      return a.t - b.t;
    });

    // Deduplicate identical timestamps (prefer later / pinned)
    var deduped = [];
    for (var d = 0; d < clipped.length; d++) {
      if (deduped.length > 0 && deduped[deduped.length - 1].t === clipped[d].t) {
        deduped[deduped.length - 1] = clipped[d];
      } else {
        deduped.push(clipped[d]);
      }
    }
    return deduped;
  }

  function buildArcPieceTimeline(startMs, tOn, tRotEnd, tHoldEnd, endMs, targetDeg, maxAlpha) {
    var pts = [{ t: startMs, attrs: { alpha: 0, rotateZ: 0 }, pinned: true }];
    if (tOn > startMs + 1) {
      pts.push({ t: tOn - 1, attrs: { alpha: 0, rotateZ: 0 }, pinned: true });
    }
    pts.push({ t: tOn, attrs: { alpha: maxAlpha, rotateZ: 0 }, pinned: true });
    if (tRotEnd > tOn) {
      pts.push({ t: tRotEnd, attrs: { alpha: maxAlpha, rotateZ: targetDeg }, pinned: true });
    }
    if (tHoldEnd > tRotEnd) {
      pts.push({ t: tHoldEnd, attrs: { alpha: maxAlpha, rotateZ: targetDeg }, pinned: true });
    }
    pts.push({ t: endMs, attrs: { alpha: 0, rotateZ: targetDeg }, pinned: true });
    return pts;
  }

  function buildWaveSegTimeline(startMs, tFadeInStart, tFadeInEnd, tHoldEnd, endMs, maxAlpha) {
    var pts = [{ t: startMs, attrs: { alpha: 0 }, pinned: true }];
    if (tFadeInStart > startMs) {
      pts.push({ t: tFadeInStart, attrs: { alpha: 0 }, pinned: true });
    }
    pts.push({ t: tFadeInEnd, attrs: { alpha: maxAlpha }, pinned: true });
    if (tHoldEnd > tFadeInEnd) {
      pts.push({ t: tHoldEnd, attrs: { alpha: maxAlpha }, pinned: true });
    }
    pts.push({ t: endMs, attrs: { alpha: 0 }, pinned: true });
    return pts;
  }

  function toSerialKeyframes(clipped, keysToEmit) {
    if (clipped.length <= 1) return [];
    var out = [{ t: clipped[0].t, attrs: {} }];
    var prev = Object.assign({}, clipped[0].attrs);

    for (var i = 1; i < clipped.length; i++) {
      var cur = clipped[i];
      var next = i + 1 < clipped.length ? clipped[i + 1] : null;
      var attrs = {};
      var changed = false;
      var isFinal = i === clipped.length - 1;
      var mustHold = false;
      if (next !== null) {
        for (var mk = 0; mk < keysToEmit.length; mk++) {
          var keyName = keysToEmit[mk];
          var mTol = keyName === "alpha" ? 0.008 : 0.01;
          if (Math.abs((next.attrs[keyName] || 0) - (cur.attrs[keyName] || 0)) > mTol) {
            mustHold = true;
            break;
          }
        }
      }

      for (var ki = 0; ki < keysToEmit.length; ki++) {
        var k = keysToEmit[ki];
        var tol = k === "alpha" ? 0.008 : 0.01;
        if (Math.abs(cur.attrs[k] - prev[k]) > tol) {
          attrs[k] = Engine.fmt(cur.attrs[k], 2);
          prev[k] = cur.attrs[k];
          changed = true;
        }
      }
      if (!changed && !mustHold && !(isFinal && out.length > 1)) continue;
      out.push({ t: cur.t, attrs: attrs, hold: !changed, easing: "linear" });
    }
    return out;
  }

  function prepareBeatStrokeTrack(analysis, config) {
    var beats = Engine.detectBeatOnsets(analysis, {
      sensitivity: config.beatSensitivity,
      minBeatGapMs: config.minBeatGapMs,
    });

    var c1 = Engine.parseHexColor(config.colorStart);
    var c2 = Engine.parseHexColor(config.colorEnd);
    var durMs = Math.max(100, Math.round(config.strokeDurationMs));
    var growMs = Math.round(durMs * 0.62);
    var holdMs = Math.round(durMs * 0.14);
    var goldenAngle = 2.3999632297;

    var events = [];
    for (var i = 0; i < beats.length; i++) {
      var b = beats[i];
      var kind;
      if (config.strokeStyle === "arc") kind = "arc";
      else if (config.strokeStyle === "wave") kind = "wave";
      else kind = i % 2 === 0 ? "arc" : "wave";

      var colorHex = Engine.toBasHex(
        Engine.lerpColor(c1, c2, (b.bandPeakIdx || 0) / Math.max(1, analysis.bands - 1))
      );

      // Deterministic placement: strong downbeats near center, others orbit smoothly
      var angle = i * goldenAngle;
      var orbitR = i % 4 === 0 ? 0 : 12 + (i % 3) * 6;
      var cx = Engine.clamp(50 + Math.cos(angle) * orbitR * 0.9, 0, 100);
      var cy = Engine.clamp(48 + Math.sin(angle) * orbitR * 0.65, 0, 100);

      events.push({
        id: i,
        kind: kind,
        startMs: b.timeMs,
        endMs: b.timeMs + durMs,
        growMs: growMs,
        holdEndMs: b.timeMs + growMs + holdMs,
        strength: b.strength,
        color: colorHex,
        cx: cx,
        cy: cy,
        diamH: 18 + b.strength * 20,
        waveW: 16 + b.strength * 14,
      });
    }

    return { events: events };
  }

  function compileBeatStrokeChunk(analysis, startIdx, endIdx, config, chunkIndex, trackCtx) {
    var ctx = trackCtx || prepareBeatStrokeTrack(analysis, config);
    var startMs = analysis.timestampsMs[startIdx];
    var endMs = analysis.timestampsMs[endIdx];
    var tailInfo = Engine.getTailSample(analysis, endIdx, config);
    var clipEndMs = endMs + tailInfo.effOverlapMs;
    var totalDurMs = clipEndMs - startMs;
    var durStr = totalDurMs + "ms";
    var maxAlpha = Engine.clamp(config.barAlpha, 0.01, 1);
    var bw = Engine.fmt(config.strokeBorderWidth, 1);

    var defLines = [];
    var setLines = [];
    var seedWaveRef = null;
    var seedWaveInit = null;

    for (var ei = 0; ei < ctx.events.length; ei++) {
      var ev = ctx.events[ei];
      if (ev.endMs <= startMs || ev.startMs >= clipEndMs) continue;

      if (ev.kind === "arc") {
        var diamH = ev.diamH;
        var diamW = diamH / Engine.STAGE_ASPECT;
        var diamWStr = Engine.fmt(diamW, 2) + "%";
        var diamHStr = Engine.fmt(diamH, 2) + "%";
        var cxStr = Engine.fmt(ev.cx, 2) + "%";
        var cyStr = Engine.fmt(ev.cy, 2) + "%";

        // 1. Stationary base seed arc (0 -> 5.625 deg)
        var tBaseOn = ev.startMs + Math.max(2, Math.round(ev.growMs / 64));
        var seedTimeline = buildWaveSegTimeline(ev.startMs, ev.startMs, tBaseOn, ev.holdEndMs, ev.endMs, maxAlpha);
        var seedClipped = clipMultiAttrTimeline(seedTimeline, startMs, clipEndMs, endMs);
        var seedVisible = seedClipped.some(function (p) {
          return p.attrs.alpha > 0.005;
        });

        if (seedVisible) {
          var cName = "bsA" + ev.id + "c";
          var pSeedName = "bsA" + ev.id + "s";
          defLines.push(
            'def text ' +
              cName +
              '{content="" x=' +
              cxStr +
              " y=" +
              cyStr +
              " width=" +
              diamWStr +
              " height=" +
              diamHStr +
              " alpha=" +
              Engine.fmt(seedClipped[0].attrs.alpha, 2) +
              " duration=" +
              durStr +
              "}"
          );
          defLines.push(
            "def path " +
              pSeedName +
              '{parent="' +
              cName +
              '" x=-50% y=-50% viewBox="0 0 100 100" width=' +
              diamWStr +
              " height=" +
              diamHStr +
              ' d="' +
              ARC_PATHS[0] +
              '" fillAlpha=0 borderColor=' +
              ev.color +
              " borderWidth=" +
              bw +
              " duration=" +
              durStr +
              "}"
          );
          var seedKfs = toSerialKeyframes(seedClipped, ["alpha"]);
          var seedChain = Engine.emitSerialChain(cName, seedKfs, totalDurMs, "linear");
          if (seedChain) setLines.push(seedChain);
        }

        // 2. Binary-doubling rotating arms (5.625, 11.25, 22.5, 45, 90, 180 deg)
        var cumFrac = [1, 2, 4, 8, 16, 32, 64];
        for (var ai = 0; ai < ARC_DEGREES.length; ai++) {
          var armOn = ev.startMs + Math.round((cumFrac[ai] / 64) * ev.growMs);
          var armRotEnd = ev.startMs + Math.round((cumFrac[ai + 1] / 64) * ev.growMs);
          var armTimeline = buildArcPieceTimeline(
            ev.startMs,
            armOn,
            armRotEnd,
            ev.holdEndMs,
            ev.endMs,
            ARC_DEGREES[ai],
            maxAlpha
          );
          var armClipped = clipMultiAttrTimeline(armTimeline, startMs, clipEndMs, endMs);
          var armVisible = armClipped.some(function (p) {
            return p.attrs.alpha > 0.005;
          });
          if (!armVisible) continue;

          var armName = "bsA" + ev.id + "m" + ai;
          var pathName = "bsA" + ev.id + "p" + ai;
          defLines.push(
            "def text " +
              armName +
              '{content="" x=' +
              cxStr +
              " y=" +
              cyStr +
              " width=" +
              diamWStr +
              " height=" +
              diamHStr +
              " rotateZ=" +
              Engine.fmt(armClipped[0].attrs.rotateZ, 2) +
              " alpha=" +
              Engine.fmt(armClipped[0].attrs.alpha, 2) +
              " duration=" +
              durStr +
              "}"
          );
          defLines.push(
            "def path " +
              pathName +
              '{parent="' +
              armName +
              '" x=-50% y=-50% viewBox="0 0 100 100" width=' +
              diamWStr +
              " height=" +
              diamHStr +
              ' d="' +
              ARC_PATHS[ai] +
              '" fillAlpha=0 borderColor=' +
              ev.color +
              " borderWidth=" +
              bw +
              " duration=" +
              durStr +
              "}"
          );
          var armKfs = toSerialKeyframes(armClipped, ["alpha", "rotateZ"]);
          var armChain = Engine.emitSerialChain(armName, armKfs, totalDurMs, "linear");
          if (armChain) setLines.push(armChain);
        }
      } else {
        // "wave": 6-segment quadratic bezier sequential reveal
        var waveW = ev.waveW;
        var waveH = waveW * Engine.STAGE_ASPECT * (54 / 132);
        var wx = Engine.clamp(ev.cx - waveW * 0.5, 4, 96 - waveW);
        var wy = Engine.clamp(ev.cy - waveH * 0.5, 6, 94 - waveH);
        var wxStr = Engine.fmt(wx, 2) + "%";
        var wyStr = Engine.fmt(wy, 2) + "%";
        var wwStr = Engine.fmt(waveW, 2) + "%";
        var whStr = Engine.fmt(waveH, 2) + "%";

        for (var wi = 0; wi < WAVE_SEGMENTS.length; wi++) {
          var tWStart = ev.startMs + Math.round((wi / 6) * ev.growMs);
          var tWEnd = ev.startMs + Math.round(((wi + 1) / 6) * ev.growMs);
          var wTimeline = buildWaveSegTimeline(ev.startMs, tWStart, tWEnd, ev.holdEndMs, ev.endMs, maxAlpha);
          var wClipped = clipMultiAttrTimeline(wTimeline, startMs, clipEndMs, endMs);
          var wVisible = wClipped.some(function (p) {
            return p.attrs.alpha > 0.005;
          });
          if (!wVisible) continue;

          var wName = "bsW" + ev.id + "s" + wi;
          var a0Str = Engine.fmt(wClipped[0].attrs.alpha, 2);
          var dStr = WAVE_SEGMENTS[wi];

          if (!seedWaveRef) {
            seedWaveRef = wName;
            seedWaveInit = { x: wxStr, y: wyStr, w: wwStr, h: whStr, d: dStr, color: ev.color, alpha: a0Str };
            defLines.push(
              "def path " +
                wName +
                "{x=" +
                wxStr +
                " y=" +
                wyStr +
                ' viewBox="0 0 132 54" width=' +
                wwStr +
                " height=" +
                whStr +
                ' d="' +
                dStr +
                '" fillAlpha=0 borderColor=' +
                ev.color +
                " borderWidth=" +
                bw +
                " alpha=" +
                a0Str +
                " duration=" +
                durStr +
                "}"
            );
          } else {
            var clW = [];
            if (seedWaveInit.x !== wxStr) clW.push("x=" + wxStr);
            if (seedWaveInit.y !== wyStr) clW.push("y=" + wyStr);
            if (seedWaveInit.w !== wwStr) clW.push("width=" + wwStr);
            if (seedWaveInit.h !== whStr) clW.push("height=" + whStr);
            if (seedWaveInit.d !== dStr) clW.push('d="' + dStr + '"');
            if (seedWaveInit.color !== ev.color) clW.push("borderColor=" + ev.color);
            if (seedWaveInit.alpha !== a0Str) clW.push("alpha=" + a0Str);
            defLines.push("let " + wName + "=" + seedWaveRef + "{" + clW.join(" ") + "}");
          }

          var wKfs = toSerialKeyframes(wClipped, ["alpha"]);
          var wChain = Engine.emitSerialChain(wName, wKfs, totalDurMs, "linear");
          if (wChain) setLines.push(wChain);
        }
      }
    }

    // Ensure valid non-empty defs if a chunk falls in a silent gap between beats
    if (defLines.length === 0) {
      if (config.effect === "beat_stroke") {
        defLines.push('def text bsIdle{content="" alpha=0 duration=' + durStr + "}");
      } else {
        return null;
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
    id: "beat_stroke",
    name: "鼓点描边生长",
    description: "自动识别音频鼓点并触发圆弧倍增与贝塞尔波浪描边生长",
    defaultConfig: DEFAULT_BEAT_STROKE_CONFIG,
    prepareTrack: prepareBeatStrokeTrack,
    compileChunk: compileBeatStrokeChunk,
  };

  if (Engine && Engine.registerEffect) {
    Engine.registerEffect(effectDef);
  }
  return effectDef;
});
