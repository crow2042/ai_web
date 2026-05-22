(() => {
  const $ = (id) => document.getElementById(id);
  const state = {
    videoFiles: [],
    jobs: [],
    busy: false
  };

  function setStatus(message, isError = false) {
    const node = $("videoStatus");
    node.textContent = message || "";
    node.style.color = isError ? "#c93636" : "#647084";
  }

  async function request(url, options = {}) {
    const response = await fetch(url, options);
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || "请求失败");
    return payload;
  }

  function bytesLabel(size) {
    const num = Number(size || 0);
    if (num >= 1024 * 1024) return `${(num / (1024 * 1024)).toFixed(2)} MB`;
    if (num >= 1024) return `${(num / 1024).toFixed(2)} KB`;
    return `${num} B`;
  }

  function updateProgress(percent, label) {
    $("progressValue").style.width = `${Math.max(0, Math.min(100, percent || 0))}%`;
    $("progressMeta").textContent = label || "未开始";
  }

  function renderSelectedFiles() {
    const card = $("videoFileCard");
    const list = $("selectedVideoList");
    if (!state.videoFiles.length) {
      card.classList.add("hidden");
      $("videoFileName").textContent = "未选择视频";
      $("videoFileMeta").textContent = "";
      list.innerHTML = "";
      return;
    }
    card.classList.remove("hidden");
    $("videoFileName").textContent = `已选择 ${state.videoFiles.length} 个视频`;
    const totalSize = state.videoFiles.reduce((sum, file) => sum + Number(file.size || 0), 0);
    $("videoFileMeta").textContent = `总大小 ${bytesLabel(totalSize)}`;
    list.innerHTML = state.videoFiles.map((file, index) => `
      <div class="video-file-item">
        <div>
          <strong>${index + 1}. ${escapeHtml(file.name)}</strong>
          <span>${bytesLabel(file.size)} · ${escapeHtml(file.type || "video/*")}</span>
        </div>
      </div>
    `).join("");
  }

  function clearFiles() {
    state.videoFiles = [];
    $("videoInput").value = "";
    renderSelectedFiles();
    renderResults();
    $("jobSummary").textContent = "暂无任务";
    updateProgress(0, "未开始");
    setStatus("等待上传视频");
  }

  function pickFiles(fileList) {
    const files = Array.from(fileList || []).filter((item) => String(item.type || "").startsWith("video/"));
    if (!files.length) return;
    state.videoFiles = files;
    renderSelectedFiles();
    renderResults();
    setStatus(`已选择 ${files.length} 个视频，可开始顺序拆帧。`);
  }

  function escapeHtml(value) {
    return String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function statusLabel(status) {
    if (status === "queued") return "排队中";
    if (status === "extracting") return "拆帧中";
    if (status === "zipping") return "打包中";
    if (status === "done") return "已完成";
    if (status === "failed") return "失败";
    return "等待中";
  }

  function renderResults() {
    const box = $("resultBox");
    if (!state.jobs.length) {
      box.innerHTML = '<div class="placeholder">批量任务开始后，这里会列出每个视频的状态和对应 zip 下载入口。</div>';
      return;
    }
    box.innerHTML = `
      <div class="result-list">
        ${state.jobs.map((job, index) => `
          <div class="result-item">
            <div class="result-item-top">
              <strong>${index + 1}. ${escapeHtml(job.fileName || `视频 ${index + 1}`)}</strong>
              <span class="result-badge ${job.status === "done" ? "done" : job.status === "failed" ? "failed" : ""}">${statusLabel(job.status)}</span>
            </div>
            <span>${job.status === "done"
              ? `共导出 ${job.frameCount || 0} 张 PNG，下载名：${escapeHtml(job.zipName || "result.zip")}`
              : job.status === "failed"
                ? escapeHtml(job.error || "处理失败")
                : `等待顺序处理，zip 将沿用视频名导出`}</span>
            ${job.status === "done" && job.zipUrl
              ? `<a class="primary compact" href="${job.zipUrl}">下载 ${escapeHtml(job.zipName || "zip")}</a>`
              : ""}
          </div>
        `).join("")}
      </div>
    `;
  }

  async function pollJob(jobId) {
    while (true) {
      const data = await request(`/api/video/status?jobId=${encodeURIComponent(jobId)}`);
      const target = state.jobs.find((item) => item.jobId === jobId);
      if (target) Object.assign(target, data);
      renderResults();
      if (data.status === "done" || data.status === "failed") return data;
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  }

  async function startExtract() {
    if (!state.videoFiles.length) {
      setStatus("请先上传至少一个视频文件。", true);
      return;
    }
    if (state.busy) return;
    state.busy = true;
    $("extractBtn").disabled = true;
    $("jobSummary").textContent = `准备提交 ${state.videoFiles.length} 个任务`;
    updateProgress(4, "正在上传视频");
    setStatus(`正在上传 ${state.videoFiles.length} 个视频并创建拆帧任务...`);
    try {
      const form = new FormData();
      for (const file of state.videoFiles) form.append("video", file, file.name);
      const data = await request("/api/video/extract", {
        method: "POST",
        body: form
      });
      const jobs = Array.isArray(data.jobs) ? data.jobs : [];
      if (!jobs.length) throw new Error("未返回可用任务");
      state.jobs = jobs.map((job) => ({
        jobId: job.jobId,
        fileName: job.fileName || "",
        zipName: job.zipName || "",
        status: job.status || "queued",
        frameCount: 0,
        zipUrl: "",
        error: ""
      }));
      renderResults();
      for (let index = 0; index < state.jobs.length; index += 1) {
        const current = state.jobs[index];
        $("jobSummary").textContent = `顺序处理 ${index + 1} / ${state.jobs.length}：${current.fileName || current.jobId}`;
        updateProgress(Math.round((index / state.jobs.length) * 100), `当前处理：${current.fileName || current.jobId}`);
        const result = await pollJob(current.jobId);
        if (result.status === "failed") {
          setStatus(`${current.fileName || "某个视频"} 处理失败：${result.error || "未知错误"}`, true);
        }
      }
      updateProgress(100, "全部任务完成");
      $("jobSummary").textContent = `批量处理完成，共 ${state.jobs.length} 个视频`;
      setStatus(`批量拆帧完成，共处理 ${state.jobs.length} 个视频。`);
    } catch (error) {
      updateProgress(0, "未开始");
      setStatus(error.message, true);
    } finally {
      state.busy = false;
      $("extractBtn").disabled = false;
      renderResults();
    }
  }

  $("videoInput").addEventListener("change", () => pickFiles($("videoInput").files));
  $("clearVideoBtn").addEventListener("click", clearFiles);
  $("extractBtn").addEventListener("click", startExtract);

  ["dragenter", "dragover"].forEach((name) => {
    $("videoUploadZone").addEventListener(name, (event) => {
      event.preventDefault();
      $("videoUploadZone").classList.add("dragging");
    });
  });
  ["dragleave", "drop"].forEach((name) => {
    $("videoUploadZone").addEventListener(name, (event) => {
      event.preventDefault();
      $("videoUploadZone").classList.remove("dragging");
    });
  });
  $("videoUploadZone").addEventListener("drop", (event) => pickFiles(event.dataTransfer.files));

  renderSelectedFiles();
  renderResults();
  updateProgress(0, "未开始");
})();
