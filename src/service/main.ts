// Artifacts extension service.
// Runs as a loopback HTTP server started by OpenChamber. It holds the
// Artifact Server API key, keeps local working copies of artifacts, publishes
// them as new versions, and drives one OpenChamber chat session per artifact.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, writeFile, readdir, stat, rm, rename, chmod } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep, posix, extname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createServiceHost } from '@openchamber/sdk';
import { templateFor, kindRules } from './templates';
import { canReadOpenCode, sessionModel, transcript, carryOver, listModels, asksFor, clearAsks, dropAsk, onSessionEvent, type AnswerBody } from './chat';

const PORT = Number(process.env.OPENCHAMBER_SERVICE_PORT);
const TOKEN = process.env.OPENCHAMBER_SERVICE_TOKEN ?? '';
const DATA_DIR = process.env.OPENCHAMBER_SERVICE_DATA_DIR ?? join(homedir(), '.openchamber-artifacts');
const CONFIG_FILE = join(DATA_DIR, 'config.json');
const STATE_FILE = join(DATA_DIR, 'state.json');

const host = createServiceHost({ env: process.env });

// ---------------------------------------------------------------- persistence

type Config = { serverUrl: string; apiKey: string; workspaceDir: string; projectId: string };
type WorkCopy = {
  dir: string;
  name: string;
  baseVersionId: string;
  baseVersionNumber: number;
  entryPath: string;
  routingMode: 'static' | 'spa';
  projectId: string;
  baseFiles: Record<string, string>; // path -> sha256 at checkout / last publish
};
type Meta = { pinned?: boolean; archived?: boolean; name?: string; openedAt?: number };
type State = { works: Record<string, WorkCopy>; chats: Record<string, string>; chatModels?: Record<string, string>; meta?: Record<string, Meta> };

const defaultConfig = (): Config => ({
  serverUrl: '',
  apiKey: '',
  workspaceDir: join(homedir(), 'Artifacts'),
  projectId: '',
});

async function readJson<T>(file: string, fallback: T): Promise<T> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    return fallback; // not there yet
  }
  try {
    return { ...fallback, ...JSON.parse(text) };
  } catch {
    // Unreadable: keep a copy so the next save doesn't erase what was there.
    await writeFile(`${file}.corrupt-${Date.now()}`, text).catch(() => {});
    console.error(`[library] ${file} could not be read; a copy was kept next to it.`);
    return fallback;
  }
}

async function writeJson(file: string, value: unknown, secret = false): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  await writeFile(tmp, JSON.stringify(value, null, 2), { mode: secret ? 0o600 : 0o644 });
  await rename(tmp, file);
  if (secret) await chmod(file, 0o600).catch(() => {});
}

let config: Config = defaultConfig();
let state: State = { works: {}, chats: {} };
const loadAll = async () => {
  config = await readJson(CONFIG_FILE, defaultConfig());
  state = await readJson(STATE_FILE, { works: {}, chats: {} } as State);
  state.meta ??= {};
};
const metaOf = (id: string): Meta => (state.meta ??= {})[id] ?? {};
const saveState = () => writeJson(STATE_FILE, state);
const saveConfig = () => writeJson(CONFIG_FILE, config, true);

// ---------------------------------------------------------------- bundled theme
// The package ships an OpenChamber theme. The page offers to copy it into the
// server's themes folder; OpenChamber picks it up on its own within seconds.

const THEME_ID = 'claude-desktop-dark';
// Version 0.5–0.7 installed the same theme as "Ember Dark"; remove that copy (only if it is ours).
const LEGACY_THEME_IDS = ['ember-dark'];
const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const THEME_SOURCE = join(PACKAGE_DIR, 'themes', `${THEME_ID}.json`);
const THEMES_DIR = join(process.env.OPENCHAMBER_DATA_DIR ? resolve(process.env.OPENCHAMBER_DATA_DIR) : join(homedir(), '.config', 'openchamber'), 'themes');
const THEME_TARGET = join(THEMES_DIR, `${THEME_ID}.json`);
const THEME_DISMISSED = join(DATA_DIR, 'theme-dismissed');

const THEME_AUTO = join(DATA_DIR, 'theme-auto-installed');
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

async function themeStatus() {
  const bundled = await readFile(THEME_SOURCE, 'utf8');
  const installed = await readFile(THEME_TARGET, 'utf8').catch(() => null);
  const dismissed = await stat(THEME_DISMISSED).then(() => true, () => false);
  const auto = await readFile(THEME_AUTO, 'utf8').then((t) => t.trim(), () => '');
  const name = (JSON.parse(bundled).metadata?.name as string) ?? THEME_ID;
  return {
    name,
    installed: installed !== null,
    current: installed === bundled,
    dismissed,
    // Installed by the service on its own and not yet acknowledged on the page.
    autoInstalled: installed === bundled && auto === sha(bundled) && !dismissed,
  };
}

