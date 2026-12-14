import { connectHost, HostRequestError } from '@openchamber/sdk';
import { applyHostReady } from '@openchamber/sdk/ui';
import { EditorView, basicSetup } from 'codemirror';
import { EditorState, Compartment } from '@codemirror/state';
import { keymap } from '@codemirror/view';
import { indentWithTab } from '@codemirror/commands';
import { html } from '@codemirror/lang-html';
import { css } from '@codemirror/lang-css';
import { javascript } from '@codemirror/lang-javascript';
import { markdown as mdLang } from '@codemirror/lang-markdown';
import { json } from '@codemirror/lang-json';
import { oneDark } from '@codemirror/theme-one-dark';
import { buildPreview, type BuiltPreview } from './preview';
import { h, fill, icon, iconButton, confirmDialog, textDialog, openMenu, markdown, timeAgo, hueOf, initials, type Child } from './kit';

const host = connectHost();

// ================================================================== types

type Artifact = { id: string; name: string; currentVersionId: string; projectId: string; tags: string[]; createdAt: string; accessSetting: string };
type ListItem = { artifact: Artifact; commentCount: number; versionCount: number; local?: boolean; dirty?: boolean };
type ManifestEntry = { path: string; mediaType: string; size: number; sha256: string };
type FileStatus = { path: string; size: number; status: 'same' | 'modified' | 'added' | 'deleted' };
type Work = { dir: string; baseVersionId: string; baseVersionNumber: number; entryPath: string; dirty: boolean; files: FileStatus[] } | null;
type Details = {
  artifact: Artifact;
  current: { manifest: { entries: ManifestEntry[]; entryPath: string }; version: { id: string; number: number; createdAt: string }; links: { review: string } };
  links: { artifact: string };
  work: Work;
  sessionId: string | null;
};
type Version = { version: { id: string; number: number; createdAt: string; publisherPrincipalId: string }; links: { review: string } };
type Thread = {
  id: string; body: string; state: 'open' | 'resolved'; path: string | null; versionId: string; createdAt: string; replyCount: number; anchor?: unknown;
  author: { displayName: string; principalKind: string };
};
type Reply = { id: string; body: string; createdAt: string; author: { displayName: string } };
type Picked = { file: string; selector: string; tag: string; text: string; html: string; point: { x: number; y: number } };
type Annotation = Picked & { comment: string };
type ChatMsg = { role: 'user' | 'agent'; text: string; at: number; notes?: { tag: string; label: string; comment: string }[] };
type Tab = 'preview' | 'code' | 'comments' | 'versions';

// ================================================================== service calls

class ServiceError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
  }
}

