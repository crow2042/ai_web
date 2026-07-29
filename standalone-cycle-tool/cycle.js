(() => {
  const $ = (id) => document.getElementById(id);
  const IMAGE_PATTERN = /\.(png|jpg|jpeg|webp|bmp)$/i;
  const state = {
    sourceMode: "zip",
    sourceName: "",
    frames: [],
    cutEndIndex: -1,
    currentIndex: 0,
    removed: new Set(),
    analysis: null,
    playing: false,
    playTimer: null,
  };

  function setStatus(message, isError = false) {
    const node = $("cycleStatus");
    node.textContent = message || "";
    node.style.color = isError ? "#c93636" : "#77706a";
  }

  function naturalSort(list) {
    return [...list].sort((a, b) => String(a.name).localeCompare(String(b.name), "zh-Hans-CN", { numeric: true, sensitivity: "base" }));
  }

  function bytesLabel(size) {
    const num = Number(size || 0);
    if (num >= 1024 * 1024) return `${(num / (1024 * 1024)).toFixed(2)} MB`;
    if (num >= 1024) return `${(num / 1024).toFixed(2)} KB`;
    return `${num} B`;
  }

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function stopPlayback() {
    if (state.playTimer) clearInterval(state.playTimer);
    state.playTimer = null;
    state.playing = false;
    $("playBadge").textContent = "暂停";
    $("playPauseBtn").textContent = "播放";
  }

  function resetState() {
    stopPlayback();
    state.frames = [];
    state.cutEndIndex = -1;
    state.currentIndex = 0;
    state.removed = new Set();
    state.analysis = null;
    $("mainPreview").removeAttribute("src");
    $("firstFramePreview").removeAttribute("src");
    $("lastFramePreview").removeAttribute("src");
    $("frameBadge").textContent = "未分析";
    $("analysisSummary").textContent = "等待导入动作帧并开始分析";
    $("timelineStrip").innerHTML = "";
    $("cutFrameMetric").textContent = "-";
    $("similarityMetric").textContent = "-";
    $("outputFramesMetric").textContent = "-";
    $("removedFramesMetric").textContent = "0";
    $("firstFrameMeta").textContent = "首帧：-";
    $("lastFrameMeta").textContent = "尾帧：-";
    disableActions();
  }

  function disableActions() {
    $("analyzeBtn").disabled = state.frames.length < 3;
    $("prevFrameBtn").disabled = true;
    $("nextFrameBtn").disabled = true;
    $("playPauseBtn").disabled = true;
    $("setEndFrameBtn").disabled = true;
    $("removeFrameBtn").disabled = true;
    $("exportZipBtn").disabled = true;
    $("confirmTrimBtn").disabled = true;
    $("reAnalyzeBtn").disabled = true;
    $("restoreFrameBtn").disabled = true;
    $("restoreAllBtn").disabled = true;
    $("resetTrimBtn").disabled = true;
    $("selectPeakBtn").disabled = true;
  }

  function activeFrameIndices() {
    if (!state.frames.length || state.cutEndIndex < 0) return [];
    const indices = [];
    for (let i = 0; i <= state.cutEndIndex; i += 1) {
      if (!state.removed.has(i)) indices.push(i);
    }
    return indices;
  }

  function currentActivePosition() {
    const active = activeFrameIndices();
    return active.indexOf(state.currentIndex);
  }

  function updateActionStates() {
    const analyzed = state.cutEndIndex >= 0;
    const active = activeFrameIndices();
    const currentRemoved = state.removed.has(state.currentIndex);
    const canDelete = analyzed && active.length > 2 && !currentRemoved;
    const canRestoreCurrent = analyzed && currentRemoved && state.currentIndex <= state.cutEndIndex;
    $("analyzeBtn").disabled = state.frames.length < 3;
    $("prevFrameBtn").disabled = !analyzed || active.length < 2;
    $("nextFrameBtn").disabled = !analyzed || active.length < 2;
    $("playPauseBtn").disabled = !analyzed || active.length < 2;
    $("setEndFrameBtn").disabled = !analyzed || state.currentIndex === 0;
    $("removeFrameBtn").disabled = !canDelete;
    $("exportZipBtn").disabled = !analyzed || active.length < 2;
    $("confirmTrimBtn").disabled = !analyzed || active.length < 2;
    $("reAnalyzeBtn").disabled = state.frames.length < 3;
    $("restoreFrameBtn").disabled = !canRestoreCurrent;
    $("restoreAllBtn").disabled = state.removed.size === 0;
    $("resetTrimBtn").disabled = state.removed.size === 0;
    $("selectPeakBtn").disabled = !state.analysis;
  }

  async function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("读取图片失败"));
      reader.readAsDataURL(file);
    });
  }

  async function imageFromDataUrl(dataUrl) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("图片加载失败"));
      image.src = dataUrl;
    });
  }

  function compareCanvasSize(image, size = 96) {
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const ratio = Math.min(size / image.width, size / image.height);
    const width = Math.max(1, Math.round(image.width * ratio));
    const height = Math.max(1, Math.round(image.height * ratio));
    const x = Math.floor((size - width) / 2);
    const y = Math.floor((size - height) / 2);
    ctx.clearRect(0, 0, size, size);
    ctx.drawImage(image, x, y, width, height);
    return ctx.getImageData(0, 0, size, size).data;
  }

  function similarityScore(signatureA, signatureB) {
    let diff = 0;
    const max = signatureA.length * 255;
    for (let i = 0; i < signatureA.length; i += 4) {
      diff += Math.abs(signatureA[i] - signatureB[i]);
      diff += Math.abs(signatureA[i + 1] - signatureB[i + 1]);
      diff += Math.abs(signatureA[i + 2] - signatureB[i + 2]);
      diff += Math.abs(signatureA[i + 3] - signatureB[i + 3]) * 0.5;
    }
    return 1 - (diff / (max * 3.5));
  }

  function smoothScores(scores) {
    return scores.map((score, index) => {
      const prev = scores[index - 1] ?? score;
      const next = scores[index + 1] ?? score;
      return (prev + score + next) / 3;
    });
  }

  function averageRange(values, endExclusive) {
    const limit = Math.max(1, Math.min(endExclusive, values.length));
    let total = 0;
    for (let i = 0; i < limit; i += 1) total += values[i];
    return total / limit;
  }

  function findCyclePeak(scores, minLoopFrames, declineFrames) {
    const start = clamp(Number(minLoopFrames || 8), 1, Math.max(1, scores.length - 1));
    const declinesNeeded = clamp(Number(declineFrames || 2), 1, 8);
    const threshold = 0.62;
    const baseline = averageRange(scores, Math.min(start, 4));
    const departureThreshold = Math.min(0.82, baseline - 0.08);
    const recoveryDelta = 0.12;
    let bestIndex = start;
    let bestScore = scores[start] ?? -Infinity;
    let valleyIndex = start;
    let valleyScore = scores[start] ?? Infinity;
    let hasDeparted = false;

    for (let i = start; i < scores.length; i += 1) {
      const score = scores[i];
      if (score < valleyScore) {
        valleyScore = score;
        valleyIndex = i;
      }
      if (!hasDeparted && score <= departureThreshold) {
        hasDeparted = true;
      }
      if (score > bestScore) {
        bestScore = score;
        bestIndex = i;
      }
      let continuousDecline = true;
      for (let d = 1; d <= declinesNeeded; d += 1) {
        if (i + d >= scores.length) {
          continuousDecline = false;
          break;
        }
        if (!(scores[i + d] < scores[i + d - 1])) {
          continuousDecline = false;
          break;
        }
      }
      const risingBefore = i > start ? score >= scores[i - 1] : true;
      const recoveredEnough = score - valleyScore >= recoveryDelta;
      const awayFromValley = i - valleyIndex >= 2;
      if (hasDeparted && risingBefore && continuousDecline && score >= threshold && recoveredEnough && awayFromValley) {
        return {
          peakScore: score,
          peakIndex: i + 1,
          strategy: "depart-then-peak",
          valleyIndex,
          valleyScore,
        };
      }
    }

    return {
      peakScore: bestScore,
      peakIndex: bestIndex + 1,
      strategy: hasDeparted ? "global-best-after-departure" : "global-best",
      valleyIndex,
      valleyScore,
    };
  }

  async function createFrameRecord(fileLike, orderIndex) {
    const dataUrl = await fileToDataUrl(fileLike);
    const image = await imageFromDataUrl(dataUrl);
    return {
      id: crypto.randomUUID(),
      name: fileLike.name,
      file: fileLike,
      dataUrl,
      image,
      width: image.width,
      height: image.height,
      orderIndex,
      signature: compareCanvasSize(image),
    };
  }

  async function loadFrameFiles(files, sourceName) {
    resetState();
    const sorted = naturalSort(files.filter((file) => IMAGE_PATTERN.test(file.name || "")));
    if (!sorted.length) throw new Error("没有找到可用的图片帧。");
    setStatus("正在读取动作帧...", false);
    state.frames = [];
    for (let i = 0; i < sorted.length; i += 1) {
      const record = await createFrameRecord(sorted[i], i);
      state.frames.push(record);
    }
    state.sourceName = sourceName;
    $("importName").textContent = sourceName;
    $("importMeta").textContent = `${sorted.length} 张图片 · 首帧 ${state.frames[0].width} × ${state.frames[0].height}`;
    $("analysisSummary").textContent = "动作帧已导入，点击“自动分析循环”开始找终点。";
    setStatus("动作帧导入完成。", false);
    renderCurrentFrame(0);
    updateActionStates();
  }

  async function loadZip(file) {
    if (!window.JSZip) throw new Error("当前环境未加载 ZIP 处理库。");
    const zip = await JSZip.loadAsync(file);
    const tasks = [];
    zip.forEach((relativePath, entry) => {
      if (!entry.dir && IMAGE_PATTERN.test(relativePath)) {
        tasks.push(entry);
      }
    });
    if (!tasks.length) throw new Error("ZIP 中未找到可处理的图片帧。");
    const extracted = [];
    for (const entry of naturalSort(tasks.map((item) => ({ name: item.name, entry: item })))) {
      const blob = await entry.entry.async("blob");
      const fileLike = new File([blob], entry.name.split("/").pop(), { type: blob.type || "image/png" });
      extracted.push(fileLike);
    }
    await loadFrameFiles(extracted, file.name);
  }

  function renderTimeline() {
    const box = $("timelineStrip");
    box.innerHTML = "";
    if (!state.frames.length) return;
    for (let i = 0; i < state.frames.length; i += 1) {
      const frame = state.frames[i];
      const button = document.createElement("button");
      button.type = "button";
      button.className = `thumb${i === state.currentIndex ? " current" : ""}${state.removed.has(i) ? " removed" : ""}${i === state.cutEndIndex ? " cut-end" : ""}`;
      button.innerHTML = `<img src="${frame.dataUrl}" alt="${frame.name}" /><span>${i + 1}</span>`;
      button.addEventListener("click", () => renderCurrentFrame(i));
      box.appendChild(button);
    }
  }

  function renderCurrentFrame(index) {
    if (!state.frames.length) return;
    state.currentIndex = clamp(index, 0, state.frames.length - 1);
    const frame = state.frames[state.currentIndex];
    $("mainPreview").src = frame.dataUrl;
    const active = activeFrameIndices();
    const activePosition = currentActivePosition();
    $("frameBadge").textContent = state.cutEndIndex >= 0
      ? `当前帧 ${state.currentIndex + 1} / 截取终点 ${state.cutEndIndex + 1} / 输出序列 ${activePosition >= 0 ? activePosition + 1 : "已删除"}`
      : `当前帧 ${state.currentIndex + 1} / 未分析`;
    renderTimeline();
    renderCompare();
    updateActionStates();
  }

  function renderCompare() {
    const active = activeFrameIndices();
    if (!active.length) {
      $("firstFramePreview").removeAttribute("src");
      $("lastFramePreview").removeAttribute("src");
      $("firstFrameMeta").textContent = "首帧：-";
      $("lastFrameMeta").textContent = "尾帧：-";
      $("outputFramesMetric").textContent = "-";
      $("removedFramesMetric").textContent = `${state.removed.size}`;
      return;
    }
    const firstIndex = active[0];
    const lastIndex = active[active.length - 1];
    $("firstFramePreview").src = state.frames[firstIndex].dataUrl;
    $("lastFramePreview").src = state.frames[lastIndex].dataUrl;
    $("firstFrameMeta").textContent = `首帧：第 ${firstIndex + 1} 张`;
    $("lastFrameMeta").textContent = `尾帧：第 ${lastIndex + 1} 张`;
    $("outputFramesMetric").textContent = `${active.length} 帧`;
    $("removedFramesMetric").textContent = `${state.removed.size} 帧`;
  }

  function analyzeCycle() {
    if (state.frames.length < 3) {
      setStatus("至少需要 3 张图片才能分析循环。", true);
      return;
    }
    const base = state.frames[0].signature;
    const rawScores = [];
    for (let i = 1; i < state.frames.length; i += 1) {
      rawScores.push(similarityScore(base, state.frames[i].signature));
    }
    const scores = smoothScores(rawScores);
    const minLoopFrames = clamp(Number($("minLoopFrames").value || 8), 2, Math.max(2, state.frames.length - 1));
    const declineFrames = clamp(Number($("declineFrames").value || 2), 1, 8);
    const result = findCyclePeak(scores, minLoopFrames - 1, declineFrames);
    state.analysis = {
      scores,
      peakFrameIndex: result.peakIndex,
      peakScore: result.peakScore,
      strategy: result.strategy,
      valleyIndex: result.valleyIndex,
      valleyScore: result.valleyScore,
    };
    state.cutEndIndex = result.peakIndex;
    state.currentIndex = result.peakIndex;
    state.removed.clear();
    $("cutFrameMetric").textContent = `第 ${result.peakIndex + 1} 张`;
    $("similarityMetric").textContent = `${(result.peakScore * 100).toFixed(1)}%`;
    $("analysisSummary").textContent = `已分析出循环终点：第 ${result.peakIndex + 1} 张。请先预览动作和首尾一致性，再确认导出。`;
    const strategyLabel = result.strategy === "depart-then-peak"
      ? "先离开起始动作，再回取峰值"
      : (result.strategy === "global-best-after-departure" ? "已离开起始动作，取全局最优" : "全局最优");
    setStatus(`循环分析完成，当前策略：${strategyLabel}。`, false);
    renderCurrentFrame(state.currentIndex);
  }

  function nextActiveFrame(step) {
    const active = activeFrameIndices();
    if (active.length < 2) return;
    const current = currentActivePosition();
    if (current < 0) {
      renderCurrentFrame(active[0]);
      return;
    }
    const next = (current + step + active.length) % active.length;
    renderCurrentFrame(active[next]);
  }

  function togglePlayback() {
    const active = activeFrameIndices();
    if (active.length < 2) return;
    if (state.playing) {
      stopPlayback();
      return;
    }
    const fps = clamp(Number($("playbackFps").value || 8), 1, 24);
    state.playing = true;
    $("playBadge").textContent = `${fps} FPS`;
    $("playPauseBtn").textContent = "暂停";
    state.playTimer = setInterval(() => nextActiveFrame(1), Math.round(1000 / fps));
  }

  function setCurrentAsEndFrame() {
    if (!state.frames.length || state.currentIndex <= 0) return;
    state.cutEndIndex = state.currentIndex;
    for (const index of [...state.removed]) {
      if (index > state.cutEndIndex) state.removed.delete(index);
    }
    $("cutFrameMetric").textContent = `第 ${state.cutEndIndex + 1} 张`;
    setStatus(`已将第 ${state.cutEndIndex + 1} 张设为循环终点。`, false);
    renderCurrentFrame(state.currentIndex);
  }

  function removeCurrentFrame() {
    if (state.currentIndex < 0 || state.currentIndex > state.cutEndIndex) return;
    if (activeFrameIndices().length <= 2) {
      setStatus("至少需要保留 2 帧才能导出动作循环。", true);
      return;
    }
    state.removed.add(state.currentIndex);
    setStatus(`已删除第 ${state.currentIndex + 1} 张帧。`, false);
    nextActiveFrame(1);
    renderCompare();
  }

  function restoreCurrentFrame() {
    if (!state.removed.has(state.currentIndex)) return;
    state.removed.delete(state.currentIndex);
    setStatus(`已恢复第 ${state.currentIndex + 1} 张帧。`, false);
    renderCurrentFrame(state.currentIndex);
  }

  function resetRemovedFrames() {
    state.removed.clear();
    setStatus("已恢复所有手动删除的帧。", false);
    renderCurrentFrame(clamp(state.currentIndex, 0, state.cutEndIndex));
  }

  async function exportZip() {
    const active = activeFrameIndices();
    if (active.length < 2) {
      setStatus("当前输出帧不足 2 张，无法导出。", true);
      return;
    }
    if (!window.JSZip) {
      setStatus("当前环境未加载 ZIP 处理库。", true);
      return;
    }
    setStatus("正在打包循环帧 ZIP...", false);
    const zip = new JSZip();
    for (let i = 0; i < active.length; i += 1) {
      const frameIndex = active[i];
      const frame = state.frames[frameIndex];
      const ext = frame.name.split(".").pop() || "png";
      const fileName = `${String(i + 1).padStart(3, "0")}_${frame.name.replace(/[\\/:*?\"<>|]/g, "_")}`;
      zip.file(fileName.endsWith(`.${ext}`) ? fileName : `${fileName}.${ext}`, frame.file);
    }
    const blob = await zip.generateAsync({ type: "blob" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${(state.sourceName || "cycle").replace(/\.[^.]+$/, "")}_cycle.zip`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setStatus(`循环帧已打包导出，共 ${active.length} 张。`, false);
  }

  function setSourceMode(mode) {
    state.sourceMode = mode;
    $("zipInputSection").classList.toggle("hidden", mode !== "zip");
    $("imagesInputSection").classList.toggle("hidden", mode !== "images");
    $("zipTabBtn").className = `${mode === "zip" ? "primary" : "ghost"} compact`;
    $("imagesTabBtn").className = `${mode === "images" ? "primary" : "ghost"} compact`;
  }

  async function handleZipInput() {
    const file = Array.from($("zipInput").files || [])[0];
    if (!file) return;
    if (!/\.zip$/i.test(file.name)) {
      setStatus("这里只支持 ZIP 压缩包。", true);
      window.alert("当前选择的文件不是 ZIP 压缩包。\n\n请改为上传 .zip 文件。");
      $("zipInput").value = "";
      return;
    }
    await loadZip(file);
  }

  async function handleImagesInput() {
    const files = Array.from($("imagesInput").files || []).filter((file) => IMAGE_PATTERN.test(file.name || ""));
    if (!files.length) return;
    await loadFrameFiles(files, `批量图片（${files.length} 张）`);
  }

  function handleWheel(event) {
    if (state.cutEndIndex < 0) return;
    event.preventDefault();
    nextActiveFrame(event.deltaY > 0 ? 1 : -1);
  }

  function handleKeydown(event) {
    if (event.target && ["INPUT", "SELECT", "TEXTAREA"].includes(event.target.tagName)) return;
    if (state.cutEndIndex < 0) return;
    if (event.key === "ArrowRight") {
      event.preventDefault();
      nextActiveFrame(1);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      nextActiveFrame(-1);
    } else if (event.key === " ") {
      event.preventDefault();
      togglePlayback();
    }
  }

  $("zipTabBtn").addEventListener("click", () => setSourceMode("zip"));
  $("imagesTabBtn").addEventListener("click", () => setSourceMode("images"));
  $("zipInput").addEventListener("change", () => handleZipInput().catch((error) => setStatus(error.message, true)));
  $("imagesInput").addEventListener("change", () => handleImagesInput().catch((error) => setStatus(error.message, true)));
  $("analyzeBtn").addEventListener("click", analyzeCycle);
  $("reAnalyzeBtn").addEventListener("click", analyzeCycle);
  $("prevFrameBtn").addEventListener("click", () => nextActiveFrame(-1));
  $("nextFrameBtn").addEventListener("click", () => nextActiveFrame(1));
  $("playPauseBtn").addEventListener("click", togglePlayback);
  $("setEndFrameBtn").addEventListener("click", setCurrentAsEndFrame);
  $("removeFrameBtn").addEventListener("click", removeCurrentFrame);
  $("restoreFrameBtn").addEventListener("click", restoreCurrentFrame);
  $("restoreAllBtn").addEventListener("click", resetRemovedFrames);
  $("resetTrimBtn").addEventListener("click", resetRemovedFrames);
  $("selectPeakBtn").addEventListener("click", () => {
    if (!state.analysis) return;
    renderCurrentFrame(state.analysis.peakFrameIndex);
  });
  $("exportZipBtn").addEventListener("click", () => exportZip().catch((error) => setStatus(error.message, true)));
  $("confirmTrimBtn").addEventListener("click", () => exportZip().catch((error) => setStatus(error.message, true)));
  $("previewShell").addEventListener("wheel", handleWheel, { passive: false });
  window.addEventListener("keydown", handleKeydown);

  resetState();
  setSourceMode("zip");
})();