// On start, copy the bundled theme once per theme version. A theme the user
// deleted stays deleted until the bundled theme changes.
async function removeLegacyThemes() {
  for (const id of LEGACY_THEME_IDS) {
    const file = join(THEMES_DIR, `${id}.json`);
    const text = await readFile(file, 'utf8').catch(() => null);
    if (!text) continue;
    try {
      if (JSON.parse(text)?.metadata?.id === id) await rm(file, { force: true });
    } catch {}
  }
}

async function autoInstallTheme() {
  await removeLegacyThemes();
  try {
    const bundled = await readFile(THEME_SOURCE, 'utf8');
    const hash = sha(bundled);
    const done = await readFile(THEME_AUTO, 'utf8').then((t) => t.trim(), () => '');
    if (done === hash) return;
    const installed = await readFile(THEME_TARGET, 'utf8').catch(() => null);
    if (installed !== bundled) await installTheme();
    await mkdir(DATA_DIR, { recursive: true });
    await writeFile(THEME_AUTO, hash);
    await rm(THEME_DISMISSED, { force: true });
  } catch (e) {
    console.error('[artifacts] theme auto-install failed:', e);
  }
}

async function installTheme() {
  const bundled = await readFile(THEME_SOURCE, 'utf8');
  JSON.parse(bundled);
  await mkdir(THEMES_DIR, { recursive: true });
  const tmp = `${THEME_TARGET}.${randomUUID()}.tmp`;
  await writeFile(tmp, bundled);
  await rename(tmp, THEME_TARGET);
  return themeStatus();
}

// ---------------------------------------------------------------- errors

class HttpError extends Error {
  constructor(public status: number, message: string, public code = 'ERROR') {
    super(message);
  }
}

// ---------------------------------------------------------------- Artifact Server client

function requireConfigured() {
  if (!config.serverUrl || !config.apiKey) {
    throw new HttpError(412, 'Add your Artifact Server URL and API key in Settings first.', 'NOT_CONFIGURED');
  }
}

async function api(method: string, path: string, init: { json?: unknown; body?: Uint8Array; headers?: Record<string, string>; raw?: boolean } = {}) {
  requireConfigured();
  const url = path.startsWith('http') ? path : new URL(path, config.serverUrl).toString();
  // The API key goes only to the Artifact Server itself, never to upload URLs on another origin.
  const sameOrigin = new URL(url).origin === new URL(config.serverUrl).origin;
  const headers: Record<string, string> = { ...(sameOrigin ? { authorization: `Bearer ${config.apiKey}` } : {}), accept: 'application/json', ...init.headers };
  let body: BodyInit | undefined;
  if (init.json !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(init.json);
  } else if (init.body) {
    headers['content-type'] = 'application/octet-stream';
    body = init.body as unknown as BodyInit;
  }
  let res: Response;
  try {
    res = await fetch(url, { method, headers, body, redirect: 'follow' });
  } catch (error) {
    throw new HttpError(502, `Could not reach the Artifact Server: ${(error as Error).message}`, 'UNREACHABLE');
  }
  if (init.raw && res.ok) return res;
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text.slice(0, 500) };
  }
  if (!res.ok) {
    const message = data?.error?.message ?? data?.message ?? `Artifact Server answered ${res.status}`;
    throw new HttpError(res.status, message, data?.error?.code ?? 'SERVER_ERROR');
  }
  return data;
}

const enc = encodeURIComponent;

async function fetchVersionFile(artifactId: string, versionId: string, path: string): Promise<Uint8Array> {
  const res = (await api('GET', `/api/v1/artifacts/${enc(artifactId)}/versions/${enc(versionId)}/file?path=${enc(path)}`, {
    raw: true,
    headers: { accept: '*/*' },
  })) as Response;
  return new Uint8Array(await res.arrayBuffer());
}

// ---------------------------------------------------------------- working copies

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function slugify(name: string) {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'artifact'
  );
}

function expandHome(p: string) {
  return p.startsWith('~/') ? join(homedir(), p.slice(2)) : p;
}

/** Resolve a manifest path inside a working copy, refusing escapes. */
function safeJoin(root: string, rel: string) {
  const clean = rel.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!clean || clean.split('/').some((s) => s === '..' || s === '')) throw new HttpError(400, `Bad path: ${rel}`, 'BAD_PATH');
  const full = resolve(root, ...clean.split('/'));
  if (full !== root && !full.startsWith(root + sep)) throw new HttpError(400, `Bad path: ${rel}`, 'BAD_PATH');
  return full;
}

const IGNORED = new Set(['.git', 'node_modules', '.DS_Store']);