async function svc<T = any>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown, query?: Record<string, string>): Promise<T> {
  const res = await host.serviceRequest({ method, path, ...(query ? { query } : {}), ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  let data: any = null;
  try {
    data = res.body ? JSON.parse(res.body) : null;
  } catch {
    data = null;
  }
  if (res.status >= 400) throw new ServiceError(res.status, data?.error ?? `Service error ${res.status}`, data?.code);
  return data as T;
}

async function svcBytes(path: string, query?: Record<string, string>): Promise<Uint8Array> {
  const res = await host.serviceRequest({ method: 'GET', path, ...(query ? { query } : {}), responseType: 'bytes' });
  if (res.status >= 400) {
    let message = `Service error ${res.status}`;
    try {
      message = JSON.parse(new TextDecoder().decode(res.bytes)).error ?? message;
    } catch {}
    throw new ServiceError(res.status, message);
  }
  return res.bytes;
}

async function svcPutBytes(path: string, bytes: Uint8Array, query?: Record<string, string>) {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const res = await host.serviceRequest({ method: 'PUT', path, ...(query ? { query } : {}), bytes: copy });
  if (res.status >= 400) throw new ServiceError(res.status, `Could not save (${res.status})`);
}

const errText = (e: unknown) => (e instanceof HostRequestError ? `${e.code}: ${e.message}` : e instanceof Error ? e.message : String(e));
const toastError = (e: unknown) => void host.toast({ kind: 'error', message: errText(e).slice(0, 480) });
const toastOk = (message: string) => void host.toast({ kind: 'success', message });

// ================================================================== state

const ui = {
  config: { serverUrl: '', hasKey: false, workspaceDir: '', projectId: '' },
  list: [] as ListItem[],
  listLoading: true,
  listError: '',
  search: '',
  filter: 'all' as 'all' | 'local' | 'comments',
  sort: 'newest' as 'newest' | 'comments' | 'name',
  selectedId: null as string | null,
  details: null as Details | null,
  detailsError: '',
  tab: 'preview' as Tab,
  previewSource: 'work' as 'work' | 'version',
  previewVersionId: null as string | null,
  device: 'desktop' as 'desktop' | 'tablet' | 'mobile',
  openFile: null as string | null,
  editorDirty: false,
  commentFilter: 'open' as 'open' | 'resolved' | 'all',
  commentCounts: new Map<string, number>(), // open threads per artifact
  versionCount: 0,
  chat: { sessionId: null as string | null, status: null as string | null, reply: null as string | null, sending: false },
  history: new Map<string, ChatMsg[]>(),
  annotations: new Map<string, Annotation[]>(),
  picking: false,
  saveToServer: true,
  agentOpen: true,
  layout: { sidebar: 272, agent: 360 },
  dark: true,
  view: 'home' as 'home' | 'detail',
  folder: null as string | null, // Artifact Server project id shown as a folder
  projects: [] as { id: string; name: string }[],
  gallery: 'grid' as 'grid' | 'list',
  searchOpen: false,
};

let preview: BuiltPreview | null = null;
let previewFrame: HTMLIFrameElement | null = null;
let editor: EditorView | null = null;
const themeCompartment = new Compartment();
let chatTimer: number | null = null;

const aid = () => encodeURIComponent(ui.selectedId!);
const $ = (sel: string) => document.querySelector(sel) as HTMLElement | null;
const pending = () => (ui.selectedId ? ui.annotations.get(ui.selectedId) ?? [] : []);
const history = () => (ui.selectedId ? ui.history.get(ui.selectedId) ?? [] : []);
const narrow = () => window.innerWidth < 1100;

// ================================================================== boot

let booted = false;
host.onReady((ctx) => {
  applyHostReady(ctx, document.documentElement);
  ui.dark = ctx.theme.mode === 'dark';
  document.documentElement.dataset.mode = ctx.theme.mode;
  editor?.dispatch({ effects: themeCompartment.reconfigure(ui.dark ? oneDark : []) });
  if (booted) return;
  booted = true;
  void boot();
});

async function boot() {
  solo(h('div', { class: 'boot' }, h('div', { class: 'spinner' })));
  try {
    const saved = (await host.storage.get('layout').catch(() => undefined)) as typeof ui.layout & { agentOpen?: boolean; gallery?: 'grid' | 'list' } | undefined;
    if (saved) {
      ui.layout = { sidebar: saved.sidebar ?? 272, agent: saved.agent ?? 360 };
      ui.agentOpen = saved.agentOpen ?? true;
      ui.gallery = saved.gallery === 'list' ? 'list' : 'grid';
    }
    if (narrow()) ui.agentOpen = false;
    ui.config = await svc('GET', '/config');
  } catch (e) {
    renderFatal(e);
    return;
  }
  if (!ui.config.hasKey || !ui.config.serverUrl) {
    renderSetup(true);
    return;
  }
  renderHome();
  void loadThemeStatus();
  await loadList();
}

// ================================================================== bundled theme

type ThemeStatus = { name: string; installed: boolean; current: boolean; dismissed: boolean; autoInstalled?: boolean };
let themeStatus: ThemeStatus | null = null;
let themeJustInstalled = false;
let themeBusy = false;

async function loadThemeStatus() {
  themeStatus = await svc<ThemeStatus>('GET', '/theme').catch(() => null);
  renderThemeBanner();
}

async function themeAction(path: '/theme' | '/theme/dismiss') {
  themeBusy = true;
  renderThemeBanner();
  try {
    themeStatus = await svc<ThemeStatus>('POST', path);
    if (path === '/theme') themeJustInstalled = true;
  } catch (e) {
    console.warn('[artifacts] theme', e);
  } finally {
    themeBusy = false;
    renderThemeBanner();
  }
}

function renderThemeBanner() {
  const slot = document.getElementById('theme-banner');
  if (!slot) return;
  const t = themeStatus;
  if (t?.autoInstalled) themeJustInstalled = true;
  if (!t || (t.current && !themeJustInstalled) || (t.dismissed && !t.installed)) { slot.replaceChildren(); return; }
  if (themeJustInstalled) {
    slot.replaceChildren(h('div', { class: 'theme-banner' },
      h('div', { class: 'theme-banner-text' },
        h('strong', { text: `${t.name} is installed.` }),
        h('span', { text: ' Turn it on in Settings → Appearance, under the dark theme.' })),
      h('button', { class: 'btn small ghost', onclick: () => { themeJustInstalled = false; if (themeStatus) themeStatus.autoInstalled = false; renderThemeBanner(); void svc('POST', '/theme/dismiss').catch(() => {}); } }, 'Done')));
    return;
  }
  const update = t.installed && !t.current;
  slot.replaceChildren(h('div', { class: 'theme-banner' },
    h('div', { class: 'theme-banner-text' },
      h('strong', { text: update ? `A newer ${t.name} theme is available.` : `Use the ${t.name} theme?` }),
      h('span', { text: update ? ' Update it to get the latest colours.' : ' This extension comes with a theme that makes OpenChamber look like the Claude desktop app.' })),
    h('button', { class: 'btn small primary', disabled: themeBusy, onclick: () => themeAction('/theme') }, update ? 'Update theme' : 'Install theme'),
    !update ? h('button', { class: 'btn small ghost', disabled: themeBusy, onclick: () => themeAction('/theme/dismiss') }, 'No thanks') : null));
}

function renderFatal(e: unknown) {
  const code = e instanceof HostRequestError ? e.code : '';
  const hint = code === 'NO_SERVICE' || code === 'NOT_GRANTED'
    ? 'Allow the extension’s local service in Settings → Extensions → Artifacts, then reopen this page.'
    : 'The local service could not start. Check Settings → Extensions → Artifacts.';
  solo(
    h('div', { class: 'center-screen' },
      h('div', { class: 'card hero' },
        h('div', { class: 'hero-icon warn' }, icon('box', 22)),
        h('h2', { text: 'The Artifacts service isn’t running' }),
        h('p', { class: 'muted', text: hint }),
        h('code', { class: 'code-line', text: errText(e) }),
        h('div', { class: 'row-actions' }, h('button', { class: 'btn primary', onclick: () => location.reload() }, 'Try again')))));
}

function solo(node: Node) {
  const app = document.getElementById('app')!;
  app.className = 'solo';
  app.replaceChildren(node);
}

function saveLayout() {
  void host.storage.set('layout', { ...ui.layout, agentOpen: ui.agentOpen, gallery: ui.gallery }).catch(() => {});
}

// ================================================================== setup / settings

async function renderSetup(firstRun: boolean) {
  let projects: { id: string; name: string; directory: string }[] = [];
  try {
    projects = (await host.listProjects()).projects;
  } catch {}
  const url = h('input', { class: 'input', value: ui.config.serverUrl, placeholder: 'https://artifacts.example.com', type: 'url', spellcheck: 'false' }) as HTMLInputElement;
  const key = h('input', { class: 'input', type: 'password', autocomplete: 'off', placeholder: ui.config.hasKey ? 'Saved — leave empty to keep the current key' : 'Paste an API key' }) as HTMLInputElement;
  const dir = h('input', { class: 'input', value: ui.config.workspaceDir, spellcheck: 'false' }) as HTMLInputElement;
  const project = h('select', { class: 'input' },
    h('option', { value: '', text: 'None — chats run in the artifact’s folder' }),
    ...projects.map((p) => h('option', { value: p.id, text: `${p.name}  ·  ${p.directory}`, selected: p.id === ui.config.projectId }))) as HTMLSelectElement;
  const status = h('div', { class: 'setup-status' });
  const saveBtn = h('button', { class: 'btn primary', onclick: () => save() }, firstRun ? 'Connect' : 'Save changes') as HTMLButtonElement;

  const save = async () => {
    if (!url.value.trim()) {
      status.className = 'setup-status error';
      status.replaceChildren(icon('x'), 'Enter your Artifact Server URL first.');
      url.focus();
      return;
    }
    if (!ui.config.hasKey && !key.value.trim()) {
      status.className = 'setup-status error';
      status.replaceChildren(icon('x'), 'Paste an API key first.');
      key.focus();
      return;
    }
    saveBtn.disabled = true;
    status.className = 'setup-status';
    status.replaceChildren(h('span', { class: 'spinner small' }), 'Checking the connection…');
    try {
      await svc('PUT', '/config', { serverUrl: url.value, apiKey: key.value, workspaceDir: dir.value, projectId: project.value });
      ui.config = await svc('GET', '/config');
      const who = await svc('GET', '/session');
      if (who?.error) {
        status.className = 'setup-status error';
        status.replaceChildren(icon('x'), `The server refused the key: ${who.error}`);
        return;
      }
      toastOk('Connected to the Artifact Server');
      goHome();
      await loadList();
    } catch (e) {
      status.className = 'setup-status error';
      status.replaceChildren(icon('x'), errText(e));
    } finally {
      saveBtn.disabled = false;
    }
  };

  const form = h('div', { class: 'card setup' },
    h('div', { class: 'setup-head' },
      h('div', { class: 'hero-icon' }, icon('box', 22)),
      h('div', {}, h('h2', { text: firstRun ? 'Connect your Artifact Server' : 'Settings' }),
        h('p', { class: 'muted', text: firstRun ? 'Browse, preview and edit your artifacts here, and ask an agent to change them.' : 'Connection and workspace for the Artifacts page.' }))),
    h('div', { class: 'setup-section' },
      h('div', { class: 'section-label' }, icon('globe'), 'Server'),
      h('label', { class: 'field' }, h('span', { text: 'Artifact Server URL' }), url),
      h('label', { class: 'field' }, h('span', { text: 'API key' }), key,
        h('span', { class: 'hint' }, 'In the Artifact Server open ', h('b', { text: 'Settings → API keys' }), ' and create a key with ', h('code', { text: 'artifact:read' }), ' ', h('code', { text: 'artifact:create' }), ' ', h('code', { text: 'artifact:publish:any' }), ' ', h('code', { text: 'comment:write' }), '. It stays in this extension’s private folder.'))),
    h('div', { class: 'setup-section' },
      h('div', { class: 'section-label' }, icon('folder'), 'Workspace'),
      h('label', { class: 'field' }, h('span', { text: 'Folder for working copies' }), dir,
        h('span', { class: 'hint', text: 'Each artifact you edit gets its own sub-folder here. You and the agent edit files in it.' })),
      h('label', { class: 'field' }, h('span', { text: 'Project for agent chats' }), project,
        h('span', { class: 'hint', text: 'Optional. Add the workspace folder as an OpenChamber project and choose it, so artifact chats are grouped together.' }))),
    h('div', { class: 'setup-foot' }, status, h('span', { class: 'grow' }),
      !firstRun ? h('button', { class: 'btn', onclick: () => { if (ui.view === 'detail' && ui.selectedId) { renderShell(); void refreshDetails(); } else { renderHome(); void loadList(); } } }, 'Cancel') : null,
      saveBtn),
  );
  solo(h('div', { class: 'center-screen scroll' }, form));
  (firstRun ? key : url).focus();
}

// ================================================================== shell

function renderShell() {
  const app = document.getElementById('app')!;
  app.className = 'detail';
  app.style.setProperty('--agent-w', `${ui.layout.agent}px`);
  app.replaceChildren(
    h('main', { id: 'main' }),
    h('div', { class: 'resizer', 'data-resize': 'agent', id: 'agent-resizer', title: 'Drag to resize' }),
    h('aside', { id: 'agent' }),
  );
  renderMain();
  renderAgent();
  applyAgentVisibility();
  wireResizers();
}

// ================================================================== home (gallery)

type Kind = { id: string; label: string; icon: string; color: string; beta?: boolean; starter: string; prompt: string };
const KINDS: Kind[] = [
  { id: 'doc', label: 'Docs', icon: 'doc', color: '#0b4f9c', starter: 'A clean, readable document page.', prompt: 'Write this as a well-structured document: ' },
  { id: 'slides', label: 'Slides', icon: 'slides', color: '#a3361a', starter: 'A slide deck. Use arrow keys to move between slides.', prompt: 'Turn this into a slide deck (one section per slide, arrow-key navigation) about: ' },
  { id: 'sheet', label: 'Sheets', icon: 'sheet', color: '#0e6b1f', beta: true, starter: 'A table of data you can sort and edit.', prompt: 'Build an editable, sortable table for: ' },
  { id: 'design', label: 'Design', icon: 'palette', color: '#4a2fa8', starter: 'A visual design or UI mockup.', prompt: 'Design a polished UI mockup for: ' },
  { id: 'data', label: 'Data', icon: 'chart', color: '#9e1c2b', starter: 'A dashboard with charts.', prompt: 'Build a dashboard with charts (inline SVG, no CDNs) for: ' },
  { id: 'whiteboard', label: 'Whiteboard', icon: 'shapes', color: '#86164f', beta: true, starter: 'A freeform board for shapes and notes.', prompt: 'Make an interactive whiteboard with shapes, sticky notes and connectors for: ' },
];
const kindOf = (tags: string[]) => KINDS.find((k) => tags.includes(k.id));

function goHome() {
  ui.view = 'home';
  ui.selectedId = null;
  ui.details = null;
  ui.picking = false;
  ui.openFile = null;
  ui.editorDirty = false;
  editor?.destroy();
  editor = null;
  previewFrame = null;
  if (chatTimer) clearTimeout(chatTimer);
  chatTimer = null;
  renderHome();
}

async function leaveDetail() {
  if (ui.editorDirty && !(await confirmDialog('Discard unsaved changes?', `${ui.openFile} has edits you haven’t saved.`, 'Discard', true))) return;
  goHome();
  void loadList();
}

function renderHome() {
  const app = document.getElementById('app')!;
  app.className = 'home';
  app.removeAttribute('style');
  const folder = ui.folder ? ui.projects.find((p) => p.id === ui.folder) : null;
  const tab = (id: typeof ui.filter, label: string) =>
    h('button', { class: `htab ${ui.filter === id ? 'on' : ''}`, role: 'tab', 'aria-selected': ui.filter === id ? 'true' : 'false', onclick: () => { ui.filter = id; renderHome(); } }, label);
  const search = h('input', {
    class: 'home-search', id: 'search', placeholder: 'Search artifacts', value: ui.search, spellcheck: 'false',
    oninput: (ev: Event) => { ui.search = (ev.target as HTMLInputElement).value; debounceSearch(); },
    onkeydown: (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        const t = ev.target as HTMLInputElement;
        if (t.value) { t.value = ''; ui.search = ''; void loadList(); } else { ui.searchOpen = false; renderHome(); }
      }
    },
  }) as HTMLInputElement;
  const showSearch = ui.searchOpen || Boolean(ui.search);
  app.replaceChildren(h('div', { class: 'home-scroll' }, h('div', { class: 'home-inner' },
    h('header', { class: 'home-head' },
      folder
        ? h('h1', { class: 'home-title crumbs-title' },
            h('button', { class: 'crumb-link', onclick: () => { ui.folder = null; renderHome(); } }, 'Library'),
            h('span', { class: 'crumb-sep', text: '/' }),
            h('span', { text: folder.name }))
        : h('h1', { class: 'home-title', text: 'Library' }),
      h('div', { class: 'home-bar' },
        h('nav', { class: 'htabs', role: 'tablist' }, tab('all', 'All'), tab('local', 'Editing'), tab('comments', 'Discussed')),
        h('span', { class: 'grow' }),
        showSearch ? h('div', { class: 'home-search-wrap' }, icon('search', 14), search) : null,
        !showSearch ? iconButton('search', 'Search (/)', () => { ui.searchOpen = true; renderHome(); requestAnimationFrame(() => ($('#search') as HTMLInputElement | null)?.focus()); }) : null,
        iconButton('filter', 'Sort', (e) => openSortMenu(e.currentTarget as HTMLElement)),
        iconButton(ui.gallery === 'grid' ? 'list' : 'grid', ui.gallery === 'grid' ? 'Show as list' : 'Show as grid', () => { ui.gallery = ui.gallery === 'grid' ? 'list' : 'grid'; saveLayout(); renderHome(); }),
        iconButton('settings', 'Settings', () => renderSetup(false)),
        iconButton('plus', 'New artifact', () => newArtifact()))),
    h('div', { id: 'theme-banner' }),
    !folder && !ui.search ? h('section', { class: 'make' },
      h('div', { class: 'make-label', text: 'Make something new' }),
      h('div', { class: 'make-row' }, ...KINDS.map((k) =>
        h('button', { class: 'make-tile', onclick: () => newArtifact(k), title: k.starter },
          h('span', { class: 'make-art', style: { background: k.color } },
            h('span', { class: 'make-scribble' }),
            k.beta ? h('span', { class: 'make-beta', text: 'Beta' }) : null,
            icon(k.icon, 40)),
          h('span', { class: 'make-name', text: k.label }))))) : null,
    h('section', { id: 'gallery', class: `gallery ${ui.gallery}` }))));
  renderGallery();
  renderThemeBanner();
}

function openSortMenu(anchor: HTMLElement) {
  const set = (s: typeof ui.sort) => () => { ui.sort = s; renderGallery(); };
  openMenu(anchor, [
    { label: 'Newest first', icon: ui.sort === 'newest' ? 'check' : undefined, onSelect: set('newest') },
    { label: 'Most discussed', icon: ui.sort === 'comments' ? 'check' : undefined, onSelect: set('comments') },
    { label: 'Name', icon: ui.sort === 'name' ? 'check' : undefined, onSelect: set('name') },
  ]);
}

let searchTimer: number | undefined;
function debounceSearch() {
  clearTimeout(searchTimer);
  searchTimer = window.setTimeout(() => loadList(), 220);
}

async function loadList() {
  ui.listLoading = true;
  renderList();
  try {
    const [page] = await Promise.all([
      svc<{ artifacts: ListItem[] }>('GET', '/artifacts', undefined, ui.search ? { search: ui.search, limit: '100' } : { limit: '100' }),
      ui.projects.length ? Promise.resolve() : loadProjects(),
    ]);
    ui.list = page.artifacts;
    ui.listError = '';
  } catch (e) {
    ui.listError = errText(e);
  }
  ui.listLoading = false;
  renderList();
}

async function loadProjects() {
  try {
    const r = await svc<any>('GET', '/projects');
    const arr = (Array.isArray(r) ? r : r?.projects ?? r?.items ?? []) as any[];
    ui.projects = arr.map((p) => ({ id: String(p.id ?? p.project?.id), name: String(p.name ?? p.project?.name ?? 'Untitled') })).filter((p) => p.id && p.id !== 'undefined');
  } catch {
    ui.projects = [];
  }
}

function visibleItems() {
  let items = ui.list;
  if (ui.filter === 'local') items = items.filter((i) => i.local);
  if (ui.filter === 'comments') items = items.filter((i) => i.commentCount > 0);
  if (ui.folder) items = items.filter((i) => i.artifact.projectId === ui.folder);
  const sorted = [...items];
  if (ui.sort === 'comments') sorted.sort((a, b) => b.commentCount - a.commentCount);
  else if (ui.sort === 'name') sorted.sort((a, b) => a.artifact.name.localeCompare(b.artifact.name));
  else sorted.sort((a, b) => b.artifact.createdAt.localeCompare(a.artifact.createdAt));
  return sorted;
}

// Folders are Artifact Server projects; they only show when artifacts span more than one.
function folders(items: ListItem[]) {
  const byProject = new Map<string, ListItem[]>();
  for (const i of items) byProject.set(i.artifact.projectId, [...(byProject.get(i.artifact.projectId) ?? []), i]);
  if (byProject.size < 2) return [];
  return [...byProject.entries()]
    .map(([id, list]) => ({ id, name: ui.projects.find((p) => p.id === id)?.name ?? 'Project', items: list, latest: list.map((i) => i.artifact.createdAt).sort().pop()! }))
    .sort((a, b) => b.latest.localeCompare(a.latest));
}
const folderName = (projectId: string) => (ui.projects.length > 1 || folders(ui.list).length ? ui.projects.find((p) => p.id === projectId)?.name : undefined);

const shortDate = (iso: string) => {
  const d = new Date(iso);
  const days = (Date.now() - d.getTime()) / 864e5;
  if (days < 1) return timeAgo(iso);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
};

function tile(id: string, name: string, size = 32) {
  const hue = hueOf(id);
  return h('span', { class: 'tile', style: { width: `${size}px`, height: `${size}px`, fontSize: `${Math.round(size * 0.36)}px`, background: `hsl(${hue} 55% ${ui.dark ? 30 : 88}%)`, color: `hsl(${hue} 70% ${ui.dark ? 82 : 28}%)` } }, initials(name));
}

function renderList() {
  if (ui.view === 'home') renderGallery();
}

function renderGallery() {
  const g = $('#gallery');
  if (!g) return;
  g.className = `gallery ${ui.gallery}`;
  if (ui.listLoading && ui.list.length === 0) {
    g.replaceChildren(...Array.from({ length: 6 }, () => h('div', { class: 'card-item skeleton' }, h('div', { class: 'thumb sk' }), h('div', { class: 'card-text' }, h('div', { class: 'sk line' }), h('div', { class: 'sk line short' })))));
    return;
  }
  if (ui.listError) {
    g.replaceChildren(h('div', { class: 'gallery-empty' }, h('p', { class: 'error', text: ui.listError }), h('button', { class: 'btn small', onclick: () => loadList() }, 'Retry')));
    return;
  }
  const items = visibleItems();
  if (items.length === 0) {
    g.replaceChildren(h('div', { class: 'gallery-empty' },
      h('p', { class: 'muted', text: ui.search ? `Nothing matches “${ui.search}”.` : ui.filter === 'local' ? 'You haven’t edited any artifact here yet.' : ui.filter === 'comments' ? 'No artifact has comments.' : 'No artifacts yet. Pick something to make above.' })));
    return;
  }
  const cards: { at: string; node: HTMLElement }[] = items.map((i) => ({ at: i.artifact.createdAt, node: artifactCard(i) }));
  if (!ui.folder && !ui.search && ui.sort === 'newest') {
    for (const f of folders(items)) cards.push({ at: f.latest, node: folderCard(f) });
    cards.sort((a, b) => b.at.localeCompare(a.at));
  }
  g.replaceChildren(...cards.map((c) => c.node));
  observeThumbs(g);
}

function artifactCard(item: ListItem) {
  const a = item.artifact;
  const sub = [kindOf(a.tags)?.label, ui.folder ? undefined : folderName(a.projectId), shortDate(a.createdAt)].filter(Boolean).join(' · ');
  return h('button', { class: 'card-item', 'data-id': a.id, onclick: () => select(a.id), title: a.name },
    h('div', { class: 'thumb' }, h('div', { class: 'thumb-page', 'data-thumb': a.id, 'data-version': a.currentVersionId }, tile(a.id, a.name, 34)),
      h('div', { class: 'thumb-badges' },
        item.dirty ? h('span', { class: 'tb warn', title: 'Unpublished changes' }, h('span', { class: 'dot warn' }), 'Unpublished') : item.local ? h('span', { class: 'tb', title: 'Has a local working copy' }, icon('pencil', 11)) : null,
        item.commentCount ? h('span', { class: 'tb', title: `${item.commentCount} comments` }, icon('comment', 11), String(item.commentCount)) : null)),
    h('div', { class: 'card-text' },
      ui.gallery === 'list' ? tile(a.id, a.name, 28) : null,
      h('div', { class: 'card-lines' },
        h('div', { class: 'card-title ellipsis', text: a.name }),
        h('div', { class: 'card-sub ellipsis', text: sub })),
      ui.gallery === 'list' ? h('span', { class: 'card-ver muted', text: `v${item.versionCount}` }) : null));
}

function folderCard(f: { id: string; name: string; items: ListItem[]; latest: string }) {
  const slots = Array.from({ length: 4 }, (_, i) => f.items[i]);
  return h('button', { class: 'card-item folder', onclick: () => { ui.folder = f.id; renderHome(); }, title: f.name },
    h('div', { class: 'thumb quad' }, ...slots.map((it) => it
      ? h('div', { class: 'quad-slot' }, h('div', { class: 'thumb-page', 'data-thumb': it.artifact.id, 'data-version': it.artifact.currentVersionId }, tile(it.artifact.id, it.artifact.name, 22)))
      : h('div', { class: 'quad-slot empty' }))),
    h('div', { class: 'card-text' },
      h('span', { class: 'folder-ic' }, icon('folder', 26)),
      h('div', { class: 'card-lines' },
        h('div', { class: 'card-title ellipsis', text: f.name }),
        h('div', { class: 'card-sub ellipsis', text: `Folder · ${f.items.length} · ${shortDate(f.latest)}` }))));
}

// ---- live thumbnails: render each artifact's current version, scaled down, when it scrolls into view

const thumbCache = new Map<string, Promise<string>>(); // `${id}@${version}` -> preview url
let thumbQueue: (() => Promise<void>)[] = [];
let thumbActive = 0;
let thumbObserver: IntersectionObserver | null = null;

function pumpThumbs() {
  while (thumbActive < 3 && thumbQueue.length) {
    const job = thumbQueue.shift()!;
    thumbActive++;
    void job().finally(() => { thumbActive--; pumpThumbs(); });
  }
}

function thumbUrl(id: string, version: string) {
  const key = `${id}@${version}`;
  let p = thumbCache.get(key);
  if (!p) {
    p = new Promise<string>((resolve, reject) => {
      thumbQueue.push(async () => {
        try {
          const vd = await svc<{ manifest: { entries: ManifestEntry[]; entryPath: string } }>('GET', `/artifacts/${encodeURIComponent(id)}/versions/${encodeURIComponent(version)}`);
          const entries = vd.manifest.entries.filter((e) => e.size < 4_000_000).slice(0, 60);
          const built = await buildPreview(entries.map((e) => e.path), vd.manifest.entryPath, (path) => svcBytes(`/artifacts/${encodeURIComponent(id)}/versions/${encodeURIComponent(version)}/file`, { path }));
          resolve(built.url);
        } catch (e) {
          thumbCache.delete(key);
          reject(e);
        }
      });
      pumpThumbs();
    });
    thumbCache.set(key, p);
  }
  return p;
}

function observeThumbs(root: HTMLElement) {
  thumbObserver?.disconnect();
  thumbQueue = [];
  thumbObserver = new IntersectionObserver((entries) => {
    for (const en of entries) {
      if (!en.isIntersecting) continue;
      const el = en.target as HTMLElement;
      thumbObserver!.unobserve(el);
      void thumbUrl(el.dataset.thumb!, el.dataset.version!).then((url) => {
        if (!el.isConnected) return;
        const frame = h('iframe', { class: 'thumb-frame', sandbox: 'allow-scripts', src: url, tabindex: '-1', 'aria-hidden': 'true', loading: 'lazy' }) as HTMLIFrameElement;
        const fit = () => { const w = el.clientWidth; if (w) frame.style.transform = `scale(${w / 1280})`; };
        frame.addEventListener('load', () => el.classList.add('loaded'), { once: true });
        el.replaceChildren(frame);
        fit();
        new ResizeObserver(fit).observe(el);
      }).catch(() => el.classList.add('failed'));
    }
  }, { rootMargin: '300px' });
  root.querySelectorAll<HTMLElement>('[data-thumb]').forEach((el) => thumbObserver!.observe(el));
}

function moveSelection(delta: number) {
  const items = visibleItems();
  if (!items.length) return;
  const i = items.findIndex((x) => x.artifact.id === ui.selectedId);
  const next = items[Math.min(items.length - 1, Math.max(0, i + delta))];
  if (next && next.artifact.id !== ui.selectedId) void select(next.artifact.id);
}

// ================================================================== resizers & agent visibility

function wireResizers() {
  for (const handle of Array.from(document.querySelectorAll<HTMLElement>('.resizer'))) {
    handle.onpointerdown = (e) => {
      const which = handle.dataset.resize as 'sidebar' | 'agent';
      const startX = e.clientX;
      const start = ui.layout[which];
      handle.setPointerCapture(e.pointerId);
      document.body.classList.add('resizing');
      const move = (ev: PointerEvent) => {
        const dx = ev.clientX - startX;
        const v = which === 'sidebar' ? Math.min(420, Math.max(220, start + dx)) : Math.min(640, Math.max(300, start - dx));
        ui.layout[which] = v;
        document.getElementById('app')!.style.setProperty(which === 'sidebar' ? '--sidebar-w' : '--agent-w', `${v}px`);
      };
      const up = () => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
        document.body.classList.remove('resizing');
        saveLayout();
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
    };
  }
}

function applyAgentVisibility() {
  const app = document.getElementById('app')!;
  app.classList.toggle('agent-closed', !ui.agentOpen);
  app.classList.toggle('narrow', narrow());
  const btn = $('#agent-toggle');
  if (btn) btn.classList.toggle('on', ui.agentOpen);
}

function toggleAgent(open = !ui.agentOpen) {
  ui.agentOpen = open;
  applyAgentVisibility();
  saveLayout();
  if (open) requestAnimationFrame(() => (document.getElementById('chat-input') as HTMLTextAreaElement | null)?.focus());
}

window.addEventListener('resize', () => applyAgentVisibility());

// ================================================================== selection

async function select(id: string) {
  if (id === ui.selectedId) return;
  if (ui.editorDirty && !(await confirmDialog('Discard unsaved changes?', `${ui.openFile} has edits you haven’t saved.`, 'Discard', true))) return;
  ui.selectedId = id;
  ui.picking = false;
  ui.openFile = null;
  ui.editorDirty = false;
  ui.previewVersionId = null;
  ui.details = null;
  ui.detailsError = '';
  ui.versionCount = ui.list.find((i) => i.artifact.id === id)?.versionCount ?? 0;
  ui.chat = { sessionId: null, status: null, reply: null, sending: false };
  thumbObserver?.disconnect();
  if (ui.view !== 'detail') {
    ui.view = 'detail';
    if (narrow()) ui.agentOpen = false;
    renderShell();
  } else {
    renderMain();
    renderAgent();
  }
  await Promise.all([loadHistory(id), refreshDetails()]);
  void pollChat(true);
}

async function refreshDetails() {
  if (!ui.selectedId) return;
  const id = ui.selectedId;
  try {
    const d = await svc<Details>('GET', `/artifacts/${aid()}`);
    if (ui.selectedId !== id) return;
    ui.details = d;
    ui.detailsError = '';
    ui.previewSource = d.work ? ui.previewSource : 'version';
    const item = ui.list.find((i) => i.artifact.id === id);
    if (item) {
      item.local = Boolean(d.work);
      item.dirty = Boolean(d.work?.dirty);
      item.versionCount = d.current.version.number;
      ui.versionCount = Math.max(item.versionCount, ui.versionCount);
    }
    renderList();
    renderMain();
    void refreshCommentCount();
  } catch (e) {
    ui.detailsError = errText(e);
    renderMain();
  }
}

async function refreshCommentCount() {
  const id = ui.selectedId;
  if (!id) return;
  try {
    const page = await svc<{ items: Thread[] }>('GET', `/artifacts/${encodeURIComponent(id)}/comments`, undefined, { state: 'open' });
    ui.commentCounts.set(id, page.items.length);
    if (ui.selectedId === id) renderTabs();
  } catch {}
}

// ================================================================== main area

function renderMain() {
  const main = $('#main');
  if (!main) return;
  if (!ui.selectedId) {
    main.replaceChildren(ui.listLoading
      ? h('div', { class: 'center-fill' }, h('div', { class: 'spinner' }))
      : h('div', { class: 'center-fill' }, h('div', { class: 'empty-state' },
          h('div', { class: 'hero-icon' }, icon('box', 22)),
          h('h2', { text: ui.list.length ? 'Pick an artifact' : 'No artifacts yet' }),
          h('p', { class: 'muted', text: ui.list.length ? 'Choose one on the left to preview, edit or discuss it.' : 'Create one here, or ask an agent to publish one to your Artifact Server.' }),
          !ui.list.length ? h('button', { class: 'btn primary', onclick: () => newArtifact() }, icon('plus', 14), 'New artifact') : null)));
    return;
  }
  const d = ui.details;
  if (!d) {
    main.replaceChildren(ui.detailsError
      ? h('div', { class: 'center-fill' }, h('div', { class: 'empty-state' }, h('p', { class: 'error', text: ui.detailsError }), h('button', { class: 'btn', onclick: () => refreshDetails() }, 'Retry')))
      : h('div', { class: 'main-skeleton' }, h('div', { class: 'sk line wide' }), h('div', { class: 'sk line' }), h('div', { class: 'sk block' })));
    return;
  }
  main.replaceChildren(renderHeader(d), h('div', { id: 'tabbar', class: 'tabbar' }), h('div', { id: 'content', class: 'content' }));
  renderTabs();
  renderContent();
}

function renderHeader(d: Details) {
  const work = d.work;
  const changed = work?.files.filter((f) => f.status !== 'same').length ?? 0;
  const behind = work && work.baseVersionId !== d.artifact.currentVersionId;
  const state = !work
    ? h('span', { class: 'chip', title: 'Not downloaded for editing yet' }, icon('eye', 12), 'Viewing')
    : work.dirty
      ? h('span', { class: 'chip warn', title: work.files.filter((f) => f.status !== 'same').map((f) => `${f.status}: ${f.path}`).join('\n') }, h('span', { class: 'dot warn' }), `${changed} unpublished change${changed === 1 ? '' : 's'}`)
      : h('span', { class: 'chip ok' }, icon('check', 12), 'In sync');
  const primary = !work
    ? h('button', { class: 'btn primary', onclick: () => checkout() }, icon('pencil', 14), 'Edit locally')
    : h('button', { class: 'btn primary', disabled: !work.dirty, onclick: () => publish(), title: work.dirty ? 'Upload the working copy as a new version' : 'No changes to publish' }, icon('upload', 14), `Publish v${d.current.version.number + 1}`);
  const more = iconButton('more', 'More actions', (e) => openMoreMenu(e.currentTarget as HTMLElement), 'bordered');
  const agentToggle = h('button', { class: `icon-btn bordered agent-toggle ${ui.agentOpen ? 'on' : ''}`, id: 'agent-toggle', title: 'Show or hide the agent (A)', 'aria-label': 'Toggle agent panel', onclick: () => toggleAgent() },
    icon('panel', 16), pending().length ? h('span', { class: 'badge-dot', text: String(pending().length) }) : null);
  const folder = ui.projects.find((p) => p.id === d.artifact.projectId);
  return h('header', { class: 'hdr' },
    h('button', { class: 'back-btn', title: 'Library (Esc)', 'aria-label': 'Back to Library', onclick: () => leaveDetail() }, icon('back', 16)),
    h('div', { class: 'hdr-crumbs' },
      h('button', { class: 'crumb-link', onclick: () => leaveDetail() }, 'Library'),
      folder && ui.projects.length > 1 ? h('span', { class: 'crumb-sep', text: '/' }) : null,
      folder && ui.projects.length > 1 ? h('button', { class: 'crumb-link', onclick: () => { ui.folder = folder.id; void leaveDetail(); } }, folder.name) : null,
      h('span', { class: 'crumb-sep', text: '/' })),
    h('div', { class: 'hdr-text' },
      h('h1', { text: d.artifact.name, title: d.artifact.name }),
      h('div', { class: 'hdr-meta' },
        h('span', { text: `Version ${d.current.version.number}` }),
        h('span', { class: 'sep', text: '·' }),
        h('span', { text: `updated ${timeAgo(d.current.version.createdAt)}` }),
        h('span', { class: 'sep', text: '·' }),
        h('span', { text: d.artifact.accessSetting === 'public_link' ? 'Public link' : 'Members only' }),
        ...d.artifact.tags.map((t) => h('span', { class: 'tag', text: t })),
        behind ? h('span', { class: 'chip warn small', title: 'Someone published after your working copy was made' }, `Your copy is from v${work!.baseVersionNumber}`) : null)),
    h('span', { class: 'grow' }),
    state,
    primary,
    more,
    agentToggle);
}

function openMoreMenu(anchor: HTMLElement) {
  const d = ui.details!;
  const work = d.work;
  openMenu(anchor, [
    { label: 'Open in Artifact Server', icon: 'external', onSelect: () => void host.openUrl(d.current.links.review) },
    { label: 'Copy review link', icon: 'link', onSelect: () => void host.writeClipboard(d.current.links.review).then(() => toastOk('Link copied')).catch(toastError) },
    'sep',
    { label: 'Live preview in browser panel', icon: 'globe', disabled: !work, onSelect: () => openLivePreview() },
    { label: 'Copy working-copy folder path', icon: 'folder', disabled: !work, onSelect: () => void host.writeClipboard(work!.dir).then(() => toastOk('Path copied')).catch(toastError) },
    { label: work ? 'Re-download current version' : 'Edit locally', icon: 'refresh', onSelect: () => checkout() },
    'sep',
    { label: 'Discard unpublished changes', icon: 'undo', danger: true, disabled: !work?.dirty, onSelect: () => discard() },
  ]);
}

function renderTabs() {
  const bar = $('#tabbar');
  const d = ui.details;
  if (!bar || !d) return;
  const changed = d.work?.files.filter((f) => f.status !== 'same').length ?? 0;
  const openComments = ui.commentCounts.get(d.artifact.id);
  const tab = (id: Tab, label: string, ic: string, badge?: Child) =>
    h('button', { class: `tab ${ui.tab === id ? 'active' : ''}`, role: 'tab', 'aria-selected': ui.tab === id ? 'true' : 'false', onclick: () => switchTab(id) }, icon(ic, 14), label, badge);
  fill(bar,
    h('nav', { class: 'tabs', role: 'tablist' },
      tab('preview', 'Preview', 'eye'),
      tab('code', 'Code', 'code', changed ? h('span', { class: 'count warn', text: String(changed) }) : null),
      tab('comments', 'Comments', 'comment', openComments ? h('span', { class: 'count', text: String(openComments) }) : null),
      tab('versions', 'Versions', 'history', h('span', { class: 'count muted', text: String(d.current.version.number) }))));
}

function previewToolbar(d: Details) {
  const useWork = ui.previewSource === 'work' && d.work && !ui.previewVersionId;
  const left: Child = ui.previewVersionId && ui.previewVersionId !== d.artifact.currentVersionId
    ? h('span', { class: 'chip info small' }, icon('history', 12), 'Viewing an older version', h('button', { class: 'chip-x', title: 'Back to current', onclick: () => { ui.previewVersionId = null; renderContent(); } }, icon('x', 11)))
    : d.work
      ? h('div', { class: 'seg' },
          h('button', { class: useWork ? 'on' : '', title: `Your local copy: ${d.work.dir}`, onclick: () => { ui.previewSource = 'work'; ui.previewVersionId = null; renderContent(); } }, 'Working copy'),
          h('button', { class: !useWork ? 'on' : '', title: 'The version everyone sees', onclick: () => { ui.previewSource = 'version'; renderContent(); } }, 'Published'))
      : h('span', { class: 'muted small', text: `Published · version ${d.current.version.number}` });
  return h('div', { class: 'ptoolbar' },
    left,
    h('span', { class: 'grow' }),
    h('div', { class: 'seg icons', role: 'group', 'aria-label': 'Preview width' },
      ...(['desktop', 'tablet', 'mobile'] as const).map((dv) =>
        h('button', { class: ui.device === dv ? 'on' : '', title: { desktop: 'Full width', tablet: 'Tablet · 768px', mobile: 'Mobile · 390px' }[dv], 'aria-label': dv, onclick: (e: MouseEvent) => {
          ui.device = dv;
          applyDevice();
          const seg = (e.currentTarget as HTMLElement).parentElement!;
          for (const b of Array.from(seg.children)) b.classList.toggle('on', b === e.currentTarget);
        } }, icon({ desktop: 'monitor', tablet: 'tablet', mobile: 'phone' }[dv], 15)))),
    iconButton('refresh', 'Reload preview', () => renderContent()),
    h('span', { class: 'grow' }),
    h('button', { class: `btn small pick ${ui.picking ? 'primary' : ''}`, id: 'pick-btn', title: 'Click an element in the preview to comment on it (P)', onclick: () => setPicking(!ui.picking) }, icon('target', 14), ui.picking ? 'Click an element…' : 'Comment on element'));
}

async function switchTab(t: Tab) {
  if (t === ui.tab) return;
  if (ui.tab === 'code' && ui.editorDirty && !(await confirmDialog('Discard unsaved changes?', `${ui.openFile} has edits you haven’t saved.`, 'Discard', true))) return;
  if (ui.tab === 'code') ui.editorDirty = false;
  ui.tab = t;
  ui.picking = false;
  renderTabs();
  renderContent();
}

function renderContent() {
  const content = $('#content');
  if (!content || !ui.details) return;
  content.className = `content tab-${ui.tab}`;
  if (ui.tab !== 'code') {
    editor?.destroy();
    editor = null;
  }
  if (ui.tab !== 'preview') previewFrame = null;
  if (ui.tab === 'preview') void renderPreview(content);
  else if (ui.tab === 'code') void renderCode(content);
  else if (ui.tab === 'comments') void renderComments(content);
  else void renderVersions(content);
}

// ================================================================== preview

function applyDevice() {
  const stage = $('.stage');
  if (stage) stage.dataset.device = ui.device;
}

async function renderPreview(content: HTMLElement) {
  const d = ui.details!;
  const id = d.artifact.id;
  const versionId = ui.previewVersionId ?? d.artifact.currentVersionId;
  const useWork = ui.previewSource === 'work' && d.work && !ui.previewVersionId;
  const stage = h('div', { class: 'stage', 'data-device': ui.device },
    h('div', { class: 'device' }, h('div', { class: 'frame-loading' }, h('div', { class: 'spinner' }))),
    h('div', { id: 'pick-hint', class: 'pick-hint', hidden: !ui.picking }, icon('target', 14), 'Click any element to comment on it', h('kbd', { text: 'Esc' })),
    h('div', { id: 'pick-composer', class: 'pick-composer', hidden: true }));
  content.replaceChildren(previewToolbar(d), h('div', { class: 'stage-wrap' }, stage));
  previewFrame = null;
  try {
    let built: BuiltPreview;
    if (useWork) {
      const files = d.work!.files.filter((f) => f.status !== 'deleted').map((f) => f.path);
      built = await buildPreview(files, d.work!.entryPath, (p) => svcBytes(`/artifacts/${aid()}/work/file`, { path: p }));
    } else {
      let entries = d.current.manifest.entries;
      let entry = d.current.manifest.entryPath;
      if (versionId !== d.current.version.id) {
        const vd = await svc<{ manifest: { entries: ManifestEntry[]; entryPath: string } }>('GET', `/artifacts/${aid()}/versions/${encodeURIComponent(versionId)}`);
        entries = vd.manifest.entries;
        entry = vd.manifest.entryPath;
      }
      built = await buildPreview(entries.map((e) => e.path), entry, (p) => svcBytes(`/artifacts/${aid()}/versions/${encodeURIComponent(versionId)}/file`, { path: p }));
    }
    if (ui.selectedId !== id || ui.tab !== 'preview' || !content.contains(stage)) {
      built.revoke();
      return;
    }
    const old = preview;
    preview = built;
    const iframe = h('iframe', { class: 'preview', sandbox: 'allow-scripts allow-forms allow-modals allow-popups', src: built.url, title: 'Artifact preview' }) as HTMLIFrameElement;
    iframe.addEventListener('load', () => setTimeout(() => old?.revoke(), 1000), { once: true });
    stage.querySelector('.device')!.replaceChildren(iframe);
    previewFrame = iframe;
  } catch (e) {
    stage.querySelector('.device')!.replaceChildren(h('div', { class: 'frame-error' }, h('p', { class: 'error', text: errText(e) }), h('button', { class: 'btn small', onclick: () => renderContent() }, 'Retry')));
  }
}

async function openLivePreview() {
  try {
    const { url } = await svc<{ url: string }>('GET', `/artifacts/${aid()}/work/preview-url`);
    await host.openUrl(url);
  } catch (e) {
    toastError(e);
  }
}

// ================================================================== element comments

function postToPreview(msg: unknown) {
  previewFrame?.contentWindow?.postMessage(msg, '*');
}

function syncMarks() {
  postToPreview({ type: 'oc-marks', marks: pending().map((a, i) => ({ n: i + 1, selector: a.selector, file: a.file })) });
}

function setPicking(on: boolean) {
  if (on && ui.tab !== 'preview') {
    ui.tab = 'preview';
    renderTabs();
    renderContent();
  }
  ui.picking = on;
  postToPreview({ type: 'oc-picker', active: on });
  const btn = $('#pick-btn');
  if (btn) {
    btn.classList.toggle('primary', on);
    btn.replaceChildren(icon('target', 14), on ? 'Click an element…' : 'Comment on element');
  }
  const hint = $('#pick-hint');
  if (hint) hint.hidden = !on;
  if (on) closeComposer();
}

function closeComposer() {
  const el = $('#pick-composer');
  if (el) {
    el.hidden = true;
    el.replaceChildren();
  }
}

function openComposer(picked: Picked) {
  const el = $('#pick-composer');
  if (!el) return;
  const input = h('textarea', { class: 'input', rows: 3, placeholder: 'What should change here?' }) as HTMLTextAreaElement;
  const add = (then: 'send' | 'queue' | 'again') => {
    const comment = input.value.trim();
    if (!comment) {
      input.focus();
      return;
    }
    ui.annotations.set(ui.selectedId!, [...pending(), { ...picked, comment }]);
    closeComposer();
    syncMarks();
    renderAgent();
    refreshAgentToggle();
    if (then === 'send') void sendChat('');
    else if (then === 'again') setPicking(true);
    else if (!ui.agentOpen && !narrow()) toggleAgent(true);
  };
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) {
      ev.preventDefault();
      add('send');
    } else if (ev.key === 'Escape') closeComposer();
  });
  el.replaceChildren(
    h('div', { class: 'pc-head' },
      h('span', { class: 'el-chip' }, icon('target', 12), h('b', { text: picked.tag }), h('span', { class: 'ellipsis', text: picked.text || picked.selector })),
      h('span', { class: 'grow' }),
      iconButton('x', 'Cancel', () => closeComposer())),
    h('div', { class: 'pc-sel mono ellipsis', title: picked.selector, text: picked.selector }),
    input,
    h('div', { class: 'pc-foot' },
      h('button', { class: 'link-btn', onclick: () => add('again') }, '+ Add and pick another'),
      h('span', { class: 'grow' }),
      h('button', { class: 'btn small', onclick: () => add('queue') }, 'Add to list'),
      h('button', { class: 'btn small primary', onclick: () => add('send'), title: '⌘/Ctrl+Enter' }, icon('send', 13), 'Send to agent')));
  el.hidden = false;
  input.focus();
}

