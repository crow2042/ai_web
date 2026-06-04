(() => {
  const $ = (id) => document.getElementById(id);
  const state = {
    images: [],
    llmModels: [],
    llmApis: [],
    visitor: localStorage.getItem("promptVisitor") || "",
    clientId: localStorage.getItem("aiImageClientId") || crypto.randomUUID(),
    lastGeneratedPrompt: "",
  };
  localStorage.setItem("aiImageClientId", state.clientId);

  const modeGrid = $("modeGrid");
  const imageInput = $("imageInput");
  const uploadZone = $("uploadZone");
  const imageThumbs = $("imageThumbs");
  const clearImageBtn = $("clearImageBtn");
  const generateBtn = $("generatePromptBtn");
  const resetBtn = $("resetBtn");
  const results = $("results");
  const resultSummary = $("resultSummary");
  const jumpToImageBtn = $("jumpToImageBtn");
  const template = $("resultCardTemplate");
  const llmModelSelect = $("llmModelSelect");
  const visitorBadge = $("visitorBadge");

  const adminDialog = $("promptAdminDialog");
  const settingsBtn = $("promptSettingsBtn");
  const closeAdminBtn = $("closePromptAdminBtn");
  const loginForm = $("promptLoginForm");
  const adminPanel = $("promptAdminPanel");
  const loginStatus = $("promptLoginStatus");
  const llmApiList = $("llmApiList");
  const llmApiForm = $("llmApiForm");
  const llmApiFormTitle = $("llmApiFormTitle");
  const llmApiStatus = $("llmApiStatus");
  const promptRecordsList = $("promptRecordsList");
  const localPromptRecordsList = $("localPromptRecordsList");
  const recordDialog = $("promptRecordDialog");
  const recordDialogTitle = $("promptRecordDialogTitle");
  const recordDetail = $("promptRecordDetail");

  function lines(value) {
    return String(value || "")
      .split(/\r?\n/)
      .map((item) => item.trim())
      .filter(Boolean);
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  async function apiFetch(url, options = {}) {
    const response = await fetch(url, {
      credentials: "same-origin",
      headers: { "Content-Type": "application/json; charset=utf-8", ...(options.headers || {}) },
      ...options,
    });
    const text = await response.text();
    let payload = {};
    try {
      payload = text ? JSON.parse(text) : {};
    } catch {
      payload = { error: text };
    }
    if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
    return payload;
  }

  function ensureVisitor() {
    if (!state.visitor) {
      const name = prompt("请输入使用者名称，用于记录 Prompt 优化来源");
      state.visitor = String(name || "").trim() || "未命名使用者";
      localStorage.setItem("promptVisitor", state.visitor);
    }
    visitorBadge.textContent = state.visitor;
  }

  function currentMode() {
    return document.querySelector('input[name="mode"]:checked')?.value || "edit";
  }

  function updateModeCards() {
    document.querySelectorAll(".mode-card").forEach((card) => {
      const input = card.querySelector("input");
      card.classList.toggle("is-active", input.checked);
    });
  }

  async function loadLlmModels() {
    try {
      const data = await apiFetch("/api/llm-models", { headers: {} });
      state.llmModels = data.models || [];
      llmModelSelect.innerHTML = "";
      if (!state.llmModels.length) {
        llmModelSelect.innerHTML = `<option value="">请先在右上角齿轮配置 LLM API</option>`;
        return;
      }
      state.llmModels.forEach((model) => {
        const option = document.createElement("option");
        option.value = model.id;
        option.textContent = `${model.name}（${model.model}）`;
        llmModelSelect.appendChild(option);
      });
    } catch (error) {
      llmModelSelect.innerHTML = `<option value="">模型列表加载失败</option>`;
      resultSummary.textContent = error.message;
    }
  }

  function readInputs() {
    return {
      visitor: state.visitor,
      clientId: state.clientId,
      modelId: llmModelSelect.value,
      mode: currentMode(),
      aspectRatio: $("aspectRatio").value,
      styleTone: $("styleTone").value.trim(),
      description: $("description").value.trim(),
      preserve: lines($("preserve").value),
      negative: lines($("negative").value),
      imageDataUrls: state.images.map((item) => item.dataUrl),
      imageDataUrl: state.images[0]?.dataUrl || "",
    };
  }

  function fileToImage(file) {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve({ name: file.name, dataUrl: reader.result });
      reader.readAsDataURL(file);
    });
  }

  async function addImages(fileList) {
    const files = Array.from(fileList || []).filter((file) => file.type.startsWith("image/"));
    imageInput.value = "";
    if (!files.length) return;
    const slots = Math.max(0, 9 - state.images.length);
    const selected = files.slice(0, slots);
    const images = await Promise.all(selected.map(fileToImage));
    state.images.push(...images);
    renderImageThumbs();
  }

  function renderImageThumbs() {
    imageThumbs.innerHTML = "";
    clearImageBtn.disabled = !state.images.length;
    state.images.forEach((image, index) => {
      const item = document.createElement("div");
      item.className = "reference-thumb";
      item.innerHTML = `
        <img alt="参考图 ${index + 1} 预览" src="${image.dataUrl}" />
        <span>参考图 ${index + 1}</span>
        <button type="button" class="remove-reference" aria-label="删除参考图 ${index + 1}">×</button>
        <small>${image.name}</small>
      `;
      item.querySelector(".remove-reference").addEventListener("click", (event) => {
        event.stopPropagation();
        state.images.splice(index, 1);
        renderImageThumbs();
      });
      imageThumbs.appendChild(item);
    });
  }

  function addResult(title, subtitle, content) {
    const node = template.content.firstElementChild.cloneNode(true);
    node.querySelector("h3").textContent = title;
    node.querySelector("p").textContent = subtitle || "";
    node.querySelector("code").textContent = content;
    node.querySelector(".copy-btn").addEventListener("click", async (event) => {
      await navigator.clipboard.writeText(content);
      event.currentTarget.textContent = "已复制";
      setTimeout(() => {
        event.currentTarget.textContent = "复制";
      }, 1200);
    });
    results.appendChild(node);
  }

  function getPromptText(cards) {
    return (cards || [])
      .map((card) => String(card.content || "").trim())
      .filter(Boolean)
      .join("\n\n")
      .trim();
  }

  function hideJumpToImage() {
    state.lastGeneratedPrompt = "";
    jumpToImageBtn.classList.add("hidden");
  }

  function renderCards(cards) {
    results.innerHTML = "";
    cards.forEach((card) => addResult(card.title, card.subtitle, card.content));
    state.lastGeneratedPrompt = getPromptText(cards);
    resultSummary.textContent = state.lastGeneratedPrompt ? "prompt在这里生成" : "没有生成可用 Prompt。";
    jumpToImageBtn.classList.toggle("hidden", !state.lastGeneratedPrompt);
  }

  async function generate() {
    ensureVisitor();
    const input = readInputs();
    results.innerHTML = "";
    hideJumpToImage();

    if (!input.modelId) {
      resultSummary.textContent = "请先选择 LLM 模型，或在右上角齿轮中配置模型。";
      return;
    }
    if (!input.description) {
      resultSummary.textContent = "请先填写需求描述。";
      return;
    }
    if ((input.mode === "edit" || input.mode === "reference") && !input.imageDataUrls.length) {
      resultSummary.textContent = "当前模式需要先上传参考图。";
      return;
    }

    generateBtn.disabled = true;
    generateBtn.textContent = "模型优化中...";
    resultSummary.textContent = "正在调用 LLM 读取图片和文本，请稍等。";
    try {
      const data = await apiFetch("/api/prompt-orchestrator/generate", {
        method: "POST",
        body: JSON.stringify(input),
      });
      renderCards(data.cards || []);
      await loadLocalPromptRecords();
    } catch (error) {
      resultSummary.textContent = error.message;
    } finally {
      generateBtn.disabled = false;
      generateBtn.textContent = "调用模型优化 Prompt";
    }
  }

  function resetInput() {
    document.querySelectorAll("textarea, input[type='text']").forEach((item) => {
      item.value = "";
    });
    state.images = [];
    imageInput.value = "";
    results.innerHTML = "";
    resultSummary.textContent = "prompt在这里生成";
    hideJumpToImage();
    renderImageThumbs();
  }

  function jumpToImagePage() {
    if (!state.lastGeneratedPrompt) return;
    localStorage.setItem("pendingImageTask", JSON.stringify({
      prompt: state.lastGeneratedPrompt,
      images: state.images.map((image, index) => ({
        name: image.name || `参考图 ${index + 1}.png`,
        data: image.dataUrl,
      })),
      createdAt: new Date().toISOString(),
    }));
    window.location.href = "/image.html";
  }

  async function loadAdminConfig() {
    const data = await apiFetch("/api/admin/llm-config");
    state.llmApis = data.llmApis || [];
    renderLlmApiList();
  }

  function renderLlmApiList() {
    llmApiList.innerHTML = "";
    if (!state.llmApis.length) {
      llmApiList.innerHTML = `<p class="empty-text">还没有配置 LLM 模型。</p>`;
      return;
    }
    state.llmApis.forEach((api) => {
      const item = document.createElement("div");
      item.className = "api-item";
      item.innerHTML = `
        <div>
          <strong>${api.name}</strong>
          <span>${api.model} · ${api.enabled === false ? "停用" : "启用"}</span>
        </div>
        <button type="button" class="compact" data-edit="${api.id}">编辑</button>
        <button type="button" class="compact danger" data-delete="${api.id}">删除</button>
      `;
      llmApiList.appendChild(item);
    });
  }

  function fillLlmForm(api = null) {
    llmApiForm.classList.remove("hidden");
    llmApiFormTitle.textContent = api ? "编辑模型" : "新增模型";
    $("llmApiId").value = api?.id || "";
    $("llmApiName").value = api?.name || "";
    $("llmApiModel").value = api?.model || "";
    $("llmApiEndpoint").value = api?.endpoint || "";
    $("llmApiKey").value = api?.apiKey || "";
    $("llmApiTemperature").value = api?.temperature ?? 0.4;
    $("llmApiEnabled").checked = api?.enabled !== false;
    llmApiStatus.textContent = "";
  }

  async function saveLlmApi(event) {
    event.preventDefault();
    llmApiStatus.textContent = "保存中...";
    try {
      await apiFetch("/api/admin/llm-apis", {
        method: "POST",
        body: JSON.stringify({
          id: $("llmApiId").value,
          name: $("llmApiName").value,
          model: $("llmApiModel").value,
          endpoint: $("llmApiEndpoint").value,
          apiKey: $("llmApiKey").value,
          temperature: $("llmApiTemperature").value,
          enabled: $("llmApiEnabled").checked,
        }),
      });
      llmApiStatus.textContent = "已保存。";
      llmApiForm.classList.add("hidden");
      await loadAdminConfig();
      await loadLlmModels();
    } catch (error) {
      llmApiStatus.textContent = error.message;
    }
  }

  async function loadPromptRecords() {
    promptRecordsList.innerHTML = `<p class="empty-text">加载中...</p>`;
    try {
      const data = await apiFetch("/api/admin/prompt-records");
      renderPromptRecords(data.records || [], promptRecordsList);
    } catch (error) {
      promptRecordsList.innerHTML = `<p class="empty-text">${error.message}</p>`;
    }
  }

  async function loadLocalPromptRecords() {
    if (!localPromptRecordsList) return;
    localPromptRecordsList.innerHTML = `<p class="empty-text">加载中...</p>`;
    try {
      const data = await apiFetch(`/api/prompt-records?clientId=${encodeURIComponent(state.clientId)}`);
      renderPromptRecords(data.records || [], localPromptRecordsList);
    } catch (error) {
      localPromptRecordsList.innerHTML = `<p class="empty-text">${error.message}</p>`;
    }
  }

  function renderPromptRecords(records, list) {
    const sorted = (records || [])
      .slice()
      .sort((a, b) => new Date(b.time || 0) - new Date(a.time || 0));
    if (!sorted.length) {
      list.innerHTML = `<p class="empty-text">暂无 Prompt 优化记录。</p>`;
      return;
    }
    list.innerHTML = "";
    sorted.slice(0, 80).forEach((record) => {
      const item = document.createElement("div");
      item.className = "record-item prompt-record-item";
      const count = Array.isArray(record.cards) ? record.cards.length : 0;
      item.innerHTML = `
          <div class="record-meta">
            <div class="record-badges">
              <span class="badge user-badge">${escapeHtml(record.visitor || "未知")}</span>
              <span class="badge time-badge">${escapeHtml(record.time ? new Date(record.time).toLocaleString() : "-")}</span>
              <span class="badge ${record.status === "success" ? "success-badge" : "failed-badge"}">${record.status === "success" ? "成功" : "失败"}</span>
            </div>
            <span class="record-model-name">${escapeHtml(record.model || "未知模型")}</span>
            <p>${escapeHtml(record.description || record.error || "")}</p>
          </div>
        <div class="record-actions">
          <button type="button" class="compact">查看输入</button>
          <button type="button" class="compact">查看输出</button>
        </div>
      `;
      const buttons = item.querySelectorAll(".record-actions button");
      buttons[0].addEventListener("click", () => showPromptRecordInput(record));
      buttons[1].addEventListener("click", () => showPromptRecordOutput(record));
      list.appendChild(item);
    });
  }

  function detailCard(title, content) {
    const id = `copy-${crypto.randomUUID()}`;
    return `
      <section class="detail-card">
        <div class="detail-head">
          <h3>${escapeHtml(title)}</h3>
          <button type="button" class="compact copy-detail-btn" data-copy-id="${id}">复制</button>
        </div>
        <textarea id="${id}" class="copy-source" hidden>${escapeHtml(content || "-")}</textarea>
        <pre><code>${escapeHtml(content || "-")}</code></pre>
      </section>
    `;
  }

  function showPromptRecordInput(record) {
    recordDialogTitle.textContent = "输入内容";
    const images = Array.isArray(record.inputImagePreviews) && record.inputImagePreviews.length
      ? record.inputImagePreviews
      : record.inputImagePreview ? [record.inputImagePreview] : [];
    const image = images.length
      ? `<section class="detail-card"><h3>输入图片</h3><div class="detail-images">${images.map((src, index) => `<img src="${src}" alt="输入图片 ${index + 1}" />`).join("")}</div></section>`
      : "";
    recordDetail.innerHTML = [
      detailCard("基础信息", [
        `使用者：${record.visitor || "-"}`,
        `时间：${record.time ? new Date(record.time).toLocaleString() : "-"}`,
        `模型：${record.model || record.modelId || "-"}`,
        `模式：${record.mode || "-"}`,
        `比例：${record.aspectRatio || "-"}`,
        `风格：${record.styleTone || "-"}`
      ].join("\n")),
      detailCard("需求描述", record.description || "-"),
      detailCard("重点保留 / 重点参考", Array.isArray(record.preserve) && record.preserve.length ? record.preserve.join("\n") : "-"),
      detailCard("负向约束", Array.isArray(record.negative) && record.negative.length ? record.negative.join("\n") : "-"),
      image
    ].join("");
    recordDialog.showModal();
  }

  recordDetail.addEventListener("click", async (event) => {
    const button = event.target.closest(".copy-detail-btn");
    if (!button) return;
    const source = document.getElementById(button.dataset.copyId);
    await navigator.clipboard.writeText(source?.value || "");
    button.textContent = "已复制";
    setTimeout(() => {
      button.textContent = "复制";
    }, 1200);
  });

  function showPromptRecordOutput(record) {
    recordDialogTitle.textContent = "输出结果";
    const cards = Array.isArray(record.cards) ? record.cards : [];
    if (!cards.length) {
      recordDetail.innerHTML = detailCard(record.status === "failed" ? "失败原因" : "输出结果", record.error || "没有可查看的输出结果。");
    } else {
      recordDetail.innerHTML = cards.map((card, index) => detailCard(card.title || `输出 ${index + 1}`, card.content || "")).join("");
    }
    recordDialog.showModal();
  }

  settingsBtn.addEventListener("click", () => adminDialog.showModal());
  closeAdminBtn.addEventListener("click", () => adminDialog.close());
  loginForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    loginStatus.textContent = "登录中...";
    try {
      await apiFetch("/api/admin/login", {
        method: "POST",
        body: JSON.stringify({
          username: $("promptAdminUser").value,
          password: $("promptAdminPass").value,
        }),
      });
      loginStatus.textContent = "登录成功。";
      loginForm.classList.add("hidden");
      adminPanel.classList.remove("hidden");
      await loadAdminConfig();
      await loadPromptRecords();
    } catch (error) {
      loginStatus.textContent = error.message;
    }
  });

  $("newLlmApiBtn").addEventListener("click", () => fillLlmForm());
  llmApiForm.addEventListener("submit", saveLlmApi);
  llmApiList.addEventListener("click", async (event) => {
    const editId = event.target.dataset.edit;
    const deleteId = event.target.dataset.delete;
    if (editId) fillLlmForm(state.llmApis.find((api) => api.id === editId));
    if (deleteId && confirm("确定删除这个 LLM 模型吗？")) {
      await apiFetch(`/api/admin/llm-apis/${encodeURIComponent(deleteId)}`, { method: "DELETE" });
      await loadAdminConfig();
      await loadLlmModels();
    }
  });
  $("refreshPromptRecordsBtn").addEventListener("click", loadPromptRecords);
  $("refreshLocalPromptRecordsBtn").addEventListener("click", loadLocalPromptRecords);
  $("closePromptRecordBtn").addEventListener("click", () => recordDialog.close());

  modeGrid.addEventListener("change", updateModeCards);
  imageInput.addEventListener("change", () => addImages(imageInput.files));
  clearImageBtn.addEventListener("click", () => {
    state.images = [];
    imageInput.value = "";
    renderImageThumbs();
  });

  ["dragenter", "dragover"].forEach((name) => {
    uploadZone.addEventListener(name, (event) => {
      event.preventDefault();
      uploadZone.classList.add("dragging");
    });
  });
  ["dragleave", "drop"].forEach((name) => {
    uploadZone.addEventListener(name, (event) => {
      event.preventDefault();
      uploadZone.classList.remove("dragging");
    });
  });
  uploadZone.addEventListener("drop", (event) => addImages(event.dataTransfer.files));

  generateBtn.addEventListener("click", generate);
  resetBtn.addEventListener("click", resetInput);
  jumpToImageBtn.addEventListener("click", jumpToImagePage);

  ensureVisitor();
  updateModeCards();
  loadLlmModels();
  loadLocalPromptRecords();
})();
