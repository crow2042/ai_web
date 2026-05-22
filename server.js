const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const os = require("os");
const { spawn } = require("child_process");

const PORT = Number(process.env.PORT || 3000);
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, "public");
const DATA_DIR = path.join(ROOT, "data");
const VIDEO_JOBS_DIR = path.join(DATA_DIR, "video-jobs");
const CONFIG_FILE = path.join(DATA_DIR, "config.json");
const LOG_FILE = path.join(DATA_DIR, "generations.jsonl");
const RECORD_FILE = path.join(DATA_DIR, "records.jsonl");

const sessions = new Map();
let writeChain = Promise.resolve();
const videoJobs = new Map();
let videoQueue = Promise.resolve();

function ensureData() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(VIDEO_JOBS_DIR, { recursive: true });
  if (!fs.existsSync(CONFIG_FILE)) {
    const salt = crypto.randomBytes(16).toString("hex");
    fs.writeFileSync(
      CONFIG_FILE,
      JSON.stringify({
        admin: { username: "admin", salt, hash: hashPassword("1596357", salt) },
        apis: []
      }, null, 2)
    );
  }
}

function ensureVideoJob(jobId) {
  ensureData();
  const jobDir = path.join(VIDEO_JOBS_DIR, jobId);
  const framesDir = path.join(jobDir, "frames");
  fs.mkdirSync(jobDir, { recursive: true });
  fs.mkdirSync(framesDir, { recursive: true });
  return { jobDir, framesDir };
}

function ffmpegExecutable() {
  if (process.platform === "win32") {
    const candidates = [
      path.join(os.homedir(), "Desktop", "ffmpeg-8.1.1-essentials_build", "bin", "ffmpeg.exe"),
      path.join(os.homedir(), "Desktop", "ffmpeg", "bin", "ffmpeg.exe"),
      "ffmpeg.exe"
    ];
    for (const candidate of candidates) {
      if (candidate.toLowerCase().endsWith(".exe") && fs.existsSync(candidate)) return candidate;
    }
    return "ffmpeg.exe";
  }
  return "ffmpeg";
}

function runCommand(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => { stdout += chunk.toString(); });
    child.stderr?.on("data", (chunk) => { stderr += chunk.toString(); });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) return resolve({ stdout, stderr });
      reject(new Error(stderr.trim() || stdout.trim() || `${command} exited with code ${code}`));
    });
  });
}

async function ensureFfmpegAvailable() {
  await runCommand(ffmpegExecutable(), ["-version"]);
}

async function zipDirectory(sourceDir, outFile) {
  const files = await fs.promises.readdir(sourceDir);
  if (!files.length) throw new Error("没有可打包的帧图片");
  if (fs.existsSync(outFile)) await fs.promises.unlink(outFile);
  if (process.platform === "win32") {
    const command = `Compress-Archive -Path "${path.join(sourceDir, "*")}" -DestinationPath "${outFile}" -Force`;
    await runCommand("powershell", ["-NoProfile", "-Command", command], { cwd: ROOT });
    return;
  }
  const pythonScript = [
    "import os, sys, zipfile",
    "source_dir = sys.argv[1]",
    "out_file = sys.argv[2]",
    "with zipfile.ZipFile(out_file, 'w', compression=zipfile.ZIP_DEFLATED) as zf:",
    "    for name in sorted(os.listdir(source_dir)):",
    "        full = os.path.join(source_dir, name)",
    "        if os.path.isfile(full):",
    "            zf.write(full, arcname=name)"
  ].join("\n");
  await runCommand("python3", ["-c", pythonScript, sourceDir, outFile], { cwd: ROOT });
}