window.addEventListener('message', (e) => {
  if (!previewFrame || e.source !== previewFrame.contentWindow) return;
  const d = e.data ?? {};
  if (d.type === 'oc-picker-ready') {
    syncMarks();
    if (ui.picking) postToPreview({ type: 'oc-picker', active: true });
  } else if (d.type === 'oc-pick') {
    setPicking(false);
    openComposer({
      file: String(d.file ?? ''),
      selector: String(d.selector ?? '').slice(0, 1000),
      tag: String(d.tag ?? '').slice(0, 40),
      text: String(d.text ?? '').slice(0, 240),
      html: String(d.html ?? '').slice(0, 700),
      point: { x: Number(d.point?.x) || 0, y: Number(d.point?.y) || 0 },
    });
  } else if (d.type === 'oc-pick-cancel') {
    setPicking(false);
  }
});

function annotationsPrompt(list: Annotation[]) {
  const d = ui.details;
  const where = d?.work ? `the working copy (${d.work.dir})` : 'the artifact';
  return [
    `Comments on specific elements of ${where}. Find each element in the source (the selector is from the rendered page; use the text/HTML snippet to locate it), and make the requested change:`,
    ...list.map((a, i) => ['', `${i + 1}. File: ${a.file}`, `   Element: <${a.tag}> \`${a.selector}\``, a.text ? `   Text: "${a.text}"` : '', `   HTML: ${a.html}`, `   Comment: ${a.comment}`].filter(Boolean).join('\n')),
  ].join('\n');
}