async function walk(root: string, base = root): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(base, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const entry of entries) {
    if (IGNORED.has(entry.name)) continue;
    const full = join(base, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(root, full)));
    else if (entry.isFile()) out.push(relative(root, full).split(sep).join('/'));
  }
  return out.sort();
}

function workOf(artifactId: string) {
  const work = state.works[artifactId];
  if (!work) throw new HttpError(404, 'This artifact has no local working copy yet. Open it for editing first.', 'NO_WORK');
  return work;
}

async function workStatus(artifactId: string) {
  const work = state.works[artifactId];
  if (!work) return null;
  const paths = await walk(work.dir);
  const files: { path: string; size: number; status: 'same' | 'modified' | 'added' | 'deleted' }[] = [];
  for (const path of paths) {
    const bytes = new Uint8Array(await readFile(safeJoin(work.dir, path)));
    const base = work.baseFiles[path];
    files.push({ path, size: bytes.byteLength, status: base === undefined ? 'added' : base === sha256(bytes) ? 'same' : 'modified' });
  }
  for (const path of Object.keys(work.baseFiles)) {
    if (!paths.includes(path)) files.push({ path, size: 0, status: 'deleted' });
  }
  return {
    dir: work.dir,
    baseVersionId: work.baseVersionId,
    baseVersionNumber: work.baseVersionNumber,
    entryPath: work.entryPath,
    dirty: files.some((f) => f.status !== 'same'),
    files,
  };
}

async function checkout(artifactId: string, opts: { versionId?: string; force?: boolean }) {
  const details = await api('GET', `/api/v1/artifacts/${enc(artifactId)}`);
  const artifact = details.artifact;
  let versionId: string = opts.versionId || artifact.currentVersionId;
  let manifest = details.current.manifest;
  let version = details.current.version;
  if (versionId !== details.current.version.id) {
    const v = await api('GET', `/api/v1/artifacts/${enc(artifactId)}/versions/${enc(versionId)}`);
    manifest = v.manifest;
    version = v.version;
  }
  const existing = state.works[artifactId];
  if (existing && !opts.force) {
    const status = await workStatus(artifactId);
    if (status?.dirty) {
      throw new HttpError(409, 'The working copy has unpublished changes. Publish them or discard them first.', 'DIRTY');
    }
  }
  const dir = existing?.dir ?? join(expandHome(config.workspaceDir), `${slugify(artifact.name)}-${artifactId.replace(/^art_/, '').slice(0, 8)}`);
  // Download next to the folder first, so a failed download leaves the old copy in place.
  const staging = `${dir}.download-${randomBytes(3).toString('hex')}`;
  await mkdir(staging, { recursive: true });
  const baseFiles: Record<string, string> = {};
  try {
    for (const entry of manifest.entries as { path: string; sha256: string }[]) {
      const bytes = await fetchVersionFile(artifactId, versionId, entry.path);
      const full = safeJoin(staging, entry.path);
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, bytes);
      baseFiles[entry.path] = sha256(bytes);
    }
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
  await rm(dir, { recursive: true, force: true });
  await rename(staging, dir);
  state.works[artifactId] = {
    dir,
    name: artifact.name,
    baseVersionId: version.id,
    baseVersionNumber: version.number,
    entryPath: manifest.entryPath,
    routingMode: manifest.routingMode ?? 'static',
    projectId: artifact.projectId,
    baseFiles,
  };
  await saveState();
  return workStatus(artifactId);
}

const MEDIA_TYPES: Record<string, string> = {
  '.html': 'text/html', '.htm': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.json': 'application/json', '.md': 'text/markdown', '.txt': 'text/plain', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.avif': 'image/avif', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.otf': 'font/otf', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
  '.pdf': 'application/pdf', '.xml': 'application/xml', '.csv': 'text/csv', '.wasm': 'application/wasm',
};
const mediaTypeOf = (path: string) => MEDIA_TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream';

async function uploadDirectory(dir: string, entryPath: string, routingMode: string, projectId: string | null, target: unknown) {
  const paths = await walk(dir);
  if (paths.length === 0) throw new HttpError(400, 'The working copy is empty.', 'EMPTY');
  if (!paths.includes(entryPath)) {
    throw new HttpError(400, `The entry file ${entryPath} is missing from the working copy.`, 'NO_ENTRY');
  }
  const files: { path: string; bytes: Uint8Array; sha: string }[] = [];
  for (const path of paths) {
    const bytes = new Uint8Array(await readFile(safeJoin(dir, path)));
    files.push({ path, bytes, sha: sha256(bytes) });
  }
  const plan = await api('POST', '/api/v1/uploads', {
    json: {
      entryPath,
      routingMode,
      ...(projectId ? { projectId } : {}),
      files: files.map((f) => ({ path: f.path, size: f.bytes.byteLength, sha256: f.sha, mediaType: mediaTypeOf(f.path) })),
    },
  });
  for (const planned of plan.files as { path: string; uploadUrl: string }[]) {
    const file = files.find((f) => f.path === planned.path);
    if (!file) throw new HttpError(500, `Upload plan named an unknown file ${planned.path}`);
    await api('PUT', planned.uploadUrl, { body: file.bytes });
  }
  const committed = await api('POST', plan.commitUrl, {
    json: { target },
    headers: { 'idempotency-key': `oc-artifacts-${plan.uploadId}` },
  });
  return { committed, files };
}

