(() => {
  const $ = (id) => document.getElementById(id);

  const state = {
    mode: "single",
    file: null,
    image: null,
    pixelCanvas: null,
    outputBlob: null,
    zoom: 8,
    drag: null,
    offsetX: 0,
    offsetY: 0,
    picking: false,
    history: [],
    pipeline: [],
    batchZipFile: null,
    batchEntries: [],
    batchEntryIndex: 0,
    batchOutputBlob: null
  };

  const sourceCanvas = $("sourceCanvas");
  const resultCanvas = $("resultCanvas");
  const gridCanvas = $("gridCanvas");
  const workspace = $("pixelWorkspace");
  const workspaceShell = document.querySelector(".workspace-shell");
  const sourceCtx = sourceCanvas.getContext("2d", { willReadFrequently: true });
  const resultCtx = resultCanvas.getContext("2d", { willReadFrequently: true });
  const gridCtx = gridCanvas.getContext("2d");

  function setStatus(message, isError = false) {
    const node = $("pixelStatus");
    node.textContent = message || "";
    node.style.color = isError ? "#c93636" : "#77706a";
  }

  function setPickStatus(message) {
    $("pickStatus").textContent = message || "等待取样";
  }

  function setMode(mode) {
    state.mode = mode;
    const isZip = mode === "zip";
    $("singleInputSection").classList.toggle("hidden", isZip);
    $("zipInputSection").classList.toggle("hidden", !isZip);
    $("zipActionBox").classList.toggle("hidden", !isZip);
    $("singleModeBtn").className = `${isZip ? "ghost" : "primary"} compact`;
    $("zipModeBtn").className = `${isZip ? "primary" : "ghost"} compact`;
    $("applyZipBtn").classList.toggle("hidden", !isZip);
    $("downloadPixelBtn").textContent = isZip ? "下载 ZIP 包" : "下载 PNG";
    $("pipelineBox").classList.toggle("hidden", !isZip);
    clearCanvas(resultCtx, resultCanvas);
    clearCanvas(gridCtx, gridCanvas);
    state.pixelCanvas = null;
    state.outputBlob = null;
    state.history = [];
    state.pipeline = [];
    state.batchEntries = [];
    state.batchZipFile = null;
    state.batchOutputBlob = null;
    renderPipeline();
    setStatus(isZip ? "等待导入 ZIP 包" : "等待导入图片");
  }

  function clearCanvas(ctx, canvas) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }

  function fitRect(srcW, srcH, maxW, maxH) {
    const ratio = Math.min(maxW / srcW, maxH / srcH);
    const width = Math.max(1, Math.round(srcW * ratio));
    const height = Math.max(1, Math.round(srcH * ratio));
    const x = Math.floor((maxW - width) / 2);
    const y = Math.floor((maxH - height) / 2);
    return { x, y, width, height };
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

  function colorDistance(a, b) {
    return (Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b)) / 3;
  }

  function backgroundSampleSetFromCanvas(canvas) {
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    return [
      { r: data[0], g: data[1], b: data[2] },
      (() => {
        const idx = (canvas.width - 1) * 4;
        return { r: data[idx], g: data[idx + 1], b: data[idx + 2] };
      })(),
      (() => {
        const idx = ((canvas.height - 1) * canvas.width) * 4;
        return { r: data[idx], g: data[idx + 1], b: data[idx + 2] };
      })(),
      (() => {
        const idx = ((canvas.height * canvas.width) - 1) * 4;
        return { r: data[idx], g: data[idx + 1], b: data[idx + 2] };
      })()
    ];
  }

  function cloneCanvas(source) {
    const next = document.createElement("canvas");
    next.width = source.width;
    next.height = source.height;
    const ctx = next.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(source, 0, 0);
    return next;
  }

  function applyExactOrNearbyBackgroundRemoval(canvas, picked, tolerance = 18) {
    const next = cloneCanvas(canvas);
    const nextCtx = next.getContext("2d", { willReadFrequently: true });
    const img = nextCtx.getImageData(0, 0, next.width, next.height);
    const refs = backgroundSampleSetFromCanvas(next);

    for (let i = 0; i < img.data.length; i += 4) {
      if (img.data[i + 3] === 0) continue;
      const current = { r: img.data[i], g: img.data[i + 1], b: img.data[i + 2] };
      const sameAsPicked = current.r === picked.r && current.g === picked.g && current.b === picked.b;
      const nearPicked = colorDistance(current, picked) <= tolerance;
      const nearBackground = refs.some((sample) => colorDistance(current, sample) <= tolerance);
      const isGreenDominant = current.g >= current.r + 20 && current.g >= current.b + 20;
      if (sameAsPicked || (nearPicked && nearBackground) || (nearBackground && isGreenDominant)) {
        img.data[i + 3] = 0;
      }
    }

    nextCtx.putImageData(img, 0, 0);
    return next;
  }

  function quantizeChannel(value, levels) {
    if (levels <= 1) return value;
    const step = 255 / (levels - 1);
    return clamp(Math.round(value / step) * step, 0, 255);
  }

  function parseResolution() {
    const [w, h] = String($("resolutionPreset").value || "64x64").split("x").map((v) => Number(v) || 64);
    return { w, h };
  }

  function paletteLevelsFromLimit(limit) {
    const value = Number(limit || 0);
    if (!value) return 0;
    if (value <= 8) return 2;
    if (value <= 16) return 3;
    if (value <= 24) return 4;
    if (value <= 32) return 5;
    return 6;
  }

  function getTolerance() {
    return Number($("bgTolerance").value || 24);
  }

  function updateToleranceLabel() {
    const value = getTolerance();
    $("bgToleranceValue").textContent = `${value}`;
    $("bgToleranceInput").value = `${value}`;
  }

  function setTolerance(value) {
    const next = clamp(Number(value) || 0, 0, 120);
    $("bgTolerance").value = `${next}`;
    $("bgToleranceInput").value = `${next}`;
    $("bgToleranceValue").textContent = `${next}`;
  }

  function disableActionButtons() {
    $("downloadPixelBtn").disabled = true;
    $("downloadZipSideBtn").disabled = true;
    $("undoPixelBtn").disabled = true;
    $("normalizePaletteBtn").disabled = true;
    $("normalizeBackgroundBtn").disabled = true;
    $("removeBgBtn").disabled = true;
    $("applyZipBtn").disabled = true;
    $("applyZipSideBtn").disabled = true;
  }

  function enableActionButtons() {
    const enabled = !!state.pixelCanvas;
    const zipReady = state.mode === "zip" && !!state.batchOutputBlob;
    const zipCanApply = state.mode === "zip" && state.pipeline.length && state.batchEntries.length;
    $("downloadPixelBtn").disabled = state.mode === "zip" ? !zipReady : !enabled || !state.outputBlob;
    $("downloadZipSideBtn").disabled = !zipReady;
    $("undoPixelBtn").disabled = !enabled || state.history.length === 0;
    $("normalizePaletteBtn").disabled = !enabled;
    $("normalizeBackgroundBtn").disabled = !enabled;
    $("removeBgBtn").disabled = !enabled;
    $("applyZipBtn").disabled = !zipCanApply;
    $("applyZipSideBtn").disabled = !zipCanApply;
  }

  function renderPipeline() {
    const box = $("pipelineBox");
    if (state.mode !== "zip") {
      box.classList.add("hidden");
      return;
    }
    box.classList.remove("hidden");
    $("pipelineList").innerHTML = state.pipeline.length
      ? state.pipeline.map((step, index) => `${index + 1}. ${step.label}`).join("<br>")
      : "暂无记录";
  }

  function recordStep(key, label, apply, data = {}) {
    if (state.mode !== "zip") return;
    const existing = state.pipeline.find((step) => step.key === key);
    const next = { key, label, apply, data };
    if (existing) {
      Object.assign(existing, next);
    } else {
      state.pipeline.push(next);
    }
    renderPipeline();
    enableActionButtons();
  }

  function renderFile() {
    const card = $("pixelFileCard");
    if (!state.file && !state.batchZipFile) {
      card.classList.add("hidden");
      $("pixelFileName").textContent = "未选择文件";
      $("pixelFileMeta").textContent = "";
      return;
    }
    card.classList.remove("hidden");
    if (state.mode === "zip" && state.batchZipFile) {
      $("pixelFileName").textContent = state.batchZipFile.name;
      $("pixelFileMeta").textContent = `${bytesLabel(state.batchZipFile.size)} · ZIP · 共 ${state.batchEntries.length} 张`;
    } else {
      $("pixelFileName").textContent = state.file.name;
      $("pixelFileMeta").textContent = `${bytesLabel(state.file.size)} · ${state.file.type || "image/*"}`;
    }
  }

  function drawSourcePreview() {
    clearCanvas(sourceCtx, sourceCanvas);
    if (!state.image) return;
    const rect = fitRect(state.image.width, state.image.height, sourceCanvas.width, sourceCanvas.height);
    sourceCtx.imageSmoothingEnabled = false;
    sourceCtx.drawImage(state.image, rect.x, rect.y, rect.width, rect.height);
  }

  function snapshotCanvas() {
    if (!state.pixelCanvas) return;
    const ctx = state.pixelCanvas.getContext("2d", { willReadFrequently: true });
    const imageData = ctx.getImageData(0, 0, state.pixelCanvas.width, state.pixelCanvas.height);
    state.history.push({
      width: state.pixelCanvas.width,
      height: state.pixelCanvas.height,
      data: new Uint8ClampedArray(imageData.data)
    });
    if (state.history.length > 20) state.history.shift();
  }

  function clearAll() {
    state.file = null;
    state.image = null;
    state.pixelCanvas = null;
    state.outputBlob = null;
    state.zoom = 8;
    state.drag = null;
    state.offsetX = 0;
    state.offsetY = 0;
    state.picking = false;
    state.history = [];
    state.pipeline = [];
    state.batchZipFile = null;
    state.batchEntries = [];
    state.batchEntryIndex = 0;
    state.batchOutputBlob = null;
    $("pixelInput").value = "";
    $("zipInput").value = "";
    $("pixelMeta").textContent = "尚未生成";
    $("zoomLabel").textContent = "8x";
    renderFile();
    disableActionButtons();
    renderPipeline();
    clearCanvas(sourceCtx, sourceCanvas);
    clearCanvas(resultCtx, resultCanvas);
    clearCanvas(gridCtx, gridCanvas);
    workspace.style.width = "256px";
    workspace.style.height = "256px";
    workspace.style.transform = "translate(0px, 0px)";
    workspaceShell.classList.remove("picking");
    $("zipSummary").classList.add("hidden");
    setStatus(state.mode === "zip" ? "等待导入 ZIP 包" : "等待导入图片");
    setPickStatus("等待取样");
    setTolerance(24);
  }

  async function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error("读取图片失败"));
      reader.readAsDataURL(file);
    });
  }

  async function imageFromDataUrl(dataUrl) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("图片加载失败"));
      img.src = dataUrl;
    });
  }

  async function loadImageFile(file) {
    const dataUrl = await fileToDataUrl(file);
    const image = await imageFromDataUrl(dataUrl);
    state.file = file;
    state.image = image;
    state.pixelCanvas = null;
    state.outputBlob = null;
    state.history = [];
    renderFile();
    drawSourcePreview();
    clearCanvas(resultCtx, resultCanvas);
    clearCanvas(gridCtx, gridCanvas);
    disableActionButtons();
    $("pixelMeta").textContent = `原图 ${image.width} × ${image.height}`;
    setStatus("图片已导入，可以开始转换。");
  }

  async function loadZipFile(file) {
    if (!window.JSZip) throw new Error("ZIP 解析库未加载");
    const zip = await JSZip.loadAsync(file);
    const entries = [];
    zip.forEach((relativePath, entry) => {
      if (!entry.dir && /\.(png|jpg|jpeg|webp|bmp)$/i.test(relativePath)) {
        entries.push(entry);
      }
    });
    if (!entries.length) throw new Error("ZIP 中没有可处理的图片");
    state.batchZipFile = file;
    state.batchEntries = entries;
    state.batchEntryIndex = 0;
    state.pipeline = [];
    state.batchOutputBlob = null;
    $("zipSummary").classList.remove("hidden");
    $("zipName").textContent = file.name;
    $("zipMeta").textContent = `${bytesLabel(file.size)} · ${entries.length} 张图片`;

    const firstBlob = await entries[0].async("blob");
    const firstFile = new File([firstBlob], entries[0].name.split("/").pop(), { type: firstBlob.type || "image/png" });
    await loadImageFile(firstFile);
    renderPipeline();
    setStatus(`ZIP 已导入，正在使用第 1 张图作为模板。`);
  }

  function sampleAverage(ctx, sx, sy, sw, sh) {
    const imageData = ctx.getImageData(sx, sy, sw, sh).data;
    let r = 0, g = 0, b = 0, a = 0;
    const count = imageData.length / 4;
    for (let i = 0; i < imageData.length; i += 4) {
      r += imageData[i];
      g += imageData[i + 1];
      b += imageData[i + 2];
      a += imageData[i + 3];
    }
    return {
      r: Math.round(r / count),
      g: Math.round(g / count),
      b: Math.round(b / count),
      a: Math.round(a / count)
    };
  }

  function sampleCenter(ctx, sx, sy, sw, sh) {
    const cx = clamp(Math.floor(sx + sw / 2), 0, ctx.canvas.width - 1);
    const cy = clamp(Math.floor(sy + sh / 2), 0, ctx.canvas.height - 1);
    const pixel = ctx.getImageData(cx, cy, 1, 1).data;
    return { r: pixel[0], g: pixel[1], b: pixel[2], a: pixel[3] };
  }

  function normalizeNearbyColors(data, mergeTolerance) {
    const palette = [];
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] === 0) continue;
      const color = { r: data[i], g: data[i + 1], b: data[i + 2] };
      const existing = palette.find((item) => colorDistance(item, color) <= mergeTolerance);
      if (existing) {
        data[i] = existing.r;
        data[i + 1] = existing.g;
        data[i + 2] = existing.b;
      } else {
        palette.push(color);
      }
    }
  }

  function buildPixelCanvasFromImage(image, options) {
    const { w, h } = options.resolution;
    const paletteLimit = options.paletteLimit;
    const paletteLevels = paletteLevelsFromLimit(paletteLimit);
    const samplingMode = options.samplingMode;

    const sampleCanvas = document.createElement("canvas");
    sampleCanvas.width = image.width;
    sampleCanvas.height = image.height;
    const sampleCtx = sampleCanvas.getContext("2d", { willReadFrequently: true });
    sampleCtx.imageSmoothingEnabled = true;
    sampleCtx.drawImage(image, 0, 0);

    const pixelCanvas = document.createElement("canvas");
    pixelCanvas.width = w;
    pixelCanvas.height = h;
    const pixelCtx = pixelCanvas.getContext("2d", { willReadFrequently: true });
    const imageData = pixelCtx.createImageData(w, h);
    const data = imageData.data;

    const cellW = image.width / w;
    const cellH = image.height / h;

    for (let py = 0; py < h; py += 1) {
      for (let px = 0; px < w; px += 1) {
        const sx = Math.floor(px * cellW);
        const sy = Math.floor(py * cellH);
        const ex = Math.max(sx + 1, Math.floor((px + 1) * cellW));
        const ey = Math.max(sy + 1, Math.floor((py + 1) * cellH));
        const sw = Math.max(1, ex - sx);
        const sh = Math.max(1, ey - sy);
        const color = samplingMode === "average"
          ? sampleAverage(sampleCtx, sx, sy, sw, sh)
          : sampleCenter(sampleCtx, sx, sy, sw, sh);

        const idx = (py * w + px) * 4;
        data[idx] = paletteLevels ? quantizeChannel(color.r, paletteLevels) : color.r;
        data[idx + 1] = paletteLevels ? quantizeChannel(color.g, paletteLevels) : color.g;
        data[idx + 2] = paletteLevels ? quantizeChannel(color.b, paletteLevels) : color.b;
        data[idx + 3] = color.a;
      }
    }

    normalizeNearbyColors(data, 12);
    pixelCtx.putImageData(imageData, 0, 0);
    return pixelCanvas;
  }

  function buildPixelCanvas() {
    return buildPixelCanvasFromImage(state.image, {
      resolution: parseResolution(),
      paletteLimit: Number($("paletteLimit").value || 0),
      samplingMode: $("samplingMode").value || "center"
    });
  }

  function drawGrid() {
    clearCanvas(gridCtx, gridCanvas);
    if (!state.pixelCanvas || !$("showGrid").checked) return;
    gridCtx.strokeStyle = "rgba(27, 21, 16, 0.26)";
    gridCtx.lineWidth = 1;
    for (let x = 0; x <= state.pixelCanvas.width; x += 1) {
      const dx = x * state.zoom + 0.5;
      gridCtx.beginPath();
      gridCtx.moveTo(dx, 0);
      gridCtx.lineTo(dx, gridCanvas.height);
      gridCtx.stroke();
    }
    for (let y = 0; y <= state.pixelCanvas.height; y += 1) {
      const dy = y * state.zoom + 0.5;
      gridCtx.beginPath();
      gridCtx.moveTo(0, dy);
      gridCtx.lineTo(gridCanvas.width, dy);
      gridCtx.stroke();
    }
  }

  async function updateOutputBlob() {
    if (!state.pixelCanvas) return;
    state.outputBlob = await new Promise((resolve) => state.pixelCanvas.toBlob(resolve, "image/png"));
    enableActionButtons();
  }

  async function renderWorkspace(resetView = false) {
    if (!state.pixelCanvas) return;

    const baseWidth = state.pixelCanvas.width;
    const baseHeight = state.pixelCanvas.height;
    const width = baseWidth * state.zoom;
    const height = baseHeight * state.zoom;

    resultCanvas.width = baseWidth;
    resultCanvas.height = baseHeight;
    gridCanvas.width = width;
    gridCanvas.height = height;
    workspace.style.width = `${width}px`;
    workspace.style.height = `${height}px`;
    $("zoomLabel").textContent = `${state.zoom}x`;

    clearCanvas(resultCtx, resultCanvas);
    resultCtx.imageSmoothingEnabled = false;
    resultCtx.drawImage(state.pixelCanvas, 0, 0, baseWidth, baseHeight);
    resultCanvas.style.transform = `scale(${state.zoom})`;
    workspace.style.transform = `translate(${state.offsetX}px, ${state.offsetY}px)`;
    drawGrid();

    if (resetView) {
      state.offsetX = Math.floor((workspaceShell.clientWidth - width) / 2);
      state.offsetY = Math.floor((workspaceShell.clientHeight - height) / 2);
      workspace.style.transform = `translate(${state.offsetX}px, ${state.offsetY}px)`;
    }

    await updateOutputBlob();
  }

  function currentConvertOptions() {
    return {
      resolution: parseResolution(),
      paletteLimit: Number($("paletteLimit").value || 0),
      samplingMode: $("samplingMode").value || "center"
    };
  }

  function recordStep(key, label, apply, data = {}) {
    if (state.mode !== "zip") return;
    const existing = state.pipeline.find((step) => step.key === key);
    const next = { key, label, apply, data };
    if (existing) Object.assign(existing, next);
    else state.pipeline.push(next);
    renderPipeline();
    enableActionButtons();
  }

  function renderPipeline() {
    const box = $("pipelineBox");
    if (state.mode !== "zip") {
      box.classList.add("hidden");
      return;
    }
    box.classList.remove("hidden");
    $("pipelineList").innerHTML = state.pipeline.length
      ? state.pipeline.map((step, index) => `${index + 1}. ${step.label}`).join("<br>")
      : "暂无记录";
  }

  async function pixelize() {
    if (!state.image) {
      setStatus("请先导入一张图片。", true);
      return;
    }

    state.pixelCanvas = buildPixelCanvas();
    state.history = [];
    await renderWorkspace(true);

    const options = currentConvertOptions();
    $("pixelMeta").textContent = `输出 ${options.resolution.w} × ${options.resolution.h} · ${options.samplingMode === "average" ? "区域平均" : "中心采样"}${options.paletteLimit ? ` · ${options.paletteLimit} 色上限` : " · 不限色"}`;
    setStatus("转换完成，已自动做轻度颜色规范化。");

    recordStep(
      "pixelize",
      `转换：${options.resolution.w}×${options.resolution.h} / ${options.samplingMode}${options.paletteLimit ? ` / ${options.paletteLimit}色` : ""}`,
      (canvas) => buildPixelCanvasFromImage(canvas, options),
      options
    );
  }

  function findNearestPaletteColor(color, palette) {
    let best = palette[0];
    let bestDistance = Infinity;
    for (const target of palette) {
      const distance = colorDistance(color, target);
      if (distance < bestDistance) {
        best = target;
        bestDistance = distance;
      }
    }
    return best;
  }

  async function normalizePalette() {
    if (!state.pixelCanvas) {
      setStatus("请先转换图片。", true);
      return;
    }
    snapshotCanvas();
    const ctx = state.pixelCanvas.getContext("2d", { willReadFrequently: true });
    const imageData = ctx.getImageData(0, 0, state.pixelCanvas.width, state.pixelCanvas.height);
    const data = imageData.data;
    const palette = [
      { r: 0, g: 0, b: 0 }, { r: 255, g: 255, b: 255 },
      { r: 255, g: 0, b: 0 }, { r: 0, g: 255, b: 0 },
      { r: 0, g: 0, b: 255 }, { r: 255, g: 255, b: 0 },
      { r: 255, g: 0, b: 255 }, { r: 0, g: 255, b: 255 },
      { r: 128, g: 128, b: 128 }, { r: 192, g: 192, b: 192 },
      { r: 128, g: 0, b: 0 }, { r: 0, g: 128, b: 0 },
      { r: 0, g: 0, b: 128 }, { r: 128, g: 128, b: 0 },
      { r: 128, g: 0, b: 128 }, { r: 0, g: 128, b: 128 }
    ];

    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] === 0) continue;
      const nearest = findNearestPaletteColor({ r: data[i], g: data[i + 1], b: data[i + 2] }, palette);
      data[i] = nearest.r;
      data[i + 1] = nearest.g;
      data[i + 2] = nearest.b;
    }
    ctx.putImageData(imageData, 0, 0);
    await renderWorkspace(false);
    setStatus("标准色吸附完成。");

    recordStep("normalizePalette", "标准色吸附", (canvas) => {
      const next = document.createElement("canvas");
      next.width = canvas.width;
      next.height = canvas.height;
      const nextCtx = next.getContext("2d", { willReadFrequently: true });
      nextCtx.drawImage(canvas, 0, 0);
      const img = nextCtx.getImageData(0, 0, next.width, next.height);
      for (let i = 0; i < img.data.length; i += 4) {
        if (img.data[i + 3] === 0) continue;
        const nearest = findNearestPaletteColor({ r: img.data[i], g: img.data[i + 1], b: img.data[i + 2] }, palette);
        img.data[i] = nearest.r;
        img.data[i + 1] = nearest.g;
        img.data[i + 2] = nearest.b;
      }
      nextCtx.putImageData(img, 0, 0);
      return next;
    });
  }

  async function normalizeBackground() {
    if (!state.pixelCanvas) {
      setStatus("请先转换图片。", true);
      return;
    }
    snapshotCanvas();
    const tolerance = getTolerance();
    const ctx = state.pixelCanvas.getContext("2d", { willReadFrequently: true });
    const imageData = ctx.getImageData(0, 0, state.pixelCanvas.width, state.pixelCanvas.height);
    const data = imageData.data;
    const samples = [
      { r: data[0], g: data[1], b: data[2] },
      (() => {
        const idx = (state.pixelCanvas.width - 1) * 4;
        return { r: data[idx], g: data[idx + 1], b: data[idx + 2] };
      })(),
      (() => {
        const idx = ((state.pixelCanvas.height - 1) * state.pixelCanvas.width) * 4;
        return { r: data[idx], g: data[idx + 1], b: data[idx + 2] };
      })(),
      (() => {
        const idx = ((state.pixelCanvas.height * state.pixelCanvas.width) - 1) * 4;
        return { r: data[idx], g: data[idx + 1], b: data[idx + 2] };
      })()
    ];
    const target = samples[0];

    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] === 0) continue;
      const current = { r: data[i], g: data[i + 1], b: data[i + 2] };
      if (samples.some((sample) => colorDistance(current, sample) <= tolerance)) {
        data[i] = target.r;
        data[i + 1] = target.g;
        data[i + 2] = target.b;
      }
    }

    ctx.putImageData(imageData, 0, 0);
    await renderWorkspace(false);
    setStatus("统一背景完成。");

    recordStep("normalizeBackground", `统一背景：容差 ${tolerance}`, (canvas) => {
      const next = document.createElement("canvas");
      next.width = canvas.width;
      next.height = canvas.height;
      const nextCtx = next.getContext("2d", { willReadFrequently: true });
      nextCtx.drawImage(canvas, 0, 0);
      const img = nextCtx.getImageData(0, 0, next.width, next.height);
      const d = img.data;
      const refs = [
        { r: d[0], g: d[1], b: d[2] },
        (() => {
          const idx = (next.width - 1) * 4;
          return { r: d[idx], g: d[idx + 1], b: d[idx + 2] };
        })(),
        (() => {
          const idx = ((next.height - 1) * next.width) * 4;
          return { r: d[idx], g: d[idx + 1], b: d[idx + 2] };
        })(),
        (() => {
          const idx = ((next.height * next.width) - 1) * 4;
          return { r: d[idx], g: d[idx + 1], b: d[idx + 2] };
        })()
      ];
      const targetColor = refs[0];
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] === 0) continue;
        const current = { r: d[i], g: d[i + 1], b: d[i + 2] };
        if (refs.some((sample) => colorDistance(current, sample) <= tolerance)) {
          d[i] = targetColor.r;
          d[i + 1] = targetColor.g;
          d[i + 2] = targetColor.b;
        }
      }
      nextCtx.putImageData(img, 0, 0);
      return next;
    }, { tolerance });
  }

  function downloadPng() {
    if (state.mode === "zip") {
      if (!state.batchOutputBlob) return;
      const url = URL.createObjectURL(state.batchOutputBlob);
      const a = document.createElement("a");
      a.href = url;
      a.download = state.batchZipFile ? state.batchZipFile.name : "processed.zip";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      return;
    }

    if (!state.outputBlob || !state.file) return;
    const name = (state.file.name || "pixel.png").replace(/\.[^.]+$/, "") + "_pixel.png";
    const url = URL.createObjectURL(state.outputBlob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function beginPickMode() {
    if (!state.pixelCanvas) {
      setStatus("请先转换图片，再去除背景。", true);
      return;
    }
    state.picking = true;
    workspaceShell.classList.add("picking");
    setPickStatus("精确模式：点击一个背景颜色");
    setStatus("精确模式取样已启用：请点击一个背景颜色。");
  }

  async function removePickedColor(event) {
    if (!state.picking || !state.pixelCanvas) return;
    snapshotCanvas();

    const rect = resultCanvas.getBoundingClientRect();
    const x = clamp(Math.floor((event.clientX - rect.left) / state.zoom), 0, state.pixelCanvas.width - 1);
    const y = clamp(Math.floor((event.clientY - rect.top) / state.zoom), 0, state.pixelCanvas.height - 1);
    const ctx = state.pixelCanvas.getContext("2d", { willReadFrequently: true });
    const imageData = ctx.getImageData(0, 0, state.pixelCanvas.width, state.pixelCanvas.height);
    const data = imageData.data;
    const sample = ctx.getImageData(x, y, 1, 1).data;
    const picked = { r: sample[0], g: sample[1], b: sample[2] };

    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] === 0) continue;
      if (data[i] === picked.r && data[i + 1] === picked.g && data[i + 2] === picked.b) {
        data[i + 3] = 0;
      }
    }

    ctx.putImageData(imageData, 0, 0);
    state.picking = false;
    workspaceShell.classList.remove("picking");
    setPickStatus("精确取样完成");
    await renderWorkspace(false);
    setStatus(`已精确移除背景色 RGB(${picked.r}, ${picked.g}, ${picked.b})。`);

    recordStep(
      "removeBackground",
      `去除背景：RGB(${picked.r}, ${picked.g}, ${picked.b})`,
      (canvas) => applyExactOrNearbyBackgroundRemoval(canvas, picked, 18),
      { color: picked, tolerance: 18 }
    );
  }

  async function undoLastStep() {
    if (!state.pixelCanvas || state.history.length === 0) return;
    const last = state.history.pop();
    const restored = document.createElement("canvas");
    restored.width = last.width;
    restored.height = last.height;
    const ctx = restored.getContext("2d", { willReadFrequently: true });
    const imageData = ctx.createImageData(last.width, last.height);
    imageData.data.set(last.data);
    ctx.putImageData(imageData, 0, 0);
    state.pixelCanvas = restored;
    await renderWorkspace(false);
    setStatus("已撤回上一步。");
  }

  function onWheelZoom(event) {
    if (!state.pixelCanvas) return;
    event.preventDefault();
    const nextZoom = event.deltaY < 0 ? state.zoom + 1 : state.zoom - 1;
    state.zoom = clamp(nextZoom, 2, 32);
    renderWorkspace(false);
  }

  function beginDrag(event) {
    if (!state.pixelCanvas || event.button !== 0 || state.picking) return;
    state.drag = {
      startX: event.clientX,
      startY: event.clientY,
      offsetX: state.offsetX,
      offsetY: state.offsetY
    };
    workspaceShell.classList.add("dragging");
  }

  function moveDrag(event) {
    if (!state.drag) return;
    const dx = event.clientX - state.drag.startX;
    const dy = event.clientY - state.drag.startY;
    state.offsetX = state.drag.offsetX + dx;
    state.offsetY = state.drag.offsetY + dy;
    workspace.style.transform = `translate(${state.offsetX}px, ${state.offsetY}px)`;
  }

  function endDrag() {
    state.drag = null;
    workspaceShell.classList.remove("dragging");
  }

  async function applyPipelineToZip() {
    if (!state.batchEntries.length || !window.JSZip) return;
    const outputZip = new JSZip();
    setStatus("正在将模板流程覆盖到 ZIP 包...");

    for (const entry of state.batchEntries) {
      const blob = await entry.async("blob");
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error("读取 ZIP 内图片失败"));
        reader.readAsDataURL(blob);
      });
      const image = await imageFromDataUrl(dataUrl);
      let canvas = image;

      for (const step of state.pipeline) {
        canvas = step.apply(canvas);
      }

      const finalBlob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
      outputZip.file(entry.name, finalBlob);
    }

    state.batchOutputBlob = await outputZip.generateAsync({ type: "blob" });
    enableActionButtons();
    setStatus("ZIP 批处理完成，可下载 ZIP 包。");
  }

  $("singleModeBtn").addEventListener("click", () => {
    setMode("single");
  });

  $("zipModeBtn").addEventListener("click", () => {
    setMode("zip");
  });

  $("pixelInput").addEventListener("change", async () => {
    const file = Array.from($("pixelInput").files || [])[0];
    if (!file) return;
    try {
      await loadImageFile(file);
    } catch (error) {
      setStatus(error.message, true);
    }
  });

  $("zipInput").addEventListener("change", async () => {
    const file = Array.from($("zipInput").files || [])[0];
    if (!file) return;
    try {
      await loadZipFile(file);
    } catch (error) {
      setStatus(error.message, true);
    }
  });

  $("bgTolerance").addEventListener("input", () => setTolerance($("bgTolerance").value));
  $("bgToleranceInput").addEventListener("input", () => setTolerance($("bgToleranceInput").value));
  $("clearPixelBtn").addEventListener("click", clearAll);
  $("pixelizeBtn").addEventListener("click", pixelize);
  $("undoPixelBtn").addEventListener("click", undoLastStep);
  $("normalizePaletteBtn").addEventListener("click", normalizePalette);
  $("normalizeBackgroundBtn").addEventListener("click", normalizeBackground);
  $("removeBgBtn").addEventListener("click", beginPickMode);
  $("applyZipBtn").addEventListener("click", applyPipelineToZip);
  $("applyZipSideBtn").addEventListener("click", applyPipelineToZip);
  $("downloadPixelBtn").addEventListener("click", downloadPng);
  $("downloadZipSideBtn").addEventListener("click", downloadPng);
  $("showGrid").addEventListener("change", drawGrid);
  workspaceShell.addEventListener("wheel", onWheelZoom, { passive: false });
  workspaceShell.addEventListener("mousedown", beginDrag);
  resultCanvas.addEventListener("click", removePickedColor);
  window.addEventListener("mousemove", moveDrag);
  window.addEventListener("mouseup", endDrag);
  workspaceShell.addEventListener("mouseleave", endDrag);

  clearAll();
  setMode("single");
})();