async function saveAnnotationsAsComments(list: Annotation[]) {
  const d = ui.details;
  if (!d) return;
  const versionId = d.work?.baseVersionId ?? d.artifact.currentVersionId;
  for (const a of list) {
    await svc('POST', `/artifacts/${aid()}/comments`, {
      versionId, path: a.file, body: a.comment,
      anchor: { point: a.point, kind: 'element', selector: a.selector, tag: a.tag, text: a.text },
    }).catch(() => undefined);
  }
  void refreshCommentCount();
}

// ================================================================== code editor

function languageFor(path: string) {
  if (/\.html?$/i.test(path)) return html();
  if (/\.css$/i.test(path)) return css();
  if (/\.(m?js|ts|jsx|tsx)$/i.test(path)) return javascript({ typescript: /\.tsx?$/i.test(path), jsx: /x$/i.test(path) });
  if (/\.md$/i.test(path)) return mdLang();
  if (/\.json$/i.test(path)) return json();
  return [];
}
const textTypes = /\.(html?|css|js|mjs|ts|tsx|jsx|json|svg|md|txt|xml|csv)$/i;
const fmtSize = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

async function renderCode(content: HTMLElement) {
  const d = ui.details!;
  if (!d.work) {
    content.replaceChildren(h('div', { class: 'center-fill' }, h('div', { class: 'empty-state' },
      h('div', { class: 'hero-icon' }, icon('code', 22)),
      h('h2', { text: 'Edit the source' }),
      h('p', { class: 'muted', text: 'Download this artifact into a working copy. You and the agent edit the files there; publish when you’re happy.' }),
      h('button', { class: 'btn primary', onclick: () => checkout() }, icon('pencil', 14), 'Edit locally'))));
    return;
  }
  const files = d.work.files;
  if (!ui.openFile || !files.some((f) => f.path === ui.openFile && f.status !== 'deleted')) {
    ui.openFile = files.find((f) => f.path === d.work!.entryPath)?.path ?? files.find((f) => f.status !== 'deleted')?.path ?? null;
  }
  const tree = h('div', { class: 'files' },
    h('div', { class: 'files-head' }, h('span', { class: 'section-label', text: 'Files' }), h('span', { class: 'grow' }), iconButton('plus', 'New file', () => newFile())),
    ...files.map((f) => h('button', { class: `file ${f.path === ui.openFile ? 'active' : ''} ${f.status}`, disabled: f.status === 'deleted', title: `${f.path} · ${fmtSize(f.size)}`, onclick: () => openFileInEditor(f.path) },
      icon('file', 14),
      h('span', { class: 'file-name', text: f.path }),
      f.path === d.work!.entryPath ? h('span', { class: 'entry-tag', text: 'entry' }) : null,
      f.status !== 'same' ? h('span', { class: `st ${f.status}`, title: f.status, text: f.status[0].toUpperCase() }) : null)),
    h('div', { class: 'files-foot muted', title: d.work.dir }, icon('folder', 12), h('span', { class: 'ellipsis', text: d.work.dir })));
  const editorHost = h('div', { class: 'editor' });
  const status = h('span', { class: 'save-state', id: 'save-state' });
  const saveBtn = h('button', { class: 'btn small primary', id: 'save-btn', disabled: true, onclick: () => saveFile() }, 'Save') as HTMLButtonElement;
  const crumbs = (ui.openFile ?? '').split('/');
  const bar = h('div', { class: 'editor-bar' },
    h('div', { class: 'crumbs' }, ...crumbs.flatMap((c, i) => [i ? h('span', { class: 'muted', text: '/' }) : null, h('span', { class: i === crumbs.length - 1 ? 'strong' : 'muted', text: c })])),
    status,
    h('span', { class: 'grow' }),
    ui.openFile && ui.openFile !== d.work.entryPath ? iconButton('trash', 'Delete file', () => deleteFile()) : null,
    h('kbd', { text: '⌘S' }),
    saveBtn);
  content.replaceChildren(h('div', { class: 'code' }, tree, h('div', { class: 'editor-col' }, bar, editorHost)));
  editor?.destroy();
  editor = null;
  ui.editorDirty = false;
  if (!ui.openFile) return;
  if (!textTypes.test(ui.openFile)) {
    editorHost.replaceChildren(h('div', { class: 'center-fill muted', text: 'Binary file — it can’t be edited here.' }));
    return;
  }
  const path = ui.openFile;
  const text = new TextDecoder().decode(await svcBytes(`/artifacts/${aid()}/work/file`, { path }));
  if (ui.openFile !== path || !content.contains(editorHost)) return;
  editor = new EditorView({
    parent: editorHost,
    state: EditorState.create({
      doc: text,
      extensions: [
        basicSetup,
        keymap.of([indentWithTab, { key: 'Mod-s', preventDefault: true, run: () => (void saveFile(), true) }]),
        languageFor(path),
        themeCompartment.of(ui.dark ? oneDark : []),
        EditorView.lineWrapping,
        EditorView.updateListener.of((u) => {
          if (u.docChanged && !ui.editorDirty) {
            ui.editorDirty = true;
            saveBtn.disabled = false;
            status.className = 'save-state dirty';
            status.textContent = 'Unsaved';
          }
        }),
      ],
    }),
  });
}