async function publish(artifactId: string) {
  const work = workOf(artifactId);
  const status = await workStatus(artifactId);
  if (!status?.dirty) throw new HttpError(400, 'Nothing to publish: the working copy matches its version.', 'CLEAN');
  const { committed, files } = await uploadDirectory(work.dir, work.entryPath, work.routingMode, work.projectId, {
    kind: 'new_version',
    artifactId,
    expectedCurrentVersionId: work.baseVersionId,
  });
  work.baseVersionId = committed.version.id;
  work.baseVersionNumber = committed.version.number;
  work.baseFiles = Object.fromEntries(files.map((f) => [f.path, f.sha]));
  await saveState();
  return committed;
}

async function createArtifact(name: string, tags: string[]) {
  const dir = join(expandHome(config.workspaceDir), `${slugify(name)}-new-${randomBytes(3).toString('hex')}`);
  await mkdir(dir, { recursive: true });
  const html = templateFor(name, tags);
  await writeFile(join(dir, 'index.html'), html);
  const { committed, files } = await uploadDirectory(dir, 'index.html', 'static', null, {
    kind: 'new_artifact',
    name,
    tags,
  });
  const artifact = committed.artifact;
  state.works[artifact.id] = {
    dir,
    name: artifact.name,
    baseVersionId: committed.version.id,
    baseVersionNumber: committed.version.number,
    entryPath: 'index.html',
    routingMode: 'static',
    projectId: artifact.projectId,
    baseFiles: Object.fromEntries(files.map((f) => [f.path, f.sha])),
  };
  await saveState();
  return committed;
}

// ---------------------------------------------------------------- chat sessions

function chatContext(artifactId: string, work: WorkCopy, reviewUrl: string | undefined, tags: string[] = []) {
  return [
    `You are helping edit the artifact "${work.name}" (Artifact Server id ${artifactId}).`,
    `Its files are a local working copy in: ${work.dir}`,
    `Entry file: ${work.entryPath}. Based on version ${work.baseVersionNumber} (${work.baseVersionId}).`,
    reviewUrl ? `Review page: ${reviewUrl}` : '',
    '',
    'Rules:',
    '- Make changes by editing files in that folder directly. Keep the artifact self-contained (relative paths for its own files).',
    '- Do not publish or upload it yourself; the user reviews the live preview and publishes from the Artifacts page in OpenChamber.',
    '- When you finish a change, reply with a short summary of what changed.',
    ...kindRules(tags),
  ]
    .filter((l) => l !== null)
    .join('\n');
}

// ---------------------------------------------------------------- sidebar marks on the Library's chats

async function markChat(artifactId: string) {
  const sessionId = state.chats[artifactId];
  if (!sessionId) return;
  const name = state.meta?.[artifactId]?.name || state.works[artifactId]?.name || 'artifact';
  let url: string | undefined;
  try { url = new URL(`/artifacts/${enc(artifactId)}`, config.serverUrl).toString(); } catch {}
  await host.setMark({ sessionId }, { icon: 'book-open', tone: 'info', text: `Chat about “${name}”`.slice(0, 200), ...(url?.startsWith('https://') ? { url } : {}) }).catch(() => {});
}

async function markAllChats() {
  // Marks live as long as this process; set them again on start (newest 150, under the 200 cap).
  for (const id of Object.keys(state.chats).slice(-150)) await markChat(id);
}

async function startChat(artifactId: string, text: string, model: string, projectId?: string, earlier?: string) {
  const work = workOf(artifactId);
  let reviewUrl: string | undefined;
  let tags: string[] = [];
  try {
    const details = await api('GET', `/api/v1/artifacts/${enc(artifactId)}`);
    reviewUrl = details.current?.links?.review;
    tags = details.artifact?.tags ?? [];
  } catch {
    /* optional */
  }
  const context = chatContext(artifactId, work, reviewUrl, tags) + (earlier ? `\n\nEarlier in this conversation (with another model):\n${earlier}` : '');
  const prompt = `${context}\n\nRequest:\n${text}`;
  const pid = projectId || config.projectId || undefined;
  const started = await host.sessions.start({
    prompt: prompt.slice(0, 64000),
    title: `Artifact: ${work.name}`.slice(0, 120),
    directory: work.dir,
    ...(pid ? { projectId: pid } : {}),
    ...(model ? { model } : {}),
  });
  state.chats[artifactId] = started.sessionId;
  (state.chatModels ??= {})[artifactId] = model;
  await saveState();
  void markChat(artifactId);
  return { sessionId: started.sessionId, started: true, switched: Boolean(earlier) };
}