function parseMultipart(req) {
  return new Promise((resolve, reject) => {
    const contentType = String(req.headers["content-type"] || "");
    const match = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
    if (!match) {
      reject(new Error("上传请求缺少 boundary"));
      return;
    }
    const boundary = `--${match[1] || match[2]}`;
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 250 * 1024 * 1024) {
        reject(new Error("上传视频过大"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const buffer = Buffer.concat(chunks);
        const binary = buffer.toString("binary");
        const parts = binary.split(boundary).slice(1, -1);
        const files = [];
        for (const part of parts) {
          const cleaned = part.replace(/^\r\n/, "");
          const headerEnd = cleaned.indexOf("\r\n\r\n");
          if (headerEnd < 0) continue;
          const rawHeaders = cleaned.slice(0, headerEnd);
          const bodyBinary = cleaned.slice(headerEnd + 4).replace(/\r\n$/, "");
          const nameMatch = rawHeaders.match(/name="([^"]+)"/i);
          const fileNameMatch = rawHeaders.match(/filename="([^"]*)"/i);
          const typeMatch = rawHeaders.match(/Content-Type:\s*([^\r\n]+)/i);
          const rawFileName = fileNameMatch ? fileNameMatch[1] : "";
          let decodedFileName = rawFileName;
          try {
            decodedFileName = Buffer.from(rawFileName, "latin1").toString("utf8");
          } catch {}
          files.push({
            fieldName: nameMatch ? nameMatch[1] : "",
            fileName: decodedFileName,
            contentType: typeMatch ? typeMatch[1].trim() : "application/octet-stream",
            data: Buffer.from(bodyBinary, "binary")
          });
        }
        resolve(files);
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

async function startVideoExtraction(videoFile) {
  await ensureFfmpegAvailable();
  const jobId = crypto.randomUUID();
  const { jobDir, framesDir } = ensureVideoJob(jobId);
  const ext = path.extname(videoFile.fileName || ".mp4") || ".mp4";
  const inputPath = path.join(jobDir, `input${ext}`);
  const zipPath = path.join(jobDir, "frames.zip");
  await fs.promises.writeFile(inputPath, videoFile.data);

  const originalName = String(videoFile.fileName || `video${ext}`).trim() || `video${ext}`;
  const stem = path.basename(originalName, ext) || "video";
  const zipName = `${stem}.zip`.replace(/[\\/:*?"<>|]/g, "_");

  const job = {
    jobId,
    fileName: originalName,
    zipName,
    status: "queued",
    frameCount: 0,
    zipPath,
    zipUrl: "",
    error: "",
    createdAt: new Date().toISOString()
  };
  videoJobs.set(jobId, job);

  videoQueue = videoQueue.then(async () => {
    try {
      job.status = "extracting";
      await runCommand(ffmpegExecutable(), [
        "-y",
        "-i", inputPath,
        path.join(framesDir, "frame-%06d.png")
      ], { cwd: jobDir });
      const frameFiles = (await fs.promises.readdir(framesDir)).filter((name) => /\.png$/i.test(name));
      job.frameCount = frameFiles.length;
      if (!job.frameCount) throw new Error("未导出任何帧图片");
      job.status = "zipping";
      await zipDirectory(framesDir, zipPath);
      job.status = "done";
      job.zipUrl = `/api/video/download?jobId=${encodeURIComponent(jobId)}`;
    } catch (error) {
      job.status = "failed";
      job.error = error.message;
    }
  }).catch(() => {});

  return job;
}

function hashPassword(password, salt) {
  return crypto.pbkdf2Sync(password, salt, 120000, 32, "sha256").toString("hex");
}

function readConfig() {
  ensureData();
  return JSON.parse(stripBom(fs.readFileSync(CONFIG_FILE, "utf8")));
}

function saveConfig(config) {
  writeChain = writeChain.then(() =>
    fs.promises.writeFile(CONFIG_FILE, JSON.stringify(config, null, 2))
  );
  return writeChain;
}

function compactRecord(entry) {
  return {
    time: entry.time,
    visitor: entry.visitor,
    clientId: entry.clientId,
    model: entry.model,
    modelId: entry.modelId,
    prompt: entry.prompt,
    aspect: entry.aspect,
    referenceName: entry.referenceName,
    referencePreviews: entry.referencePreviews,
    count: entry.count,
    outputs: entry.outputs,
    status: entry.status,
    error: entry.error
  };
}

function appendLog(entry) {
  const full = `${JSON.stringify(entry)}\n`;
  const compact = `${JSON.stringify(compactRecord(entry))}\n`;
  writeChain = writeChain.then(async () => {
    await fs.promises.appendFile(LOG_FILE, full);
    await fs.promises.appendFile(RECORD_FILE, compact);
  });
  return writeChain;
}

function send(res, status, body, headers = {}) {
  const payload = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": typeof body === "string" ? "text/plain; charset=utf-8" : "application/json; charset=utf-8",
    ...headers
  });
  res.end(payload);
}

function sendJson(res, status, body, headers = {}) {
  send(res, status, body, headers);
}

function contentDispositionAttachment(fileName) {
  const original = String(fileName || "download.bin");
  const asciiFallback = original
    .replace(/[^\x20-\x7E]/g, "_")
    .replace(/["\\]/g, "_");
  const encoded = encodeURIComponent(original);
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

function getBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 30 * 1024 * 1024) {
        reject(new Error("请求体过大"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      if (!text) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new Error("JSON 格式不正确"));
      }
    });
    req.on("error", reject);
  });
}

function parseCookies(req) {
  const header = req.headers.cookie || "";
  return Object.fromEntries(
    header.split(";")
      .map((part) => part.trim().split("="))
      .filter(([key, value]) => key && value)
      .map(([key, value]) => [key, decodeURIComponent(value)])
  );
}

function isAuthed(req) {
  const token = parseCookies(req).admin_session;
  return Boolean(token && sessions.has(token) && sessions.get(token) > Date.now());
}

function requireAdmin(req, res) {
  if (isAuthed(req)) return true;
  sendJson(res, 401, { error: "请先登录管理员账号" });
  return false;
}

function publicApis(config) {
  return (config.apis || [])
    .filter((api) => api.enabled !== false)
    .map((api) => ({ id: api.id, name: api.name, model: api.model, size: api.size || "1024x1024" }));
}

function sanitizeApi(api) {
  return {
    id: api.id || crypto.randomUUID(),
    name: String(api.name || "").trim(),
    model: String(api.model || "").trim(),
    endpoint: String(api.endpoint || "").trim(),
    apiKey: String(api.apiKey || "").trim(),
    size: String(api.size || "1024x1024").trim(),
    enabled: api.enabled !== false
  };
}

function validateApi(api) {
  if (!api.name) return "模型显示名称不能为空";
  if (!api.model) return "模型 ID 不能为空";
  if (!api.endpoint) return "API 地址不能为空";
  if (!api.apiKey) return "API Key 不能为空";
  return "";
}

function valueList(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value.filter(Boolean).map(String);
  return [String(value)];
}

function referencePreviews(names, references) {
  const nameList = String(names || "").split("、");
  return valueList(references).map((_, index) => ({
    name: nameList[index] || `参考图 ${index + 1}`,
    label: `参考图 ${index + 1}`,
    src: ""
  }));
}

function extractImages(result) {
  const images = [];
  for (const item of Array.isArray(result.data) ? result.data : []) {
    if (item?.b64_json) images.push(`data:image/png;base64,${item.b64_json}`);
    else if (item?.url) images.push(item.url);
  }
  for (const item of Array.isArray(result.images) ? result.images : []) {
    if (typeof item === "string") images.push(item);
    else if (item?.b64_json) images.push(`data:image/png;base64,${item.b64_json}`);
    else if (item?.url) images.push(item.url);
  }
  if (result.image) images.push(result.image);
  if (result.url) images.push(result.url);
  if (result.b64_json) images.push(`data:image/png;base64,${result.b64_json}`);
  return images;
}

async function callImageApi(api, prompt, references, count) {
  const outputs = [];
  const refs = valueList(references);
  const total = Math.max(1, Math.min(9, Number(count) || 1));

  for (let i = 1; i <= total; i += 1) {
    const promptToSend = total > 1
      ? `${prompt}\n生成第 ${i} 张图：保持同一主题和比例，构图、细节和镜头语言做自然变化。`
      : prompt;
    const body = {
      model: api.model,
      prompt: promptToSend,
      n: 1,
      size: api.size || "1024x1024",
      response_format: "url",
      stream: false,
      watermark: true,
      sequential_image_generation: "disabled"
    };
    if (refs.length === 1) body.image = refs[0];
    if (refs.length > 1) body.image = refs;

    const response = await fetch(api.endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        Authorization: `Bearer ${api.apiKey}`
      },
      body: JSON.stringify(body)
    });
    const text = await response.text();
    let payload;
    try {
      payload = JSON.parse(text);
    } catch {
      payload = { raw: text };
    }
    if (!response.ok) {
      throw new Error(payload.error?.message || payload.message || text || `HTTP ${response.status}`);
    }
    outputs.push(...extractImages(payload));
  }

  if (!outputs.length) throw new Error("API 返回成功，但未找到图片 URL 或 base64 图片字段");
  return outputs;
}