async function openFileInEditor(path: string) {
  if (path === ui.openFile) return;
  if (ui.editorDirty && !(await confirmDialog('Discard unsaved changes?', `${ui.openFile} has edits you haven’t saved.`, 'Discard', true))) return;
  ui.editorDirty = false;
  ui.openFile = path;
  renderContent();
}

async function saveFile() {
  if (!editor || !ui.openFile || !ui.editorDirty) return;
  const status = $('#save-state');
  try {
    if (status) { status.className = 'save-state'; status.textContent = 'Saving…'; }
    await svcPutBytes(`/artifacts/${aid()}/work/file`, new TextEncoder().encode(editor.state.doc.toString()), { path: ui.openFile });
    ui.editorDirty = false;
    ($('#save-btn') as HTMLButtonElement | null)?.setAttribute('disabled', '');
    if (status) { status.className = 'save-state ok'; status.textContent = 'Saved'; }
    const d = await svc<Details>('GET', `/artifacts/${aid()}`);
    ui.details = d;
    const header = $('.hdr');
    header?.replaceWith(renderHeader(d));
    renderTabs();
    const item = ui.list.find((i) => i.artifact.id === d.artifact.id);
    if (item) { item.dirty = Boolean(d.work?.dirty); renderList(); }
    // refresh file badges without rebuilding the editor
    for (const f of d.work?.files ?? []) {
      const row = document.querySelector(`.file[title^="${CSS.escape(f.path)} "]`);
      row?.classList.remove('same', 'modified', 'added', 'deleted');
      row?.classList.add(f.status);
    }
  } catch (e) {
    if (status) { status.className = 'save-state dirty'; status.textContent = 'Not saved'; }
    toastError(e);
  }
}