/** `model`: undefined keeps the conversation's model; '' is OpenCode's default; else provider/model. */
async function sendChat(artifactId: string, text: string, projectId?: string, model?: string) {
  workOf(artifactId);
  const existing = state.chats[artifactId];
  if (existing) {
    const current = (await sessionModel(existing)) || state.chatModels?.[artifactId] || '';
    // A session's model is fixed by how it was started; another model needs a new session.
    if (model !== undefined && model !== '' && model !== current) {
      const earlier = canReadOpenCode() ? carryOver(await transcript(existing).catch(() => [])) : '';
      // Don't leave two agents editing the same folder.
      await host.sessions.stop(existing).catch(() => {});
      clearAsks(existing);
      void host.setMark({ sessionId: existing }, null).catch(() => {});
      return startChat(artifactId, text, model, projectId, earlier || ' ');
    }
    try {
      await host.sessions.send(existing, text);
      // A send closes forms and pages the agent waits on; permission requests stay open.
      clearAsks(existing, ['form', 'page']);
      return { sessionId: existing, started: false, switched: false };
    } catch (error) {
      // The session may have been deleted; start a new one below.
      if ((error as { status?: number }).status !== 404 && !/not.?found/i.test(String((error as Error).message))) throw error;
    }
  }
  return startChat(artifactId, text, model ?? '', projectId);
}

async function chatStatus(artifactId: string) {
  const sessionId = state.chats[artifactId];
  if (!sessionId) return { sessionId: null, status: null, reply: null, asks: [], model: state.chatModels?.[artifactId] ?? '', transcript: canReadOpenCode() };
  const [status, model] = await Promise.all([
    host.sessions.status(sessionId).then((s) => s.status).catch(() => null),
    sessionModel(sessionId),
  ]);
  // Answered in the app or on another device: nothing waits any more.
  if (status === 'idle') clearAsks(sessionId);
  const reply = canReadOpenCode() ? null : await host.sessions.lastReply(sessionId).then((r) => r.reply).catch(() => null);
  return { sessionId, status, reply, asks: asksFor(sessionId), model: model || state.chatModels?.[artifactId] || '', transcript: canReadOpenCode() };
}

async function answerAsk(artifactId: string, body: AnswerBody) {
  const sessionId = state.chats[artifactId];
  if (!sessionId) throw new HttpError(404, 'No conversation for this artifact.');
  try {
    if (body.kind === 'permission') {
      await host.sessions.answerPermission(sessionId, body.requestId, { decision: body.decision === 'allow' ? 'allow' : 'deny', ...(body.message ? { message: body.message.slice(0, 2000) } : {}) });
      dropAsk(sessionId, body.requestId);
    } else {
      await host.sessions.answerForm(sessionId, body.formId, body.values ?? null, body.message?.slice(0, 2000));
      dropAsk(sessionId, body.formId);
    }
  } catch (error) {
    // Already settled somewhere else.
    if ((error as { status?: number }).status === 404) {
      dropAsk(sessionId, body.kind === 'permission' ? body.requestId : body.formId);
      return { answered: false, settled: true };
    }
    throw error;
  }
  return { answered: true };
}

// ---------------------------------------------------------------- live preview server (for the browser panel)

const previewToken = randomBytes(18).toString('hex');
let previewPort = 0;
const previewServer = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const [, token, artifactId, ...rest] = url.pathname.split('/');
    if (token !== previewToken || !artifactId) return void res.writeHead(404).end('Not found');
    const work = state.works[decodeURIComponent(artifactId)];
    if (!work) return void res.writeHead(404).end('No working copy');
    let rel = rest.map(decodeURIComponent).join('/');
    if (!rel || rel.endsWith('/')) rel += rel ? 'index.html' : work.entryPath;
    let full = safeJoin(work.dir, rel);
    let info = await stat(full).catch(() => null);
    if (info?.isDirectory()) {
      full = join(full, 'index.html');
      info = await stat(full).catch(() => null);
    }
    if (!info && work.routingMode === 'spa') full = safeJoin(work.dir, work.entryPath);
    let bytes: Buffer = await readFile(full);
    if (url.searchParams.has('print') && /\.html?$/i.test(full)) {
      // Export as PDF: open the browser's print dialog once the page has loaded.
      bytes = Buffer.from(bytes.toString('utf8').replace(/<\/body>/i, '<script>addEventListener("load",()=>setTimeout(()=>print(),300))</script></body>'));
    }
    res.writeHead(200, { 'content-type': mediaTypeOf(full), 'cache-control': 'no-store' }).end(bytes);
  } catch {
    res.writeHead(404).end('Not found');
  }
});
previewServer.listen(0, '127.0.0.1', () => {
  const address = previewServer.address();
  if (address && typeof address === 'object') previewPort = address.port;
});

