(() => {
  const $ = (id) => document.getElementById(id);
  const TOLERANCE_SCALE = 10;
  const MAX_TOLERANCE_RAW = 1200;
  const DOMAIN_BACKGROUND = 1;
  const DOMAIN_SUBJECT = 2;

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
    history: [],
    pipeline: [],
    batchZipFile: null,
    batchEntries: [],
    batchOutputBlob: null,
    segmentation: null,
    pickAction: "",
    inspector: {
      hover: null,
      locked: null,
    },
    sourcePreviewRect: null,
  };

  const sourceCanvas = $("sourceCanvas");
  const sourceOverlayCanvas = $("sourceOverlayCanvas");
  const resultCanvas = $("resultCanvas");
  const gridCanvas = $("gridCanvas");
  const hoverCanvas = $("hoverCanvas");
  const lockPreview = $("lockPreview");
  const lockPreviewCanvas = $("lockPreviewCanvas");
  const workspace = $("pixelWorkspace");
  const workspaceShell = $("workspaceShell");
  const sourceCtx = sourceCanvas.getContext("2d", { willReadFrequently: true });
  const sourceOverlayCtx = sourceOverlayCanvas.getContext("2d");
  const resultCtx = resultCanvas.getContext("2d", { willReadFrequently: true });
  const gridCtx = gridCanvas.getContext("2d");
  const hoverCtx = hoverCanvas.getContext("2d");
  const lockPreviewCtx = lockPreviewCanvas.getContext("2d");

  function setStatus(message, isError = false) {
    const node = $("pixelStatus");
    node.textContent = message || "";
    node.style.color = isError ? "#c93636" : "#77706a";
  }

  function setPickStatus(message) {
    $("pickStatus").textContent = message || "\u7b49\u5f85\u53d6\u6837";
  }

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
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

  function isZipArchive(file) {
    if (!file) return false;
    const name = String(file.name || "").toLowerCase();
    const type = String(file.type || "").toLowerCase();
    return name.endsWith(".zip") || type === "application/zip" || type === "application/x-zip-compressed";
  }

  function isKnownArchiveButNotZip(file) {
    if (!file) return false;
    const name = String(file.name || "").toLowerCase();
    return [".7z", ".rar", ".tar", ".gz", ".tgz", ".bz2", ".xz", ".iso"].some((ext) => name.endsWith(ext));
  }

  function rejectUnsupportedArchive(file) {
    const fileName = String(file?.name || "该文件");
    $("zipInput").value = "";
    $("zipSummary").classList.add("hidden");
    setStatus("批量模式仅支持 ZIP 压缩包，请重新选择 ZIP 文件。", true);
    window.alert(`${fileName} 不是可直接处理的 ZIP 压缩包。\n\nPixel 工具的批量模式目前只支持 ZIP。\n请先解压并重新压缩为 ZIP 后再导入。`);
  }

  function luminance(color) {
    return color.r * 0.299 + color.g * 0.587 + color.b * 0.114;
  }

  function brightnessDistance(a, b) {
    return Math.abs(luminance(a) - luminance(b));
  }

  function colorDistance(a, b) {
    const dr = a.r - b.r;
    const dg = a.g - b.g;
    const db = a.b - b.b;
    return Math.sqrt((dr * dr * 0.299) + (dg * dg * 0.587) + (db * db * 0.114));
  }

  function readColor(data, width, x, y) {
    const index = (y * width + x) * 4;
    return {
      r: data[index],
      g: data[index + 1],
      b: data[index + 2],
      a: data[index + 3],
    };
  }

  function cloneCanvas(source) {
    const next = document.createElement("canvas");
    next.width = source.width;
    next.height = source.height;
    const ctx = next.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(source, 0, 0);
    return next;
  }

  function toHex(color) {
    const hex = (value) => clamp(Math.round(value), 0, 255).toString(16).padStart(2, "0").toUpperCase();
    return `#${hex(color.r)}${hex(color.g)}${hex(color.b)}`;
  }

  function getToleranceRaw() {
    return clamp(Math.round(Number($("bgTolerance").value || 240)), 0, MAX_TOLERANCE_RAW);
  }

  function getTolerance() {
    return getToleranceRaw() / TOLERANCE_SCALE;
  }

  function setTolerance(rawValue) {
    const next = clamp(Math.round(Number(rawValue) || 0), 0, MAX_TOLERANCE_RAW);
    const actual = next / TOLERANCE_SCALE;
    $("bgTolerance").value = `${next}`;
    $("bgToleranceInput").value = `${next}`;
    $("bgToleranceValue").textContent = `${next} \u00b7 \u5224\u5b9a ${actual.toFixed(1)}`;
  }

  function getPixelData(canvas) {
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    return ctx.getImageData(0, 0, canvas.width, canvas.height);
  }

  function averageColors(colors) {
    if (!colors.length) return { r: 0, g: 0, b: 0, a: 255 };
    const total = colors.reduce(
      (sum, color) => ({
        r: sum.r + color.r,
        g: sum.g + color.g,
        b: sum.b + color.b,
        a: sum.a + (color.a ?? 255),
      }),
      { r: 0, g: 0, b: 0, a: 0 }
    );
    return {
      r: Math.round(total.r / colors.length),
      g: Math.round(total.g / colors.length),
      b: Math.round(total.b / colors.length),
      a: Math.round(total.a / colors.length),
    };
  }

  function clusterEdgeSamples(samples, tolerance) {
    const groups = [];
    const colorThreshold = Math.max(6, tolerance * 0.72);
    const brightnessThreshold = Math.max(5, tolerance * 0.42);
    for (const sample of samples) {
      if (!sample || sample.a === 0) continue;
      const group = groups.find(
        (item) =>
          colorDistance(sample, item.anchor) <= colorThreshold &&
          brightnessDistance(sample, item.anchor) <= brightnessThreshold
      );
      if (group) {
        group.samples.push(sample);
        group.anchor = averageColors(group.samples);
      } else {
        groups.push({ anchor: sample, samples: [sample] });
      }
    }
    groups.sort((a, b) => b.samples.length - a.samples.length);
    return groups;
  }

  function getEdgeSamples(data, width, height) {
    const samples = [];
    for (let x = 0; x < width; x += 1) {
      samples.push(readColor(data, width, x, 0));
      if (height > 1) samples.push(readColor(data, width, x, height - 1));
    }
    for (let y = 1; y < height - 1; y += 1) {
      samples.push(readColor(data, width, 0, y));
      if (width > 1) samples.push(readColor(data, width, width - 1, y));
    }
    return samples;
  }

  function buildSegmentation(canvas, tolerance) {
    const imageData = getPixelData(canvas);
    const { data, width, height } = imageData;
    const groups = clusterEdgeSamples(getEdgeSamples(data, width, height), tolerance);
    if (!groups.length) {
      return {
        mask: new Uint8Array(width * height),
        backgroundGroups: [],
        targetColor: null,
        backgroundCount: 0,
        subjectCount: 0,
      };
    }

    const backgroundGroups = [];
    let covered = 0;
    const total = groups.reduce((sum, group) => sum + group.samples.length, 0);
    for (const group of groups.slice(0, 5)) {
      backgroundGroups.push(group.anchor);
      covered += group.samples.length;
      if (covered / Math.max(1, total) >= 0.72) break;
    }
    const targetColor = averageColors(backgroundGroups);
    const colorThreshold = Math.max(6, tolerance);
    const brightnessThreshold = Math.max(5, tolerance * 0.46);
    const continuityThreshold = Math.max(4, tolerance * 0.68);

    const mask = new Uint8Array(width * height);
    const visited = new Uint8Array(width * height);
    const queueX = [];
    const queueY = [];

    function nearestGroupDistance(color) {
      let bestColor = Infinity;
      let bestBrightness = Infinity;
      for (const ref of backgroundGroups) {
        const colorGap = colorDistance(color, ref);
        const brightGap = brightnessDistance(color, ref);
        if (colorGap < bestColor) bestColor = colorGap;
        if (brightGap < bestBrightness) bestBrightness = brightGap;
      }
      return { colorGap: bestColor, brightGap: bestBrightness };
    }

    function canJoinBackground(x, y, fromColor) {
      const index = y * width + x;
      if (visited[index]) return false;
      const color = readColor(data, width, x, y);
      if (color.a === 0) return false;
      const { colorGap, brightGap } = nearestGroupDistance(color);
      if (colorGap <= colorThreshold && brightGap <= brightnessThreshold) return true;
      if (!fromColor) return false;
      const localColorGap = colorDistance(color, fromColor);
      const localBrightnessGap = brightnessDistance(color, fromColor);
      return (
        localColorGap <= continuityThreshold &&
        localBrightnessGap <= brightnessThreshold &&
        colorGap <= colorThreshold * 1.18
      );
    }

    function enqueue(x, y, fromColor) {
      if (x < 0 || y < 0 || x >= width || y >= height) return;
      const index = y * width + x;
      if (visited[index]) return;
      if (!canJoinBackground(x, y, fromColor)) return;
      visited[index] = 1;
      mask[index] = DOMAIN_BACKGROUND;
      queueX.push(x);
      queueY.push(y);
    }

    for (let x = 0; x < width; x += 1) {
      enqueue(x, 0, null);
      if (height > 1) enqueue(x, height - 1, null);
    }
    for (let y = 1; y < height - 1; y += 1) {
      enqueue(0, y, null);
      if (width > 1) enqueue(width - 1, y, null);
    }

    let cursor = 0;
    while (cursor < queueX.length) {
      const x = queueX[cursor];
      const y = queueY[cursor];
      cursor += 1;
      const current = readColor(data, width, x, y);
      enqueue(x - 1, y, current);
      enqueue(x + 1, y, current);
      enqueue(x, y - 1, current);
      enqueue(x, y + 1, current);
    }

    let backgroundCount = 0;
    let subjectCount = 0;
    for (let i = 0; i < mask.length; i += 1) {
      if (mask[i] === DOMAIN_BACKGROUND) {
        backgroundCount += 1;
      } else if (data[i * 4 + 3] > 0) {
        mask[i] = DOMAIN_SUBJECT;
        subjectCount += 1;
      }
    }

    return {
      mask,
      backgroundGroups,
      targetColor,
      backgroundCount,
      subjectCount,
      width,
      height,
    };
  }

  function ensureSegmentation() {
    return state.segmentation;
  }

  function requireSegmentation(actionLabel) {
    if (!state.pixelCanvas) {
      setStatus("\u8bf7\u5148\u8f6c\u6362\u56fe\u7247\u3002", true);
      return null;
    }
    if (!state.segmentation) {
      setStatus(`\u8bf7\u5148\u70b9\u51fb鈥淺u533a\u5206\u8fde\u901a\u57df鈥漒uff0c\u518d\u6267\u884c${actionLabel}\u3002`, true);
      return null;
    }
    return state.segmentation;
  }

  function clearInspectorLock() {
    state.inspector.locked = null;
    renderInspector();
    drawHoverIndicators();
  }

  function domainLabel(domain) {
    if (domain === DOMAIN_BACKGROUND) return "\u80cc\u666f";
    if (domain === DOMAIN_SUBJECT) return "\u4e3b\u4f53";
    return "\u672a\u5206\u7c7b";
  }

  function countSameColorInDomain(canvas, segmentation, pixelX, pixelY, color) {
    if (!segmentation) return 0;
    const imageData = getPixelData(canvas);
    const { data } = imageData;
    const width = canvas.width;
    const selectedDomain = segmentation.mask[pixelY * width + pixelX];
    if (!selectedDomain) return 0;
    let count = 0;
    for (let y = 0; y < canvas.height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const index = y * width + x;
        if (segmentation.mask[index] !== selectedDomain) continue;
        const current = readColor(data, width, x, y);
        if (
          current.r === color.r &&
          current.g === color.g &&
          current.b === color.b &&
          current.a === color.a
        ) {
          count += 1;
        }
      }
    }
    return count;
  }

  function getCanvasPixelFromResultEvent(event) {
    if (!state.pixelCanvas) return null;
    const rect = resultCanvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const x = clamp(Math.floor((event.clientX - rect.left) / state.zoom), 0, state.pixelCanvas.width - 1);
    const y = clamp(Math.floor((event.clientY - rect.top) / state.zoom), 0, state.pixelCanvas.height - 1);
    return { x, y };
  }

  function getCanvasPixelFromSourceEvent(event) {
    if (!state.image || !state.sourcePreviewRect) return null;
    const rect = sourceCanvas.getBoundingClientRect();
    const localX = (event.clientX - rect.left) * (sourceCanvas.width / Math.max(1, rect.width));
    const localY = (event.clientY - rect.top) * (sourceCanvas.height / Math.max(1, rect.height));
    const preview = state.sourcePreviewRect;
    if (
      localX < preview.x ||
      localY < preview.y ||
      localX >= preview.x + preview.width ||
      localY >= preview.y + preview.height
    ) {
      return null;
    }
    const sourceX = clamp(
      Math.floor(((localX - preview.x) / Math.max(1, preview.width)) * state.image.width),
      0,
      state.image.width - 1
    );
    const sourceY = clamp(
      Math.floor(((localY - preview.y) / Math.max(1, preview.height)) * state.image.height),
      0,
      state.image.height - 1
    );
    if (state.pixelCanvas) {
      return {
        sourceX,
        sourceY,
        pixelX: clamp(Math.floor((sourceX / state.image.width) * state.pixelCanvas.width), 0, state.pixelCanvas.width - 1),
        pixelY: clamp(Math.floor((sourceY / state.image.height) * state.pixelCanvas.height), 0, state.pixelCanvas.height - 1),
      };
    }
    return { sourceX, sourceY, pixelX: null, pixelY: null };
  }

  function inspectorFromResultPixel(pixelX, pixelY, origin = "result", sourceInfo = null) {
    if (!state.pixelCanvas) return null;
    const segmentation = ensureSegmentation();
    const imageData = getPixelData(state.pixelCanvas);
    const color = readColor(imageData.data, state.pixelCanvas.width, pixelX, pixelY);
    const domain = segmentation ? segmentation.mask[pixelY * state.pixelCanvas.width + pixelX] : 0;
    const sourceX = sourceInfo?.sourceX ?? clamp(Math.floor((pixelX / state.pixelCanvas.width) * state.image.width), 0, state.image.width - 1);
    const sourceY = sourceInfo?.sourceY ?? clamp(Math.floor((pixelY / state.pixelCanvas.height) * state.image.height), 0, state.image.height - 1);
    const nearestGap = segmentation?.backgroundGroups?.length
      ? Math.min(...segmentation.backgroundGroups.map((ref) => colorDistance(color, ref))).toFixed(1)
      : "-";

    return {
      origin,
      sourceX,
      sourceY,
      pixelX,
      pixelY,
      color,
      hex: toHex(color),
      domain,
      domainText: segmentation ? domainLabel(domain) : "未划分",
      sameColorCount: segmentation ? countSameColorInDomain(state.pixelCanvas, segmentation, pixelX, pixelY, color) : "-",
      backgroundDistance: nearestGap,
    };
  }

  function inspectorFromSourceEvent(event) {
    const mapped = getCanvasPixelFromSourceEvent(event);
    if (!mapped) return null;
    if (mapped.pixelX === null || mapped.pixelY === null || !state.pixelCanvas) {
      const previewData = sourceCtx.getImageData(
        clamp(Math.floor(event.offsetX * (sourceCanvas.width / Math.max(1, sourceCanvas.clientWidth))), 0, sourceCanvas.width - 1),
        clamp(Math.floor(event.offsetY * (sourceCanvas.height / Math.max(1, sourceCanvas.clientHeight))), 0, sourceCanvas.height - 1),
        1,
        1
      ).data;
      const color = { r: previewData[0], g: previewData[1], b: previewData[2], a: previewData[3] };
      return {
        origin: "source",
        sourceX: mapped.sourceX,
        sourceY: mapped.sourceY,
        pixelX: null,
        pixelY: null,
        color,
        hex: toHex(color),
        domain: 0,
        domainText: "未分类",
        sameColorCount: "-",
        backgroundDistance: "-",
      };
    }
    return inspectorFromResultPixel(mapped.pixelX, mapped.pixelY, "source", mapped);
  }

  function currentInspector() {
    return state.inspector.locked || state.inspector.hover;
  }

  function refreshInspectorState() {
    if (
      state.inspector.locked &&
      state.inspector.locked.pixelX !== null &&
      state.inspector.locked.pixelY !== null &&
      state.pixelCanvas
    ) {
      state.inspector.locked = inspectorFromResultPixel(
        state.inspector.locked.pixelX,
        state.inspector.locked.pixelY,
        state.inspector.locked.origin || "result",
        { sourceX: state.inspector.locked.sourceX, sourceY: state.inspector.locked.sourceY }
      );
    }
    if (
      state.inspector.hover &&
      state.inspector.hover.pixelX !== null &&
      state.inspector.hover.pixelY !== null &&
      state.pixelCanvas
    ) {
      state.inspector.hover = inspectorFromResultPixel(
        state.inspector.hover.pixelX,
        state.inspector.hover.pixelY,
        state.inspector.hover.origin || "result",
        { sourceX: state.inspector.hover.sourceX, sourceY: state.inspector.hover.sourceY }
      );
    }
  }

  function renderInspector() {
    const info = currentInspector();
    $("pixelLockState").textContent = state.inspector.locked ? "已锁定，拖动画布解除" : "悬停模式";
    const canRemoveLockedPixel = !!(
      state.inspector.locked &&
      state.pixelCanvas &&
      state.inspector.locked.pixelX !== null &&
      state.inspector.locked.pixelY !== null
    );
    $("removeLockedPixelBtn").disabled = !canRemoveLockedPixel;
    if (!info) {
      $("sourceCoordValue").textContent = "-";
      $("pixelCoordValue").textContent = "-";
      $("pixelHexValue").textContent = "-";
      $("pixelRgbValue").textContent = "-";
      $("pixelDomainValue").textContent = state.segmentation ? "未分类 · 未取样" : "未划分 · 未取样";
      $("pixelSameColorValue").textContent = "-";
      $("pixelDistanceValue").textContent = "-";
      $("pixelHintValue").textContent = state.pickAction
        ? "点击像素执行当前操作"
        : (state.segmentation ? "双击锁定，拖动画布解除" : "先区分连通域再查看域信息");
      return;
    }
    $("sourceCoordValue").textContent = `X:${info.sourceX} Y:${info.sourceY}`;
    $("pixelCoordValue").textContent = info.pixelX === null ? "-" : `X:${info.pixelX} Y:${info.pixelY}`;
    $("pixelHexValue").textContent = info.hex;
    const isRemovedPixel = info.color.a === 0;
    const pixelPresenceText = isRemovedPixel ? "透明像素" : "实体像素";
    const domainStateText = isRemovedPixel ? "已清除" : "保留中";
    $("pixelRgbValue").textContent = `${info.color.r}, ${info.color.g}, ${info.color.b} / ${info.color.a} · ${pixelPresenceText}`;
    $("pixelDomainValue").textContent = `${info.domainText} · ${domainStateText}`;
    $("pixelSameColorValue").textContent = `${info.sameColorCount}`;
    $("pixelDistanceValue").textContent = `${info.backgroundDistance}`;
    $("pixelHintValue").textContent = state.pickAction
      ? "点击像素执行当前操作"
      : (state.inspector.locked ? "拖动画布解除锁定" : "双击锁定，拖动画布解除");
  }

  function drawSourceHighlight(info) {
    clearCanvas(sourceOverlayCtx, sourceOverlayCanvas);
    if (!info || !state.sourcePreviewRect || !state.image) return;
    sourceOverlayCtx.strokeStyle = "#18a970";
    sourceOverlayCtx.lineWidth = 2;
    sourceOverlayCtx.fillStyle = "rgba(24, 169, 112, 0.12)";
    sourceOverlayCtx.beginPath();
    if (info.pixelX !== null && info.pixelY !== null && state.pixelCanvas) {
      const cellW = state.sourcePreviewRect.width / state.pixelCanvas.width;
      const cellH = state.sourcePreviewRect.height / state.pixelCanvas.height;
      const x = state.sourcePreviewRect.x + info.pixelX * cellW;
      const y = state.sourcePreviewRect.y + info.pixelY * cellH;
      sourceOverlayCtx.rect(x + 1, y + 1, Math.max(2, cellW - 2), Math.max(2, cellH - 2));
      sourceOverlayCtx.fill();
      sourceOverlayCtx.stroke();
      sourceOverlayCtx.beginPath();
      sourceOverlayCtx.moveTo(x + cellW / 2, y);
      sourceOverlayCtx.lineTo(x + cellW / 2, y + cellH);
      sourceOverlayCtx.moveTo(x, y + cellH / 2);
      sourceOverlayCtx.lineTo(x + cellW, y + cellH / 2);
      sourceOverlayCtx.stroke();
    } else {
      const x = state.sourcePreviewRect.x + (info.sourceX / state.image.width) * state.sourcePreviewRect.width;
      const y = state.sourcePreviewRect.y + (info.sourceY / state.image.height) * state.sourcePreviewRect.height;
      sourceOverlayCtx.strokeRect(x - 4, y - 4, 8, 8);
    }
  }

  function drawResultHighlight(info) {
    clearCanvas(hoverCtx, hoverCanvas);
    if (!info || info.pixelX === null || info.pixelY === null || !state.pixelCanvas) return;
    const x = info.pixelX * state.zoom;
    const y = info.pixelY * state.zoom;
    const size = Math.max(4, state.zoom);
    const isLocked = !!state.inspector.locked && info.pixelX === state.inspector.locked.pixelX && info.pixelY === state.inspector.locked.pixelY;

    if (isLocked) {
      const glowPad = Math.max(6, Math.round(state.zoom * 0.55));
      hoverCtx.fillStyle = "rgba(24, 169, 112, 0.18)";
      hoverCtx.fillRect(x - glowPad / 2, y - glowPad / 2, size + glowPad, size + glowPad);
      hoverCtx.strokeStyle = "rgba(24, 169, 112, 0.9)";
      hoverCtx.lineWidth = Math.max(3, Math.min(6, Math.round(state.zoom * 0.22)));
      hoverCtx.strokeRect(x + 1.5, y + 1.5, Math.max(2, size - 3), Math.max(2, size - 3));
      hoverCtx.strokeStyle = "rgba(255, 255, 255, 0.96)";
      hoverCtx.lineWidth = 1.5;
      hoverCtx.strokeRect(x + 4, y + 4, Math.max(2, size - 8), Math.max(2, size - 8));
    } else {
      hoverCtx.strokeStyle = "#18a970";
      hoverCtx.lineWidth = 2;
      hoverCtx.fillStyle = "rgba(24, 169, 112, 0.12)";
      hoverCtx.fillRect(x + 1, y + 1, Math.max(2, size - 2), Math.max(2, size - 2));
      hoverCtx.strokeRect(x + 1, y + 1, Math.max(2, size - 2), Math.max(2, size - 2));
    }

    hoverCtx.beginPath();
    hoverCtx.strokeStyle = isLocked ? "rgba(24, 169, 112, 0.98)" : "#18a970";
    hoverCtx.lineWidth = isLocked ? 2.5 : 2;
    hoverCtx.moveTo(x + size / 2, y);
    hoverCtx.lineTo(x + size / 2, y + size);
    hoverCtx.moveTo(x, y + size / 2);
    hoverCtx.lineTo(x + size, y + size / 2);
    hoverCtx.stroke();
  }

  function drawLockPreview(info) {
    clearCanvas(lockPreviewCtx, lockPreviewCanvas);
    if (!info || !state.inspector.locked || info.pixelX === null || info.pixelY === null || !state.pixelCanvas) {
      lockPreview.classList.add("hidden");
      return;
    }

    const radius = 2;
    const cells = radius * 2 + 1;
    const block = clamp(Math.round(48 / Math.max(1, state.zoom)) + 8, 10, 28);
    const previewSize = cells * block;
    lockPreviewCanvas.width = previewSize;
    lockPreviewCanvas.height = previewSize;
    $("lockPreviewMeta").textContent = `${block}x 放大`;
    lockPreviewCtx.imageSmoothingEnabled = false;

    const imageData = getPixelData(state.pixelCanvas);
    for (let dy = -radius; dy <= radius; dy += 1) {
      for (let dx = -radius; dx <= radius; dx += 1) {
        const px = clamp(info.pixelX + dx, 0, state.pixelCanvas.width - 1);
        const py = clamp(info.pixelY + dy, 0, state.pixelCanvas.height - 1);
        const color = readColor(imageData.data, state.pixelCanvas.width, px, py);
        lockPreviewCtx.fillStyle = `rgba(${color.r}, ${color.g}, ${color.b}, ${Math.max(color.a / 255, 0.18)})`;
        lockPreviewCtx.fillRect((dx + radius) * block, (dy + radius) * block, block, block);
      }
    }

    lockPreviewCtx.strokeStyle = "rgba(24, 169, 112, 0.35)";
    lockPreviewCtx.lineWidth = 1;
    for (let i = 0; i <= cells; i += 1) {
      const line = i * block + 0.5;
      lockPreviewCtx.beginPath();
      lockPreviewCtx.moveTo(line, 0);
      lockPreviewCtx.lineTo(line, previewSize);
      lockPreviewCtx.stroke();
      lockPreviewCtx.beginPath();
      lockPreviewCtx.moveTo(0, line);
      lockPreviewCtx.lineTo(previewSize, line);
      lockPreviewCtx.stroke();
    }

    const center = radius * block;
    lockPreviewCtx.strokeStyle = "#18a970";
    lockPreviewCtx.lineWidth = 4;
    lockPreviewCtx.strokeRect(center + 1.5, center + 1.5, Math.max(2, block - 3), Math.max(2, block - 3));
    lockPreviewCtx.lineWidth = 2;
    lockPreviewCtx.beginPath();
    lockPreviewCtx.moveTo(center + block / 2, 0);
    lockPreviewCtx.lineTo(center + block / 2, previewSize);
    lockPreviewCtx.moveTo(0, center + block / 2);
    lockPreviewCtx.lineTo(previewSize, center + block / 2);
    lockPreviewCtx.stroke();

    const anchorX = info.pixelX * state.zoom + state.offsetX + state.zoom + 22;
    const anchorY = info.pixelY * state.zoom + state.offsetY - 16;
    const shellWidth = workspaceShell.clientWidth;
    const shellHeight = workspaceShell.clientHeight;
    const left = clamp(anchorX, 10, Math.max(10, shellWidth - previewSize - 22));
    const top = clamp(anchorY, 10, Math.max(10, shellHeight - previewSize - 40));
    lockPreview.style.left = `${left}px`;
    lockPreview.style.top = `${top}px`;
    lockPreview.classList.remove("hidden");
  }

  function drawHoverIndicators() {
    refreshInspectorState();
    const info = currentInspector();
    drawSourceHighlight(info);
    drawResultHighlight(info);
    drawLockPreview(info);
  }

  function resetInteractiveState() {
    state.segmentation = null;
    state.pickAction = "";
    state.inspector.hover = null;
    state.inspector.locked = null;
    renderInspector();
    drawHoverIndicators();
  }

  function disableActionButtons() {
    $("downloadPixelBtn").disabled = true;
        $("undoPixelBtn").disabled = true;
    $("normalizePaletteBtn").disabled = true;
    $("normalizeBackgroundBtn").disabled = true;
    $("segmentBtn").disabled = true;
    $("removeSameColorBtn").disabled = true;
    $("clearBgBtn").disabled = true;
    $("applyZipSideBtn").disabled = true;
  }

  function enableActionButtons() {
    const hasCanvas = !!state.pixelCanvas;
    const zipReady = state.mode === "zip" && !!state.batchOutputBlob;
    const zipCanApply = state.mode === "zip" && state.pipeline.length && state.batchEntries.length;
    $("downloadPixelBtn").disabled = state.mode === "zip" ? !zipReady : !hasCanvas || !state.outputBlob;
        $("undoPixelBtn").disabled = !hasCanvas || state.history.length === 0;
    $("normalizePaletteBtn").disabled = !hasCanvas;
    $("normalizeBackgroundBtn").disabled = !hasCanvas;
    $("segmentBtn").disabled = !hasCanvas;
    $("removeSameColorBtn").disabled = !hasCanvas;
    $("clearBgBtn").disabled = !hasCanvas;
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
    if (existing) Object.assign(existing, next);
    else state.pipeline.push(next);
    renderPipeline();
    enableActionButtons();
  }

  function setMode(mode) {
    state.mode = mode;
    const isZip = mode === "zip";
    $("singleInputSection").classList.toggle("hidden", isZip);
    $("zipInputSection").classList.toggle("hidden", !isZip);
    $("zipActionBox").classList.toggle("hidden", !isZip);
    $("singleModeBtn").className = `${isZip ? "ghost" : "primary"} compact`;
    $("zipModeBtn").className = `${isZip ? "primary" : "ghost"} compact`;
    $("downloadPixelBtn").textContent = isZip ? "下载 ZIP 包" : "下载 PNG";
    state.pixelCanvas = null;
    state.outputBlob = null;
    state.history = [];
    state.pipeline = [];
    state.batchEntries = [];
    state.batchZipFile = null;
    state.batchOutputBlob = null;
    renderPipeline();
    resetInteractiveState();
    clearCanvas(resultCtx, resultCanvas);
    clearCanvas(gridCtx, gridCanvas);
    clearCanvas(hoverCtx, hoverCanvas);
    setStatus(isZip ? "等待导入 ZIP 包" : "等待导入图片");
    setPickStatus("等待取样");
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
      $("pixelFileMeta").textContent = `${bytesLabel(state.batchZipFile.size)} · ZIP · ${state.batchEntries.length} 张图片`;
    } else {
      $("pixelFileName").textContent = state.file.name;
      $("pixelFileMeta").textContent = `${bytesLabel(state.file.size)} · ${state.file.type || "image/*"}`;
    }
  }

  function drawSourcePreview() {
    clearCanvas(sourceCtx, sourceCanvas);
    if (!state.image) {
      state.sourcePreviewRect = null;
      clearCanvas(sourceOverlayCtx, sourceOverlayCanvas);
      return;
    }
    const rect = fitRect(state.image.width, state.image.height, sourceCanvas.width, sourceCanvas.height);
    state.sourcePreviewRect = rect;
    sourceCtx.imageSmoothingEnabled = false;
    sourceCtx.drawImage(state.image, rect.x, rect.y, rect.width, rect.height);
    drawHoverIndicators();
  }

  function snapshotCanvas() {
    if (!state.pixelCanvas) return;
    const ctx = state.pixelCanvas.getContext("2d", { willReadFrequently: true });
    const imageData = ctx.getImageData(0, 0, state.pixelCanvas.width, state.pixelCanvas.height);
    state.history.push({
      width: state.pixelCanvas.width,
      height: state.pixelCanvas.height,
      data: new Uint8ClampedArray(imageData.data),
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
    state.history = [];
    state.pipeline = [];
    state.batchZipFile = null;
    state.batchEntries = [];
    state.batchOutputBlob = null;
    state.sourcePreviewRect = null;
    $("pixelInput").value = "";
    $("zipInput").value = "";
    $("pixelMeta").textContent = "尚未生成";
    $("zoomLabel").textContent = "8x";
    renderFile();
    disableActionButtons();
    renderPipeline();
    clearCanvas(sourceCtx, sourceCanvas);
    clearCanvas(sourceOverlayCtx, sourceOverlayCanvas);
    clearCanvas(resultCtx, resultCanvas);
    clearCanvas(gridCtx, gridCanvas);
    clearCanvas(hoverCtx, hoverCanvas);
    workspace.style.width = "256px";
    workspace.style.height = "256px";
    workspace.style.transform = "translate(0px, 0px)";
    workspaceShell.classList.remove("dragging");
    $("zipSummary").classList.add("hidden");
    setStatus(state.mode === "zip" ? "等待导入 ZIP 包" : "等待导入图片");
    setPickStatus("等待取样");
    setTolerance(240);
    resetInteractiveState();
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
    state.segmentation = null;
    renderFile();
    drawSourcePreview();
    clearCanvas(resultCtx, resultCanvas);
    clearCanvas(gridCtx, gridCanvas);
    clearCanvas(hoverCtx, hoverCanvas);
    disableActionButtons();
    $("pixelMeta").textContent = `原图 ${image.width} × ${image.height}`;
    setStatus("图片已加载，可以开始转换。", false);
    setPickStatus("等待取样");
    resetInteractiveState();
  }

  async function loadZipFile(file) {
    if (!isZipArchive(file)) {
      if (isKnownArchiveButNotZip(file)) {
        rejectUnsupportedArchive(file);
        return;
      }
      throw new Error("批量模式目前只支持 ZIP 压缩包。");
    }
    if (!window.JSZip) throw new Error("当前环境未加载 ZIP 处理库");
    const zip = await JSZip.loadAsync(file);
    const entries = [];
    zip.forEach((relativePath, entry) => {
      if (!entry.dir && /\.(png|jpg|jpeg|webp|bmp)$/i.test(relativePath)) {
        entries.push(entry);
      }
    });
    if (!entries.length) throw new Error("ZIP 中未找到可处理的图片文件");
    state.batchZipFile = file;
    state.batchEntries = entries;
    state.pipeline = [];
    state.batchOutputBlob = null;
    $("zipSummary").classList.remove("hidden");
    $("zipName").textContent = file.name;
    $("zipMeta").textContent = `${bytesLabel(file.size)} · ${entries.length} 张图片`;

    const firstBlob = await entries[0].async("blob");
    const firstFile = new File([firstBlob], entries[0].name.split("/").pop(), { type: firstBlob.type || "image/png" });
    await loadImageFile(firstFile);
    renderPipeline();
    setStatus("ZIP 已导入，当前使用第 1 张图作为模板。", false);
    enableActionButtons();
  }

  function sampleAverage(ctx, sx, sy, sw, sh) {
    const imageData = ctx.getImageData(sx, sy, sw, sh).data;
    let r = 0;
    let g = 0;
    let b = 0;
    let a = 0;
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
      a: Math.round(a / count),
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
      const color = { r: data[i], g: data[i + 1], b: data[i + 2], a: data[i + 3] };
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
    const { data } = imageData;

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

        const index = (py * w + px) * 4;
        data[index] = paletteLevels ? quantizeChannel(color.r, paletteLevels) : color.r;
        data[index + 1] = paletteLevels ? quantizeChannel(color.g, paletteLevels) : color.g;
        data[index + 2] = paletteLevels ? quantizeChannel(color.b, paletteLevels) : color.b;
        data[index + 3] = color.a;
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
      samplingMode: $("samplingMode").value || "center",
    });
  }

  function quantizeChannel(value, levels) {
    if (levels <= 1) return value;
    const step = 255 / (levels - 1);
    return clamp(Math.round(value / step) * step, 0, 255);
  }

  function parseResolution() {
    const [w, h] = String($("resolutionPreset").value || "64x64")
      .split("x")
      .map((v) => Number(v) || 64);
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
    hoverCanvas.width = width;
    hoverCanvas.height = height;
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

    drawHoverIndicators();
    await updateOutputBlob();
  }

  function currentConvertOptions() {
    return {
      resolution: parseResolution(),
      paletteLimit: Number($("paletteLimit").value || 0),
      samplingMode: $("samplingMode").value || "center",
    };
  }

  async function pixelize() {
    if (!state.image) {
      setStatus("请先导入图片。", true);
      return;
    }
    state.pixelCanvas = buildPixelCanvas();
    state.history = [];
    state.segmentation = null;
    await renderWorkspace(true);
    const options = currentConvertOptions();
    const samplingLabel = options.samplingMode === "average" ? "区域平均" : "中心采样";
    $("pixelMeta").textContent = `输出 ${options.resolution.w} × ${options.resolution.h} · ${samplingLabel}${options.paletteLimit ? ` · ${options.paletteLimit} 色` : ""}`;
    setStatus("图片已转换为像素画布。", false);
    setPickStatus("等待取样");
    resetInteractiveState();
    enableActionButtons();

    recordStep(
      "pixelize",
      `转换：${options.resolution.w}×${options.resolution.h} / ${samplingLabel}${options.paletteLimit ? ` / ${options.paletteLimit} 色` : ""}`,
      (canvas) => buildPixelCanvasFromImage(canvas, options),
      options
    );
  }

  function segmentDomains() {
    if (!state.pixelCanvas) {
      setStatus("请先转换图片。", true);
      return null;
    }
    state.segmentation = buildSegmentation(state.pixelCanvas, getTolerance());
    const segmentation = state.segmentation;
    setStatus(`连通域划分完成：背景 ${segmentation.backgroundCount} 像素，主体 ${segmentation.subjectCount} 像素。`, false);
    setPickStatus("当前结果基于背景容差，可继续统一背景域或去除背景域。", false);
    renderInspector();
    drawHoverIndicators();
    return segmentation;
  }

  function cloneSegmentation(segmentation) {
    if (!segmentation) return null;
    return {
      ...segmentation,
      mask: new Uint8Array(segmentation.mask),
      backgroundGroups: Array.isArray(segmentation.backgroundGroups)
        ? segmentation.backgroundGroups.map((group) => ({ ...group }))
        : [],
      targetColor: segmentation.targetColor ? { ...segmentation.targetColor } : null,
    };
  }

  function applyToBackgroundDomain(canvas, segmentation, fn) {
    const activeSegmentation = segmentation ? cloneSegmentation(segmentation) : buildSegmentation(canvas, getTolerance());
    const next = cloneCanvas(canvas);
    const ctx = next.getContext("2d", { willReadFrequently: true });
    const imageData = ctx.getImageData(0, 0, next.width, next.height);
    fn(imageData, activeSegmentation);
    ctx.putImageData(imageData, 0, 0);
    return { canvas: next, segmentation: activeSegmentation };
  }

  async function normalizeBackground() {
    const segmentation = requireSegmentation("统一背景域");
    if (!segmentation) return;
    snapshotCanvas();
    const tolerance = getTolerance();
    const rawTolerance = getToleranceRaw();
    const { canvas, segmentation: appliedSegmentation } = applyToBackgroundDomain(state.pixelCanvas, segmentation, (imageData, segment) => {
      if (!segment.targetColor) return;
      const { data } = imageData;
      for (let i = 0; i < segment.mask.length; i += 1) {
        if (segment.mask[i] !== DOMAIN_BACKGROUND) continue;
        data[i * 4] = segment.targetColor.r;
        data[i * 4 + 1] = segment.targetColor.g;
        data[i * 4 + 2] = segment.targetColor.b;
      }
    });
    state.pixelCanvas = canvas;
    state.segmentation = appliedSegmentation;
    await renderWorkspace(false);
    setStatus(`统一背景域完成，处理 ${appliedSegmentation.backgroundCount} 个背景像素。`, false);
    setPickStatus("背景域只会作用在边缘连通区域。", false);

    recordStep(
      "normalizeBackground",
      `统一背景域：容差 ${rawTolerance} (${tolerance.toFixed(1)})`,
      (sourceCanvasRef) => applyToBackgroundDomain(sourceCanvasRef, buildSegmentation(sourceCanvasRef, tolerance), (imageData, segment) => {
        if (!segment.targetColor) return;
        const { data } = imageData;
        for (let i = 0; i < segment.mask.length; i += 1) {
          if (segment.mask[i] !== DOMAIN_BACKGROUND) continue;
          data[i * 4] = segment.targetColor.r;
          data[i * 4 + 1] = segment.targetColor.g;
          data[i * 4 + 2] = segment.targetColor.b;
        }
      }).canvas,
      { tolerance, rawTolerance }
    );
  }

  async function clearBackgroundDomain() {
    const segmentation = requireSegmentation("去除背景域");
    if (!segmentation) return;
    snapshotCanvas();
    const tolerance = getTolerance();
    const rawTolerance = getToleranceRaw();
    const { canvas, segmentation: appliedSegmentation } = applyToBackgroundDomain(state.pixelCanvas, segmentation, (imageData, segment) => {
      const { data } = imageData;
      for (let i = 0; i < segment.mask.length; i += 1) {
        if (segment.mask[i] !== DOMAIN_BACKGROUND) continue;
        data[i * 4 + 3] = 0;
      }
    });
    state.pixelCanvas = canvas;
    state.segmentation = appliedSegmentation;
    await renderWorkspace(false);
    setStatus(`去除背景域完成，清除 ${appliedSegmentation.backgroundCount} 个背景像素。`, false);
    setPickStatus("主体域不会被这一操作影响。", false);

    recordStep(
      "clearBackground",
      `去除背景域：容差 ${rawTolerance} (${tolerance.toFixed(1)})`,
      (sourceCanvasRef) => applyToBackgroundDomain(sourceCanvasRef, buildSegmentation(sourceCanvasRef, tolerance), (imageData, segment) => {
        const { data } = imageData;
        for (let i = 0; i < segment.mask.length; i += 1) {
          if (segment.mask[i] !== DOMAIN_BACKGROUND) continue;
          data[i * 4 + 3] = 0;
        }
      }).canvas,
      { tolerance, rawTolerance }
    );
  }

  function beginRemoveSameColor() {
    if (!requireSegmentation("去除相同色块")) return;
    state.pickAction = "remove-same-color";
    setPickStatus("点击一个像素，只会在它所属的连通域内删除同色块。", false);
    renderInspector();
  }

  async function removeSameColorInDomain(pixelX, pixelY) {
    if (!state.pixelCanvas) return;
    const segmentation = requireSegmentation("去除相同色块");
    if (!segmentation) return;
    const selectedDomain = segmentation.mask[pixelY * state.pixelCanvas.width + pixelX];
    if (!selectedDomain) {
      setStatus("当前像素未被识别到有效连通域。", true);
      return;
    }

    snapshotCanvas();
    const tolerance = getTolerance();
    const rawTolerance = getToleranceRaw();
    const next = cloneCanvas(state.pixelCanvas);
    const ctx = next.getContext("2d", { willReadFrequently: true });
    const imageData = ctx.getImageData(0, 0, next.width, next.height);
    const { data, width } = imageData;
    const picked = readColor(data, width, pixelX, pixelY);
    let removed = 0;
    for (let i = 0; i < segmentation.mask.length; i += 1) {
      if (segmentation.mask[i] !== selectedDomain) continue;
      const current = readColor(data, width, i % width, Math.floor(i / width));
      if (
        current.r === picked.r &&
        current.g === picked.g &&
        current.b === picked.b &&
        current.a === picked.a
      ) {
        data[i * 4 + 3] = 0;
        removed += 1;
      }
    }
    ctx.putImageData(imageData, 0, 0);
    state.pixelCanvas = next;
    state.segmentation = null;
    state.pickAction = "remove-same-color";
    await renderWorkspace(false);
    setStatus(`\u5df2\u5728${domainLabel(selectedDomain)}\u57df\u4e2d\u5220\u9664 ${removed} \u4e2a\u540c\u8272\u50cf\u7d20\u3002`);
    setPickStatus("请重新区分连通域，或继续点击像素删除同色块。");

    recordStep(
      "removeSameColor",
      `\u53bb\u9664\u76f8\u540c\u8272\u5757\uff1a${domainLabel(selectedDomain)}\u57df / \u5750\u6807 ${pixelX},${pixelY} / \u5bb9\u5dee ${rawTolerance}`,
      (sourceCanvasRef) => {
        const segment = buildSegmentation(sourceCanvasRef, tolerance);
        const selected = segment.mask[pixelY * sourceCanvasRef.width + pixelX];
        const nextCanvas = cloneCanvas(sourceCanvasRef);
        const nextCtx = nextCanvas.getContext("2d", { willReadFrequently: true });
        const nextImage = nextCtx.getImageData(0, 0, nextCanvas.width, nextCanvas.height);
        const target = readColor(nextImage.data, nextCanvas.width, pixelX, pixelY);
        for (let i = 0; i < segment.mask.length; i += 1) {
          if (segment.mask[i] !== selected) continue;
          const current = readColor(nextImage.data, nextCanvas.width, i % nextCanvas.width, Math.floor(i / nextCanvas.width));
          if (
            current.r === target.r &&
            current.g === target.g &&
            current.b === target.b &&
            current.a === target.a
          ) {
            nextImage.data[i * 4 + 3] = 0;
          }
        }
        nextCtx.putImageData(nextImage, 0, 0);
        return nextCanvas;
      },
      { pixelX, pixelY, domain: selectedDomain, tolerance, rawTolerance }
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
    const { data } = imageData;
    const palette = [
      { r: 0, g: 0, b: 0 }, { r: 255, g: 255, b: 255 },
      { r: 255, g: 0, b: 0 }, { r: 0, g: 255, b: 0 },
      { r: 0, g: 0, b: 255 }, { r: 255, g: 255, b: 0 },
      { r: 255, g: 0, b: 255 }, { r: 0, g: 255, b: 255 },
      { r: 128, g: 128, b: 128 }, { r: 192, g: 192, b: 192 },
      { r: 128, g: 0, b: 0 }, { r: 0, g: 128, b: 0 },
      { r: 0, g: 0, b: 128 }, { r: 128, g: 128, b: 0 },
      { r: 128, g: 0, b: 128 }, { r: 0, g: 128, b: 128 },
    ];

    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] === 0) continue;
      const nearest = findNearestPaletteColor({ r: data[i], g: data[i + 1], b: data[i + 2] }, palette);
      data[i] = nearest.r;
      data[i + 1] = nearest.g;
      data[i + 2] = nearest.b;
    }
    ctx.putImageData(imageData, 0, 0);
    state.segmentation = null;
    await renderWorkspace(false);
    setStatus("标准色吸附完成。", false);

    recordStep("normalizePalette", "标准色吸附", (canvas) => {
      const next = cloneCanvas(canvas);
      const nextCtx = next.getContext("2d", { willReadFrequently: true });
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

  function downloadOutput() {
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

  async function applyPipelineToZip() {
    if (!state.batchEntries.length || !window.JSZip) return;
    if (!state.pipeline.length) {
      setStatus("请先在模板图上完成至少一步可批量复用的处理操作。", true);
      return;
    }
    const outputZip = new JSZip();
    setStatus("正在将模板流程覆盖到 ZIP 包...", false);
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
    setStatus("ZIP 批处理完成，可下载 ZIP 包。", false);
  }

  function beginDrag(event) {
    if (!state.pixelCanvas || event.button !== 0) return;
    if (state.inspector.locked) {
      clearInspectorLock();
    }
    state.drag = {
      startX: event.clientX,
      startY: event.clientY,
      offsetX: state.offsetX,
      offsetY: state.offsetY,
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

  function onWheelZoom(event) {
    if (!state.pixelCanvas) return;
    event.preventDefault();
    const nextZoom = event.deltaY < 0 ? state.zoom + 1 : state.zoom - 1;
    state.zoom = clamp(nextZoom, 2, 32);
    renderWorkspace(false);
  }

  function handleResultHover(event) {
    const pixel = getCanvasPixelFromResultEvent(event);
    if (!pixel) return;
    state.inspector.hover = inspectorFromResultPixel(pixel.x, pixel.y);
    renderInspector();
    drawHoverIndicators();
  }

  function handleSourceHover(event) {
    state.inspector.hover = inspectorFromSourceEvent(event);
    renderInspector();
    drawHoverIndicators();
  }

  function clearHoverIfUnlocked() {
    if (state.inspector.locked) return;
    state.inspector.hover = null;
    renderInspector();
    drawHoverIndicators();
  }

  function lockCurrentInspector() {
    if (!state.inspector.hover) return;
    state.inspector.locked = { ...state.inspector.hover };
    renderInspector();
    drawHoverIndicators();
  }

  function canNudgeLockedPixel() {
    return !!(
      state.inspector.locked &&
      state.pixelCanvas &&
      state.inspector.locked.pixelX !== null &&
      state.inspector.locked.pixelY !== null
    );
  }

  function nudgeLockedPixel(deltaX, deltaY) {
    if (!canNudgeLockedPixel()) return;
    const nextX = clamp(state.inspector.locked.pixelX + deltaX, 0, state.pixelCanvas.width - 1);
    const nextY = clamp(state.inspector.locked.pixelY + deltaY, 0, state.pixelCanvas.height - 1);
    if (nextX === state.inspector.locked.pixelX && nextY === state.inspector.locked.pixelY) return;
    state.inspector.locked = inspectorFromResultPixel(nextX, nextY, "result");
    state.inspector.hover = { ...state.inspector.locked };
    renderInspector();
    drawHoverIndicators();
  }

  async function removeLockedPixel() {
    if (!canNudgeLockedPixel()) return;
    snapshotCanvas();
    const { pixelX, pixelY, sourceX, sourceY, origin } = state.inspector.locked;
    const next = cloneCanvas(state.pixelCanvas);
    const ctx = next.getContext("2d", { willReadFrequently: true });
    const imageData = ctx.getImageData(0, 0, next.width, next.height);
    const index = (pixelY * next.width + pixelX) * 4 + 3;
    imageData.data[index] = 0;
    ctx.putImageData(imageData, 0, 0);
    state.pixelCanvas = next;
    state.segmentation = null;
    await renderWorkspace(false);
    state.inspector.locked = inspectorFromResultPixel(pixelX, pixelY, origin || "result", { sourceX, sourceY });
    state.inspector.hover = { ...state.inspector.locked };
    setStatus(`已去除锁定像素 (${pixelX}, ${pixelY})。`, false);
    setPickStatus("如需继续域相关操作，请重新区分连通域。", false);
    renderInspector();
    drawHoverIndicators();
    enableActionButtons();
  }

  function isEditableTarget(target) {
    if (!target) return false;
    const tag = String(target.tagName || "").toUpperCase();
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || !!target.isContentEditable;
  }

  function handleLockedPixelKeydown(event) {
    if (isEditableTarget(event.target) || !canNudgeLockedPixel()) return;
    const moves = {
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
    };
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    nudgeLockedPixel(move[0], move[1]);
  }

  async function handleResultClick(event) {
    if (state.pickAction !== "remove-same-color") return;
    const pixel = getCanvasPixelFromResultEvent(event);
    if (!pixel) return;
    await removeSameColorInDomain(pixel.x, pixel.y);
  }

  async function handleSourceClick(event) {
    if (state.pickAction !== "remove-same-color" || !state.pixelCanvas) return;
    const mapped = getCanvasPixelFromSourceEvent(event);
    if (!mapped || mapped.pixelX === null || mapped.pixelY === null) return;
    await removeSameColorInDomain(mapped.pixelX, mapped.pixelY);
  }

  $("singleModeBtn").addEventListener("click", () => setMode("single"));
  $("zipModeBtn").addEventListener("click", () => setMode("zip"));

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
    if (!isZipArchive(file)) {
      if (isKnownArchiveButNotZip(file)) {
        rejectUnsupportedArchive(file);
        return;
      }
      $("zipInput").value = "";
      setStatus("批量模式目前只支持 ZIP 压缩包。", true);
      window.alert("当前选择的文件不是 ZIP 压缩包。\n\n请改为上传 .zip 文件。");
      return;
    }
    try {
      await loadZipFile(file);
    } catch (error) {
      setStatus(error.message, true);
    }
  });

  $("bgTolerance").addEventListener("input", () => {
    setTolerance($("bgTolerance").value);
    state.segmentation = null;
    setStatus("背景容差已更新，请重新点击“区分连通域”。");
    renderInspector();
  });
  $("bgToleranceInput").addEventListener("input", () => {
    setTolerance($("bgToleranceInput").value);
    state.segmentation = null;
    setStatus("背景容差已更新，请重新点击“区分连通域”。");
    renderInspector();
  });
  $("clearPixelBtn").addEventListener("click", clearAll);
  $("pixelizeBtn").addEventListener("click", pixelize);
  $("segmentBtn").addEventListener("click", segmentDomains);
  $("undoPixelBtn").addEventListener("click", async () => {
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
    state.segmentation = null;
    await renderWorkspace(false);
    setStatus("已撤回上一步。");
  });
  $("normalizePaletteBtn").addEventListener("click", normalizePalette);
  $("normalizeBackgroundBtn").addEventListener("click", normalizeBackground);
  $("removeSameColorBtn").addEventListener("click", beginRemoveSameColor);
  $("clearBgBtn").addEventListener("click", clearBackgroundDomain);
  $("removeLockedPixelBtn").addEventListener("click", removeLockedPixel);
  $("applyZipSideBtn").addEventListener("click", applyPipelineToZip);
  $("downloadPixelBtn").addEventListener("click", downloadOutput);
    $("showGrid").addEventListener("change", drawGrid);

  workspaceShell.addEventListener("wheel", onWheelZoom, { passive: false });
  workspaceShell.addEventListener("mousedown", beginDrag);
  window.addEventListener("mousemove", moveDrag);
  window.addEventListener("mouseup", endDrag);
  window.addEventListener("keydown", handleLockedPixelKeydown);
  workspaceShell.addEventListener("mouseleave", endDrag);

  resultCanvas.addEventListener("mousemove", handleResultHover);
  resultCanvas.addEventListener("mouseleave", clearHoverIfUnlocked);
  resultCanvas.addEventListener("dblclick", (event) => {
    handleResultHover(event);
    lockCurrentInspector();
  });
  resultCanvas.addEventListener("click", handleResultClick);

  sourceCanvas.addEventListener("mousemove", handleSourceHover);
  sourceCanvas.addEventListener("mouseleave", clearHoverIfUnlocked);
  sourceCanvas.addEventListener("dblclick", (event) => {
    handleSourceHover(event);
    lockCurrentInspector();
  });
  sourceCanvas.addEventListener("click", handleSourceClick);

  clearAll();
  setMode("single");
})();