async function newFile() {
  const path = await textDialog('New file', { label: 'Path inside the artifact', placeholder: 'styles.css or assets/app.js', confirmLabel: 'Create' });
  if (!path) return;
  try {
    await svcPutBytes(`/artifacts/${aid()}/work/file`, new Uint8Array(), { path });
    ui.openFile = path;
    await refreshDetails();
  } catch (e) {
    toastError(e);
  }
}

async function deleteFile() {
  if (!ui.openFile || !(await confirmDialog('Delete file?', `${ui.openFile} will be removed from the working copy. You can still discard changes to get it back.`, 'Delete', true))) return;
  try {
    await svc('DELETE', `/artifacts/${aid()}/work/file`, undefined, { path: ui.openFile });
    ui.openFile = null;
    ui.editorDirty = false;
    await refreshDetails();
  } catch (e) {
    toastError(e);
  }
}

// ================================================================== comments

const anchorOf = (t: Thread) => (t.anchor && typeof t.anchor === 'object' ? (t.anchor as { selector?: string; tag?: string; text?: string }) : {});

function avatar(name: string) {
  const hue = hueOf(name);
  return h('span', { class: 'avatar', style: { background: `hsl(${hue} 45% ${ui.dark ? 32 : 85}%)`, color: `hsl(${hue} 70% ${ui.dark ? 85 : 25}%)` } }, initials(name));
}

async function renderComments(content: HTMLElement) {
  const d = ui.details!;
  const listEl = h('div', { class: 'threads' }, h('div', { class: 'center-fill' }, h('div', { class: 'spinner' })));
  const input = h('textarea', { class: 'input', rows: 2, placeholder: `Comment on version ${d.current.version.number}…` }) as HTMLTextAreaElement;
  const post = async () => {
    if (!input.value.trim()) return;
    try {
      await svc('POST', `/artifacts/${aid()}/comments`, { versionId: d.current.version.id, body: input.value.trim() });
      input.value = '';
      void renderComments(content);
      void refreshCommentCount();
    } catch (e) {
      toastError(e);
    }
  };
  input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) { ev.preventDefault(); void post(); } });
  const head = h('div', { class: 'comments-head' });
  content.replaceChildren(h('div', { class: 'comments' }, head, listEl,
    h('div', { class: 'comment-new' }, input, h('div', { class: 'row-actions' },
      h('button', { class: 'link-btn', onclick: () => setPicking(true) }, icon('target', 13), 'Comment on an element instead'),
      h('span', { class: 'grow' }),
      h('button', { class: 'btn small primary', onclick: post }, 'Comment')))));
  try {
    const page = await svc<{ items: Thread[] }>('GET', `/artifacts/${aid()}/comments`);
    const open = page.items.filter((t) => t.state === 'open');
    ui.commentCounts.set(d.artifact.id, open.length);
    renderTabs();
    const shown = page.items.filter((t) => ui.commentFilter === 'all' || t.state === ui.commentFilter);
    const seg = (id: typeof ui.commentFilter, label: string, n: number) =>
      h('button', { class: ui.commentFilter === id ? 'on' : '', onclick: () => { ui.commentFilter = id; void renderComments(content); } }, label, h('span', { class: 'count', text: String(n) }));
    fill(head,
      h('div', { class: 'seg' }, seg('open', 'Open', open.length), seg('resolved', 'Resolved', page.items.length - open.length), seg('all', 'All', page.items.length)),
      h('span', { class: 'grow' }),
      open.length ? h('button', { class: 'btn small', onclick: () => sendCommentsToAgent(open) }, icon('sparkle', 13), `Ask agent to address ${open.length}`) : null);
    if (shown.length === 0) {
      listEl.replaceChildren(h('div', { class: 'center-fill' }, h('div', { class: 'empty-state small' },
        h('div', { class: 'hero-icon' }, icon('comment', 20)),
        h('p', { class: 'muted', text: ui.commentFilter === 'open' ? 'No open comments.' : ui.commentFilter === 'resolved' ? 'Nothing resolved yet.' : 'No comments yet.' }))));
      return;
    }
    listEl.replaceChildren(...shown.map((t) => renderThread(t, content)));
  } catch (e) {
    listEl.replaceChildren(h('div', { class: 'center-fill' }, h('p', { class: 'error', text: errText(e) })));
  }
}