// ---------------------------------------------------------------- exports

async function saveDownload(name: string, bytes: Uint8Array) {
  const dir = join(homedir(), 'Downloads');
  await mkdir(dir, { recursive: true });
  const clean = name.replace(/[\/\\:*?"<>|\u0000-\u001f]+/g, '-').replace(/^\.+/, '').slice(0, 120) || 'export';
  const dot = clean.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [clean.slice(0, dot), clean.slice(dot)] : [clean, ''];
  for (let i = 0; ; i++) {
    const full = join(dir, i ? `${stem} (${i})${ext}` : clean);
    if (await stat(full).catch(() => null)) continue;
    await writeFile(full, bytes);
    return full;
  }
}

// ---------------------------------------------------------------- HTTP plumbing

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

function send(res: ServerResponse, status: number, body: unknown) {
  if (body instanceof Uint8Array) {
    res.writeHead(status, { 'content-type': 'application/octet-stream' }).end(body);
    return;
  }
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body ?? null));
}

function authorized(req: IncomingMessage) {
  const header = req.headers.authorization ?? '';
  const expected = Buffer.from(`Bearer ${TOKEN}`);
  const actual = Buffer.from(header);
  return TOKEN.length > 0 && actual.length === expected.length && timingSafeEqual(actual, expected);
}

type Ctx = { method: string; parts: string[]; query: URLSearchParams; body: () => Promise<Buffer>; json: () => Promise<any> };