function readRecords() {
  if (!fs.existsSync(RECORD_FILE)) return [];
  const lines = stripBom(fs.readFileSync(RECORD_FILE, "utf8")).trim().split(/\r?\n/).filter(Boolean).slice(-100);
  return lines.map((line) => {
    if (line.length > 200000) return null;
    try {
      return JSON.parse(line);
    } catch {
      return null;
    }
  }).filter(Boolean);
}

function readClientRecords(clientId) {
  return readRecords().filter((record) => record.clientId && record.clientId === clientId);
}

function stripBom(text) {
  return String(text || "").replace(/^\uFEFF/, "");
}

function serveStatic(req, res) {
  const urlPath = decodeURIComponent(new URL(req.url, `http://${req.headers.host}`).pathname);
  const safePath = path.normalize(urlPath === "/" ? "/index.html" : urlPath).replace(/^(\.\.[/\\])+/, "");
  const filePath = path.join(PUBLIC_DIR, safePath);
  if (!filePath.startsWith(PUBLIC_DIR)) return send(res, 403, "Forbidden");

  fs.readFile(filePath, (err, content) => {
    if (err) return send(res, 404, "Not found");
    const types = {
      ".html": "text/html; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".js": "application/javascript; charset=utf-8",
      ".svg": "image/svg+xml"
    };
    res.writeHead(200, { "Content-Type": types[path.extname(filePath).toLowerCase()] || "application/octet-stream" });
    res.end(content);
  });
}