function renderThread(t: Thread, content: HTMLElement) {
  const a = anchorOf(t);
  const repliesEl = h('div', { class: 'replies' });
  const replyInput = h('input', { class: 'input', placeholder: 'Reply…' }) as HTMLInputElement;
  const toggle = async () => {
    try {
      await svc('PATCH', `/artifacts/${aid()}/comments/${encodeURIComponent(t.id)}`, { state: t.state === 'open' ? 'resolved' : 'open' });
      void renderComments(content);
    } catch (e) {
      toastError(e);
    }
  };
  const el = h('article', { class: `thread ${t.state}` },
    avatar(t.author.displayName),
    h('div', { class: 'thread-main' },
      h('div', { class: 'thread-head' },
        h('strong', { text: t.author.displayName }),
        h('span', { class: 'muted', text: timeAgo(t.createdAt) }),
        t.state === 'resolved' ? h('span', { class: 'chip ok small' }, icon('check', 11), 'Resolved') : null,
        h('span', { class: 'grow' }),
        t.state === 'open' ? iconButton('sparkle', 'Ask the agent to address this', () => sendCommentsToAgent([t])) : null,
        h('button', { class: 'btn small ghost', onclick: toggle }, t.state === 'open' ? 'Resolve' : 'Reopen')),
      a.selector
        ? h('span', { class: 'el-chip', title: a.selector }, icon('target', 12), h('b', { text: a.tag ?? 'element' }), h('span', { class: 'ellipsis', text: a.text?.slice(0, 60) || a.selector }))
        : t.path ? h('span', { class: 'el-chip' }, icon('file', 12), h('span', { text: t.path })) : null,
      h('div', { class: 'thread-body', text: t.body }),
      repliesEl,
      t.state === 'open'
        ? h('form', { class: 'reply', onsubmit: async (ev: Event) => {
            ev.preventDefault();
            if (!replyInput.value.trim()) return;
            try {
              await svc('POST', `/artifacts/${aid()}/comments/${encodeURIComponent(t.id)}/replies`, { body: replyInput.value.trim() });
              replyInput.value = '';
              await loadReplies(t, repliesEl);
            } catch (e) {
              toastError(e);
            }
          } }, icon('reply', 14), replyInput)
        : null));
  if (t.replyCount > 0) void loadReplies(t, repliesEl);
  return el;
}

async function loadReplies(t: Thread, el: HTMLElement) {
  try {
    const d = await svc<{ replies: Reply[] }>('GET', `/artifacts/${aid()}/comments/${encodeURIComponent(t.id)}`);
    el.replaceChildren(...d.replies.map((r) => h('div', { class: 'reply-item' }, avatar(r.author.displayName),
      h('div', {}, h('div', { class: 'thread-head' }, h('strong', { text: r.author.displayName }), h('span', { class: 'muted', text: timeAgo(r.createdAt) })), h('div', { class: 'thread-body', text: r.body })))));
  } catch {}
}

async function sendCommentsToAgent(threads: Thread[]) {
  const text = [
    'Address these open review comments on the artifact:',
    ...threads.map((t, i) => {
      const a = anchorOf(t);
      const el = a.selector ? ` [element <${a.tag ?? '?'}> \`${a.selector}\`${a.text ? ` "${a.text.slice(0, 80)}"` : ''}]` : '';
      return `${i + 1}. ${t.path ? `[${t.path}] ` : ''}${t.body}${el} (by ${t.author.displayName})`;
    }),
  ].join('\n');
  if (!ui.agentOpen) toggleAgent(true);
  await sendChat(text, `Address ${threads.length} review comment${threads.length === 1 ? '' : 's'}`);
}

// ================================================================== versions

async function renderVersions(content: HTMLElement) {
  const d = ui.details!;
  content.replaceChildren(h('div', { class: 'center-fill' }, h('div', { class: 'spinner' })));
  try {
    const v = await svc<{ versions: Version[] }>('GET', `/artifacts/${aid()}/versions`);
    content.replaceChildren(h('div', { class: 'timeline' }, ...v.versions.map((ver) => {
      const isCurrent = ver.version.id === d.artifact.currentVersionId;
      const isBase = ver.version.id === d.work?.baseVersionId;
      const byAgent = ver.version.publisherPrincipalId.startsWith('service:');
      return h('div', { class: `tl-item ${isCurrent ? 'current' : ''}` },
        h('span', { class: 'tl-dot' }),
        h('div', { class: 'tl-body' },
          h('div', { class: 'tl-title' },
            h('strong', { text: `Version ${ver.version.number}` }),
            isCurrent ? h('span', { class: 'chip ok small' }, 'Current') : null,
            isBase ? h('span', { class: 'chip small' }, icon('pencil', 11), 'Your working copy') : null),
          h('div', { class: 'muted small' }, `${timeAgo(ver.version.createdAt)} · ${new Date(ver.version.createdAt).toLocaleString()} · `, byAgent ? 'published with an API key' : 'published by a member')),
        h('div', { class: 'tl-actions' },
          h('button', { class: 'btn small ghost', onclick: () => { ui.previewVersionId = ver.version.id; ui.previewSource = 'version'; ui.tab = 'preview'; renderTabs(); renderContent(); } }, icon('eye', 13), 'Preview'),
          !isBase ? h('button', { class: 'btn small ghost', onclick: () => checkout(ver.version.id) }, icon('pencil', 13), 'Edit from here') : null,
          !isCurrent ? h('button', { class: 'btn small ghost', onclick: () => restore(ver.version.id, ver.version.number) }, icon('undo', 13), 'Make current') : null,
          iconButton('external', 'Open in Artifact Server', () => void host.openUrl(ver.links.review))));
    })));
  } catch (e) {
    content.replaceChildren(h('div', { class: 'center-fill' }, h('p', { class: 'error', text: errText(e) })));
  }
}

async function restore(versionId: string, number: number) {
  if (!(await confirmDialog(`Make version ${number} current?`, 'Everyone will see this version again. No files are lost; newer versions stay in the history.', 'Make current'))) return;
  try {
    await svc('POST', `/artifacts/${aid()}/restore`, { versionId, expectedCurrentVersionId: ui.details!.artifact.currentVersionId });
    toastOk(`Version ${number} is current again`);
    await refreshDetails();
  } catch (e) {
    toastError(e);
  }
}

// ================================================================== working copy

async function checkout(versionId?: string) {
  const d = ui.details!;
  let force = false;
  if (d.work?.dirty) {
    if (!(await confirmDialog('Replace your working copy?', 'Your unpublished changes will be lost.', 'Replace', true))) return;
    force = true;
  }
  try {
    await svc('POST', `/artifacts/${aid()}/checkout`, { ...(versionId ? { versionId } : {}), force });
    toastOk('Working copy ready');
    ui.previewSource = 'work';
    await refreshDetails();
  } catch (e) {
    toastError(e);
  }
}

async function discard() {
  if (!(await confirmDialog('Discard unpublished changes?', 'The working copy goes back to the version it was made from. This can’t be undone.', 'Discard', true))) return;
  try {
    await svc('POST', `/artifacts/${aid()}/work/discard`);
    ui.editorDirty = false;
    await refreshDetails();
  } catch (e) {
    toastError(e);
  }
}

async function publish() {
  if (ui.editorDirty && !(await confirmDialog('Publish without unsaved edits?', `${ui.openFile} has edits you haven’t saved; they won’t be included.`, 'Publish anyway'))) return;
  try {
    const r = await svc('POST', `/artifacts/${aid()}/publish`);
    toastOk(`Published version ${r.version.number}`);
    await refreshDetails();
  } catch (e) {
    if (e instanceof ServiceError && e.status === 409) {
      toastError(new Error('Someone published a newer version since your copy was made. Check Versions, then re-apply your edits on top of it.'));
    } else toastError(e);
  }
}

async function newArtifact(kind?: Kind) {
  const name = await textDialog(kind ? ({ doc: 'New doc', slides: 'New slide deck', sheet: 'New sheet', design: 'New design', data: 'New dashboard', whiteboard: 'New whiteboard' } as Record<string, string>)[kind.id] : 'New artifact', {
    label: 'Name',
    placeholder: kind ? { doc: 'e.g. Launch brief', slides: 'e.g. Q2 review', sheet: 'e.g. Hiring tracker', design: 'e.g. Settings screen', data: 'e.g. Sales dashboard', whiteboard: 'e.g. Onboarding flow' }[kind.id] : 'e.g. Q2 roadmap',
    hint: kind ? `${kind.starter} The agent builds it from your first message.` : 'Starts as a single index.html you can edit or ask the agent to build.',
    confirmLabel: 'Create',
  });
  if (!name) return;
  try {
    const r = await svc('POST', '/artifacts/new', { name, tags: kind ? [kind.id] : [] });
    toastOk(`Created “${r.artifact.name}”`);
    if (ui.folder && r.artifact.projectId !== ui.folder) ui.folder = null;
    await loadList();
    await select(r.artifact.id);
    if (kind) {
      ui.agentOpen = true;
      applyAgentVisibility();
      const input = document.getElementById('chat-input') as HTMLTextAreaElement | null;
      if (input) {
        input.value = `${kind.prompt}${name}`;
        autoGrow(input);
        input.focus();
      }
    }
  } catch (e) {
    toastError(e);
  }
}

// ================================================================== agent panel

async function loadHistory(id: string) {
  if (ui.history.has(id)) return;
  const saved = (await host.storage.get(`chat:${id}`).catch(() => undefined)) as ChatMsg[] | undefined;
  ui.history.set(id, Array.isArray(saved) ? saved : []);
  if (ui.selectedId === id) renderAgent();
}

function pushHistory(id: string, msg: ChatMsg) {
  const list = [...(ui.history.get(id) ?? []), msg].slice(-60);
  ui.history.set(id, list);
  void host.storage.set(`chat:${id}`, list as unknown as never).catch(() => {});
}

const SUGGESTIONS = ['Make it responsive on mobile', 'Improve the visual hierarchy', 'Check accessibility and fix issues', 'Add a dark mode'];