async function route(ctx: Ctx): Promise<unknown> {
  const { method, parts, query } = ctx;
  const [a, id, b, c, d] = parts;

  if (method === 'GET' && a === 'health') return { ok: true };

  if (a === 'theme' && !id) {
    if (method === 'GET') return themeStatus();
    if (method === 'POST') return installTheme();
  }
  if (a === 'theme' && id === 'dismiss' && method === 'POST') {
    await mkdir(DATA_DIR, { recursive: true });
    await writeFile(THEME_DISMISSED, '');
    return themeStatus();
  }

  if (a === 'config') {
    if (method === 'GET') {
      return {
        serverUrl: config.serverUrl,
        hasKey: Boolean(config.apiKey),
        workspaceDir: config.workspaceDir,
        projectId: config.projectId,
      };
    }
    if (method === 'PUT') {
      const body = await ctx.json();
      if (typeof body.serverUrl === 'string' && body.serverUrl.trim()) {
        let u: URL;
        try {
          u = new URL(body.serverUrl.trim());
        } catch {
          throw new HttpError(400, 'That is not a valid URL.');
        }
        if (u.protocol !== 'https:' && u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') {
          throw new HttpError(400, 'The server URL must use https.');
        }
        config.serverUrl = u.origin;
      }
      if (typeof body.apiKey === 'string' && body.apiKey.trim()) config.apiKey = body.apiKey.trim();
      if (typeof body.workspaceDir === 'string' && body.workspaceDir.trim()) config.workspaceDir = body.workspaceDir.trim();
      if (typeof body.projectId === 'string') config.projectId = body.projectId;
      await saveConfig();
      return { saved: true };
    }
  }

  if (method === 'GET' && a === 'session') return api('GET', '/api/v1/session').catch((e) => ({ error: e.message }));

  if (a === 'artifacts' && !id && method === 'GET') {
    const q = new URLSearchParams();
    for (const key of ['search', 'cursor', 'limit', 'sort']) if (query.get(key)) q.set(key, query.get(key)!);
    const page = await api('GET', `/api/v1/artifacts?${q}`);
    for (const item of page.artifacts ?? []) {
      item.local = Boolean(state.works[item.artifact.id]);
      item.dirty = item.local ? Boolean((await workStatus(item.artifact.id).catch(() => null))?.dirty) : false;
      item.meta = metaOf(item.artifact.id);
    }
    return page;
  }

  if (a === 'projects' && !id && method === 'GET') return api('GET', '/api/v1/projects');

  if (a === 'artifacts' && id === 'new' && method === 'POST') {
    const body = await ctx.json();
    if (!body.name?.trim()) throw new HttpError(400, 'Name is required.');
    return createArtifact(body.name.trim(), Array.isArray(body.tags) ? body.tags : []);
  }

  if (a === 'session-events' && method === 'POST') {
    const known = new Set(Object.values(state.chats));
    const out = onSessionEvent((await ctx.body()).toString('utf8'), (sid) => known.has(sid));
    if (!out.result.ok) throw new HttpError(400, out.result.error);
    if (out.sessionId) {
      const artifactId = Object.keys(state.chats).find((k) => state.chats[k] === out.sessionId);
      void host.emit('chat', { artifactId: artifactId ?? null }).catch(() => {});
    }
    return out.result;
  }
  if (a === 'models' && method === 'GET') return listModels();

  // Save an export (made by the page) into the Downloads folder.
  if (a === 'downloads' && !id && method === 'PUT') {
    return { path: await saveDownload(query.get('name') ?? 'export', new Uint8Array(await ctx.body())) };
  }

  if (a !== 'artifacts' || !id) throw new HttpError(404, 'Unknown route', 'NOT_FOUND');
  const artifactId = id;

  if (!b && method === 'GET') {
    const details = await api('GET', `/api/v1/artifacts/${enc(artifactId)}`);
    return { ...details, work: await workStatus(artifactId), sessionId: state.chats[artifactId] ?? null, meta: metaOf(artifactId) };
  }
  if (b === 'versions' && !c && method === 'GET') return api('GET', `/api/v1/artifacts/${enc(artifactId)}/versions`);
  if (b === 'versions' && c && !d && method === 'GET') {
    return api('GET', `/api/v1/artifacts/${enc(artifactId)}/versions/${enc(c)}`);
  }
  if (b === 'versions' && c && d === 'file' && method === 'GET') {
    return fetchVersionFile(artifactId, c, query.get('path') ?? '');
  }
  if (!b && method === 'DELETE') {
    const details = await api('GET', `/api/v1/artifacts/${enc(artifactId)}`);
    const out = await api('DELETE', `/api/v1/artifacts/${enc(artifactId)}`, {
      json: { expectedCurrentVersionId: details.artifact.currentVersionId },
      headers: { 'idempotency-key': `oc-artifacts-${randomUUID()}` },
    });
    // The working copy folder stays on disk; the Library just forgets it.
    delete state.works[artifactId];
    delete state.chats[artifactId];
    delete state.meta?.[artifactId];
    await saveState();
    return out;
  }
  if (b === 'access' && method === 'PATCH') {
    const body = await ctx.json();
    const details = await api('GET', `/api/v1/artifacts/${enc(artifactId)}`);
    return api('PATCH', `/api/v1/artifacts/${enc(artifactId)}/access`, {
      json: { accessSetting: body.accessSetting, expectedCurrentVersionId: details.artifact.currentVersionId },
      headers: { 'idempotency-key': `oc-artifacts-${randomUUID()}` },
    });
  }
  if (b === 'meta' && method === 'PATCH') {
    const body = await ctx.json();
    const next: Meta = { ...metaOf(artifactId) };
    for (const key of ['pinned', 'archived'] as const) if (typeof body[key] === 'boolean') next[key] = body[key];
    if (typeof body.name === 'string') next.name = body.name.trim().slice(0, 200) || undefined;
    if (next.name && state.works[artifactId]) state.works[artifactId].name = next.name;
    if (typeof body.name === 'string') setTimeout(() => void markChat(artifactId));
    if (body.opened) next.openedAt = Date.now();
    (state.meta ??= {})[artifactId] = next;
    await saveState();
    return next;
  }
  if (b === 'export' && method === 'POST') {
    // A .zip of a version, straight from the Artifact Server.
    const details = await api('GET', `/api/v1/artifacts/${enc(artifactId)}`);
    const versionId = query.get('versionId') || details.artifact.currentVersionId;
    const res = (await api('GET', `/api/v1/artifacts/${enc(artifactId)}/versions/${enc(versionId)}/archive`, { raw: true, headers: { accept: '*/*' } })) as Response;
    const name = metaOf(artifactId).name || details.artifact.name;
    return { path: await saveDownload(`${slugify(name)}.zip`, new Uint8Array(await res.arrayBuffer())) };
  }
  if (b === 'restore' && method === 'POST') {
    const body = await ctx.json();
    return api('POST', `/api/v1/artifacts/${enc(artifactId)}/restore`, { json: body });
  }

  // comments
  if (b === 'comments') {
    if (!c && method === 'GET') {
      const q = new URLSearchParams({ limit: '100' });
      if (query.get('state')) q.set('state', query.get('state')!);
      return api('GET', `/api/v1/artifacts/${enc(artifactId)}/comments?${q}`);
    }
    if (!c && method === 'POST') {
      const body = await ctx.json();
      const post = (withPath: boolean) =>
        api('POST', `/api/v1/artifacts/${enc(artifactId)}/versions/${enc(body.versionId)}/comments`, {
          json: { body: body.body, ...(withPath && body.path ? { path: body.path } : {}), ...(body.anchor ? { anchor: body.anchor } : {}) },
          headers: { 'idempotency-key': `oc-artifacts-${randomUUID()}` },
        });
      try {
        return await post(true);
      } catch (error) {
        // A file that only exists in the working copy is not in the version's manifest.
        if (body.path && error instanceof HttpError && error.status >= 400 && error.status < 500) return post(false);
        throw error;
      }
    }
    if (c && !d && method === 'GET') return api('GET', `/api/v1/artifacts/${enc(artifactId)}/comments/${enc(c)}`);
    if (c && !d && method === 'PATCH') {
      return api('PATCH', `/api/v1/artifacts/${enc(artifactId)}/comments/${enc(c)}`, { json: await ctx.json() });
    }
    if (c && d === 'replies' && method === 'POST') {
      const body = await ctx.json();
      return api('POST', `/api/v1/artifacts/${enc(artifactId)}/comments/${enc(c)}/replies`, {
        json: { body: body.body },
        headers: { 'idempotency-key': `oc-artifacts-${randomUUID()}` },
      });
    }
  }

  // working copy
  if (b === 'checkout' && method === 'POST') {
    const body = await ctx.json();
    return checkout(artifactId, { versionId: body.versionId, force: Boolean(body.force) });
  }
  if (b === 'work') {
    if (!c && method === 'GET') return workStatus(artifactId);
    if (c === 'file') {
      const work = workOf(artifactId);
      const full = safeJoin(work.dir, query.get('path') ?? '');
      if (method === 'GET') return new Uint8Array(await readFile(full));
      if (method === 'PUT') {
        await mkdir(dirname(full), { recursive: true });
        await writeFile(full, await ctx.body());
        return { written: true };
      }
      if (method === 'DELETE') {
        await rm(full, { force: true });
        return { deleted: true };
      }
    }
    if (c === 'discard' && method === 'POST') {
      const work = workOf(artifactId);
      return checkout(artifactId, { versionId: work.baseVersionId, force: true });
    }
    if (c === 'preview-url' && method === 'GET') {
      workOf(artifactId);
      return { url: `http://127.0.0.1:${previewPort}/${previewToken}/${enc(artifactId)}/${query.has('print') ? '?print=1' : ''}` };
    }
  }
  if (b === 'publish' && method === 'POST') return publish(artifactId);

  // chat
  if (b === 'chat' && c === 'messages' && method === 'GET') {
    const sessionId = state.chats[artifactId];
    if (!sessionId) return { items: [] };
    if (!canReadOpenCode()) throw new HttpError(503, 'OpenCode access is not approved.', 'NO_TRANSCRIPT');
    return { items: await transcript(sessionId) };
  }
  if (b === 'chat' && c === 'answer' && method === 'POST') return answerAsk(artifactId, await ctx.json());
  if (b === 'chat' && !c) {
    if (method === 'GET') return chatStatus(artifactId);
    if (method === 'POST') {
      const body = await ctx.json();
      if (!body.text?.trim()) throw new HttpError(400, 'Message is empty.');
      return sendChat(artifactId, body.text.trim(), body.projectId, typeof body.model === 'string' ? body.model : undefined);
    }
    if (method === 'DELETE') {
      if (state.chats[artifactId]) {
        clearAsks(state.chats[artifactId]);
        void host.setMark({ sessionId: state.chats[artifactId] }, null).catch(() => {});
      }
      delete state.chats[artifactId];
      delete state.chatModels?.[artifactId];
      delete state.chatModels?.[artifactId];
      await saveState();
      return { forgotten: true };
    }
  }
  if (b === 'chat-stop' && method === 'POST') {
    const sessionId = state.chats[artifactId];
    if (!sessionId) return { stopped: false };
    return host.sessions.stop(sessionId);
  }

  throw new HttpError(404, 'Unknown route', 'NOT_FOUND');
}

const server = createServer(async (req, res) => {
  if (!authorized(req)) return send(res, 401, { error: 'unauthorized' });
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  let bodyCache: Buffer | null = null;
  const body = async () => (bodyCache ??= await readBody(req));
  const ctx: Ctx = {
    method: req.method ?? 'GET',
    parts,
    query: url.searchParams,
    body,
    json: async () => {
      const raw = (await body()).toString('utf8');
      try {
        return raw ? JSON.parse(raw) : {};
      } catch {
        throw new HttpError(400, 'The request body is not valid JSON.', 'BAD_JSON');
      }
    },
  };
  try {
    send(res, 200, await route(ctx));
  } catch (error) {
    const e = error as HttpError & { code?: string };
    const status = e instanceof HttpError ? e.status : typeof (e as any).status === 'number' ? (e as any).status : 500;
    send(res, status, { error: e.message ?? String(error), code: e.code ?? 'ERROR' });
  }
});

await mkdir(DATA_DIR, { recursive: true });
await loadAll();
void autoInstallTheme();
void markAllChats();
server.listen(PORT, '127.0.0.1');
const shutdown = () => {
  server.close();
  previewServer.close();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