async function downloadImage(url, name, res) {
  if (!/^https?:\/\//i.test(url)) return sendJson(res, 400, { error: "下载地址无效" });
  const response = await fetch(url);
  if (!response.ok) return sendJson(res, 502, { error: `图片下载失败：HTTP ${response.status}` });
  const arrayBuffer = await response.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);
  const safeName = String(name || "ai-image.png").replace(/[\\/:*?"<>|]/g, "_");
  res.writeHead(200, {
    "Content-Type": response.headers.get("content-type") || "application/octet-stream",
    "Content-Disposition": contentDispositionAttachment(safeName),
    "Cache-Control": "no-store",
    "Content-Length": buffer.length
  });
  res.end(buffer);
}

function downloadVideoZip(jobId, res) {
  const job = videoJobs.get(jobId);
  if (!job || !job.zipPath || !fs.existsSync(job.zipPath)) {
    return sendJson(res, 404, { error: "视频任务不存在，或压缩包尚未生成" });
  }
  const content = fs.readFileSync(job.zipPath);
  const fileName = String(job.zipName || `video-frames-${jobId}.zip`).replace(/[\/:*?"<>|]/g, "_");
  res.writeHead(200, {
    "Content-Type": "application/zip",
    "Content-Disposition": contentDispositionAttachment(fileName),
    "Cache-Control": "no-store",
    "Content-Length": content.length
  });
  res.end(content);
}

async function route(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);

  try {
    if (req.method === "GET" && url.pathname === "/api/models") {
      return sendJson(res, 200, { models: publicApis(readConfig()) });
    }

    if (req.method === "GET" && url.pathname === "/api/download") {
      return downloadImage(url.searchParams.get("url"), url.searchParams.get("name"), res);
    }

    if (req.method === "GET" && url.pathname === "/api/video/status") {
      const jobId = String(url.searchParams.get("jobId") || "").trim();
      if (!jobId || !videoJobs.has(jobId)) {
        return sendJson(res, 404, { error: "任务不存在" });
      }
      const job = videoJobs.get(jobId);
      return sendJson(res, 200, {
        jobId,
        fileName: job.fileName || "",
        zipName: job.zipName || "",
        status: job.status,
        frameCount: job.frameCount || 0,
        zipUrl: job.status === "done" ? job.zipUrl : "",
        error: job.error || ""
      });
    }

    if (req.method === "GET" && url.pathname === "/api/video/download") {
      const jobId = String(url.searchParams.get("jobId") || "").trim();
      if (!jobId) return sendJson(res, 400, { error: "缺少 jobId" });
      return downloadVideoZip(jobId, res);
    }

    if (req.method === "POST" && url.pathname === "/api/video/extract") {
      const files = await parseMultipart(req);
      const videoFiles = files.filter((file) => file.fieldName === "video" && file.data?.length);
      if (!videoFiles.length) return sendJson(res, 400, { error: "请先上传一个视频文件" });
      const invalid = videoFiles.find((file) => !/^video\//i.test(file.contentType || ""));
      if (invalid) {
        return sendJson(res, 400, { error: "仅支持上传视频文件" });
      }
      const jobs = [];
      for (const videoFile of videoFiles) {
        const job = await startVideoExtraction(videoFile);
        jobs.push({
          jobId: job.jobId,
          fileName: job.fileName || "",
          zipName: job.zipName || "",
          status: job.status
        });
      }
      return sendJson(res, 200, { jobs });
    }

    if (req.method === "POST" && url.pathname === "/api/generate") {
      const body = await getBody(req);
      const visitor = String(body.visitor || "").trim();
      const clientId = String(body.clientId || "").trim();
      const prompt = String(body.prompt || "").trim();
      const originalPrompt = String(body.originalPrompt || "").trim();
      const modelId = String(body.modelId || "").trim();
      const references = valueList(body.reference);
      const referenceName = String(body.referenceName || "").trim();
      const aspect = String(body.aspect || "").trim();
      const count = Math.max(1, Math.min(9, Number(body.count) || 1));
      if (!visitor) return sendJson(res, 400, { error: "请先填写访问者身份" });
      if (!prompt) return sendJson(res, 400, { error: "Prompt 不能为空" });

      const config = readConfig();
      const api = (config.apis || []).find((item) => item.id === modelId && item.enabled !== false);
      if (!api) return sendJson(res, 400, { error: "请选择可用的生图模型" });

      const startedAt = new Date().toISOString();
      try {
        const images = await callImageApi(api, prompt, references, count);
        await appendLog({
          time: startedAt,
          visitor,
          clientId,
          model: api.name,
          modelId: api.id,
          prompt: originalPrompt || prompt,
          aspect,
          referenceName: referenceName || "无",
          referencePreviews: referencePreviews(referenceName, references),
          count: images.length,
          outputs: images,
          status: "success"
        });
        return sendJson(res, 200, { images, image: images[0] });
      } catch (error) {
        await appendLog({
          time: startedAt,
          visitor,
          clientId,
          model: api.name,
          modelId: api.id,
          prompt: originalPrompt || prompt,
          aspect,
          referenceName: referenceName || "无",
          referencePreviews: referencePreviews(referenceName, references),
          count,
          outputs: [],
          status: "failed",
          error: error.message
        });
        return sendJson(res, 502, { error: error.message });
      }
    }

    if (req.method === "POST" && url.pathname === "/api/admin/login") {
      const body = await getBody(req);
      const config = readConfig();
      const ok = body.username === config.admin.username &&
        hashPassword(String(body.password || ""), config.admin.salt) === config.admin.hash;
      if (!ok) return sendJson(res, 401, { error: "管理员账号或密码错误" });
      const token = crypto.randomBytes(32).toString("hex");
      sessions.set(token, Date.now() + 8 * 60 * 60 * 1000);
      return sendJson(res, 200, { ok: true }, {
        "Set-Cookie": `admin_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=28800`
      });
    }

    if (req.method === "GET" && url.pathname === "/api/admin/config") {
      if (!requireAdmin(req, res)) return;
      const config = readConfig();
      return sendJson(res, 200, {
        username: config.admin.username,
        apis: (config.apis || []).map((api) => ({ ...api, apiKey: api.apiKey ? "********" : "" }))
      });
    }

    if (req.method === "GET" && url.pathname === "/api/admin/records") {
      if (!requireAdmin(req, res)) return;
      return sendJson(res, 200, { records: readRecords() });
    }

    if (req.method === "GET" && url.pathname === "/api/records") {
      const clientId = String(url.searchParams.get("clientId") || "").trim();
      if (!clientId) return sendJson(res, 400, { error: "缺少本机记录标识" });
      return sendJson(res, 200, { records: readClientRecords(clientId) });
    }

    if (req.method === "POST" && url.pathname === "/api/admin/apis") {
      if (!requireAdmin(req, res)) return;
      const body = await getBody(req);
      const config = readConfig();
      const incoming = sanitizeApi(body);
      const current = (config.apis || []).find((api) => api.id === incoming.id);
      if (incoming.apiKey === "********" && current) incoming.apiKey = current.apiKey;
      const problem = validateApi(incoming);
      if (problem) return sendJson(res, 400, { error: problem });
      config.apis = config.apis || [];
      const index = config.apis.findIndex((api) => api.id === incoming.id);
      if (index >= 0) config.apis[index] = incoming;
      else config.apis.push(incoming);
      await saveConfig(config);
      return sendJson(res, 200, { ok: true, api: { ...incoming, apiKey: "********" } });
    }

    if (req.method === "DELETE" && url.pathname.startsWith("/api/admin/apis/")) {
      if (!requireAdmin(req, res)) return;
      const id = decodeURIComponent(url.pathname.split("/").pop());
      const config = readConfig();
      config.apis = (config.apis || []).filter((api) => api.id !== id);
      await saveConfig(config);
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === "POST" && url.pathname === "/api/admin/password") {
      if (!requireAdmin(req, res)) return;
      const body = await getBody(req);
      const config = readConfig();
      const ok = body.currentUsername === config.admin.username &&
        hashPassword(String(body.currentPassword || ""), config.admin.salt) === config.admin.hash;
      if (!ok) return sendJson(res, 401, { error: "当前管理员账号或密码错误" });
      const nextUsername = String(body.nextUsername || "").trim();
      const nextPassword = String(body.nextPassword || "");
      if (!nextUsername || nextPassword.length < 6) {
        return sendJson(res, 400, { error: "新账号不能为空，新密码至少 6 位" });
      }
      const salt = crypto.randomBytes(16).toString("hex");
      config.admin = { username: nextUsername, salt, hash: hashPassword(nextPassword, salt) };
      await saveConfig(config);
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === "GET") return serveStatic(req, res);
    return send(res, 405, "Method not allowed");
  } catch (error) {
    return sendJson(res, 500, { error: error.message || "服务器错误" });
  }
}

ensureData();
http.createServer(route).listen(PORT, "0.0.0.0", () => {
  console.log(`AI image admin site running at http://0.0.0.0:${PORT}`);
});