function renderAgent() {
  const panel = $('#agent');
  if (!panel) return;
  const c = ui.chat;
  const busy = c.status === 'busy' || c.sending;
  const draft = (document.getElementById('chat-input') as HTMLTextAreaElement | null)?.value ?? '';
  const msgs = history();
  const thread = h('div', { class: 'chat-thread', id: 'chat-thread' });
  if (!ui.selectedId) {
    thread.append(h('div', { class: 'chat-empty' }, h('p', { class: 'muted', text: 'Select an artifact to chat about it.' })));
  } else if (msgs.length === 0 && !busy) {
    thread.append(h('div', { class: 'chat-empty' },
      h('div', { class: 'hero-icon' }, icon('sparkle', 20)),
      h('h3', { text: 'Change it with an agent' }),
      h('p', { class: 'muted', text: 'Describe a change, or click “Comment on element” in the preview to point at something. The agent edits your working copy; you review and publish.' }),
      h('div', { class: 'suggestions' }, ...SUGGESTIONS.map((s) => h('button', { class: 'suggestion', onclick: () => { const i = document.getElementById('chat-input') as HTMLTextAreaElement | null; if (i) { i.value = s; i.focus(); autoGrow(i); } } }, s)))));
  } else {
    for (const m of msgs) {
      if (m.role === 'user') {
        thread.append(h('div', { class: 'msg user' },
          m.notes?.length ? h('div', { class: 'msg-notes' }, ...m.notes.map((n, i) => h('div', { class: 'note' }, h('span', { class: 'pin', text: String(i + 1) }), h('div', {}, h('div', { class: 'note-el mono', text: `<${n.tag}> ${n.label}` }), h('div', { text: n.comment }))))) : null,
          m.text ? h('div', { class: 'bubble', text: m.text }) : null,
          h('div', { class: 'msg-time', text: timeAgo(m.at) })));
      } else {
        thread.append(h('div', { class: 'msg agent' },
          h('div', { class: 'msg-who' }, h('span', { class: 'agent-mark' }, icon('sparkle', 12)), 'Agent', h('span', { class: 'msg-time', text: timeAgo(m.at) })),
          markdown(m.text, (u) => void host.openUrl(u))));
      }
    }
    if (busy) thread.append(h('div', { class: 'msg agent' }, h('div', { class: 'msg-who' }, h('span', { class: 'agent-mark' }, icon('sparkle', 12)), 'Agent'), h('div', { class: 'typing' }, h('span'), h('span'), h('span')), h('div', { class: 'muted small', text: c.sending ? 'Sending…' : 'Working on your artifact…' })));
    if (c.status === 'waiting') thread.append(h('div', { class: 'callout warn' }, 'The agent is waiting for you (a permission or a question).', h('button', { class: 'link-btn', onclick: () => c.sessionId && host.openSession(c.sessionId).catch(toastError) }, 'Open chat')));
  }

  const notes = pending();
  const input = h('textarea', {
    class: 'chat-input', id: 'chat-input', rows: 1, placeholder: notes.length ? 'Add a note for the agent (optional)…' : 'Describe a change…',
    oninput: (ev: Event) => autoGrow(ev.target as HTMLTextAreaElement),
    onkeydown: (ev: KeyboardEvent) => {
      if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
        ev.preventDefault();
        void sendChat((ev.target as HTMLTextAreaElement).value);
      }
    },
  }) as HTMLTextAreaElement;
  input.value = draft;
  const notesBox = notes.length
    ? h('div', { class: 'queued' },
        h('div', { class: 'queued-head' }, h('span', { text: `${notes.length} element comment${notes.length === 1 ? '' : 's'} to send` }), h('span', { class: 'grow' }),
          h('button', { class: 'link-btn', onclick: () => { ui.annotations.delete(ui.selectedId!); syncMarks(); renderAgent(); refreshAgentToggle(); } }, 'Clear')),
        ...notes.map((a, i) => h('div', { class: 'note' },
          h('span', { class: 'pin', text: String(i + 1) }),
          h('div', { class: 'grow', style: { minWidth: '0' } }, h('div', { class: 'note-el mono ellipsis', title: `${a.file} · ${a.selector}`, text: `<${a.tag}> ${a.text ? a.text.slice(0, 48) : a.selector}` }), h('div', { text: a.comment })),
          iconButton('x', 'Remove', () => { ui.annotations.set(ui.selectedId!, notes.filter((_, j) => j !== i)); syncMarks(); renderAgent(); refreshAgentToggle(); }))),
        h('label', { class: 'check muted small' }, h('input', { type: 'checkbox', checked: ui.saveToServer, onchange: (ev: Event) => { ui.saveToServer = (ev.target as HTMLInputElement).checked; } }), 'Also save as review comments'))
    : null;

  fill(panel,
    h('div', { class: 'agent-head' },
      h('span', { class: 'agent-mark big' }, icon('sparkle', 14)),
      h('div', { class: 'agent-title' }, h('strong', { text: 'Agent' }),
        h('span', { class: `agent-status ${busy ? 'busy' : c.status ?? 'none'}`, text: c.sending ? 'Sending…' : c.status === 'busy' ? 'Working' : c.status === 'waiting' ? 'Needs you' : c.sessionId ? 'Ready' : 'Not started' })),
      h('span', { class: 'grow' }),
      c.sessionId ? h('button', { class: 'btn small ghost', title: 'Open the full conversation in OpenChamber', onclick: () => host.openSession(c.sessionId!).catch(toastError) }, 'Open chat', icon('external', 12)) : null,
      ui.selectedId && (c.sessionId || msgs.length) ? iconButton('more', 'Chat options', (e) => openMenu(e.currentTarget as HTMLElement, [
        { label: 'Start a new conversation', icon: 'plus', onSelect: () => forgetChat() },
        { label: 'Clear this history', icon: 'trash', onSelect: () => { ui.history.set(ui.selectedId!, []); void host.storage.delete(`chat:${ui.selectedId}`); renderAgent(); } },
      ])) : null,
      iconButton('x', 'Hide agent', () => toggleAgent(false), 'agent-close')),
    thread,
    ui.selectedId
      ? h('div', { class: 'composer' }, notesBox,
          h('div', { class: 'composer-box' }, input,
            h('div', { class: 'composer-bar' },
              h('button', { class: 'link-btn', title: 'Point at an element in the preview (P)', onclick: () => setPicking(true) }, icon('target', 14), 'Element'),
              h('span', { class: 'grow' }),
              c.status === 'busy' ? h('button', { class: 'round-btn', title: 'Stop', onclick: () => svc('POST', `/artifacts/${aid()}/chat-stop`).then(() => pollChat()).catch(toastError) }, icon('stop', 14)) : null,
              h('button', { class: 'round-btn primary', title: 'Send (Enter)', disabled: c.sending, onclick: () => sendChat(input.value) }, icon('send', 15)))),
          h('div', { class: 'composer-hint muted', text: 'Enter to send · Shift+Enter for a new line' }))
      : null,
  );
  autoGrow(input);
  thread.scrollTop = thread.scrollHeight;
}

function autoGrow(t: HTMLTextAreaElement) {
  t.style.height = 'auto';
  t.style.height = `${Math.min(180, t.scrollHeight)}px`;
}

function refreshAgentToggle() {
  const b = $('#agent-toggle');
  if (!b) return;
  b.replaceChildren(icon('panel', 16), pending().length ? h('span', { class: 'badge-dot', text: String(pending().length) }) : '');
}

async function sendChat(text: string, label?: string) {
  if (!ui.selectedId) return;
  const id = ui.selectedId;
  const notes = pending();
  if (!text.trim() && notes.length === 0) return;
  if (!ui.agentOpen) toggleAgent(true);
  ui.chat.sending = true;
  pushHistory(id, {
    role: 'user', at: Date.now(), text: label ?? text.trim(),
    notes: notes.map((a) => ({ tag: a.tag, label: a.text ? a.text.slice(0, 48) : a.selector, comment: a.comment })),
  });
  ui.annotations.delete(id);
  syncMarks();
  refreshAgentToggle();
  const input = document.getElementById('chat-input') as HTMLTextAreaElement | null;
  if (input) input.value = '';
  renderAgent();
  renderList();
  try {
    if (!ui.details?.work) {
      await svc('POST', `/artifacts/${aid()}/checkout`, {});
      await refreshDetails();
    }
    const message = [notes.length ? annotationsPrompt(notes) : '', text.trim()].filter(Boolean).join('\n\n');
    const r = await svc<{ sessionId: string; started: boolean }>('POST', `/artifacts/${encodeURIComponent(id)}/chat`, { text: message, projectId: ui.config.projectId || undefined });
    if (ui.selectedId === id) {
      ui.chat.sessionId = r.sessionId;
      ui.chat.status = 'busy';
    }
    if (notes.length && ui.saveToServer) void saveAnnotationsAsComments(notes);
  } catch (e) {
    toastError(e);
    // put the comments back so nothing is lost
    if (notes.length) ui.annotations.set(id, notes);
  } finally {
    ui.chat.sending = false;
    renderAgent();
    refreshAgentToggle();
    renderList();
    void pollChat();
  }
}

async function forgetChat() {
  if (!(await confirmDialog('Start a new conversation?', 'The next message starts a fresh agent session. The old one stays in your session list.', 'Start new'))) return;
  await svc('DELETE', `/artifacts/${aid()}/chat`).catch(toastError);
  ui.chat = { sessionId: null, status: null, reply: null, sending: false };
  ui.history.set(ui.selectedId!, []);
  void host.storage.delete(`chat:${ui.selectedId}`).catch(() => {});
  renderAgent();
}

async function pollChat(initial = false) {
  if (chatTimer) clearTimeout(chatTimer);
  chatTimer = null;
  const id = ui.selectedId;
  if (!id) return;
  try {
    const prev = ui.chat.status;
    const s = await svc<{ sessionId: string | null; status: string | null; reply: string | null }>('GET', `/artifacts/${encodeURIComponent(id)}/chat`);
    if (ui.selectedId !== id) return;
    const changed = s.status !== ui.chat.status || s.sessionId !== ui.chat.sessionId;
    ui.chat = { ...ui.chat, ...s };
    // Record a new agent reply once the turn has finished.
    const msgs = ui.history.get(id) ?? [];
    const lastAgent = [...msgs].reverse().find((m) => m.role === 'agent');
    let added = false;
    if (s.reply && s.status !== 'busy' && s.reply !== lastAgent?.text) {
      const lastUser = [...msgs].reverse().find((m) => m.role === 'user');
      if (!initial || msgs.length === 0 || (lastUser && (!lastAgent || lastUser.at > lastAgent.at))) {
        pushHistory(id, { role: 'agent', text: s.reply, at: Date.now() });
        added = true;
      }
    }
    if (changed || added) {
      renderAgent();
      renderList();
    }
    if (!initial && prev === 'busy' && s.status !== 'busy') {
      if (ui.editorDirty) toastOk('The agent finished. Save or reopen the file to see its changes.');
      else await refreshDetails();
    }
  } catch {
    /* keep polling quietly */
  }
  const delay = ui.chat.status === 'busy' || ui.chat.sending ? 2500 : 10000;
  chatTimer = window.setTimeout(() => void pollChat(), delay);
}

// ================================================================== keyboard

document.addEventListener('keydown', (e) => {
  const t = e.target as HTMLElement;
  const typing = t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || t.isContentEditable || !!t.closest?.('.cm-editor');
  if (e.key === 'Escape' && ui.picking) {
    setPicking(false);
    return;
  }
  if (typing || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('.modal-overlay, .menu')) return;
  if (ui.view === 'home') {
    if (e.key === '/') {
      e.preventDefault();
      ui.searchOpen = true;
      if (!$('#search')) renderHome();
      ($('#search') as HTMLInputElement | null)?.focus();
    } else if (e.key === 'Escape' && ui.folder) {
      ui.folder = null;
      renderHome();
    }
    return;
  }
  if (e.key === 'Escape') {
    void leaveDetail();
  } else if (e.key === 'j') {
    e.preventDefault();
    moveSelection(1);
  } else if (e.key === 'k') {
    e.preventDefault();
    moveSelection(-1);
  } else if (e.key === 'p' && ui.details) {
    e.preventDefault();
    setPicking(!ui.picking);
  } else if (e.key === 'a' && ui.details) {
    e.preventDefault();
    toggleAgent();
  } else if (['1', '2', '3', '4'].includes(e.key) && ui.details) {
    void switchTab((['preview', 'code', 'comments', 'versions'] as const)[Number(e.key) - 1]);
  }
});
