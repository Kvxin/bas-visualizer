/**
 * Pure JavaScript audio spectrum & beat/flux analyzer for BAS bar spectrum generation.
 * Works in both browser (<script>) and Node.js (require / ESM).
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.BasAudioAnalyzer = factory();
  }
})(typeof self !== "undefined" ? self : globalThis, function () {
  "use strict";

  var DEFAULT_ANALYSIS_OPTIONS = {
    bands: 24,
    fps: 10,
    fftSize: 2048,
    minFreq: 40,
    maxFreq: 12000,
    minDb: -65,
    maxDb: -8,
    attack: 0.78,
    release: 0.35,
    gamma: 1.25,
    tiltDbPerOct: 2.5,
  };

  /**
   * In-place iterative radix-2 Cooley-Tukey FFT.
   * @param {Float64Array|Float32Array} re Real part (length must be power of 2)
   * @param {Float64Array|Float32Array} im Imaginary part (length must be power of 2)
   */
  function radix2FFT(re, im) {
    var n = re.length;
    if (n <= 1) return;

    // Bit-reversal permutation
    for (var i = 1, j = 0; i < n; i++) {
      var bit = n >> 1;
      for (; j & bit; bit >>= 1) {
        j ^= bit;
      }
      j ^= bit;
      if (i < j) {
        var tr = re[i];
        re[i] = re[j];
        re[j] = tr;
        var ti = im[i];
        im[i] = im[j];
        im[j] = ti;
      }
    }

    for (var len = 2; len <= n; len <<= 1) {
      var halfLen = len >> 1;
      var angle = (-2 * Math.PI) / len;
      var wLenR = Math.cos(angle);
      var wLenI = Math.sin(angle);

      for (var start = 0; start < n; start += len) {
        var wR = 1;
        var wI = 0;
        for (var k = 0; k < halfLen; k++) {
          var evenIdx = start + k;
          var oddIdx = evenIdx + halfLen;
          var oR = re[oddIdx] * wR - im[oddIdx] * wI;
          var oI = re[oddIdx] * wI + im[oddIdx] * wR;

          re[oddIdx] = re[evenIdx] - oR;
          im[oddIdx] = im[evenIdx] - oI;
          re[evenIdx] += oR;
          im[evenIdx] += oI;

          var nextWR = wR * wLenR - wI * wLenI;
          wI = wR * wLenI + wI * wLenR;
          wR = nextWR;
        }
      }
    }
  }

  /**
   * Mix multi-channel Web Audio AudioBuffer down to mono Float32Array.
   * @param {AudioBuffer} audioBuffer
   * @returns {Float32Array}
   */
  function mixToMono(audioBuffer) {
    var channels = audioBuffer.numberOfChannels;
    var length = audioBuffer.length;
    if (channels === 1) {
      return new Float32Array(audioBuffer.getChannelData(0));
    }
    var mono = new Float32Array(length);
    var scale = 1 / channels;
    for (var ch = 0; ch < channels; ch++) {
      var data = audioBuffer.getChannelData(ch);
      for (var i = 0; i < length; i++) {
        mono[i] += data[i] * scale;
      }
    }
    return mono;
  }

  /**
   * Build Hann window of size N.
   */
  function buildHannWindow(n) {
    var win = new Float64Array(n);
    for (var i = 0; i < n; i++) {
      win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1)));
    }
    return win;
  }

  /**
   * Compute logarithmic frequency bin boundaries for N bands.
   */
  function buildBandSpecs(bands, sampleRate, fftSize, minFreq, maxFreq, tiltDbPerOct) {
    var nyquist = sampleRate / 2;
    var clampedMax = Math.min(maxFreq, nyquist * 0.98);
    var clampedMin = Math.max(20, Math.min(minFreq, clampedMax * 0.5));
    var binHz = sampleRate / fftSize;
    var ratio = clampedMax / clampedMin;
    var specs = [];

    for (var b = 0; b < bands; b++) {
      var fLow = clampedMin * Math.pow(ratio, b / bands);
      var fHigh = clampedMin * Math.pow(ratio, (b + 1) / bands);
      var fCenter = Math.sqrt(fLow * fHigh);
      var binLow = fLow / binHz;
      var binHigh = fHigh / binHz;
      var binCenter = fCenter / binHz;
      // High-frequency tilt compensation relative to 200 Hz
      var octaves = Math.log2(Math.max(1, fCenter / 200));
      var tiltDb = octaves * tiltDbPerOct;
      specs.push({
        fLow: fLow,
        fHigh: fHigh,
        fCenter: fCenter,
        binLow: binLow,
        binHigh: binHigh,
        binCenter: binCenter,
        tiltDb: tiltDb,
      });
    }
    return specs;
  }

  function sampleMagnitudeLinear(mag, exactBin, maxBin) {
    if (exactBin <= 0) return mag[0];
    if (exactBin >= maxBin) return mag[maxBin];
    var lo = Math.floor(exactBin);
    var hi = Math.min(maxBin, lo + 1);
    var frac = exactBin - lo;
    return mag[lo] * (1 - frac) + mag[hi] * frac;
  }

  /**
   * Analyze mono PCM samples into time-aligned band energy levels & spectral flux.
   * @param {Float32Array} monoSamples
   * @param {number} sampleRate
   * @param {Object} [options]
   */
  function analyzeAudioSamples(monoSamples, sampleRate, options) {
    var opts = Object.assign({}, DEFAULT_ANALYSIS_OPTIONS, options || {});
    var bands = Math.max(4, Math.min(64, Math.round(opts.bands)));
    var fps = Math.max(2, Math.min(30, opts.fps));
    var fftSize = opts.fftSize;
    var halfFft = fftSize >> 1;

    var totalMs = Math.max(100, Math.round((monoSamples.length / sampleRate) * 1000));
    var frameCount = Math.max(2, Math.ceil((totalMs * fps) / 1000) + 1);

    var timestampsMs = new Int32Array(frameCount);
    for (var f = 0; f < frameCount; f++) {
      var t = Math.round((f * 1000) / fps);
      timestampsMs[f] = t >= totalMs ? totalMs : t;
    }
    timestampsMs[frameCount - 1] = totalMs;

    // Ensure strictly non-decreasing timestamps and filter duplicate tail if exact
    var validFrames = 1;
    for (var k = 1; k < frameCount; k++) {
      if (timestampsMs[k] > timestampsMs[validFrames - 1]) {
        timestampsMs[validFrames++] = timestampsMs[k];
      }
    }
    frameCount = validFrames;
    timestampsMs = timestampsMs.slice(0, frameCount);

    var hann = buildHannWindow(fftSize);
    var windowNorm = 0;
    for (var w = 0; w < fftSize; w++) windowNorm += hann[w];
    var invNorm = 2 / windowNorm;

    var specs = buildBandSpecs(
      bands,
      sampleRate,
      fftSize,
      opts.minFreq,
      opts.maxFreq,
      opts.tiltDbPerOct
    );

    var re = new Float64Array(fftSize);
    var im = new Float64Array(fftSize);
    var mag = new Float64Array(halfFft + 1);

    var rawLevels = new Array(frameCount);
    var levels = new Array(frameCount);
    var flux = new Float32Array(frameCount);
    var bass = new Float32Array(frameCount);

    var dbRange = Math.max(1, opts.maxDb - opts.minDb);
    var prevSmoothed = new Float32Array(bands);
    var prevRaw = new Float32Array(bands);
    var bassBandEnd = Math.max(2, Math.round(bands * 0.2));

    for (var frameIdx = 0; frameIdx < frameCount; frameIdx++) {
      var timeSec = timestampsMs[frameIdx] / 1000;
      var centerSample = Math.round(timeSec * sampleRate);
      var startSample = centerSample - halfFft;

      for (var n = 0; n < fftSize; n++) {
        var idx = startSample + n;
        var s = idx >= 0 && idx < monoSamples.length ? monoSamples[idx] : 0;
        re[n] = s * hann[n];
        im[n] = 0;
      }

      radix2FFT(re, im);

      for (var bin = 0; bin <= halfFft; bin++) {
        mag[bin] = Math.hypot(re[bin], im[bin]) * invNorm;
      }

      var rawFrame = new Float32Array(bands);
      var smoothFrame = new Float32Array(bands);
      var frameFlux = 0;
      var frameBass = 0;

      for (var b = 0; b < bands; b++) {
        var spec = specs[b];
        var energy = 0;
        var loBin = Math.floor(spec.binLow);
        var hiBin = Math.ceil(spec.binHigh);

        if (hiBin - loBin <= 1) {
          energy = sampleMagnitudeLinear(mag, spec.binCenter, halfFft);
        } else {
          var peak = 0;
          var sumSq = 0;
          var count = 0;
          var cLo = Math.max(1, loBin);
          var cHi = Math.min(halfFft, hiBin);
          for (var bi = cLo; bi <= cHi; bi++) {
            var v = mag[bi];
            if (v > peak) peak = v;
            sumSq += v * v;
            count++;
          }
          var rms = count > 0 ? Math.sqrt(sumSq / count) : 0;
          // Blend RMS and peak for punchy musical response
          energy = rms * 0.55 + peak * 0.45;
        }

        var db = 20 * Math.log10(Math.max(energy, 1e-7)) + spec.tiltDb;
        var norm = (db - opts.minDb) / dbRange;
        if (norm < 0) norm = 0;
        if (norm > 1) norm = 1;
        norm = Math.pow(norm, opts.gamma);

        rawFrame[b] = norm;
        var diff = norm - prevRaw[b];
        if (diff > 0) frameFlux += diff;
        if (b < bassBandEnd) frameBass += norm;

        var prev = prevSmoothed[b];
        var coeff = norm > prev ? opts.attack : opts.release;
        var smoothed = frameIdx === 0 ? norm : prev + (norm - prev) * coeff;
        smoothFrame[b] = smoothed;
        prevSmoothed[b] = smoothed;
        prevRaw[b] = norm;
      }

      rawLevels[frameIdx] = rawFrame;
      levels[frameIdx] = smoothFrame;
      flux[frameIdx] = frameFlux / bands;
      bass[frameIdx] = frameBass / bassBandEnd;
    }

    return {
      durationMs: totalMs,
      sampleRate: sampleRate,
      fps: fps,
      bands: bands,
      timestampsMs: timestampsMs,
      levels: levels,
      rawLevels: rawLevels,
      flux: flux,
      bass: bass,
    };
  }

  /**
   * Synthesize a deterministic 128 BPM electronic demo track (kick, snare, hats, bass, arpeggio)
   * so the studio works immediately with zero external audio files.
   */
  function synthesizeDemoPCM(sampleRate, durationSec) {
    sampleRate = sampleRate || 44100;
    durationSec = durationSec || 12;
    var length = Math.round(sampleRate * durationSec);
    var samples = new Float32Array(length);

    var bpm = 128;
    var beatSec = 60 / bpm;
    var sixteenthSec = beatSec / 4;
    var arpNotes = [220, 261.63, 329.63, 392.0, 440.0, 523.25, 659.25, 523.25];
    var bassNotes = [55.0, 55.0, 65.41, 73.42]; // A1, A1, C2, D2

    // Deterministic LCG PRNG for crisp hi-hat/snare noise
    var seed = 1337;
    function rand() {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return (seed / 4294967296) * 2 - 1;
    }

    var arpPhase = 0;
    var bassPhase = 0;
    var lpNoise = 0;

    for (var i = 0; i < length; i++) {
      var t = i / sampleRate;
      var beatPos = t / beatSec;
      var beatFrac = beatPos - Math.floor(beatPos);
      var beatIdx = Math.floor(beatPos);
      var barBeat = beatIdx % 4;
      var barIdx = Math.floor(beatIdx / 4);

      var sig = 0;

      // 1. Punchy 4-on-the-floor kick
      var tKick = beatFrac * beatSec;
      if (tKick < 0.28) {
        var kickEnv = Math.exp(-tKick * 16);
        var kickFreq = 48 + 130 * Math.exp(-tKick * 38);
        sig += Math.sin(2 * Math.PI * kickFreq * tKick) * kickEnv * 0.72;
      }

      // 2. Snare on beats 2 and 4
      var noise = rand();
      var hpNoise = noise - lpNoise;
      lpNoise = lpNoise * 0.75 + noise * 0.25;
      if (barBeat === 1 || barBeat === 3) {
        if (tKick < 0.2) {
          var snareEnv = Math.exp(-tKick * 24);
          var snareBody = Math.sin(2 * Math.PI * 195 * tKick) * Math.exp(-tKick * 32);
          sig += (hpNoise * 0.45 + snareBody * 0.35) * snareEnv;
        }
      }

      // 3. 16th-note hi-hat groove
      var stepPos = t / sixteenthSec;
      var stepIdx = Math.floor(stepPos);
      var tStep = (stepPos - stepIdx) * sixteenthSec;
      var hatAccent = stepIdx % 4 === 2 ? 0.26 : stepIdx % 2 === 1 ? 0.14 : 0.06;
      sig += hpNoise * Math.exp(-tStep * 75) * hatAccent;

      // 4. Rolling sub + saw bassline
      var bassFreq = bassNotes[barIdx % bassNotes.length];
      bassPhase += (2 * Math.PI * bassFreq) / sampleRate;
      if (bassPhase > 2 * Math.PI) bassPhase -= 2 * Math.PI;
      var sidechain = Math.min(1, tKick / 0.14);
      var sawBass = (bassPhase / Math.PI - 1) * 0.35 + Math.sin(bassPhase) * 0.55;
      sig += sawBass * sidechain * 0.32;

      // 5. Sweeping synth arpeggio (creates dramatic mid/high spectrum motion)
      var arpFreq = arpNotes[stepIdx % arpNotes.length] * (barIdx % 2 === 1 ? 1.5 : 1);
      arpPhase += (2 * Math.PI * arpFreq) / sampleRate;
      if (arpPhase > 2 * Math.PI) arpPhase -= 2 * Math.PI;
      var arpEnv = Math.exp(-tStep * 14) * (0.4 + 0.6 * (0.5 + 0.5 * Math.sin(t * 0.8)));
      var arpWave =
        Math.sin(arpPhase) * 0.55 +
        Math.sin(arpPhase * 2) * 0.25 +
        Math.sin(arpPhase * 3) * 0.12;
      sig += arpWave * arpEnv * 0.32;

      // Soft clip
      samples[i] = Math.tanh(sig * 0.95);
    }

    return {
      samples: samples,
      sampleRate: sampleRate,
      durationSec: durationSec,
    };
  }

  /**
   * Encode mono Float32Array PCM samples as a 16-bit WAV Blob.
   */
  function encodeWavBlob(samples, sampleRate) {
    var numSamples = samples.length;
    var buffer = new ArrayBuffer(44 + numSamples * 2);
    var view = new DataView(buffer);

    function writeStr(offset, str) {
      for (var i = 0; i < str.length; i++) {
        view.setUint8(offset + i, str.charCodeAt(i));
      }
    }

    writeStr(0, "RIFF");
    view.setUint32(4, 36 + numSamples * 2, true);
    writeStr(8, "WAVE");
    writeStr(12, "fmt ");
    view.setUint32(16, 16, true); // PCM chunk size
    view.setUint16(20, 1, true); // PCM format
    view.setUint16(22, 1, true); // mono
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true); // byte rate
    view.setUint16(32, 2, true); // block align
    view.setUint16(34, 16, true); // bits per sample
    writeStr(36, "data");
    view.setUint32(40, numSamples * 2, true);

    var offset = 44;
    for (var i = 0; i < numSamples; i++) {
      var s = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      offset += 2;
    }

    return new Blob([buffer], { type: "audio/wav" });
  }

  return {
    DEFAULT_ANALYSIS_OPTIONS: DEFAULT_ANALYSIS_OPTIONS,
    radix2FFT: radix2FFT,
    mixToMono: mixToMono,
    analyzeAudioSamples: analyzeAudioSamples,
    synthesizeDemoPCM: synthesizeDemoPCM,
    encodeWavBlob: encodeWavBlob,
  };
});
