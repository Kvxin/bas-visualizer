/**
 * Browser application wiring:
 * Web Audio decode / demo synthesis -> BasAudioAnalyzer -> BasSpectrumGenerator -> BasDanmaku preview
 */
(function () {
  "use strict";

  var audioPlayer = document.getElementById("audioPlayer");
  var basContainer = document.getElementById("basContainer");
  var stageEmpty = document.getElementById("stageEmpty");
  var stageGrid = document.getElementById("stageGrid");

  var audioFileInput = document.getElementById("audioFileInput");
  var loadDemoBtn = document.getElementById("loadDemoBtn");
  var regenerateBtn = document.getElementById("regenerateBtn");
  var exportAllTxtTopBtn = document.getElementById("exportAllTxtTopBtn");
  var playPauseBtn = document.getElementById("playPauseBtn");
  var seekSlider = document.getElementById("seekSlider");
  var volumeSlider = document.getElementById("volumeSlider");
  var showGridToggle = document.getElementById("showGridToggle");

  var trackNameBadge = document.getElementById("trackNameBadge");
  var activeChunkBadge = document.getElementById("activeChunkBadge");
  var timeHudBadge = document.getElementById("timeHudBadge");
  var timelineStrip = document.getElementById("timelineStrip");
  var timelineLegend = document.getElementById("timelineLegend");

  var effectSelect = document.getElementById("effectSelect");
  var sharedStageHeightRow = document.getElementById("sharedStageHeightRow");
  var barExtraPanel = document.getElementById("barExtraPanel");
  var polarExtraPanel = document.getElementById("polarExtraPanel");
  var overlayBeatRow = document.getElementById("overlayBeatRow");
  var beatStrokeExtraPanel = document.getElementById("beatStrokeExtraPanel");

  var modeSelect = document.getElementById("modeSelect");
  var layoutSelect = document.getElementById("layoutSelect");
  var bandsInput = document.getElementById("bandsInput");
  var bandsNum = document.getElementById("bandsNum");
  var fpsInput = document.getElementById("fpsInput");
  var fpsNum = document.getElementById("fpsNum");
  var areaWidthInput = document.getElementById("areaWidthInput");
  var areaWidthNum = document.getElementById("areaWidthNum");
  var areaLeftInput = document.getElementById("areaLeftInput");
  var areaLeftNum = document.getElementById("areaLeftNum");
  var autoCenterXInput = document.getElementById("autoCenterXInput");
  var maxHeightInput = document.getElementById("maxHeightInput");
  var maxHeightNum = document.getElementById("maxHeightNum");
  var baseYInput = document.getElementById("baseYInput");
  var baseYNum = document.getElementById("baseYNum");
  var barWidthRatioInput = document.getElementById("barWidthRatioInput");
  var barWidthRatioNum = document.getElementById("barWidthRatioNum");
  var attackInput = document.getElementById("attackInput");
  var releaseInput = document.getElementById("releaseInput");
  var thinInput = document.getElementById("thinInput");
  var thinNum = document.getElementById("thinNum");
  var alphaInput = document.getElementById("alphaInput");
  var alphaNum = document.getElementById("alphaNum");
  var colorStartInput = document.getElementById("colorStartInput");
  var colorEndInput = document.getElementById("colorEndInput");
  var ledExtraRow = document.getElementById("ledExtraRow");
  var ledRowsInput = document.getElementById("ledRowsInput");
  var peakHoldInput = document.getElementById("peakHoldInput");

  var polarStyleSelect = document.getElementById("polarStyleSelect");
  var polarInnerInput = document.getElementById("polarInnerInput");
  var polarInnerNum = document.getElementById("polarInnerNum");
  var polarRayInput = document.getElementById("polarRayInput");
  var polarRayNum = document.getElementById("polarRayNum");
  var polarCxInput = document.getElementById("polarCxInput");
  var polarCxNum = document.getElementById("polarCxNum");
  var polarCyInput = document.getElementById("polarCyInput");
  var polarCyNum = document.getElementById("polarCyNum");
  var polarRotInput = document.getElementById("polarRotInput");
  var polarRotNum = document.getElementById("polarRotNum");
  var polarSymmetricInput = document.getElementById("polarSymmetricInput");
  var polarBassRingInput = document.getElementById("polarBassRingInput");

  var overlayBeatStrokeInput = document.getElementById("overlayBeatStrokeInput");
  var strokeStyleSelect = document.getElementById("strokeStyleSelect");
  var beatSensInput = document.getElementById("beatSensInput");
  var beatSensNum = document.getElementById("beatSensNum");
  var beatGapInput = document.getElementById("beatGapInput");
  var beatGapNum = document.getElementById("beatGapNum");
  var strokeWidthInput = document.getElementById("strokeWidthInput");
  var strokeWidthNum = document.getElementById("strokeWidthNum");
  var strokeDurInput = document.getElementById("strokeDurInput");
  var strokeDurNum = document.getElementById("strokeDurNum");

  var splitModeSelect = document.getElementById("splitModeSelect");
  var maxCharsField = document.getElementById("maxCharsField");
  var maxCharsInput = document.getElementById("maxCharsInput");
  var maxCharsNum = document.getElementById("maxCharsNum");
  var chunkDurField = document.getElementById("chunkDurField");
  var chunkDurInput = document.getElementById("chunkDurInput");
  var chunkDurNum = document.getElementById("chunkDurNum");
  var overlapInput = document.getElementById("overlapInput");
  var overlapNum = document.getElementById("overlapNum");
  var smartSnapInput = document.getElementById("smartSnapInput");

  var statChunks = document.getElementById("statChunks");
  var statMaxChars = document.getElementById("statMaxChars");
  var statTotalChars = document.getElementById("statTotalChars");
  var statStatus = document.getElementById("statStatus");
  var chunkListEl = document.getElementById("chunkList");
  var codePreview = document.getElementById("codePreview");
  var selectedChunkTitle = document.getElementById("selectedChunkTitle");
  var exportTxtBtn = document.getElementById("exportTxtBtn");
  var copyAllTxtBtn = document.getElementById("copyAllTxtBtn");
  var exportSegmentedTxtBtn = document.getElementById("exportSegmentedTxtBtn");
  var exportJsonBtn = document.getElementById("exportJsonBtn");

  var state = {
    trackName: "",
    pcm: null,
    sampleRate: 44100,
    durationSec: 0,
    audioUrl: null,
    analysis: null,
    result: null,
    selectedChunkIdx: 0,
    bas: null,
    basGenerationId: 0,
    isSeekingSlider: false,
    rafId: 0,
  };

  function updateRangeProgressFallback(input) {
    if (!CSS.supports("accent-color", "auto")) {
      var min = parseFloat(input.min || "0");
      var max = parseFloat(input.max || "100");
      var val = parseFloat(input.value || "0");
      var pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
      input.style.setProperty("--progress", pct + "%");
    }
  }

  function formatTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) sec = 0;
    var mins = Math.floor(sec / 60);
    var secs = sec - mins * 60;
    return (
      String(mins).padStart(2, "0") +
      ":" +
      (secs < 10 ? "0" : "") +
      secs.toFixed(2)
    );
  }

  function readNum(numEl, fallback, minValid) {
    var v = parseFloat(numEl.value);
    if (!Number.isFinite(v)) return fallback;
    if (minValid !== undefined && v < minValid) return minValid;
    return v;
  }

  function applyAutoCenterX() {
    if (!autoCenterXInput.checked) return;
    var w = readNum(areaWidthNum, 80, 1);
    var left = Math.round(((100 - w) / 2) * 100) / 100;
    areaLeftNum.value = String(left);
    var sMin = parseFloat(areaLeftInput.min);
    var sMax = parseFloat(areaLeftInput.max);
    areaLeftInput.value = String(Math.max(sMin, Math.min(sMax, left)));
    updateRangeProgressFallback(areaLeftInput);
  }

  function readUiConfig() {
    var widthRatio = readNum(barWidthRatioNum, 72, 5) / 100;
    var layout = layoutSelect.value;
    var areaWidth = readNum(areaWidthNum, 80, 1);
    var areaLeft = autoCenterXInput.checked
      ? Math.round(((100 - areaWidth) / 2) * 100) / 100
      : readNum(areaLeftNum, 10);
    return {
      effect: effectSelect.value,
      barMode: modeSelect.value,
      mode: modeSelect.value,
      layout: layout,
      bands: Math.round(readNum(bandsNum, 24, 4)),
      fps: Math.round(readNum(fpsNum, 10, 2)),
      areaWidth: areaWidth,
      areaLeft: areaLeft,
      maxHeight: readNum(maxHeightNum, 42, 1),
      baseY: readNum(baseYNum, 88),
      barGapRatio: Math.max(0.01, 1 - Math.min(1, widthRatio)),
      attack: parseFloat(attackInput.value),
      release: parseFloat(releaseInput.value),
      thinEpsilon: readNum(thinNum, 0.12, 0),
      barAlpha: Math.max(0.01, Math.min(1, readNum(alphaNum, 1, 0.01))),
      colorStart: colorStartInput.value,
      colorEnd: colorEndInput.value,
      ledRows: parseInt(ledRowsInput.value, 10),
      peakHold: peakHoldInput.checked,
      polarStyle: polarStyleSelect.value,
      polarInnerRadius: readNum(polarInnerNum, 15, 0),
      polarMaxRay: readNum(polarRayNum, 24, 1),
      polarCenterX: readNum(polarCxNum, 50),
      polarCenterY: readNum(polarCyNum, 50),
      polarRotationOffset: readNum(polarRotNum, 0),
      polarSymmetric: polarSymmetricInput.checked,
      polarBassRing: polarBassRingInput.checked,
      overlayBeatStroke: overlayBeatStrokeInput.checked,
      strokeStyle: strokeStyleSelect.value,
      beatSensitivity: readNum(beatSensNum, 1.32, 1.02),
      minBeatGapMs: Math.round(readNum(beatGapNum, 380, 100)),
      strokeBorderWidth: readNum(strokeWidthNum, 3.5, 0.5),
      strokeDurationMs: Math.round(readNum(strokeDurNum, 950, 100)),
      splitMode: splitModeSelect.value,
      maxChars: Math.round(readNum(maxCharsNum, 15000, 500)),
      chunkDurationSec: readNum(chunkDurNum, 3, 0.5),
      overlapMs: Math.round(readNum(overlapNum, 35, 0)),
      smartSnap: smartSnapInput.checked,
    };
  }

  function syncLabels() {
    document.getElementById("attackVal").textContent = parseFloat(attackInput.value).toFixed(2);
    document.getElementById("releaseVal").textContent = parseFloat(releaseInput.value).toFixed(2);
    document.getElementById("ledRowsVal").textContent = ledRowsInput.value;

    var eff = effectSelect.value;
    barExtraPanel.hidden = eff !== "bar";
    polarExtraPanel.hidden = eff !== "polar";
    sharedStageHeightRow.hidden = eff !== "bar";
    ledExtraRow.hidden = eff !== "bar" || modeSelect.value !== "led";
    overlayBeatRow.hidden = eff === "beat_stroke";
    beatStrokeExtraPanel.hidden = eff !== "beat_stroke" && !overlayBeatStrokeInput.checked;

    var isMaxChars = splitModeSelect.value === "maxChars";
    maxCharsField.hidden = !isMaxChars;
    chunkDurField.hidden = isMaxChars;
  }

  var supportsInlineWorker = (function () {
    if (typeof Worker === "undefined") return false;
    if (window.location && window.location.protocol === "file:") return false;
    try {
      var testBlob = new Blob([""], { type: "application/javascript" });
      var testUrl = URL.createObjectURL(testBlob);
      var testWorker = new Worker(testUrl);
      testWorker.terminate();
      URL.revokeObjectURL(testUrl);
      return true;
    } catch (e) {
      return false;
    }
  })();

  function createBasInstance() {
    if (state.bas) {
      state.bas.pause();
      state.bas.clear();
    }
    basContainer.innerHTML = "";
    state.bas = new window.BasDanmaku(
      {
        container: basContainer,
        easing: "linear",
        visible: true,
        timeSyncFunc: function () {
          return (audioPlayer.currentTime || 0) * 1000;
        },
      },
      {
        seek: function (sec) {
          audioPlayer.currentTime = sec;
        },
        pause: function () {
          audioPlayer.pause();
        },
      }
    );
    if (!supportsInlineWorker) {
      state.bas.workerDisabled = true;
    }
    state.bas.init();
    state.bas.resize(1920, 1080);
  }

  function addChunkSequential(bas, chunk) {
    return new Promise(function (resolve, reject) {
      bas.add({
        dm: {
          dmid: chunk.dmid,
          stime: chunk.stime,
          text: chunk.code,
        },
        noRefresh: true,
        success: function () {
          resolve();
        },
        error: function (err) {
          reject(new Error(err || "BAS parse failed for " + chunk.dmid));
        },
      });
    });
  }

  async function rebuildSpectrumAndLoad() {
    if (!state.pcm) return;

    var genId = ++state.basGenerationId;
    var cfg = readUiConfig();

    stageEmpty.classList.remove("hidden");
    stageEmpty.textContent = "正在分析频谱并编译无缝分段 BAS 弹幕…";

    state.analysis = window.BasAudioAnalyzer.analyzeAudioSamples(
      state.pcm,
      state.sampleRate,
      {
        bands: cfg.bands,
        fps: cfg.fps,
        attack: cfg.attack,
        release: cfg.release,
      }
    );

    state.result = window.BasVisualizerEngine.generateSegmentedBas(state.analysis, cfg);
    if (state.selectedChunkIdx >= state.result.chunks.length) {
      state.selectedChunkIdx = Math.max(0, state.result.chunks.length - 1);
    }

    renderStatsAndLists();
    renderTimelineStrip();
    showSelectedChunkCode();

    var hasChunks = state.result.chunks.length > 0;
    exportAllTxtTopBtn.disabled = !hasChunks;
    exportTxtBtn.disabled = !hasChunks;
    copyAllTxtBtn.disabled = !hasChunks;
    exportSegmentedTxtBtn.disabled = !hasChunks;
    exportJsonBtn.disabled = !hasChunks;

    createBasInstance();
    var chunks = state.result.chunks;

    for (var i = 0; i < chunks.length; i++) {
      if (genId !== state.basGenerationId) return;
      stageEmpty.textContent =
        "正在装载分段 BAS 弹幕 (" + (i + 1) + "/" + chunks.length + ")…";
      if (state.bas.workerDisabled && i % 4 === 0) {
        await new Promise(function (resolve) {
          setTimeout(resolve, 0);
        });
        if (genId !== state.basGenerationId) return;
      }
      await addChunkSequential(state.bas, chunks[i]);
    }

    if (genId !== state.basGenerationId) return;
    stageEmpty.classList.add("hidden");

    var tSec = Math.max(0.001, audioPlayer.currentTime || 0);
    state.bas.seek(tSec);
    if (!audioPlayer.paused) {
      state.bas.play();
    }
    updateHud();
  }

  function renderStatsAndLists() {
    if (!state.result) return;
    var stats = state.result.stats;
    var chunks = state.result.chunks;

    statChunks.textContent = String(stats.chunkCount);
    statMaxChars.textContent = stats.maxChunkChars.toLocaleString() + " 字符";
    statTotalChars.textContent = stats.totalChars.toLocaleString() + " 字符";

    if (state.result.config.splitMode === "maxChars") {
      statStatus.textContent = stats.withinLimit ? "全部达标" : "单帧超限，请减少频段";
      statStatus.className = stats.withinLimit ? "ok" : "warn";
    } else {
      statStatus.textContent = "按时长切分";
      statStatus.className = "ok";
    }

    chunkListEl.innerHTML = "";
    for (var i = 0; i < chunks.length; i++) {
      (function (idx, c) {
        var row = document.createElement("div");
        row.className = "chunk-row" + (idx === state.selectedChunkIdx ? " is-selected" : "");
        row.dataset.index = String(idx);

        var meta = document.createElement("div");
        meta.className = "chunk-meta";
        var title = document.createElement("strong");
        title.textContent =
          "#" + (idx + 1) + "  " + c.startMs + "ms - " + c.endMs + "ms";
        var sub = document.createElement("span");
        sub.textContent =
          c.charCount.toLocaleString() +
          " 字符 · 时长 " +
          (c.endMs - c.startMs) +
          "ms" +
          (c.overlapMs > 0 ? " + " + c.overlapMs + "ms 重叠" : "");
        meta.appendChild(title);
        meta.appendChild(sub);

        var actions = document.createElement("div");
        actions.className = "chunk-row-actions";

        if (idx > 0) {
          var seamBtn = document.createElement("button");
          seamBtn.type = "button";
          seamBtn.className = "btn btn-secondary btn-sm";
          seamBtn.textContent = "看接缝";
          seamBtn.title = "跳转到第 " + idx + " 与第 " + (idx + 1) + " 条弹幕交界前 1.5s";
          seamBtn.addEventListener("click", function (ev) {
            ev.stopPropagation();
            jumpToSeam(c.stime);
          });
          actions.appendChild(seamBtn);
        }

        var copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "btn btn-secondary btn-sm";
        copyBtn.textContent = "复制";
        copyBtn.addEventListener("click", function (ev) {
          ev.stopPropagation();
          copyText(c.code, copyBtn);
        });
        actions.appendChild(copyBtn);

        row.addEventListener("click", function () {
          state.selectedChunkIdx = idx;
          showSelectedChunkCode();
          highlightActiveAndSelected();
        });

        row.appendChild(meta);
        row.appendChild(actions);
        chunkListEl.appendChild(row);
      })(i, chunks[i]);
    }
  }

  function renderTimelineStrip() {
    if (!state.result) return;
    var chunks = state.result.chunks;
    var totalMs = Math.max(1, state.result.stats.durationMs);

    timelineStrip.innerHTML = "";
    for (var i = 0; i < chunks.length; i++) {
      (function (idx, c) {
        var widthPct = ((c.endMs - c.startMs) / totalMs) * 100;
        var seg = document.createElement("button");
        seg.type = "button";
        seg.className = "timeline-segment" + (idx === state.selectedChunkIdx ? " is-selected" : "");
        seg.style.width = widthPct.toFixed(3) + "%";
        seg.dataset.index = String(idx);
        seg.textContent = "#" + (idx + 1);
        seg.title =
          "分段 #" +
          (idx + 1) +
          " (" +
          c.startMs +
          "ms - " +
          c.endMs +
          "ms) · " +
          c.charCount +
          " 字符";

        seg.addEventListener("click", function () {
          state.selectedChunkIdx = idx;
          showSelectedChunkCode();
          if (idx > 0) {
            jumpToSeam(c.stime);
          } else {
            seekAudioAndBas(0);
          }
        });
        timelineStrip.appendChild(seg);
      })(i, chunks[i]);
    }

    timelineLegend.textContent =
      "共 " +
      chunks.length +
      " 段无缝接力弹幕 · 每段交界处保持严格状态连续与 " +
      state.result.config.overlapMs +
      "ms 线性延拓防闪断";
  }

  function showSelectedChunkCode() {
    if (!state.result || !state.result.chunks.length) {
      codePreview.value = "";
      selectedChunkTitle.textContent = "-";
      return;
    }
    var c = state.result.chunks[state.selectedChunkIdx] || state.result.chunks[0];
    selectedChunkTitle.textContent =
      "#" +
      (c.index + 1) +
      " | stime=" +
      c.startMs +
      "ms | " +
      c.charCount.toLocaleString() +
      " 字符";
    codePreview.value = c.code;
  }

  function fallbackCopyText(text) {
    var ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    ta.style.top = "0";
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand("copy");
    } finally {
      ta.remove();
    }
  }

  function copyText(text, btn, doneLabel) {
    function markDone() {
      if (!btn) return;
      var prev = btn.textContent;
      btn.textContent = doneLabel || "已复制";
      setTimeout(function () {
        btn.textContent = prev;
      }, 1400);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(markDone, function () {
        fallbackCopyText(text);
        markDone();
      });
    } else {
      fallbackCopyText(text);
      markDone();
    }
  }

  function seekAudioAndBas(targetSec) {
    var clamped = Math.max(0, Math.min(state.durationSec || 0, targetSec));
    audioPlayer.currentTime = clamped;
    seekSlider.value = String(clamped);
    updateRangeProgressFallback(seekSlider);
    if (state.bas) {
      state.bas.seek(Math.max(0.001, clamped));
      if (!audioPlayer.paused) {
        state.bas.play();
      }
    }
    updateHud();
  }

  function jumpToSeam(seamSec) {
    var target = Math.max(0, seamSec - 1.5);
    seekAudioAndBas(target);
    if (audioPlayer.paused) {
      audioPlayer.play().catch(function () {});
    }
  }

  function findActiveChunksAt(tSec) {
    if (!state.result) return [];
    var active = [];
    var chunks = state.result.chunks;
    for (var i = 0; i < chunks.length; i++) {
      var c = chunks[i];
      var endSec = c.stime + c.durationMs / 1000;
      if (tSec >= c.stime - 0.001 && tSec <= endSec) {
        active.push(i);
      }
    }
    return active;
  }

  function highlightActiveAndSelected() {
    var tSec = audioPlayer.currentTime || 0;
    var activeSet = findActiveChunksAt(tSec);

    var segs = timelineStrip.querySelectorAll(".timeline-segment");
    for (var i = 0; i < segs.length; i++) {
      var idx = parseInt(segs[i].dataset.index, 10);
      segs[i].classList.toggle("is-active", activeSet.indexOf(idx) !== -1);
      segs[i].classList.toggle("is-selected", idx === state.selectedChunkIdx);
    }

    var rows = chunkListEl.querySelectorAll(".chunk-row");
    for (var j = 0; j < rows.length; j++) {
      var rIdx = parseInt(rows[j].dataset.index, 10);
      rows[j].classList.toggle("is-active", activeSet.indexOf(rIdx) !== -1);
      rows[j].classList.toggle("is-selected", rIdx === state.selectedChunkIdx);
    }

    if (activeSet.length > 0) {
      activeChunkBadge.textContent =
        "当前弹幕: " +
        activeSet
          .map(function (n) {
            return "#" + (n + 1);
          })
          .join(" + ");
    } else {
      activeChunkBadge.textContent = "当前弹幕: -";
    }
  }

  function updateHud() {
    var cur = audioPlayer.currentTime || 0;
    var total = state.durationSec || 0;
    timeHudBadge.textContent = formatTime(cur) + " / " + formatTime(total);
    if (!state.isSeekingSlider) {
      seekSlider.value = String(cur);
      updateRangeProgressFallback(seekSlider);
    }
    highlightActiveAndSelected();
  }

  function startHudLoop() {
    cancelAnimationFrame(state.rafId);
    function tick() {
      updateHud();
      if (!audioPlayer.paused) {
        state.rafId = requestAnimationFrame(tick);
      }
    }
    state.rafId = requestAnimationFrame(tick);
  }

  function loadAudioSource(pcm, sampleRate, label) {
    if (state.audioUrl) {
      URL.revokeObjectURL(state.audioUrl);
      state.audioUrl = null;
    }
    state.pcm = pcm;
    state.sampleRate = sampleRate;
    state.durationSec = pcm.length / sampleRate;
    state.trackName = label;

    var wavBlob = window.BasAudioAnalyzer.encodeWavBlob(pcm, sampleRate);
    state.audioUrl = URL.createObjectURL(wavBlob);
    audioPlayer.src = state.audioUrl;
    audioPlayer.volume = parseFloat(volumeSlider.value);

    seekSlider.max = String(state.durationSec);
    seekSlider.value = "0";
    updateRangeProgressFallback(seekSlider);
    trackNameBadge.textContent = label;
    playPauseBtn.disabled = false;
    playPauseBtn.textContent = "播放";

    rebuildSpectrumAndLoad();
  }

  async function loadDemoAudio() {
    stageEmpty.classList.remove("hidden");
    stageEmpty.textContent = "正在合成内置 128 BPM 演示电音…";
    var demo = window.BasAudioAnalyzer.synthesizeDemoPCM(44100, 12);
    loadAudioSource(demo.samples, demo.sampleRate, "内置演示电音 (128 BPM · 12s)");
  }

  async function handleFileSelect(file) {
    if (!file) return;
    stageEmpty.classList.remove("hidden");
    stageEmpty.textContent = "正在解码音频文件 " + file.name + " …";

    var AudioCtx = window.AudioContext || window.webkitAudioContext;
    var ctx = new AudioCtx();
    try {
      var arrayBuffer = await file.arrayBuffer();
      var audioBuffer = await ctx.decodeAudioData(arrayBuffer);
      var mono = window.BasAudioAnalyzer.mixToMono(audioBuffer);
      loadAudioSource(mono, audioBuffer.sampleRate, file.name);
    } finally {
      if (ctx.close) ctx.close().catch(function () {});
    }
  }

  function downloadBlob(filename, blob) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 1000);
  }

  function downloadTextFile(filename, content, mimeType) {
    var blob = new Blob([content], { type: mimeType });
    downloadBlob(filename, blob);
  }

  // Event bindings
  audioFileInput.addEventListener("change", function (ev) {
    var file = ev.target.files && ev.target.files[0];
    if (file) {
      handleFileSelect(file).catch(function (err) {
        stageEmpty.classList.remove("hidden");
        stageEmpty.textContent = "音频解码失败: " + err.message;
      });
    }
  });

  loadDemoBtn.addEventListener("click", function () {
    audioPlayer.pause();
    loadDemoAudio();
  });

  regenerateBtn.addEventListener("click", function () {
    rebuildSpectrumAndLoad();
  });

  playPauseBtn.addEventListener("click", function () {
    if (audioPlayer.paused) {
      audioPlayer.play().catch(function () {});
    } else {
      audioPlayer.pause();
    }
  });

  audioPlayer.addEventListener("play", function () {
    playPauseBtn.textContent = "暂停";
    if (state.bas) {
      state.bas.seek(Math.max(0.001, audioPlayer.currentTime || 0));
      state.bas.play();
    }
    startHudLoop();
  });

  audioPlayer.addEventListener("pause", function () {
    playPauseBtn.textContent = "播放";
    if (state.bas) state.bas.pause();
    cancelAnimationFrame(state.rafId);
    updateHud();
  });

  audioPlayer.addEventListener("ended", function () {
    playPauseBtn.textContent = "播放";
    if (state.bas) state.bas.pause();
    cancelAnimationFrame(state.rafId);
    updateHud();
  });

  audioPlayer.addEventListener("seeked", function () {
    if (state.bas) {
      state.bas.seek(Math.max(0.001, audioPlayer.currentTime || 0));
      if (!audioPlayer.paused) state.bas.play();
    }
    updateHud();
  });

  seekSlider.addEventListener("input", function () {
    state.isSeekingSlider = true;
    updateRangeProgressFallback(seekSlider);
    var t = parseFloat(seekSlider.value);
    timeHudBadge.textContent = formatTime(t) + " / " + formatTime(state.durationSec || 0);
  });

  seekSlider.addEventListener("change", function () {
    state.isSeekingSlider = false;
    seekAudioAndBas(parseFloat(seekSlider.value));
  });

  volumeSlider.addEventListener("input", function () {
    audioPlayer.volume = parseFloat(volumeSlider.value);
    updateRangeProgressFallback(volumeSlider);
  });

  showGridToggle.addEventListener("change", function () {
    stageGrid.classList.toggle("hidden", !showGridToggle.checked);
  });

  effectSelect.addEventListener("change", function () {
    if (effectSelect.value === "bar") {
      var defY = layoutSelect.value === "mirror" ? "50" : "88";
      baseYNum.value = defY;
      baseYInput.value = defY;
      updateRangeProgressFallback(baseYInput);
    }
    syncLabels();
    rebuildSpectrumAndLoad();
  });

  layoutSelect.addEventListener("change", function () {
    // Provide comfortable default baseline Y when switching between bottom and mirror
    var defY = layoutSelect.value === "mirror" ? "50" : "88";
    baseYNum.value = defY;
    baseYInput.value = defY;
    updateRangeProgressFallback(baseYInput);
    syncLabels();
    rebuildSpectrumAndLoad();
  });

  autoCenterXInput.addEventListener("change", function () {
    applyAutoCenterX();
    syncLabels();
    rebuildSpectrumAndLoad();
  });

  var liveControls = [
    modeSelect,
    polarStyleSelect,
    polarSymmetricInput,
    polarBassRingInput,
    overlayBeatStrokeInput,
    strokeStyleSelect,
    splitModeSelect,
    peakHoldInput,
    smartSnapInput,
    colorStartInput,
    colorEndInput,
  ];
  liveControls.forEach(function (el) {
    el.addEventListener("change", function () {
      syncLabels();
      rebuildSpectrumAndLoad();
    });
  });

  var plainSliders = [attackInput, releaseInput, ledRowsInput];
  plainSliders.forEach(function (el) {
    el.addEventListener("input", function () {
      syncLabels();
      updateRangeProgressFallback(el);
    });
    el.addEventListener("change", function () {
      syncLabels();
      rebuildSpectrumAndLoad();
    });
  });

  function bindSliderAndNumber(sliderEl, numEl, minValid, onLive) {
    sliderEl.addEventListener("input", function () {
      numEl.value = sliderEl.value;
      updateRangeProgressFallback(sliderEl);
      if (onLive) onLive();
      syncLabels();
    });
    sliderEl.addEventListener("change", function () {
      numEl.value = sliderEl.value;
      if (onLive) onLive();
      syncLabels();
      rebuildSpectrumAndLoad();
    });

    numEl.addEventListener("input", function () {
      var v = parseFloat(numEl.value);
      if (!Number.isFinite(v)) return;
      var sMin = parseFloat(sliderEl.min);
      var sMax = parseFloat(sliderEl.max);
      sliderEl.value = String(Math.max(sMin, Math.min(sMax, v)));
      updateRangeProgressFallback(sliderEl);
      if (onLive) onLive();
      syncLabels();
    });
    numEl.addEventListener("change", function () {
      var v = parseFloat(numEl.value);
      if (!Number.isFinite(v)) {
        numEl.value = sliderEl.value;
        return;
      }
      if (minValid !== undefined && v < minValid) {
        v = minValid;
        numEl.value = String(v);
      }
      var sMin = parseFloat(sliderEl.min);
      var sMax = parseFloat(sliderEl.max);
      sliderEl.value = String(Math.max(sMin, Math.min(sMax, v)));
      updateRangeProgressFallback(sliderEl);
      if (onLive) onLive();
      syncLabels();
      rebuildSpectrumAndLoad();
    });
  }

  bindSliderAndNumber(bandsInput, bandsNum, 4);
  bindSliderAndNumber(fpsInput, fpsNum, 2);
  bindSliderAndNumber(areaWidthInput, areaWidthNum, 1, applyAutoCenterX);
  bindSliderAndNumber(areaLeftInput, areaLeftNum, undefined, function () {
    autoCenterXInput.checked = false;
  });
  bindSliderAndNumber(maxHeightInput, maxHeightNum, 1);
  bindSliderAndNumber(baseYInput, baseYNum, undefined);
  bindSliderAndNumber(barWidthRatioInput, barWidthRatioNum, 5);
  bindSliderAndNumber(thinInput, thinNum, 0);
  bindSliderAndNumber(alphaInput, alphaNum, 0.01);
  bindSliderAndNumber(polarInnerInput, polarInnerNum, 0);
  bindSliderAndNumber(polarRayInput, polarRayNum, 1);
  bindSliderAndNumber(polarCxInput, polarCxNum, undefined);
  bindSliderAndNumber(polarCyInput, polarCyNum, undefined);
  bindSliderAndNumber(polarRotInput, polarRotNum, undefined);
  bindSliderAndNumber(beatSensInput, beatSensNum, 1.02);
  bindSliderAndNumber(beatGapInput, beatGapNum, 100);
  bindSliderAndNumber(strokeWidthInput, strokeWidthNum, 0.5);
  bindSliderAndNumber(strokeDurInput, strokeDurNum, 100);
  bindSliderAndNumber(maxCharsInput, maxCharsNum, 500);
  bindSliderAndNumber(chunkDurInput, chunkDurNum, 0.5);
  bindSliderAndNumber(overlapInput, overlapNum, 0);

  function buildExportFilename(suffix) {
    var safeTrack = (state.trackName || "bas")
      .replace(/[\\/:*?"<>|\s]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 40) || "bas";
    var effectId = state.result.config.effect || "bar";
    return safeTrack + "-" + effectId + "-" + suffix;
  }

  function exportAllAsCleanSingleTxt() {
    if (!state.analysis || !state.result) return;
    var full = window.BasVisualizerEngine.compileFullTrackBas(
      state.analysis,
      state.result.config
    );
    downloadTextFile(
      buildExportFilename("clean-full.txt"),
      full.code,
      "text/plain;charset=utf-8"
    );
  }

  exportAllTxtTopBtn.addEventListener("click", exportAllAsCleanSingleTxt);
  exportTxtBtn.addEventListener("click", exportAllAsCleanSingleTxt);

  exportSegmentedTxtBtn.addEventListener("click", function () {
    if (!state.result) return;
    var files = window.BasVisualizerEngine.buildSegmentFiles(state.result);
    var zipBlob = window.BasZipWriter.createZipBlob(files);
    downloadBlob(buildExportFilename("segments.zip"), zipBlob);
  });

  copyAllTxtBtn.addEventListener("click", function () {
    if (!state.analysis || !state.result) return;
    var full = window.BasVisualizerEngine.compileFullTrackBas(
      state.analysis,
      state.result.config
    );
    copyText(
      full.code,
      copyAllTxtBtn,
      "已复制纯净 BAS (" + full.charCount + " 字符)"
    );
  });

  exportJsonBtn.addEventListener("click", function () {
    if (!state.result) return;
    var payload = {
      trackName: state.trackName,
      generatedAt: new Date().toISOString(),
      timeUnit: "ms",
      config: state.result.config,
      stats: state.result.stats,
      danmakus: state.result.chunks.map(function (c) {
        return {
          index: c.index + 1,
          dmid: c.dmid,
          stime: c.startMs,
          progress: c.startMs,
          startMs: c.startMs,
          endMs: c.endMs,
          overlapMs: c.overlapMs,
          durationMs: c.durationMs,
          charCount: c.charCount,
          bas: c.code,
        };
      }),
    };
    downloadTextFile(
      buildExportFilename("segments.json"),
      JSON.stringify(payload, null, 2),
      "application/json;charset=utf-8"
    );
  });

  window.addEventListener("resize", function () {
    if (state.bas) {
      state.bas.resize(1920, 1080);
    }
  });

  // Boot
  syncLabels();
  document.querySelectorAll('input[type="range"]').forEach(updateRangeProgressFallback);
  loadDemoAudio();
})();
