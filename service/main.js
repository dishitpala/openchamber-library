// src/service/main.ts
import { createServer } from "node:http";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, writeFile, readdir, stat, rm, rename, chmod } from "node:fs/promises";
import { dirname, join, relative, resolve, sep, extname } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

// node_modules/@openchamber/sdk/dist/scrollbar-style.js
var GUEST_SCROLLING_ATTRIBUTE = "data-oc-scrolling";
var GUEST_SCROLLBAR_CSS = `
:root {
  /* Quiet at rest like the app's own thumbs; hover gives a clear grab target. */
  --oc-scrollbar-thumb: color-mix(in srgb, var(--oc-muted, currentColor) 18%, transparent);
  --oc-scrollbar-thumb-hover: color-mix(in srgb, var(--oc-muted, currentColor) 36%, transparent);
  scrollbar-gutter: stable;
}
* {
  scrollbar-width: thin;
  scrollbar-color: transparent transparent;
}
:hover, [${GUEST_SCROLLING_ATTRIBUTE}] {
  scrollbar-color: var(--oc-scrollbar-thumb) transparent;
}
/* Chromium's standard scrollbar properties otherwise override its pseudo-elements. */
@supports selector(::-webkit-scrollbar) {
  *, :hover, [${GUEST_SCROLLING_ATTRIBUTE}] { scrollbar-width: auto; scrollbar-color: auto; }
  ::-webkit-scrollbar { width: 6px; height: 6px; background: transparent; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb {
    background: transparent;
    border-radius: 999px;
    min-width: 24px;
    min-height: 24px;
  }
  :hover::-webkit-scrollbar-thumb, [${GUEST_SCROLLING_ATTRIBUTE}]::-webkit-scrollbar-thumb { background: var(--oc-scrollbar-thumb); }
  ::-webkit-scrollbar-thumb:hover { background: var(--oc-scrollbar-thumb-hover); }
  ::-webkit-scrollbar-corner { background: transparent; }
  ::-webkit-scrollbar-button { display: none; width: 0; height: 0; }
}
@media (forced-colors: active) {
  *, :hover, [${GUEST_SCROLLING_ATTRIBUTE}] { scrollbar-color: auto; }
  ::-webkit-scrollbar-thumb, ::-webkit-scrollbar-thumb:hover { background: CanvasText; }
}
`;
function installGuestScrollbarActivity(doc) {
  const root = doc.documentElement;
  if (root.hasAttribute("data-oc-scrollbar-activity"))
    return;
  root.setAttribute("data-oc-scrollbar-activity", "");
  const timers = /* @__PURE__ */ new WeakMap();
  doc.addEventListener("scroll", (event) => {
    const target = event.target === doc ? root : event.target;
    if (!(target instanceof Element))
      return;
    if (!target.hasAttribute("data-oc-scrolling"))
      target.setAttribute("data-oc-scrolling", "");
    const pending = timers.get(target);
    if (pending !== void 0)
      clearTimeout(pending);
    timers.set(target, setTimeout(() => {
      timers.delete(target);
      target.removeAttribute("data-oc-scrolling");
    }, 1e3));
  }, { capture: true, passive: true });
}
var GUEST_SCROLLBAR_SCRIPT = `(${installGuestScrollbarActivity.toString()})(document);`;

// node_modules/@openchamber/sdk/dist/manifest.js
var GUEST_PROVIDER_LOGO_BYTES_MAX = 1024 * 1024;
var TRACKER_URL_TOKENS = ["{id}", "{segment}", "{segments+}"];
var TRACKER_URL_TOKEN_SET = new Set(TRACKER_URL_TOKENS);

// node_modules/@openchamber/sdk/dist/session-events.js
var GUEST_SESSION_EVENT_TYPES = [
  "turn-finished",
  "turn-failed",
  "permission-asked",
  "question-asked",
  "turn-started",
  "session-created",
  "session-archived",
  "session-deleted"
];
var SESSION_EVENTS_IDLE_MS = 10 * 6e4;
var EVENT_TYPES = new Set(GUEST_SESSION_EVENT_TYPES);

// node_modules/@openchamber/sdk/dist/service-host.js
var SERVICE_HOST_PATH = "/service/call";
var OPENCHAMBER_HOST_CALLBACK_URL_ENV = "OPENCHAMBER_HOST_CALLBACK_URL";
var SERVICE_HOST_TIMEOUT_MS = 3e4;
var SERVICE_SCHEDULE_IDLE_MS = 10 * 6e4;
var MENTIONS_IDLE_MS = 10 * 6e4;
var ServiceHostError = class extends Error {
  code;
  status;
  constructor(message, code, status) {
    super(message);
    this.name = "ServiceHostError";
    this.code = code;
    this.status = status;
  }
};
var createServiceHost = ({ env }) => {
  const call = async (method, input) => {
    const base = env[OPENCHAMBER_HOST_CALLBACK_URL_ENV];
    const token = env.OPENCHAMBER_SERVICE_TOKEN;
    if (!base || !token)
      throw new ServiceHostError("This service was not started by OpenChamber.", "HOST_UNAVAILABLE", 0);
    let response;
    try {
      response = await fetch(`${base.replace(/\/+$/, "")}${SERVICE_HOST_PATH}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ method, input }),
        signal: AbortSignal.timeout(SERVICE_HOST_TIMEOUT_MS)
      });
    } catch {
      throw new ServiceHostError("OpenChamber did not answer.", "HOST_UNAVAILABLE", 0);
    }
    const body = await response.json().catch(() => null);
    if (response.ok && body?.result !== void 0)
      return body.result;
    throw new ServiceHostError(body?.error?.message ?? `OpenChamber answered HTTP ${response.status}.`, body?.error?.code ?? "HOST_UNAVAILABLE", response.status);
  };
  return {
    sessions: {
      start: (input) => call("sessions.start", input),
      send: (sessionId, prompt) => call("sessions.send", { sessionId, prompt }),
      retry: (sessionId) => call("sessions.retry", { sessionId }),
      status: (sessionId) => call("sessions.status", { sessionId }),
      lastReply: (sessionId) => call("sessions.lastReply", { sessionId }),
      stop: (sessionId) => call("sessions.stop", { sessionId }),
      answerPermission: (sessionId, requestId, answer) => call("sessions.answerPermission", { sessionId, requestId, ...answer }),
      answerForm: (sessionId, formId, values, message) => call("sessions.answerForm", { sessionId, formId, values, ...message === void 0 ? {} : { message } })
    },
    setInstructions: (directory, text) => call("instructions.set", { directory, text }),
    emit: (topic, data) => call("panels.emit", { topic, data }),
    readSettings: () => call("settings.read", {}).then(({ settings }) => settings),
    needsConfiguration: (message) => call("status.set", { needsConfiguration: message }),
    setMark: (target, mark) => call("marks.set", { target, mark }),
    providerAccounts: {
      list: () => call("providerAccounts.list", {}).then(({ providers }) => providers),
      activate: (input) => call("providerAccounts.activate", input)
    }
  };
};

// node_modules/@openchamber/sdk/dist/contract.js
var GUEST_FILE_STAT_KINDS = ["file", "directory", "other", "missing"];
var GUEST_GENERATE_LATE_KEEP_MS = 60 * 6e4;
var HOST_REQUEST_ERROR_CODES = [
  "HOST_UNAVAILABLE",
  "HOST_TIMEOUT",
  "HOST_REJECTED",
  "DISCONNECTED",
  "DISABLED",
  "BAD_PATH",
  "NO_INTEGRATION",
  "NO_SERVICE",
  "SERVICE_FAILED",
  "REQUEST_FAILED",
  "RESPONSE_TOO_LARGE",
  "NO_SESSION",
  "SESSION_BUSY",
  "NOT_GRANTED",
  "NO_DIRECTORY",
  "NOT_FOUND",
  "FILE_TOO_LARGE",
  "DENIED",
  "NO_MODEL",
  "MODEL_FAILED",
  "UNSUPPORTED"
];
var SERVICE_STATUS_VALUES = ["stopped", "starting", "ready", "failed"];
var hostRequestErrorCodeSet = new Set(HOST_REQUEST_ERROR_CODES);
var serviceStatusSet = new Set(SERVICE_STATUS_VALUES);
var fileStatKindSet = new Set(GUEST_FILE_STAT_KINDS);

// node_modules/@openchamber/sdk/dist/service-providers.js
var BROWSER_CONTROL_ACTIONS = [
  "browser.open",
  "browser.snapshot",
  "browser.click",
  "browser.type",
  "browser.select",
  "browser.scroll",
  "browser.back",
  "browser.forward",
  "browser.inspect",
  "browser.capture",
  "browser.resize",
  "browser.close"
];
var BROWSER_PROVIDER_IDLE_MS = 10 * 6e4;
var CONTROL_ACTIONS = new Set(BROWSER_CONTROL_ACTIONS);
var SOURCE_CONTROL_PROVIDER_IDLE_MS = 10 * 6e4;
var NOTIFICATIONS_PROVIDER_IDLE_MS = 10 * 6e4;
var TRACKER_PROVIDER_IDLE_MS = 10 * 6e4;
var QUOTA_PROVIDER_IDLE_MS = 10 * 6e4;

// node_modules/@openchamber/sdk/dist/service-surface.js
var SURFACE_CONTROLLERS = ["none", "agent", "user"];
var CONTROLLERS = new Set(SURFACE_CONTROLLERS);

// src/service/templates.ts
var esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
var DOC_STYLE = `
    :root { --doc-width: 44rem; }
    html { background: #fbfaf7; }
    body { margin: 0; color: #1f1e1c; font: 17px/1.65 "Tiempos Text", "Source Serif 4", Charter, Georgia, serif; }
    main[data-oc-doc] { max-width: var(--doc-width); margin: 0 auto; padding: 4rem 1.5rem 6rem; }
    main[data-oc-doc][data-width="wide"] { --doc-width: 60rem; }
    section[data-tab] + section[data-tab] { margin-top: 4rem; padding-top: 3rem; border-top: 1px solid #e5e2da; }
    h1, h2, h3 { font-family: "Styrene A", Inter, system-ui, sans-serif; line-height: 1.25; letter-spacing: -.01em; }
    h1 { font-size: 2.1rem; font-weight: 600; margin: 0 0 1rem; }
    h2 { font-size: 1.4rem; font-weight: 600; margin: 2.2rem 0 .6rem; }
    h3 { font-size: 1.1rem; font-weight: 600; margin: 1.8rem 0 .4rem; }
    p, ul, ol, blockquote, table { margin: 0 0 1rem; }
    a { color: #b0532f; }
    blockquote { border-left: 3px solid #d97757; padding-left: 1rem; color: #57534c; }
    table { border-collapse: collapse; width: 100%; font-size: .92em; }
    th, td { border: 1px solid #e5e2da; padding: .45rem .6rem; text-align: left; }
    th { background: #f3f1ec; font-family: Inter, system-ui, sans-serif; font-weight: 600; }
    code { font: .88em ui-monospace, Menlo, monospace; background: #f1efe9; padding: .1em .3em; border-radius: 4px; }
    hr { border: 0; border-top: 1px solid #e5e2da; margin: 2rem 0; }
    @media print { html { background: #fff; } main[data-oc-doc] { padding: 0; } section[data-tab] + section[data-tab] { break-before: page; border: 0; } }`;
function docTemplate(name) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(name)}</title>
  <style>${DOC_STYLE}
  </style>
</head>
<body>
  <main data-oc-doc>
    <section data-tab="Overview">
      <h1>${esc(name)}</h1>
      <p>Start writing here, or ask the agent to draft it.</p>
    </section>
  </main>
</body>
</html>
`;
}
function designTemplate(name) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(name)}</title>
  <style>
    :root {
      --accent: #d97757;
      --ink: #1f1e1c;
      --paper: #ffffff;
      --radius: 14px;
      --space: 24px;
      --title-size: 34px;
    }
    body { margin: 0; font-family: Inter, system-ui, sans-serif; color: var(--ink); }
    main[data-oc-canvas] { display: flex; gap: 64px; align-items: flex-start; padding: 64px; background: #f0eee9; min-height: 100vh; box-sizing: border-box; }
    section[data-artboard] { flex: none; background: var(--paper); box-shadow: 0 1px 3px rgb(0 0 0 / .08); overflow: hidden; }
    .screen { padding: var(--space); display: flex; flex-direction: column; gap: calc(var(--space) * .66); }
    .screen h1 { font-size: var(--title-size); line-height: 1.1; margin: 48px 0 0; letter-spacing: -.02em; }
    .screen p { margin: 0; color: #6b675f; line-height: 1.5; }
    .button { align-self: flex-start; background: var(--accent); color: #fff; border: 0; border-radius: calc(var(--radius) * .7); padding: 12px 20px; font: 600 15px Inter, system-ui, sans-serif; }
    .card { border-radius: var(--radius); background: #f6f4ef; padding: calc(var(--space) * .75); }
  </style>
</head>
<body>
  <main data-oc-canvas>
    <section data-artboard="Mobile" style="width: 390px; height: 844px;">
      <div class="screen">
        <h1>${esc(name)}</h1>
        <p>A starting artboard. Ask the agent to design it, or select an element to edit it.</p>
        <div class="card">Card</div>
        <button class="button">Get started</button>
      </div>
    </section>
    <section data-artboard="Desktop" style="width: 1280px; height: 800px;">
      <div class="screen" style="padding: 64px;">
        <h1>${esc(name)}</h1>
        <p>The same design on a large screen.</p>
        <button class="button">Get started</button>
      </div>
    </section>
  </main>
</body>
</html>
`;
}
function blankTemplate(name) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(name)}</title>
  <style>
    body { font-family: system-ui, sans-serif; margin: 3rem auto; max-width: 42rem; padding: 0 1rem; line-height: 1.5; }
  </style>
</head>
<body>
  <h1>${esc(name)}</h1>
  <p>Start editing this artifact, or ask the agent to build it.</p>
</body>
</html>
`;
}
function templateFor(name, tags) {
  if (tags.includes("doc")) return docTemplate(name);
  if (tags.includes("design")) return designTemplate(name);
  return blankTemplate(name);
}
function kindRules(tags) {
  if (tags.includes("doc")) {
    return [
      '- This is a Doc. Keep the content inside <main data-oc-doc>, one <section data-tab="Tab name"> per doc tab.',
      "- Use plain semantic HTML only inside sections (h1-h3, p, ul/ol, blockquote, table, a, strong, em, code, hr, img). No scripts; no classes or inline styles inside sections.",
      "- Keep the <style> in <head> as it is unless asked to change the look."
    ];
  }
  if (tags.includes("design")) {
    return [
      '- This is a Design. Keep each screen as <section data-artboard="Name" style="width:\u2026px;height:\u2026px"> inside <main data-oc-canvas>.',
      "- Put the values a person may want to tweak (colours, spacing, radius, type sizes) in CSS custom properties on :root and use them in the rules. The Library shows them as adjustment controls.",
      "- Keep it self-contained: no CDNs, inline SVG for icons."
    ];
  }
  return [];
}

// src/service/main.ts
var PORT = Number(process.env.OPENCHAMBER_SERVICE_PORT);
var TOKEN = process.env.OPENCHAMBER_SERVICE_TOKEN ?? "";
var DATA_DIR = process.env.OPENCHAMBER_SERVICE_DATA_DIR ?? join(homedir(), ".openchamber-artifacts");
var CONFIG_FILE = join(DATA_DIR, "config.json");
var STATE_FILE = join(DATA_DIR, "state.json");
var host = createServiceHost({ env: process.env });
var defaultConfig = () => ({
  serverUrl: "",
  apiKey: "",
  workspaceDir: join(homedir(), "Artifacts"),
  projectId: ""
});
async function readJson(file, fallback) {
  try {
    return { ...fallback, ...JSON.parse(await readFile(file, "utf8")) };
  } catch {
    return fallback;
  }
}
async function writeJson(file, value, secret = false) {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  await writeFile(tmp, JSON.stringify(value, null, 2), { mode: secret ? 384 : 420 });
  await rename(tmp, file);
  if (secret) await chmod(file, 384).catch(() => {
  });
}
var config = defaultConfig();
var state = { works: {}, chats: {} };
var loadAll = async () => {
  config = await readJson(CONFIG_FILE, defaultConfig());
  state = await readJson(STATE_FILE, { works: {}, chats: {} });
  state.meta ??= {};
};
var metaOf = (id) => (state.meta ??= {})[id] ?? {};
var saveState = () => writeJson(STATE_FILE, state);
var saveConfig = () => writeJson(CONFIG_FILE, config, true);
var THEME_ID = "ember-dark";
var LEGACY_THEME_IDS = ["claude-desktop-dark"];
var PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
var THEME_SOURCE = join(PACKAGE_DIR, "themes", `${THEME_ID}.json`);
var THEMES_DIR = join(process.env.OPENCHAMBER_DATA_DIR ? resolve(process.env.OPENCHAMBER_DATA_DIR) : join(homedir(), ".config", "openchamber"), "themes");
var THEME_TARGET = join(THEMES_DIR, `${THEME_ID}.json`);
var THEME_DISMISSED = join(DATA_DIR, "theme-dismissed");
var THEME_AUTO = join(DATA_DIR, "theme-auto-installed");
var sha = (text) => createHash("sha256").update(text).digest("hex");
async function themeStatus() {
  const bundled = await readFile(THEME_SOURCE, "utf8");
  const installed = await readFile(THEME_TARGET, "utf8").catch(() => null);
  const dismissed = await stat(THEME_DISMISSED).then(() => true, () => false);
  const auto = await readFile(THEME_AUTO, "utf8").then((t) => t.trim(), () => "");
  const name = JSON.parse(bundled).metadata?.name ?? THEME_ID;
  return {
    name,
    installed: installed !== null,
    current: installed === bundled,
    dismissed,
    // Installed by the service on its own and not yet acknowledged on the page.
    autoInstalled: installed === bundled && auto === sha(bundled) && !dismissed
  };
}
async function removeLegacyThemes() {
  for (const id of LEGACY_THEME_IDS) {
    const file = join(THEMES_DIR, `${id}.json`);
    const text = await readFile(file, "utf8").catch(() => null);
    if (!text) continue;
    try {
      if (JSON.parse(text)?.metadata?.id === id) await rm(file, { force: true });
    } catch {
    }
  }
}
async function autoInstallTheme() {
  await removeLegacyThemes();
  try {
    const bundled = await readFile(THEME_SOURCE, "utf8");
    const hash = sha(bundled);
    const done = await readFile(THEME_AUTO, "utf8").then((t) => t.trim(), () => "");
    if (done === hash) return;
    const installed = await readFile(THEME_TARGET, "utf8").catch(() => null);
    if (installed !== bundled) await installTheme();
    await mkdir(DATA_DIR, { recursive: true });
    await writeFile(THEME_AUTO, hash);
    await rm(THEME_DISMISSED, { force: true });
  } catch (e) {
    console.error("[artifacts] theme auto-install failed:", e);
  }
}
async function installTheme() {
  const bundled = await readFile(THEME_SOURCE, "utf8");
  JSON.parse(bundled);
  await mkdir(THEMES_DIR, { recursive: true });
  const tmp = `${THEME_TARGET}.${randomUUID()}.tmp`;
  await writeFile(tmp, bundled);
  await rename(tmp, THEME_TARGET);
  return themeStatus();
}
var HttpError = class extends Error {
  constructor(status, message, code = "ERROR") {
    super(message);
    this.status = status;
    this.code = code;
  }
  status;
  code;
};
function requireConfigured() {
  if (!config.serverUrl || !config.apiKey) {
    throw new HttpError(412, "Add your Artifact Server URL and API key in Settings first.", "NOT_CONFIGURED");
  }
}
async function api(method, path, init = {}) {
  requireConfigured();
  const url = path.startsWith("http") ? path : new URL(path, config.serverUrl).toString();
  const headers = { authorization: `Bearer ${config.apiKey}`, accept: "application/json", ...init.headers };
  let body;
  if (init.json !== void 0) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(init.json);
  } else if (init.body) {
    headers["content-type"] = "application/octet-stream";
    body = init.body;
  }
  let res;
  try {
    res = await fetch(url, { method, headers, body, redirect: "follow" });
  } catch (error) {
    throw new HttpError(502, `Could not reach the Artifact Server: ${error.message}`, "UNREACHABLE");
  }
  if (init.raw && res.ok) return res;
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text.slice(0, 500) };
  }
  if (!res.ok) {
    const message = data?.error?.message ?? data?.message ?? `Artifact Server answered ${res.status}`;
    throw new HttpError(res.status, message, data?.error?.code ?? "SERVER_ERROR");
  }
  return data;
}
var enc = encodeURIComponent;
async function fetchVersionFile(artifactId, versionId, path) {
  const res = await api("GET", `/api/v1/artifacts/${enc(artifactId)}/versions/${enc(versionId)}/file?path=${enc(path)}`, {
    raw: true,
    headers: { accept: "*/*" }
  });
  return new Uint8Array(await res.arrayBuffer());
}
var sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
function slugify(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "artifact";
}
function expandHome(p) {
  return p.startsWith("~/") ? join(homedir(), p.slice(2)) : p;
}
function safeJoin(root, rel) {
  const clean = rel.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!clean || clean.split("/").some((s) => s === ".." || s === "")) throw new HttpError(400, `Bad path: ${rel}`, "BAD_PATH");
  const full = resolve(root, ...clean.split("/"));
  if (full !== root && !full.startsWith(root + sep)) throw new HttpError(400, `Bad path: ${rel}`, "BAD_PATH");
  return full;
}
var IGNORED = /* @__PURE__ */ new Set([".git", "node_modules", ".DS_Store"]);
async function walk(root, base = root) {
  let entries;
  try {
    entries = await readdir(base, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const entry of entries) {
    if (IGNORED.has(entry.name)) continue;
    const full = join(base, entry.name);
    if (entry.isDirectory()) out.push(...await walk(root, full));
    else if (entry.isFile()) out.push(relative(root, full).split(sep).join("/"));
  }
  return out.sort();
}
function workOf(artifactId) {
  const work = state.works[artifactId];
  if (!work) throw new HttpError(404, "This artifact has no local working copy yet. Open it for editing first.", "NO_WORK");
  return work;
}
async function workStatus(artifactId) {
  const work = state.works[artifactId];
  if (!work) return null;
  const paths = await walk(work.dir);
  const files = [];
  for (const path of paths) {
    const bytes = new Uint8Array(await readFile(safeJoin(work.dir, path)));
    const base = work.baseFiles[path];
    files.push({ path, size: bytes.byteLength, status: base === void 0 ? "added" : base === sha256(bytes) ? "same" : "modified" });
  }
  for (const path of Object.keys(work.baseFiles)) {
    if (!paths.includes(path)) files.push({ path, size: 0, status: "deleted" });
  }
  return {
    dir: work.dir,
    baseVersionId: work.baseVersionId,
    baseVersionNumber: work.baseVersionNumber,
    entryPath: work.entryPath,
    dirty: files.some((f) => f.status !== "same"),
    files
  };
}
async function checkout(artifactId, opts) {
  const details = await api("GET", `/api/v1/artifacts/${enc(artifactId)}`);
  const artifact = details.artifact;
  let versionId = opts.versionId || artifact.currentVersionId;
  let manifest = details.current.manifest;
  let version = details.current.version;
  if (versionId !== details.current.version.id) {
    const v = await api("GET", `/api/v1/artifacts/${enc(artifactId)}/versions/${enc(versionId)}`);
    manifest = v.manifest;
    version = v.version;
  }
  const existing = state.works[artifactId];
  if (existing && !opts.force) {
    const status = await workStatus(artifactId);
    if (status?.dirty) {
      throw new HttpError(409, "The working copy has unpublished changes. Publish them or discard them first.", "DIRTY");
    }
  }
  const dir = existing?.dir ?? join(expandHome(config.workspaceDir), `${slugify(artifact.name)}-${artifactId.replace(/^art_/, "").slice(0, 8)}`);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const baseFiles = {};
  for (const entry of manifest.entries) {
    const bytes = await fetchVersionFile(artifactId, versionId, entry.path);
    const full = safeJoin(dir, entry.path);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, bytes);
    baseFiles[entry.path] = sha256(bytes);
  }
  state.works[artifactId] = {
    dir,
    name: artifact.name,
    baseVersionId: version.id,
    baseVersionNumber: version.number,
    entryPath: manifest.entryPath,
    routingMode: manifest.routingMode ?? "static",
    projectId: artifact.projectId,
    baseFiles
  };
  await saveState();
  return workStatus(artifactId);
}
var MEDIA_TYPES = {
  ".html": "text/html",
  ".htm": "text/html",
  ".css": "text/css",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".json": "application/json",
  ".md": "text/markdown",
  ".txt": "text/plain",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".pdf": "application/pdf",
  ".xml": "application/xml",
  ".csv": "text/csv",
  ".wasm": "application/wasm"
};
var mediaTypeOf = (path) => MEDIA_TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";
async function uploadDirectory(dir, entryPath, routingMode, projectId, target) {
  const paths = await walk(dir);
  if (paths.length === 0) throw new HttpError(400, "The working copy is empty.", "EMPTY");
  if (!paths.includes(entryPath)) {
    throw new HttpError(400, `The entry file ${entryPath} is missing from the working copy.`, "NO_ENTRY");
  }
  const files = [];
  for (const path of paths) {
    const bytes = new Uint8Array(await readFile(safeJoin(dir, path)));
    files.push({ path, bytes, sha: sha256(bytes) });
  }
  const plan = await api("POST", "/api/v1/uploads", {
    json: {
      entryPath,
      routingMode,
      ...projectId ? { projectId } : {},
      files: files.map((f) => ({ path: f.path, size: f.bytes.byteLength, sha256: f.sha, mediaType: mediaTypeOf(f.path) }))
    }
  });
  for (const planned of plan.files) {
    const file = files.find((f) => f.path === planned.path);
    if (!file) throw new HttpError(500, `Upload plan named an unknown file ${planned.path}`);
    await api("PUT", planned.uploadUrl, { body: file.bytes });
  }
  const committed = await api("POST", plan.commitUrl, {
    json: { target },
    headers: { "idempotency-key": `oc-artifacts-${plan.uploadId}` }
  });
  return { committed, files };
}
async function publish(artifactId) {
  const work = workOf(artifactId);
  const status = await workStatus(artifactId);
  if (!status?.dirty) throw new HttpError(400, "Nothing to publish: the working copy matches its version.", "CLEAN");
  const { committed, files } = await uploadDirectory(work.dir, work.entryPath, work.routingMode, work.projectId, {
    kind: "new_version",
    artifactId,
    expectedCurrentVersionId: work.baseVersionId
  });
  work.baseVersionId = committed.version.id;
  work.baseVersionNumber = committed.version.number;
  work.baseFiles = Object.fromEntries(files.map((f) => [f.path, f.sha]));
  await saveState();
  return committed;
}
async function createArtifact(name, tags) {
  const dir = join(expandHome(config.workspaceDir), `${slugify(name)}-new-${randomBytes(3).toString("hex")}`);
  await mkdir(dir, { recursive: true });
  const html = templateFor(name, tags);
  await writeFile(join(dir, "index.html"), html);
  const { committed, files } = await uploadDirectory(dir, "index.html", "static", null, {
    kind: "new_artifact",
    name,
    tags
  });
  const artifact = committed.artifact;
  state.works[artifact.id] = {
    dir,
    name: artifact.name,
    baseVersionId: committed.version.id,
    baseVersionNumber: committed.version.number,
    entryPath: "index.html",
    routingMode: "static",
    projectId: artifact.projectId,
    baseFiles: Object.fromEntries(files.map((f) => [f.path, f.sha]))
  };
  await saveState();
  return committed;
}
function chatContext(artifactId, work, reviewUrl, tags = []) {
  return [
    `You are helping edit the artifact "${work.name}" (Artifact Server id ${artifactId}).`,
    `Its files are a local working copy in: ${work.dir}`,
    `Entry file: ${work.entryPath}. Based on version ${work.baseVersionNumber} (${work.baseVersionId}).`,
    reviewUrl ? `Review page: ${reviewUrl}` : "",
    "",
    "Rules:",
    "- Make changes by editing files in that folder directly. Keep the artifact self-contained (relative paths for its own files).",
    "- Do not publish or upload it yourself; the user reviews the live preview and publishes from the Artifacts page in OpenChamber.",
    "- When you finish a change, reply with a short summary of what changed.",
    ...kindRules(tags)
  ].filter((l) => l !== null).join("\n");
}
async function sendChat(artifactId, text, projectId) {
  const work = workOf(artifactId);
  const existing = state.chats[artifactId];
  if (existing) {
    try {
      await host.sessions.send(existing, text);
      return { sessionId: existing, started: false };
    } catch (error) {
      if (error.status !== 404 && !/not.?found/i.test(String(error.message))) throw error;
    }
  }
  let reviewUrl;
  let tags = [];
  try {
    const details = await api("GET", `/api/v1/artifacts/${enc(artifactId)}`);
    reviewUrl = details.current?.links?.review;
    tags = details.artifact?.tags ?? [];
  } catch {
  }
  const prompt = `${chatContext(artifactId, work, reviewUrl, tags)}

Request:
${text}`;
  const pid = projectId || config.projectId || void 0;
  const started = await host.sessions.start({
    prompt,
    title: `Artifact: ${work.name}`.slice(0, 120),
    directory: work.dir,
    ...pid ? { projectId: pid } : {}
  });
  state.chats[artifactId] = started.sessionId;
  await saveState();
  return { sessionId: started.sessionId, started: true };
}
async function chatStatus(artifactId) {
  const sessionId = state.chats[artifactId];
  if (!sessionId) return { sessionId: null, status: null, reply: null };
  const [status, reply] = await Promise.all([
    host.sessions.status(sessionId).then((s) => s.status).catch(() => null),
    host.sessions.lastReply(sessionId).then((r) => r.reply).catch(() => null)
  ]);
  return { sessionId, status, reply };
}
var previewToken = randomBytes(18).toString("hex");
var previewPort = 0;
var previewServer = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const [, token, artifactId, ...rest] = url.pathname.split("/");
    if (token !== previewToken || !artifactId) return void res.writeHead(404).end("Not found");
    const work = state.works[decodeURIComponent(artifactId)];
    if (!work) return void res.writeHead(404).end("No working copy");
    let rel = rest.map(decodeURIComponent).join("/");
    if (!rel || rel.endsWith("/")) rel += rel ? "index.html" : work.entryPath;
    let full = safeJoin(work.dir, rel);
    let info = await stat(full).catch(() => null);
    if (info?.isDirectory()) {
      full = join(full, "index.html");
      info = await stat(full).catch(() => null);
    }
    if (!info && work.routingMode === "spa") full = safeJoin(work.dir, work.entryPath);
    let bytes = await readFile(full);
    if (url.searchParams.has("print") && /\.html?$/i.test(full)) {
      bytes = Buffer.from(bytes.toString("utf8").replace(/<\/body>/i, '<script>addEventListener("load",()=>setTimeout(()=>print(),300))</script></body>'));
    }
    res.writeHead(200, { "content-type": mediaTypeOf(full), "cache-control": "no-store" }).end(bytes);
  } catch {
    res.writeHead(404).end("Not found");
  }
});
previewServer.listen(0, "127.0.0.1", () => {
  const address = previewServer.address();
  if (address && typeof address === "object") previewPort = address.port;
});
async function saveDownload(name, bytes) {
  const dir = join(homedir(), "Downloads");
  await mkdir(dir, { recursive: true });
  const clean = name.replace(/[\/\\:*?"<>|\u0000-\u001f]+/g, "-").replace(/^\.+/, "").slice(0, 120) || "export";
  const dot = clean.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [clean.slice(0, dot), clean.slice(dot)] : [clean, ""];
  for (let i = 0; ; i++) {
    const full = join(dir, i ? `${stem} (${i})${ext}` : clean);
    if (await stat(full).catch(() => null)) continue;
    await writeFile(full, bytes);
    return full;
  }
}
async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}
function send(res, status, body) {
  if (body instanceof Uint8Array) {
    res.writeHead(status, { "content-type": "application/octet-stream" }).end(body);
    return;
  }
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body ?? null));
}
function authorized(req) {
  const header = req.headers.authorization ?? "";
  const expected = Buffer.from(`Bearer ${TOKEN}`);
  const actual = Buffer.from(header);
  return TOKEN.length > 0 && actual.length === expected.length && timingSafeEqual(actual, expected);
}
async function route(ctx) {
  const { method, parts, query } = ctx;
  const [a, id, b, c, d] = parts;
  if (method === "GET" && a === "health") return { ok: true };
  if (a === "theme" && !id) {
    if (method === "GET") return themeStatus();
    if (method === "POST") return installTheme();
  }
  if (a === "theme" && id === "dismiss" && method === "POST") {
    await mkdir(DATA_DIR, { recursive: true });
    await writeFile(THEME_DISMISSED, "");
    return themeStatus();
  }
  if (a === "config") {
    if (method === "GET") {
      return {
        serverUrl: config.serverUrl,
        hasKey: Boolean(config.apiKey),
        workspaceDir: config.workspaceDir,
        projectId: config.projectId
      };
    }
    if (method === "PUT") {
      const body = await ctx.json();
      if (typeof body.serverUrl === "string" && body.serverUrl.trim()) {
        const u = new URL(body.serverUrl.trim());
        if (u.protocol !== "https:" && u.hostname !== "127.0.0.1" && u.hostname !== "localhost") {
          throw new HttpError(400, "The server URL must use https.");
        }
        config.serverUrl = u.origin;
      }
      if (typeof body.apiKey === "string" && body.apiKey.trim()) config.apiKey = body.apiKey.trim();
      if (typeof body.workspaceDir === "string" && body.workspaceDir.trim()) config.workspaceDir = body.workspaceDir.trim();
      if (typeof body.projectId === "string") config.projectId = body.projectId;
      await saveConfig();
      return { saved: true };
    }
  }
  if (method === "GET" && a === "session") return api("GET", "/api/v1/session").catch((e) => ({ error: e.message }));
  if (a === "artifacts" && !id && method === "GET") {
    const q = new URLSearchParams();
    for (const key of ["search", "cursor", "limit", "sort"]) if (query.get(key)) q.set(key, query.get(key));
    const page = await api("GET", `/api/v1/artifacts?${q}`);
    for (const item of page.artifacts ?? []) {
      item.local = Boolean(state.works[item.artifact.id]);
      item.dirty = item.local ? Boolean((await workStatus(item.artifact.id).catch(() => null))?.dirty) : false;
      item.meta = metaOf(item.artifact.id);
    }
    return page;
  }
  if (a === "projects" && !id && method === "GET") return api("GET", "/api/v1/projects");
  if (a === "artifacts" && id === "new" && method === "POST") {
    const body = await ctx.json();
    if (!body.name?.trim()) throw new HttpError(400, "Name is required.");
    return createArtifact(body.name.trim(), Array.isArray(body.tags) ? body.tags : []);
  }
  if (a === "downloads" && !id && method === "PUT") {
    return { path: await saveDownload(query.get("name") ?? "export", new Uint8Array(await ctx.body())) };
  }
  if (a !== "artifacts" || !id) throw new HttpError(404, "Unknown route", "NOT_FOUND");
  const artifactId = id;
  if (!b && method === "GET") {
    const details = await api("GET", `/api/v1/artifacts/${enc(artifactId)}`);
    return { ...details, work: await workStatus(artifactId), sessionId: state.chats[artifactId] ?? null, meta: metaOf(artifactId) };
  }
  if (b === "versions" && !c && method === "GET") return api("GET", `/api/v1/artifacts/${enc(artifactId)}/versions`);
  if (b === "versions" && c && !d && method === "GET") {
    return api("GET", `/api/v1/artifacts/${enc(artifactId)}/versions/${enc(c)}`);
  }
  if (b === "versions" && c && d === "file" && method === "GET") {
    return fetchVersionFile(artifactId, c, query.get("path") ?? "");
  }
  if (!b && method === "DELETE") {
    const details = await api("GET", `/api/v1/artifacts/${enc(artifactId)}`);
    const out = await api("DELETE", `/api/v1/artifacts/${enc(artifactId)}`, {
      json: { expectedCurrentVersionId: details.artifact.currentVersionId },
      headers: { "idempotency-key": `oc-artifacts-${randomUUID()}` }
    });
    delete state.works[artifactId];
    delete state.chats[artifactId];
    delete state.meta?.[artifactId];
    await saveState();
    return out;
  }
  if (b === "access" && method === "PATCH") {
    const body = await ctx.json();
    const details = await api("GET", `/api/v1/artifacts/${enc(artifactId)}`);
    return api("PATCH", `/api/v1/artifacts/${enc(artifactId)}/access`, {
      json: { accessSetting: body.accessSetting, expectedCurrentVersionId: details.artifact.currentVersionId },
      headers: { "idempotency-key": `oc-artifacts-${randomUUID()}` }
    });
  }
  if (b === "meta" && method === "PATCH") {
    const body = await ctx.json();
    const next = { ...metaOf(artifactId) };
    for (const key of ["pinned", "archived"]) if (typeof body[key] === "boolean") next[key] = body[key];
    if (typeof body.name === "string") next.name = body.name.trim().slice(0, 200) || void 0;
    if (body.opened) next.openedAt = Date.now();
    (state.meta ??= {})[artifactId] = next;
    await saveState();
    return next;
  }
  if (b === "export" && method === "POST") {
    const details = await api("GET", `/api/v1/artifacts/${enc(artifactId)}`);
    const versionId = query.get("versionId") || details.artifact.currentVersionId;
    const res = await api("GET", `/api/v1/artifacts/${enc(artifactId)}/versions/${enc(versionId)}/archive`, { raw: true, headers: { accept: "*/*" } });
    const name = metaOf(artifactId).name || details.artifact.name;
    return { path: await saveDownload(`${slugify(name)}.zip`, new Uint8Array(await res.arrayBuffer())) };
  }
  if (b === "restore" && method === "POST") {
    const body = await ctx.json();
    return api("POST", `/api/v1/artifacts/${enc(artifactId)}/restore`, { json: body });
  }
  if (b === "comments") {
    if (!c && method === "GET") {
      const q = new URLSearchParams({ limit: "100" });
      if (query.get("state")) q.set("state", query.get("state"));
      return api("GET", `/api/v1/artifacts/${enc(artifactId)}/comments?${q}`);
    }
    if (!c && method === "POST") {
      const body = await ctx.json();
      const post = (withPath) => api("POST", `/api/v1/artifacts/${enc(artifactId)}/versions/${enc(body.versionId)}/comments`, {
        json: { body: body.body, ...withPath && body.path ? { path: body.path } : {}, ...body.anchor ? { anchor: body.anchor } : {} },
        headers: { "idempotency-key": `oc-artifacts-${randomUUID()}` }
      });
      try {
        return await post(true);
      } catch (error) {
        if (body.path && error instanceof HttpError && error.status >= 400 && error.status < 500) return post(false);
        throw error;
      }
    }
    if (c && !d && method === "GET") return api("GET", `/api/v1/artifacts/${enc(artifactId)}/comments/${enc(c)}`);
    if (c && !d && method === "PATCH") {
      return api("PATCH", `/api/v1/artifacts/${enc(artifactId)}/comments/${enc(c)}`, { json: await ctx.json() });
    }
    if (c && d === "replies" && method === "POST") {
      const body = await ctx.json();
      return api("POST", `/api/v1/artifacts/${enc(artifactId)}/comments/${enc(c)}/replies`, {
        json: { body: body.body },
        headers: { "idempotency-key": `oc-artifacts-${randomUUID()}` }
      });
    }
  }
  if (b === "checkout" && method === "POST") {
    const body = await ctx.json();
    return checkout(artifactId, { versionId: body.versionId, force: Boolean(body.force) });
  }
  if (b === "work") {
    if (!c && method === "GET") return workStatus(artifactId);
    if (c === "file") {
      const work = workOf(artifactId);
      const full = safeJoin(work.dir, query.get("path") ?? "");
      if (method === "GET") return new Uint8Array(await readFile(full));
      if (method === "PUT") {
        await mkdir(dirname(full), { recursive: true });
        await writeFile(full, await ctx.body());
        return { written: true };
      }
      if (method === "DELETE") {
        await rm(full, { force: true });
        return { deleted: true };
      }
    }
    if (c === "discard" && method === "POST") {
      const work = workOf(artifactId);
      return checkout(artifactId, { versionId: work.baseVersionId, force: true });
    }
    if (c === "preview-url" && method === "GET") {
      workOf(artifactId);
      return { url: `http://127.0.0.1:${previewPort}/${previewToken}/${enc(artifactId)}/${query.has("print") ? "?print=1" : ""}` };
    }
  }
  if (b === "publish" && method === "POST") return publish(artifactId);
  if (b === "chat") {
    if (method === "GET") return chatStatus(artifactId);
    if (method === "POST") {
      const body = await ctx.json();
      if (!body.text?.trim()) throw new HttpError(400, "Message is empty.");
      return sendChat(artifactId, body.text.trim(), body.projectId);
    }
    if (method === "DELETE") {
      delete state.chats[artifactId];
      await saveState();
      return { forgotten: true };
    }
  }
  if (b === "chat-stop" && method === "POST") {
    const sessionId = state.chats[artifactId];
    if (!sessionId) return { stopped: false };
    return host.sessions.stop(sessionId);
  }
  throw new HttpError(404, "Unknown route", "NOT_FOUND");
}
var server = createServer(async (req, res) => {
  if (!authorized(req)) return send(res, 401, { error: "unauthorized" });
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  let bodyCache = null;
  const body = async () => bodyCache ??= await readBody(req);
  const ctx = {
    method: req.method ?? "GET",
    parts,
    query: url.searchParams,
    body,
    json: async () => {
      const raw = (await body()).toString("utf8");
      return raw ? JSON.parse(raw) : {};
    }
  };
  try {
    send(res, 200, await route(ctx));
  } catch (error) {
    const e = error;
    const status = e instanceof HttpError ? e.status : typeof e.status === "number" ? e.status : 500;
    send(res, status, { error: e.message ?? String(error), code: e.code ?? "ERROR" });
  }
});
await mkdir(DATA_DIR, { recursive: true });
await loadAll();
void autoInstallTheme();
server.listen(PORT, "127.0.0.1");
var shutdown = () => {
  server.close();
  previewServer.close();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
