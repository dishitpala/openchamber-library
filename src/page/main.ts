import { HostRequestError } from '@openchamber/sdk';
import { host, svc, svcBytes, svcPutBytes, errText, toastError, toastOk, ServiceError } from './api';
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
import { hostEditorTheme } from './cm-theme';
import { buildPreview, type BuiltPreview } from './preview';
import { mountDoc } from './doc';
import { mountDesign } from './design';
import { openShareDialog, saveExport, saveZip, slug, htmlToMarkdown, htmlToText, htmlToWord, type AccessSetting } from './share';
import type { MountedView, ViewCtx, Thread, Reply } from './view';
import { DOC_STYLE } from '../service/templates';
import { h, fill, icon, iconButton, confirmDialog, textDialog, openMenu, markdown, timeAgo, hueOf, initials, nameInput, editInPlace, type Child, type MenuItem } from './kit';

// ================================================================== types

type Artifact = { id: string; name: string; currentVersionId: string; projectId: string; tags: string[]; createdAt: string; accessSetting: string };
type Meta = { pinned?: boolean; archived?: boolean; name?: string; openedAt?: number };
type ListItem = { artifact: Artifact; commentCount: number; versionCount: number; local?: boolean; dirty?: boolean; meta?: Meta };
type ManifestEntry = { path: string; mediaType: string; size: number; sha256: string };
type FileStatus = { path: string; size: number; status: 'same' | 'modified' | 'added' | 'deleted' };
type Work = { dir: string; baseVersionId: string; baseVersionNumber: number; entryPath: string; dirty: boolean; files: FileStatus[] } | null;
type Details = {
  artifact: Artifact;
  current: { manifest: { entries: ManifestEntry[]; entryPath: string }; version: { id: string; number: number; createdAt: string }; links: { review: string } };
  links: { artifact: string };
  work: Work;
  sessionId: string | null;
  meta?: Meta;
};
type Version = { version: { id: string; number: number; createdAt: string; publisherPrincipalId: string }; links: { review: string } };
type Picked = { file: string; selector: string; tag: string; text: string; html: string; point: { x: number; y: number } };
type Annotation = Picked & { comment: string };
type ChatMsg = { role: 'user' | 'agent'; text: string; at: number; sent?: string; notes?: { tag: string; label: string; comment: string }[] };
type Tab = 'doc' | 'canvas' | 'preview' | 'code' | 'comments' | 'versions';

// ================================================================== state

const ui = {
  config: { serverUrl: '', hasKey: false, workspaceDir: '', projectId: '' },
  list: [] as ListItem[],
  listLoading: true,
  listError: '',
  search: '',
  facets: { type: 'all', access: 'any', status: 'active', project: 'any' } as { type: string; access: string; status: 'active' | 'archived' | 'editing' | 'discussed'; project: string },
  selecting: false,
  checked: new Set<string>(),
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
  chat: emptyChat(),
  history: new Map<string, ChatMsg[]>(),
  annotations: new Map<string, Annotation[]>(),
  picking: false,
  saveToServer: true,
  agentOpen: true,
  layout: { sidebar: 272, agent: 360 },
  dark: true,
  view: 'home' as 'home' | 'detail',
  projects: [] as { id: string; name: string }[],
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
let formFactor: 'phone' | 'tablet' | 'desktop' = 'desktop';
let deviceStorage = false;
const narrow = () => formFactor === 'phone' || window.innerWidth < 1100;
// Panel sizes are a per-device preference when the host can keep them apart.
const layoutStore = () => (deviceStorage ? { scope: 'device' as const } : undefined);

// ================================================================== boot

let booted = false;
host.onReady((ctx) => {
  applyHostReady(ctx, document.documentElement);
  ui.dark = ctx.theme.mode === 'dark';
  document.documentElement.dataset.mode = ctx.theme.mode;
  const device = (ctx as { device?: { formFactor: typeof formFactor; pointer: string; insets: { top: number; right: number; bottom: number; left: number }; keyboard: number } }).device;
  deviceStorage = Boolean((ctx as { features?: { deviceStorage?: true } }).features?.deviceStorage);
  if (device) {
    formFactor = device.formFactor;
    const root = document.documentElement;
    root.dataset.formFactor = device.formFactor;
    root.dataset.pointer = device.pointer;
    for (const side of ['top', 'right', 'bottom', 'left'] as const) root.style.setProperty(`--inset-${side}`, `${device.insets[side] ?? 0}px`);
    root.style.setProperty('--keyboard', `${device.keyboard ?? 0}px`);
    if (booted) applyAgentVisibility();
  }
  editor?.dispatch({ effects: themeCompartment.reconfigure(hostEditorTheme(ui.dark)) });
  if (booted) return;
  booted = true;
  void boot();
});

async function boot() {
  solo(h('div', { class: 'boot' }, h('div', { class: 'spinner' })));
  try {
    const saved = (await host.storage.get('layout', layoutStore()).catch(() => undefined)) as typeof ui.layout & { agentOpen?: boolean } | undefined;
    if (saved) {
      ui.layout = { sidebar: saved.sidebar ?? 272, agent: saved.agent ?? 360 };
      ui.agentOpen = saved.agentOpen ?? true;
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
  void host.storage.set('layout', { ...ui.layout, agentOpen: ui.agentOpen }, layoutStore()).catch(() => {});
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
    h('aside', { id: 'agent', 'aria-label': 'Agent' }),
    h('div', { class: 'resizer', 'data-resize': 'agent', id: 'agent-resizer', title: 'Drag to resize' }),
    h('main', { id: 'main' }),
  );
  renderMain();
  renderAgent();
  applyAgentVisibility();
  wireResizers();
}

// ================================================================== home (library)

type Kind = { id: string; label: string; one: string; icon: string; color: string; beta?: boolean; starter: string; prompt: string };
const KINDS: Kind[] = [
  { id: 'doc', label: 'Docs', one: 'Doc', icon: 'doc', color: '#2b6cb0', starter: 'A document you can edit and comment on, with tabs.', prompt: 'Draft this document: ' },
  { id: 'slides', label: 'Slides', one: 'Slides', icon: 'slides', color: '#c05621', starter: 'A slide deck. Use arrow keys to move between slides.', prompt: 'Turn this into a slide deck (one section per slide, arrow-key navigation) about: ' },
  { id: 'design', label: 'Designs', one: 'Design', icon: 'palette', color: '#6b46c1', starter: 'Artboards on a canvas you can select, tweak and comment on.', prompt: 'Design polished screens for: ' },
  { id: 'data', label: 'Data', one: 'Data', icon: 'chart', color: '#b83246', starter: 'A dashboard with charts.', prompt: 'Build a dashboard with charts (inline SVG, no CDNs) for: ' },
  { id: 'sheet', label: 'Sheets', one: 'Sheet', icon: 'sheet', color: '#2f855a', beta: true, starter: 'A table of data you can sort and edit.', prompt: 'Build an editable, sortable table for: ' },
  { id: 'whiteboard', label: 'Whiteboards', one: 'Whiteboard', icon: 'shapes', color: '#b83280', beta: true, starter: 'A freeform board for shapes and notes.', prompt: 'Make an interactive whiteboard with shapes, sticky notes and connectors for: ' },
];
const kindOf = (tags: string[]) => KINDS.find((k) => tags.includes(k.id));
const nameOf = (a: { id: string; name: string }) => ui.list.find((i) => i.artifact.id === a.id)?.meta?.name || (ui.details?.artifact.id === a.id ? ui.details.meta?.name : undefined) || a.name;
const ACCESS: Record<string, { label: string; short: string; icon: string }> = {
  restricted: { label: 'Only people invited', short: 'Private', icon: 'lock' },
  account_required: { label: 'Signed-in members', short: 'Members', icon: 'users' },
  public_link: { label: 'Anyone with the link', short: 'Public link', icon: 'globe' },
};

function goHome() {
  ui.view = 'home';
  ui.selectedId = null;
  ui.details = null;
  ui.picking = false;
  ui.openFile = null;
  ui.editorDirty = false;
  editor?.destroy();
  editor = null;
  unmountKindView();
  previewFrame = null;
  if (chatTimer) clearTimeout(chatTimer);
  chatTimer = null;
  renderHome();
}

async function leaveDetail() {
  if (ui.editorDirty && !(await confirmDialog('Discard unsaved changes?', `${ui.openFile} has edits you haven’t saved.`, 'Discard', true))) return;
  await kindView?.flush().catch(() => {});
  goHome();
  void loadList();
}

function renderHome() {
  const app = document.getElementById('app')!;
  app.className = 'home';
  app.removeAttribute('style');
  const search = h('input', {
    class: 'home-search', id: 'search', placeholder: 'Search your library', value: ui.search, spellcheck: 'false',
    oninput: (ev: Event) => { ui.search = (ev.target as HTMLInputElement).value; debounceSearch(); },
    onkeydown: (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        const t = ev.target as HTMLInputElement;
        if (t.value) { t.value = ''; ui.search = ''; void loadList(); } else t.blur();
      }
    },
  }) as HTMLInputElement;
  app.replaceChildren(h('div', { class: 'home-scroll' }, h('div', { class: 'home-inner' },
    h('header', { class: 'lib-head' },
      h('h1', { class: 'home-title', text: 'Library' }),
      h('span', { class: 'grow' }),
      h('div', { class: 'home-search-wrap' }, icon('search', 14), search, !ui.search ? h('kbd', { text: '/' }) : null),
      h('button', { class: 'btn new-btn', onclick: (e: MouseEvent) => openNewMenu(e.currentTarget as HTMLElement) }, icon('plus', 15), 'New')),
    h('div', { id: 'theme-banner' }),
    h('div', { class: 'lib-filters', id: 'lib-filters' }),
    h('div', { class: 'bulk-bar', id: 'bulk-bar', hidden: !ui.selecting }),
    h('section', { id: 'gallery', class: 'lib-list' }))));
  renderFilters();
  renderGallery();
  renderThemeBanner();
}

function openNewMenu(anchor: HTMLElement) {
  openMenu(anchor, [
    ...KINDS.map((k) => ({ label: k.one + (k.beta ? '  · Beta' : ''), icon: k.icon, onSelect: () => newArtifact(k) })),
    'sep' as const,
    { label: 'Blank artifact', icon: 'file', onSelect: () => newArtifact() },
  ]);
}

// ---- filters: Type, Sharing, Project, Status, plus Select mode

function chip(label: string, value: string, active: boolean, onclick: (e: MouseEvent) => void) {
  return h('button', { class: `fchip ${active ? 'on' : ''}`, onclick }, h('span', { class: 'fchip-label', text: label }), h('span', { text: value }), icon('chevron', 13));
}

function renderFilters() {
  const bar = $('#lib-filters');
  if (!bar) return;
  const f = ui.facets;
  const typeLabel = f.type === 'all' ? 'All types' : f.type === 'other' ? 'Other' : KINDS.find((k) => k.id === f.type)?.label ?? 'All types';
  const pick = <K extends keyof typeof ui.facets>(key: K, opts: [typeof ui.facets[K], string, string?][]) => (e: MouseEvent) =>
    openMenu(e.currentTarget as HTMLElement, opts.map(([v, label, ic]) => ({
      label, icon: f[key] === v ? 'check' : ic, onSelect: () => { ui.facets[key] = v; renderFilters(); renderGallery(); },
    })), 'left');
  const projects = ui.projects.length > 1 ? ui.projects : [];
  fill(bar,
    chip('Type', typeLabel, f.type !== 'all', pick('type', [['all', 'All types'], ...KINDS.map((k) => [k.id, k.label] as [string, string]), ['other', 'Other']])),
    chip('Sharing', f.access === 'any' ? 'Anyone' : ACCESS[f.access].short, f.access !== 'any', pick('access', [['any', 'Any sharing'], ...Object.entries(ACCESS).map(([k, v]) => [k, v.label] as [string, string])])),
    projects.length ? chip('Project', f.project === 'any' ? 'All' : projects.find((p) => p.id === f.project)?.name ?? 'All', f.project !== 'any', pick('project', [['any', 'All projects'], ...projects.map((p) => [p.id, p.name] as [string, string])])) : null,
    chip('Status', { active: 'Active', archived: 'Archived', editing: 'Editing', discussed: 'Has comments' }[f.status], f.status !== 'active', pick('status', [['active', 'Active'], ['editing', 'Editing locally'], ['discussed', 'Has comments'], ['archived', 'Archived']])),
    h('span', { class: 'grow' }),
    h('span', { class: 'muted small', id: 'lib-count' }),
    iconButton('filter', 'More', (e) => openMenu(e.currentTarget as HTMLElement, [
      { label: ui.selecting ? 'Stop selecting' : 'Select', icon: 'check', onSelect: () => setSelecting(!ui.selecting) },
      { label: 'Reset filters', icon: 'undo', disabled: f.type === 'all' && f.access === 'any' && f.status === 'active' && f.project === 'any', onSelect: () => { ui.facets = { type: 'all', access: 'any', status: 'active', project: 'any' }; renderFilters(); renderGallery(); } },
      'sep',
      { label: 'Settings', icon: 'settings', onSelect: () => renderSetup(false) },
    ])));
}

function setSelecting(on: boolean) {
  ui.selecting = on;
  ui.checked.clear();
  renderGallery();
}

function renderBulkBar() {
  const bar = $('#bulk-bar');
  if (!bar) return;
  bar.hidden = !ui.selecting;
  if (!ui.selecting) return;
  const ids = [...ui.checked];
  const items = ui.list.filter((i) => ui.checked.has(i.artifact.id));
  const allArchived = items.length > 0 && items.every((i) => i.meta?.archived);
  const visible = visibleItems();
  fill(bar,
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: ids.length > 0 && ids.length === visible.length, onchange: (e: Event) => {
      if ((e.target as HTMLInputElement).checked) visible.forEach((i) => ui.checked.add(i.artifact.id)); else ui.checked.clear();
      renderGallery();
    } }), h('span', { text: ids.length ? `${ids.length} selected` : 'Select all' })),
    h('span', { class: 'grow' }),
    h('button', { class: 'btn small ghost', disabled: !ids.length, onclick: () => bulkMeta({ pinned: !items.every((i) => i.meta?.pinned) }) }, icon('pin', 13), items.length && items.every((i) => i.meta?.pinned) ? 'Unpin' : 'Pin'),
    h('button', { class: 'btn small ghost', disabled: !ids.length, onclick: () => bulkMeta({ archived: !allArchived }) }, icon('archive', 13), allArchived ? 'Unarchive' : 'Archive'),
    h('button', { class: 'btn small ghost danger-text', disabled: !ids.length, onclick: () => deleteArtifacts(ids) }, icon('trash', 13), 'Delete'),
    h('button', { class: 'btn small', onclick: () => setSelecting(false) }, 'Done'));
}

async function bulkMeta(patch: Partial<Meta>) {
  const ids = [...ui.checked];
  await Promise.all(ids.map((id) => setMeta(id, patch, false)));
  ui.checked.clear();
  renderGallery();
}

async function setMeta(id: string, patch: Partial<Meta> & { opened?: boolean }, rerender = true) {
  try {
    const meta = await svc<Meta>('PATCH', `/artifacts/${encodeURIComponent(id)}/meta`, patch);
    const item = ui.list.find((i) => i.artifact.id === id);
    if (item) item.meta = meta;
    if (ui.details?.artifact.id === id) ui.details.meta = meta;
    if (rerender && ui.view === 'home') renderGallery();
  } catch (e) {
    toastError(e);
  }
}

async function deleteArtifacts(ids: string[]) {
  const one = ids.length === 1 ? ui.list.find((i) => i.artifact.id === ids[0]) : null;
  const ok = await confirmDialog(
    one ? `Delete “${nameOf(one.artifact)}”?` : `Delete ${ids.length} artifacts?`,
    'This removes every version and comment from the Artifact Server for everyone. It can’t be undone. Local working copies stay on disk.',
    'Delete', true);
  if (!ok) return;
  let failed = 0;
  for (const id of ids) {
    try {
      await svc('DELETE', `/artifacts/${encodeURIComponent(id)}`);
      ui.list = ui.list.filter((i) => i.artifact.id !== id);
    } catch (e) {
      failed++;
      toastError(e);
    }
  }
  if (ids.length - failed > 0) toastOk(ids.length - failed === 1 ? 'Deleted' : `Deleted ${ids.length - failed} artifacts`);
  ui.checked.clear();
  if (ui.view === 'detail' && ui.selectedId && ids.includes(ui.selectedId)) goHome();
  else renderGallery();
}

async function commitName(id: string, name: string) {
  await setMeta(id, { name }, false);
  if (ui.view === 'home') renderGallery();
}

/** Rename in place: the header title on the artifact's page, the row's title in the Library. */
function renameArtifact(id: string) {
  if (ui.view === 'detail' && ui.selectedId === id) {
    const input = document.querySelector('.hdr-title-input') as HTMLInputElement | null;
    input?.focus();
    input?.select();
    return;
  }
  const row = document.querySelector(`.lib-row[data-id="${CSS.escape(id)}"] .lib-title > .ellipsis`) as HTMLElement | null;
  const item = ui.list.find((i) => i.artifact.id === id);
  if (!row || !item) return;
  editInPlace(row, nameOf(item.artifact), (next) => commitName(id, next));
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
  if (ui.view === 'home') renderFilters();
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

const activityOf = (i: ListItem) => (i.artifact as Artifact & { updatedAt?: string }).updatedAt ?? i.artifact.createdAt;

function visibleItems() {
  const f = ui.facets;
  return ui.list
    .filter((i) => (f.status === 'archived' ? i.meta?.archived : !i.meta?.archived))
    .filter((i) => f.status !== 'editing' || i.local)
    .filter((i) => f.status !== 'discussed' || i.commentCount > 0)
    .filter((i) => f.type === 'all' || (f.type === 'other' ? !kindOf(i.artifact.tags) : i.artifact.tags.includes(f.type)))
    .filter((i) => f.access === 'any' || i.artifact.accessSetting === f.access)
    .filter((i) => f.project === 'any' || i.artifact.projectId === f.project)
    .filter((i) => !ui.search || nameOf(i.artifact).toLowerCase().includes(ui.search.toLowerCase()) || i.artifact.name.toLowerCase().includes(ui.search.toLowerCase()))
    .sort((a, b) => Number(Boolean(b.meta?.pinned)) - Number(Boolean(a.meta?.pinned)) || activityOf(b).localeCompare(activityOf(a)));
}

function dayLabel(iso: string) {
  const d = new Date(iso);
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((start(new Date()) - start(d)) / 864e5);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return d.toLocaleDateString(undefined, { weekday: 'long' });
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
}

const timeOf = (iso: string) => {
  const d = new Date(iso);
  const days = (Date.now() - d.getTime()) / 864e5;
  return days < 1 ? d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : timeAgo(iso);
};

function renderList() {
  if (ui.view === 'home') renderGallery();
}

function renderGallery() {
  const g = $('#gallery');
  if (!g) return;
  renderBulkBar();
  if (ui.listLoading && ui.list.length === 0) {
    g.replaceChildren(h('div', { class: 'day-head sk line short' }), ...Array.from({ length: 6 }, () => h('div', { class: 'lib-row skeleton' }, h('span', { class: 'kind-ic sk' }), h('div', { class: 'grow' }, h('div', { class: 'sk line' }), h('div', { class: 'sk line short' })))));
    return;
  }
  if (ui.listError) {
    g.replaceChildren(h('div', { class: 'gallery-empty' }, h('p', { class: 'error', text: ui.listError }), h('button', { class: 'btn small', onclick: () => loadList() }, 'Retry')));
    return;
  }
  const items = visibleItems();
  const count = $('#lib-count');
  if (count) count.textContent = items.length ? `${items.length} item${items.length === 1 ? '' : 's'}` : '';
  if (items.length === 0) {
    const filtered = ui.search || ui.facets.type !== 'all' || ui.facets.access !== 'any' || ui.facets.status !== 'active' || ui.facets.project !== 'any';
    g.replaceChildren(filtered
      ? h('div', { class: 'gallery-empty' }, h('p', { class: 'muted', text: ui.search ? `Nothing matches “${ui.search}”.` : ui.facets.status === 'archived' ? 'Nothing archived.' : 'Nothing matches these filters.' }))
      : h('div', { class: 'lib-empty' },
          h('h2', { class: 'lib-empty-title', text: 'Make something to keep' }),
          h('p', { class: 'muted', text: 'Everything you make is saved here. Start from a template, or ask an agent to publish to your Artifact Server.' }),
          h('div', { class: 'make-row' }, ...KINDS.map((k) =>
            h('button', { class: 'make-tile', onclick: () => newArtifact(k), title: k.starter },
              h('span', { class: 'make-art', style: { background: k.color } },
                h('span', { class: 'make-scribble' }),
                k.beta ? h('span', { class: 'make-beta', text: 'Beta' }) : null,
                icon(k.icon, 34)),
              h('span', { class: 'make-name', text: k.label }))))));
    return;
  }
  const out: Node[] = [];
  let group = '';
  for (const i of items) {
    const label = i.meta?.pinned && ui.facets.status !== 'archived' ? 'Pinned' : dayLabel(activityOf(i));
    if (label !== group) {
      group = label;
      out.push(h('h2', { class: 'day-head', text: label }));
    }
    out.push(libRow(i));
  }
  g.replaceChildren(...out);
}

function kindIcon(tags: string[], size = 34) {
  const k = kindOf(tags);
  return h('span', { class: 'kind-ic', style: { width: `${size}px`, height: `${size}px`, '--k': k?.color ?? '#8a877f' } as any }, icon(k?.icon ?? 'file', Math.round(size * 0.5)));
}

function libRow(item: ListItem) {
  const a = item.artifact;
  const k = kindOf(a.tags);
  const access = ACCESS[a.accessSetting];
  const project = ui.projects.length > 1 ? ui.projects.find((p) => p.id === a.projectId)?.name : undefined;
  const checked = ui.checked.has(a.id);
  const open = () => {
    if (ui.selecting) {
      if (checked) ui.checked.delete(a.id); else ui.checked.add(a.id);
      renderGallery();
    } else void select(a.id);
  };
  return h('div', { class: `lib-row ${checked ? 'checked' : ''}`, 'data-id': a.id, role: 'button', tabindex: '0', onclick: open, onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } } },
    ui.selecting ? h('input', { type: 'checkbox', class: 'row-check', checked, tabindex: '-1', 'aria-label': 'Select' }) : null,
    kindIcon(a.tags),
    h('div', { class: 'lib-text' },
      h('div', { class: 'lib-title' },
        h('span', { class: 'ellipsis', text: nameOf(a) }),
        item.meta?.pinned ? h('span', { class: 'pin-mark', title: 'Pinned' }, icon('pin', 12)) : null),
      h('div', { class: 'lib-meta' },
        h('span', { text: k?.one ?? 'Artifact' }),
        project ? h('span', { text: project }) : null,
        access ? h('span', { class: 'meta-ic', title: access.label }, icon(access.icon, 12), access.short) : null,
        item.versionCount > 1 ? h('span', { text: `${item.versionCount} versions` }) : null)),
    h('div', { class: 'lib-side' },
      item.dirty ? h('span', { class: 'chip warn small', title: 'Unpublished changes in your working copy' }, h('span', { class: 'dot warn' }), 'Unpublished') : item.local ? h('span', { class: 'lib-badge', title: 'Has a local working copy' }, icon('pencil', 12)) : null,
      item.commentCount ? h('span', { class: 'lib-badge', title: `${item.commentCount} comments` }, icon('comment', 12), String(item.commentCount)) : null,
      h('span', { class: 'lib-time', text: timeOf(activityOf(item)) }),
      !ui.selecting ? h('button', { class: 'icon-btn row-more', title: 'More', 'aria-label': 'More', onclick: (e: MouseEvent) => { e.stopPropagation(); openItemMenu(e.currentTarget as HTMLElement, item); } }, icon('more')) : null));
}

function openItemMenu(anchor: HTMLElement, item: ListItem) {
  const a = item.artifact;
  openMenu(anchor, [
    { label: 'Open', icon: 'external', onSelect: () => select(a.id) },
    { label: item.meta?.pinned ? 'Unpin' : 'Pin', icon: 'pin', onSelect: () => setMeta(a.id, { pinned: !item.meta?.pinned }) },
    { label: 'Rename', icon: 'pencil', onSelect: () => renameArtifact(a.id) },
    'sep',
    { label: 'Share…', icon: 'share', onSelect: () => openShare(a.id) },
    { label: 'Copy link', icon: 'link', onSelect: () => copyArtifactLink(a.id) },
    { label: 'Download .zip', icon: 'download', onSelect: () => exportZip(a.id) },
    'sep',
    { label: item.meta?.archived ? 'Unarchive' : 'Archive', icon: 'archive', onSelect: () => setMeta(a.id, { archived: !item.meta?.archived }) },
    { label: 'Delete', icon: 'trash', danger: true, onSelect: () => deleteArtifacts([a.id]) },
  ]);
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
        const v = which === 'sidebar' ? Math.min(420, Math.max(220, start + dx)) : Math.min(560, Math.max(280, start + dx));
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
  // Save the open doc or design while its artifact is still the selected one.
  await kindView?.flush().catch(() => {});
  unmountKindView();
  ui.selectedId = id;
  ui.picking = false;
  ui.openFile = null;
  ui.editorDirty = false;
  ui.previewVersionId = null;
  ui.details = null;
  ui.detailsError = '';
  ui.versionCount = ui.list.find((i) => i.artifact.id === id)?.versionCount ?? 0;
  unmountKindView();
  ui.tab = defaultTab(ui.list.find((i) => i.artifact.id === id)?.artifact.tags ?? []);
  void setMeta(id, { opened: true }, false);
  ui.chat = emptyChat();
  lastItemsSig = '';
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
  main.replaceChildren(renderHeader(d), h('div', { id: 'tabbar', class: 'tabbar' }, tabsNav(d)), h('div', { id: 'content', class: 'content' }));
  renderTabs();
  renderContent();
}

function renderHeader(d: Details) {
  const work = d.work;
  const changed = work?.files.filter((f) => f.status !== 'same').length ?? 0;
  const behind = work && work.baseVersionId !== d.artifact.currentVersionId;
  const inline = d.artifact.tags.includes('doc') || d.artifact.tags.includes('design');
  const kind = kindOf(d.artifact.tags);
  const access = ACCESS[d.artifact.accessSetting];
  const state = !work
    ? h('span', { class: 'hdr-state', title: inline ? 'Your first edit makes a working copy' : 'Not downloaded for editing yet' }, h('span', { class: 'dot' }), 'Published')
    : work.dirty
      ? h('span', { class: 'hdr-state warn', title: work.files.filter((f) => f.status !== 'same').map((f) => `${f.status}: ${f.path}`).join('\n') }, h('span', { class: 'dot' }), `${changed} unpublished`)
      : h('span', { class: 'hdr-state ok', title: 'Your working copy matches the published version' }, h('span', { class: 'dot' }), 'Up to date');
  const primary = !work
    ? (inline ? null : h('button', { class: 'btn primary', onclick: () => checkout() }, icon('pencil', 14), 'Edit'))
    : h('button', { class: 'btn primary', disabled: !work.dirty, onclick: () => publish(), title: work.dirty ? `Publish your changes as version ${d.current.version.number + 1}` : 'No changes to publish' }, icon('upload', 14), 'Publish');
  return h('header', { class: 'hdr' },
    h('div', { class: 'hdr-left' },
      h('button', { class: 'icon-btn agent-toggle', id: 'agent-toggle', title: 'Show the agent (A)', 'aria-label': 'Show agent panel', onclick: () => toggleAgent(true) },
        icon('sidebar', 16), pending().length ? h('span', { class: 'badge-dot', text: String(pending().length) }) : null),
      h('button', { class: 'icon-btn', title: 'Back to Library (Esc)', 'aria-label': 'Back to Library', onclick: () => leaveDetail() }, icon('back', 16)),
      kindIcon(d.artifact.tags, 30),
      h('div', { class: 'hdr-text' },
        h('h1', {}, nameInput(nameOf(d.artifact), (next) => commitName(d.artifact.id, next), { class: 'hdr-title-input', label: 'Artifact name' })),
        h('div', { class: 'hdr-meta' },
          h('span', { text: kind?.one ?? 'Artifact' }),
          h('button', { class: 'meta-link', title: 'Version history', onclick: () => switchTab('versions') }, `v${d.current.version.number}`),
          h('span', { text: `Edited ${timeAgo(d.current.version.createdAt)}` }),
          access ? h('button', { class: 'meta-link', title: `${access.label} — change sharing`, onclick: () => openShare(d.artifact.id) }, icon(access.icon, 11), access.short) : null,
          behind ? h('span', { class: 'meta-warn', title: 'Someone published after your working copy was made' }, `Your copy is from v${work!.baseVersionNumber}`) : null))),
    h('div', { class: 'hdr-right' },
      state,
      h('div', { class: 'btn-group' },
        h('button', { class: 'btn ghost', onclick: () => openShare(d.artifact.id) }, icon('share', 14), 'Share'),
        iconButton('download', 'Export', (e) => openExportMenu(e.currentTarget as HTMLElement)),
        iconButton('more', 'More', (e) => openMoreMenu(e.currentTarget as HTMLElement))),
      primary));
}

function openMoreMenu(anchor: HTMLElement) {
  const d = ui.details!;
  const work = d.work;
  const meta = ui.list.find((i) => i.artifact.id === d.artifact.id)?.meta ?? d.meta ?? {};
  openMenu(anchor, [
    { label: 'Rename', icon: 'pencil', onSelect: () => renameArtifact(d.artifact.id) },
    { label: meta.pinned ? 'Unpin' : 'Pin to top of Library', icon: 'pin', onSelect: () => setMeta(d.artifact.id, { pinned: !meta.pinned }) },
    'sep',
    { label: 'Open in Artifact Server', icon: 'external', onSelect: () => void host.openUrl(d.current.links.review) },
    { label: 'Copy review link', icon: 'link', onSelect: () => void host.writeClipboard(d.current.links.review).then(() => toastOk('Link copied')).catch(toastError) },
    'sep',
    { label: 'Live preview in browser panel', icon: 'globe', disabled: !work, onSelect: () => openLivePreview() },
    { label: 'Copy working-copy folder path', icon: 'folder', disabled: !work, onSelect: () => void host.writeClipboard(work!.dir).then(() => toastOk('Path copied')).catch(toastError) },
    { label: work ? 'Re-download current version' : 'Edit locally', icon: 'refresh', onSelect: () => checkout() },
    'sep',
    { label: 'Discard unpublished changes', icon: 'undo', danger: true, disabled: !work?.dirty, onSelect: () => discard() },
    { label: meta.archived ? 'Unarchive' : 'Archive', icon: 'archive', onSelect: () => setMeta(d.artifact.id, { archived: !meta.archived }) },
    { label: 'Delete', icon: 'trash', danger: true, onSelect: () => deleteArtifacts([d.artifact.id]) },
  ]);
}

function tabsFor(tags: string[]): [Tab, string, string][] {
  const base: [Tab, string, string][] = [['preview', 'Preview', 'eye'], ['code', 'Code', 'code'], ['comments', 'Comments', 'comment'], ['versions', 'Versions', 'history']];
  if (tags.includes('doc')) return [['doc', 'Doc', 'doc'], ['comments', 'Comments', 'comment'], ['versions', 'Versions', 'history'], ['preview', 'Preview', 'eye'], ['code', 'Code', 'code']];
  if (tags.includes('design')) return [['canvas', 'Canvas', 'palette'], ['preview', 'Preview', 'eye'], ['comments', 'Comments', 'comment'], ['versions', 'Versions', 'history'], ['code', 'Code', 'code']];
  return base;
}
const defaultTab = (tags: string[]) => tabsFor(tags)[0][0];

function tabsNav(d: Details) {
  const changed = d.work?.files.filter((f) => f.status !== 'same').length ?? 0;
  const openComments = ui.commentCounts.get(d.artifact.id);
  const badge = (id: Tab): Child =>
    id === 'code' && changed ? h('span', { class: 'count warn', text: String(changed) })
      : id === 'comments' && openComments ? h('span', { class: 'count', text: String(openComments) }) : null;
  return h('nav', { class: 'tabs', role: 'tablist' }, ...tabsFor(d.artifact.tags).map(([id, label, ic], i) =>
    h('button', { class: `tab ${ui.tab === id ? 'active' : ''}`, role: 'tab', title: `${label} (${i + 1})`, 'aria-selected': ui.tab === id ? 'true' : 'false', onclick: () => switchTab(id) }, icon(ic, 14), h('span', { class: 'tab-label', text: label }), badge(id))));
}

function renderTabs() {
  const bar = $('#tabbar');
  if (bar && ui.details) fill(bar, tabsNav(ui.details));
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
  await kindView?.flush().catch(() => {});
  ui.tab = t;
  ui.picking = false;
  renderTabs();
  renderContent();
}

function renderContent() {
  const content = $('#content');
  if (!content || !ui.details) return;
  content.className = `content tab-${ui.tab}`;
  unmountKindView();
  if (ui.tab !== 'code') {
    editor?.destroy();
    editor = null;
  }
  if (ui.tab !== 'preview' && ui.tab !== 'canvas') previewFrame = null;
  if (ui.tab === 'doc') kindView = mountDoc(content, viewCtx());
  else if (ui.tab === 'canvas') kindView = mountDesign(content, viewCtx());
  else if (ui.tab === 'preview') void renderPreview(content);
  else if (ui.tab === 'code') void renderCode(content);
  else if (ui.tab === 'comments') void renderComments(content);
  else void renderVersions(content);
}

// ================================================================== kind views (Doc, Canvas), share & export

let kindView: MountedView | null = null;
function unmountKindView() {
  kindView?.destroy();
  kindView = null;
}

/** Re-read the artifact's details without rebuilding the open view (header, tabs and list only). */
async function quietRefresh() {
  const id = ui.selectedId;
  if (!id) return;
  try {
    const d = await svc<Details>('GET', `/artifacts/${encodeURIComponent(id)}`);
    if (ui.selectedId !== id) return;
    ui.details = d;
    $('.hdr')?.replaceWith(renderHeader(d));
    renderTabs();
    const item = ui.list.find((i) => i.artifact.id === id);
    if (item) { item.local = Boolean(d.work); item.dirty = Boolean(d.work?.dirty); }
  } catch {}
}

async function buildFor(id: string, inject?: (file: string) => string): Promise<BuiltPreview> {
  const d = ui.details!;
  const e = encodeURIComponent(id);
  if (d.work) {
    const files = d.work.files.filter((f) => f.status !== 'deleted').map((f) => f.path);
    return buildPreview(files, d.work.entryPath, (p) => svcBytes(`/artifacts/${e}/work/file`, { path: p }), inject);
  }
  const v = encodeURIComponent(d.current.version.id);
  return buildPreview(d.current.manifest.entries.map((x) => x.path), d.current.manifest.entryPath, (p) => svcBytes(`/artifacts/${e}/versions/${v}/file`, { path: p }), inject);
}

function viewCtx(): ViewCtx {
  const d = ui.details!;
  const id = d.artifact.id;
  const e = encodeURIComponent(id);
  const cur = () => (ui.details?.artifact.id === id ? ui.details : null);
  // Whether this artifact has a working copy, kept here so a save after switching away still goes to it.
  let local = Boolean(d.work);
  const work = () => local || Boolean(cur()?.work);
  return {
    artifactId: id,
    name: nameOf(d.artifact),
    dark: ui.dark,
    hasWork: work,
    agentBusy: () => ui.selectedId === id && ui.chat.status === 'busy',
    entryPath: () => cur()?.work?.entryPath ?? cur()?.current.manifest.entryPath ?? d.current.manifest.entryPath,
    read: (path) => {
      const c = cur() ?? d;
      return work() ? svcBytes(`/artifacts/${e}/work/file`, { path }) : svcBytes(`/artifacts/${e}/versions/${encodeURIComponent(c.current.version.id)}/file`, { path });
    },
    write: async (path, data) => {
      if (!work()) {
        await svc('POST', `/artifacts/${e}/checkout`, {});
        local = true;
        await quietRefresh();
      }
      await svcPutBytes(`/artifacts/${e}/work/file`, typeof data === 'string' ? new TextEncoder().encode(data) : data, { path });
      await quietRefresh();
    },
    preview: (inject) => buildFor(id, inject),
    sendToAgent: (text, label) => sendChat(text, label),
    comments: {
      list: async () => (await svc<{ items: Thread[] }>('GET', `/artifacts/${e}/comments`)).items,
      post: async (body, anchor, path) => {
        const c = cur() ?? d;
        await svc('POST', `/artifacts/${e}/comments`, { versionId: c.work?.baseVersionId ?? c.artifact.currentVersionId, path: path ?? null, body, anchor });
        void refreshCommentCount();
      },
      setState: async (tid, state) => {
        await svc('PATCH', `/artifacts/${e}/comments/${encodeURIComponent(tid)}`, { state });
        void refreshCommentCount();
      },
      reply: async (tid, body) => { await svc('POST', `/artifacts/${e}/comments/${encodeURIComponent(tid)}/replies`, { body }); },
      replies: async (tid) => (await svc<{ replies: Reply[] }>('GET', `/artifacts/${e}/comments/${encodeURIComponent(tid)}`)).replies ?? [],
    },
    setFrame: (f) => {
      previewFrame = f;
      if (f) syncMarks();
    },
    openUrl: (u) => void host.openUrl(u),
  };
}

async function detailsFor(id: string): Promise<Details> {
  return ui.details?.artifact.id === id ? ui.details : svc<Details>('GET', `/artifacts/${encodeURIComponent(id)}`);
}
const shareLink = (d: Details) => d.links?.artifact ?? d.current.links.review;

async function openShare(id: string) {
  try {
    const d = await detailsFor(id);
    openShareDialog({
      name: nameOf(d.artifact),
      access: d.artifact.accessSetting as AccessSetting,
      link: shareLink(d),
      serverUrl: ui.config.serverUrl,
      onChange: async (next) => {
        const r = await svc<{ warning?: string | null }>('PATCH', `/artifacts/${encodeURIComponent(id)}/access`, { accessSetting: next });
        const item = ui.list.find((i) => i.artifact.id === id);
        if (item) item.artifact.accessSetting = next;
        if (ui.details?.artifact.id === id) {
          ui.details.artifact.accessSetting = next;
          $('.hdr')?.replaceWith(renderHeader(ui.details));
        }
        if (ui.view === 'home') renderGallery();
        return { warning: r?.warning };
      },
    });
  } catch (e) {
    toastError(e);
  }
}

async function copyArtifactLink(id: string) {
  try {
    await host.writeClipboard(shareLink(await detailsFor(id)));
    toastOk('Link copied');
  } catch (e) {
    toastError(e);
  }
}

async function exportZip(id: string) {
  try {
    await saveZip(id);
  } catch (e) {
    toastError(e);
  }
}

async function entryDocument() {
  await kindView?.flush().catch(() => {});
  const c = viewCtx();
  const text = new TextDecoder().decode(await c.read(c.entryPath()));
  return { text, doc: new DOMParser().parseFromString(text, 'text/html') };
}

async function exportAs(format: 'md' | 'word' | 'html' | 'txt' | 'copy-md' | 'standalone') {
  const d = ui.details;
  if (!d) return;
  const name = nameOf(d.artifact);
  try {
    if (format === 'standalone') {
      await kindView?.flush().catch(() => {});
      const built = await buildFor(d.artifact.id, () => '');
      const html = await (await fetch(built.url)).text();
      built.revoke();
      await saveExport(`${slug(name)}.html`, html);
      return;
    }
    const { text, doc } = await entryDocument();
    const root = doc.querySelector('main[data-oc-doc]') ?? doc.body;
    if (format === 'md') await saveExport(`${slug(name)}.md`, htmlToMarkdown(root));
    else if (format === 'copy-md') { await host.writeClipboard(htmlToMarkdown(root)); toastOk('Copied as Markdown'); }
    else if (format === 'txt') await saveExport(`${slug(name)}.txt`, htmlToText(root));
    else if (format === 'html') await saveExport(`${slug(name)}.html`, text);
    else if (format === 'word') await saveExport(`${slug(name)}.doc`, htmlToWord(name, root.innerHTML, DOC_STYLE));
  } catch (e) {
    toastError(e);
  }
}

async function exportPdf() {
  const d = ui.details;
  if (!d) return;
  try {
    await kindView?.flush().catch(() => {});
    if (!d.work) {
      await svc('POST', `/artifacts/${aid()}/checkout`, {});
      await quietRefresh();
    }
    const { url } = await svc<{ url: string }>('GET', `/artifacts/${aid()}/work/preview-url`, undefined, { print: '1' });
    await host.openUrl(url);
    toastOk('Opened with the print dialog. Choose “Save as PDF”.');
  } catch (e) {
    toastError(e);
  }
}

function openExportMenu(anchor: HTMLElement) {
  const d = ui.details;
  if (!d) return;
  const isDoc = d.artifact.tags.includes('doc');
  openMenu(anchor, isDoc ? [
    { label: 'Markdown', icon: 'doc', hint: '.md', onSelect: () => exportAs('md') },
    { label: 'Word', icon: 'doc', hint: '.doc', onSelect: () => exportAs('word') },
    { label: 'PDF', icon: 'file', hint: 'print', onSelect: () => exportPdf() },
    { label: 'HTML', icon: 'code', hint: '.html', onSelect: () => exportAs('html') },
    { label: 'Plain text', icon: 'file', hint: '.txt', onSelect: () => exportAs('txt') },
    'sep',
    { label: 'Copy as Markdown', icon: 'link', onSelect: () => exportAs('copy-md') },
    { label: 'All files', icon: 'download', hint: '.zip', onSelect: () => exportZip(d.artifact.id) },
  ] : [
    { label: 'Standalone HTML', icon: 'code', hint: '.html', onSelect: () => exportAs('standalone') },
    { label: 'PDF', icon: 'file', hint: 'print', onSelect: () => exportPdf() },
    { label: 'All files', icon: 'download', hint: '.zip', onSelect: () => exportZip(d.artifact.id) },
    'sep',
    { label: 'Copy link', icon: 'link', onSelect: () => copyArtifactLink(d.artifact.id) },
  ]);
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
  if (on && ui.tab !== 'preview' && ui.tab !== 'canvas') {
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
        themeCompartment.of(hostEditorTheme(ui.dark)),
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
    kindView?.cancel();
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
  kindView?.cancel();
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
    await kindView?.flush();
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
  const name = `Untitled ${kind ? kind.one.toLowerCase() : 'artifact'}`;
  try {
    const r = await svc('POST', '/artifacts/new', { name, tags: kind ? [kind.id] : [] });
    await loadList();
    await select(r.artifact.id);
    if (kind) {
      ui.agentOpen = true;
      applyAgentVisibility();
      const input = document.getElementById('chat-input') as HTMLTextAreaElement | null;
      if (input) {
        input.value = kind.prompt;
        autoGrow(input);
      }
    }
    // Name it right where it shows: the title is selected, ready to type over.
    requestAnimationFrame(() => renameArtifact(r.artifact.id));
  } catch (e) {
    toastError(e);
  }
}

// ================================================================== agent panel (sidebar chat)

type ChatTool = { name: string; status: string; target: string | null; error?: string };
type ChatPart = { kind: 'text'; text: string } | { kind: 'reasoning'; text: string; done: boolean } | { kind: 'tool'; tool: ChatTool };
type ChatItem =
  | { id: string; role: 'user'; text: string; at: number }
  | { id: string; role: 'assistant'; at: number; model: string; parts: ChatPart[]; error?: string; done: boolean }
  | { id: string; role: 'note'; at: number; text: string };
type FormField = { key: string; type: 'string' | 'number' | 'integer' | 'boolean' | 'multiselect' | 'external'; title: string; description: string | null; required: boolean; options?: { value: string; label: string }[]; custom?: boolean; when?: { key: string; op: 'eq' | 'neq'; value: string | number | boolean }[] };
type Ask =
  | { kind: 'permission'; requestId: string; action: string; resources: string[]; message: string | null; at: number }
  | { kind: 'form'; id: string; title: string; fields: FormField[]; at: number }
  | { kind: 'page'; id: string; title: string; at: number };
type ModelOption = { value: string; label: string; provider: string; source: 'config' | 'recent' };

// A function declaration, so `ui` (created at the top of the file) can call it.
function emptyChat() {
  return { sessionId: null as string | null, status: null as string | null, reply: null as string | null, sending: false, asks: [] as Ask[], model: '', transcript: true };
}
const chatItems = new Map<string, ChatItem[]>();
const modelChoice = new Map<string, string>(); // artifact -> chosen model for the next message ('' = default)
let models: { defaultModel: string; models: ModelOption[] } | null = null;
let preferredModel: string | null = null;
let asksSig = '';

async function loadHistory(id: string) {
  if (preferredModel === null) preferredModel = ((await host.storage.get('model').catch(() => undefined)) as string | undefined) ?? '';
  if (!models) void svc<{ defaultModel: string; models: ModelOption[] }>('GET', '/models').then((m) => { models = m; renderComposerBar(); }).catch(() => {});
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

const SUGGESTIONS: Record<string, string[]> = {
  doc: ['Tighten the writing and cut repetition', 'Add a short summary at the top', 'Turn lists of dates into a table', 'Point out unclear or unsupported claims'],
  design: ['Make the mobile artboard feel calmer', 'Add a dark version of each screen', 'Check contrast and fix low-contrast text', 'Expose colours and spacing as tweaks'],
  other: ['Make it responsive on mobile', 'Improve the visual hierarchy', 'Check accessibility and fix issues', 'Add a dark mode'],
};
const suggestionsFor = (tags: string[]) => SUGGESTIONS[tags.includes('doc') ? 'doc' : tags.includes('design') ? 'design' : 'other'];

const busyNow = () => ui.chat.status === 'busy' || ui.chat.sending;
const statusText = () => ui.chat.sending ? 'Sending…' : ui.chat.status === 'busy' ? 'Working' : ui.chat.status === 'waiting' ? 'Needs your answer' : ui.chat.sessionId ? 'Ready' : 'New conversation';

/** The model the next message uses: the one picked here, else the conversation's, else your last pick, else the default. */
function nextModel() {
  const id = ui.selectedId;
  if (id && modelChoice.has(id)) return modelChoice.get(id)!;
  if (ui.chat.sessionId) return ui.chat.model;
  return preferredModel ?? '';
}
const modelLabel = (value: string) => {
  if (!value) return models?.defaultModel ? `Default · ${shortModel(models.defaultModel)}` : 'Default model';
  return shortModel(value);
};
function shortModel(value: string) {
  const m = models?.models.find((x) => x.value === value);
  return m?.label ?? value.split('/').slice(1).join('/') ?? value;
}
const switching = () => Boolean(ui.chat.sessionId && nextModel() && ui.chat.model && nextModel() !== ui.chat.model);

function renderAgent() {
  const panel = $('#agent');
  if (!panel) return;
  const draft = (document.getElementById('chat-input') as HTMLTextAreaElement | null)?.value ?? '';
  asksSig = '';
  fill(panel,
    h('div', { class: 'agent-head', id: 'agent-head' }),
    h('div', { class: 'chat-thread', id: 'chat-thread' }),
    ui.selectedId ? h('div', { class: 'chat-asks', id: 'chat-asks' }) : null,
    ui.selectedId ? renderComposer(draft) : null);
  renderAgentHead();
  renderChatThread(true);
  renderAsks();
}

function renderAgentHead() {
  const head = $('#agent-head');
  if (!head) return;
  const c = ui.chat;
  fill(head,
    h('span', { class: 'agent-mark big' }, icon('sparkle', 15)),
    h('div', { class: 'agent-title' }, h('strong', { text: 'Agent' }),
      h('span', { class: `agent-status ${busyNow() ? 'busy' : c.status ?? 'none'}`, text: statusText() })),
    h('span', { class: 'grow' }),
    ui.selectedId ? iconButton('plus', 'New conversation', () => forgetChat()) : null,
    c.sessionId ? iconButton('external', 'Open in OpenChamber', () => void host.openSession(c.sessionId!).catch(toastError)) : null,
    iconButton('sidebar', 'Hide the agent (A)', () => toggleAgent(false)));
}

// ---- thread

const TOOL_ICON: Record<string, string> = { read: 'file', write: 'pencil', edit: 'pencil', patch: 'pencil', multiedit: 'pencil', bash: 'code', shell: 'code', glob: 'search', grep: 'search', list: 'folder', webfetch: 'globe', websearch: 'globe', todowrite: 'check', task: 'sparkle' };
const TOOL_VERB: Record<string, [string, string]> = { read: ['Reading', 'Read'], write: ['Writing', 'Wrote'], edit: ['Editing', 'Edited'], patch: ['Editing', 'Edited'], multiedit: ['Editing', 'Edited'], bash: ['Running', 'Ran'], shell: ['Running', 'Ran'], glob: ['Finding files', 'Found files'], grep: ['Searching', 'Searched'], list: ['Listing', 'Listed'], webfetch: ['Fetching', 'Fetched'], websearch: ['Searching the web', 'Searched the web'], todowrite: ['Planning', 'Updated the plan'], task: ['Delegating', 'Delegated'] };

function toolRow(t: ChatTool) {
  const running = t.status === 'running' || t.status === 'streaming';
  const verb = TOOL_VERB[t.name]?.[running ? 0 : 1] ?? t.name;
  return h('div', { class: `tool-row ${t.status}`, title: t.error ?? `${t.name}${t.target ? ` · ${t.target}` : ''}` },
    running ? h('span', { class: 'spinner tiny' }) : icon(t.status === 'error' ? 'x' : TOOL_ICON[t.name] ?? 'box', 13),
    h('span', { class: 'tool-verb', text: verb }),
    t.target ? h('span', { class: 'tool-target ellipsis', text: t.target }) : null);
}

function assistantBlock(parts: ChatPart[], model: string, at: number, error?: string) {
  const body = h('div', { class: 'msg-body' });
  let tools: ChatTool[] = [];
  const flushTools = () => {
    if (!tools.length) return;
    if (tools.length > 3) {
      const errs = tools.filter((t) => t.status === 'error').length;
      body.append(h('details', { class: 'tool-group' },
        h('summary', {}, icon('chevron', 12), `${tools.length} steps`, errs ? h('span', { class: 'err', text: ` · ${errs} failed` }) : null),
        ...tools.map(toolRow)));
    } else body.append(...tools.map(toolRow));
    tools = [];
  };
  for (const p of parts) {
    if (p.kind === 'tool') { tools.push(p.tool); continue; }
    flushTools();
    if (p.kind === 'reasoning') {
      body.append(h('details', { class: 'think' }, h('summary', {}, icon('chevron', 12), p.done ? 'Thought' : 'Thinking…'), h('div', { class: 'think-text', text: p.text })));
    } else body.append(markdown(p.text, (u) => void host.openUrl(u)));
  }
  flushTools();
  if (error) body.append(h('div', { class: 'msg-error' }, icon('x', 13), h('span', { text: error })));
  return h('div', { class: 'msg agent' },
    h('div', { class: 'msg-who' }, h('span', { class: 'agent-mark' }, icon('sparkle', 12)), 'Agent',
      model ? h('span', { class: 'msg-model', text: shortModel(model) }) : null,
      h('span', { class: 'msg-time', text: timeAgo(at) })),
    body);
}

function userBlock(text: string, at: number, local?: ChatMsg) {
  const shown = local?.text || text;
  const long = shown.length > 420;
  const bubble = h('div', { class: `bubble ${long ? 'clamped' : ''}`, text: shown });
  return h('div', { class: 'msg user' },
    local?.notes?.length ? h('div', { class: 'msg-notes' }, ...local.notes.map((n, i) => h('div', { class: 'note' }, h('span', { class: 'pin', text: String(i + 1) }), h('div', {}, h('div', { class: 'note-el mono', text: `<${n.tag}> ${n.label}` }), h('div', { text: n.comment }))))) : null,
    shown ? bubble : null,
    long ? h('button', { class: 'link-btn more-btn', onclick: (e: MouseEvent) => { bubble.classList.toggle('clamped'); (e.currentTarget as HTMLElement).textContent = bubble.classList.contains('clamped') ? 'Show more' : 'Show less'; } }, 'Show more') : null,
    h('div', { class: 'msg-time', text: timeAgo(at) }));
}

function renderChatThread(forceBottom = false) {
  const thread = $('#chat-thread');
  if (!thread) return;
  const nearBottom = forceBottom || thread.scrollHeight - thread.scrollTop - thread.clientHeight < 80;
  const id = ui.selectedId;
  const local = id ? ui.history.get(id) ?? [] : [];
  const items: ChatItem[] = id && ui.chat.transcript ? chatItems.get(id) ?? [] : local.map((m, i) => m.role === 'user'
    ? { id: `l${i}`, role: 'user' as const, text: m.text, at: m.at }
    : { id: `l${i}`, role: 'assistant' as const, at: m.at, model: '', parts: [{ kind: 'text' as const, text: m.text }], done: true });
  const out: Node[] = [];
  if (!id) out.push(h('div', { class: 'chat-empty' }, h('p', { class: 'muted', text: 'Open an artifact to chat about it.' })));
  else if (!items.length && !busyNow()) {
    out.push(h('div', { class: 'chat-empty' },
      h('div', { class: 'hero-icon' }, icon('sparkle', 20)),
      h('h3', { text: 'Change it with the agent' }),
      h('p', { class: 'muted', text: ui.details?.artifact.tags.includes('doc')
        ? 'Ask for a change, or select text in the doc and choose “Ask agent”. Edits land in your working copy; you publish when it reads right.'
        : 'Describe a change, or point at an element (P) to comment on it. The agent edits your working copy; you review and publish.' }),
      h('div', { class: 'suggestions' }, ...suggestionsFor(ui.details?.artifact.tags ?? []).map((s) => h('button', { class: 'suggestion', onclick: () => { const i = document.getElementById('chat-input') as HTMLTextAreaElement | null; if (i) { i.value = s; i.focus(); autoGrow(i); } } }, s)))));
  } else {
    // Consecutive assistant messages read as one reply.
    let group: { parts: ChatPart[]; model: string; at: number; error?: string } | null = null;
    const flush = () => { if (group) out.push(assistantBlock(group.parts, group.model, group.at, group.error)); group = null; };
    for (const it of items) {
      if (it.role === 'assistant') {
        if (!group) group = { parts: [], model: it.model, at: it.at };
        group.parts.push(...it.parts);
        if (it.error) group.error = it.error;
        continue;
      }
      flush();
      if (it.role === 'user') out.push(userBlock(it.text, it.at, local.find((m) => m.role === 'user' && m.sent && it.text.startsWith(m.sent))));
      else out.push(h('div', { class: 'chat-note', text: it.text }));
    }
    flush();
    if (busyNow()) out.push(h('div', { class: 'working' }, h('div', { class: 'typing' }, h('span'), h('span'), h('span')), h('span', { class: 'muted small', text: ui.chat.sending ? 'Sending…' : 'Working on your artifact…' })));
  }
  thread.replaceChildren(...out);
  if (nearBottom) thread.scrollTop = thread.scrollHeight;
}

// ---- the agent's questions and permission requests

function renderAsks() {
  const box = $('#chat-asks');
  if (!box) return;
  const asks = ui.chat.asks ?? [];
  const waitingBlind = ui.chat.status === 'waiting' && !asks.length;
  const sig = JSON.stringify([asks.map((a) => (a.kind === 'permission' ? a.requestId : a.id)), waitingBlind]);
  if (sig === asksSig) return; // keep what the user is typing into a form
  asksSig = sig;
  const cards: Node[] = asks.map((a) => a.kind === 'permission' ? permissionCard(a) : a.kind === 'form' ? formCard(a) : pageCard(a));
  if (waitingBlind) {
    cards.push(h('div', { class: 'ask-card' },
      h('div', { class: 'ask-head' }, icon('comment', 14), h('strong', { text: 'The agent is waiting for you' })),
      h('p', { class: 'muted small', text: 'It asked something before this panel was listening. Reply below, or answer it in OpenChamber.' }),
      h('div', { class: 'ask-actions' }, h('span', { class: 'grow' }), h('button', { class: 'btn small', onclick: () => ui.chat.sessionId && host.openSession(ui.chat.sessionId).catch(toastError) }, 'Open in OpenChamber'))));
  }
  box.replaceChildren(...cards);
  box.hidden = !cards.length;
  if (cards.length) {
    const thread = $('#chat-thread');
    if (thread) thread.scrollTop = thread.scrollHeight;
  }
}

async function answer(body: Record<string, unknown>, card: HTMLElement) {
  card.classList.add('busy');
  card.querySelectorAll('button, input, textarea, select').forEach((el) => ((el as HTMLButtonElement).disabled = true));
  try {
    const r = await svc<{ answered: boolean; settled?: boolean }>('POST', `/artifacts/${aid()}/chat/answer`, body);
    if (r.settled) toastOk('That was already answered elsewhere');
    ui.chat.asks = ui.chat.asks.filter((a) => (a.kind === 'permission' ? a.requestId : a.id) !== (body.requestId ?? body.formId));
    ui.chat.status = 'busy';
    renderAsks();
    renderAgentHead();
    renderChatThread();
    void pollChat();
  } catch (e) {
    card.classList.remove('busy');
    card.querySelectorAll('button, input, textarea, select').forEach((el) => ((el as HTMLButtonElement).disabled = false));
    toastError(e);
  }
}

function permissionCard(a: Extract<Ask, { kind: 'permission' }>) {
  const reason = h('input', { class: 'input', placeholder: 'Tell the agent why (optional)', hidden: true }) as HTMLInputElement;
  const card: HTMLElement = h('div', { class: 'ask-card permission' },
    h('div', { class: 'ask-head' }, icon('lock', 14), h('strong', { text: 'Allow this?' }), h('span', { class: 'grow' }), h('span', { class: 'ask-kind', text: a.action })),
    a.message ? h('p', { class: 'ask-text', text: a.message }) : null,
    a.resources.length ? h('div', { class: 'ask-resources' }, ...a.resources.slice(0, 6).map((r) => h('code', { class: 'ellipsis', title: r, text: r })), a.resources.length > 6 ? h('span', { class: 'muted small', text: `+${a.resources.length - 6} more` }) : null) : null,
    reason,
    h('div', { class: 'ask-actions' },
      h('span', { class: 'grow' }),
      h('button', { class: 'btn small', onclick: () => {
        if (reason.hidden) { reason.hidden = false; reason.focus(); return; }
        void answer({ kind: 'permission', requestId: a.requestId, decision: 'deny', message: reason.value.trim() || undefined }, card);
      } }, 'Deny'),
      h('button', { class: 'btn small primary', onclick: () => void answer({ kind: 'permission', requestId: a.requestId, decision: 'allow' }, card) }, icon('check', 13), 'Allow once')));
  reason.addEventListener('keydown', (e) => { if (e.key === 'Enter') void answer({ kind: 'permission', requestId: a.requestId, decision: 'deny', message: reason.value.trim() || undefined }, card); });
  return card;
}

function formCard(a: Extract<Ask, { kind: 'form' }>) {
  const values: Record<string, string | number | boolean | string[]> = {};
  const rows = new Map<string, HTMLElement>();
  const visible = (f: FormField) => (f.when ?? []).every((w) => (w.op === 'eq' ? values[w.key] === w.value : values[w.key] !== w.value));
  const refresh = () => { for (const f of a.fields) rows.get(f.key)!.hidden = !visible(f); };
  const err = h('div', { class: 'ask-error', hidden: true });
  const fieldEl = (f: FormField): HTMLElement => {
    const label = h('div', { class: 'ask-label' }, h('span', { text: f.title }), f.required ? h('span', { class: 'req', text: '*' }) : null);
    const desc = f.description ? h('div', { class: 'muted small', text: f.description }) : null;
    let control: HTMLElement;
    if (f.type === 'boolean') {
      values[f.key] = false;
      control = h('label', { class: 'check' }, h('input', { type: 'checkbox', class: 'oc-switch', onchange: (e: Event) => { values[f.key] = (e.target as HTMLInputElement).checked; refresh(); } }), h('span', { text: 'Yes' }));
    } else if (f.type === 'multiselect') {
      const picked = new Set<string>();
      values[f.key] = [];
      const sync = () => { values[f.key] = [...picked]; refresh(); };
      const custom = f.custom ? h('input', { class: 'input', placeholder: 'Other…', oninput: (e: Event) => {
        for (const v of [...picked]) if (!f.options?.some((o) => o.value === v)) picked.delete(v);
        const t = (e.target as HTMLInputElement).value.trim();
        if (t) picked.add(t);
        sync();
      } }) : null;
      control = h('div', { class: 'ask-options' },
        ...(f.options ?? []).map((o) => h('button', { class: 'ask-option', 'aria-pressed': 'false', onclick: (e: MouseEvent) => {
          const b = e.currentTarget as HTMLElement;
          if (picked.has(o.value)) picked.delete(o.value); else picked.add(o.value);
          b.setAttribute('aria-pressed', String(picked.has(o.value)));
          sync();
        } }, h('span', { class: 'ask-check' }, icon('check', 11)), h('span', { text: o.label }))),
        custom);
    } else if (f.type === 'external') {
      control = h('div', { class: 'muted small' }, 'This step opens a page only you can complete. ',
        h('button', { class: 'link-btn inline', onclick: () => ui.chat.sessionId && host.openSession(ui.chat.sessionId).catch(toastError) }, 'Open in OpenChamber'));
    } else {
      const num = f.type === 'number' || f.type === 'integer';
      const input = h(num ? 'input' : 'textarea', { class: 'input', rows: 2, type: num ? 'number' : undefined, step: f.type === 'integer' ? '1' : undefined, oninput: (e: Event) => {
        const v = (e.target as HTMLInputElement).value;
        if (num) { if (v === '') delete values[f.key]; else values[f.key] = f.type === 'integer' ? Math.round(Number(v)) : Number(v); } else values[f.key] = v;
        refresh();
      } }) as HTMLInputElement;
      control = input;
    }
    const row = h('div', { class: 'ask-field' }, label, desc, control);
    rows.set(f.key, row);
    return row;
  };
  const card: HTMLElement = h('div', { class: 'ask-card form' },
    h('div', { class: 'ask-head' }, icon('comment', 14), h('strong', { text: a.title || 'The agent has a question' })),
    ...a.fields.map(fieldEl),
    err,
    h('div', { class: 'ask-actions' },
      h('span', { class: 'grow' }),
      h('button', { class: 'btn small ghost', onclick: () => void answer({ kind: 'form', formId: a.id, values: null, message: 'Dismissed from the Library panel' }, card) }, 'Dismiss'),
      h('button', { class: 'btn small primary', onclick: () => {
        const missing = a.fields.filter((f) => visible(f) && f.required && f.type !== 'external' && (values[f.key] === undefined || values[f.key] === '' || (Array.isArray(values[f.key]) && !(values[f.key] as string[]).length)));
        if (missing.length) { err.hidden = false; err.textContent = `Answer: ${missing.map((f) => f.title).join(', ')}`; return; }
        const out: Record<string, string | number | boolean | string[]> = {};
        for (const f of a.fields) if (visible(f) && values[f.key] !== undefined) out[f.key] = values[f.key];
        void answer({ kind: 'form', formId: a.id, values: out }, card);
      } }, icon('send', 13), 'Answer')));
  refresh();
  return card;
}

function pageCard(a: Extract<Ask, { kind: 'page' }>) {
  return h('div', { class: 'ask-card' },
    h('div', { class: 'ask-head' }, icon('comment', 14), h('strong', { text: a.title })),
    h('p', { class: 'muted small', text: 'The agent showed a page to choose on. Type your answer below, or open it in OpenChamber.' }),
    h('div', { class: 'ask-actions' }, h('span', { class: 'grow' }),
      h('button', { class: 'btn small', onclick: () => ui.chat.sessionId && host.openSession(ui.chat.sessionId).catch(toastError) }, 'Open in OpenChamber'),
      h('button', { class: 'btn small primary', onclick: () => (document.getElementById('chat-input') as HTMLTextAreaElement | null)?.focus() }, 'Reply here')));
}

// ---- composer with the model picker

function renderComposer(draft: string) {
  const notes = pending();
  const input = h('textarea', {
    class: 'chat-input', id: 'chat-input', rows: 1,
    placeholder: notes.length ? 'Add a note for the agent (optional)…' : ui.chat.status === 'waiting' ? 'Reply to the agent…' : 'Describe a change…',
    oninput: (ev: Event) => autoGrow(ev.target as HTMLTextAreaElement),
    onkeydown: (ev: KeyboardEvent) => {
      if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
        ev.preventDefault();
        void sendChat((ev.target as HTMLTextAreaElement).value);
      }
    },
  }) as HTMLTextAreaElement;
  input.value = draft;
  requestAnimationFrame(() => autoGrow(input));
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
  return h('div', { class: 'composer' }, notesBox,
    h('div', { class: 'model-note', id: 'model-note', hidden: true }),
    h('div', { class: 'composer-box' }, input, h('div', { class: 'composer-bar', id: 'composer-bar' })),
    h('div', { class: 'composer-hint muted', text: 'Enter to send · Shift+Enter for a new line' }));
}

function renderComposerBar() {
  const bar = $('#composer-bar');
  if (!bar) return;
  const busy = ui.chat.status === 'busy';
  fill(bar,
    h('button', { class: 'link-btn', title: 'Point at an element (P)', onclick: () => setPicking(true) }, icon('target', 14), 'Element'),
    h('button', { class: 'model-btn', title: 'Model', onclick: (e: MouseEvent) => openModelMenu(e.currentTarget as HTMLElement) }, h('span', { class: 'ellipsis', text: modelLabel(nextModel()) }), icon('chevron', 12)),
    h('span', { class: 'grow' }),
    busy ? h('button', { class: 'round-btn', title: 'Stop', onclick: () => svc('POST', `/artifacts/${aid()}/chat-stop`).then(() => pollChat()).catch(toastError) }, icon('stop', 14)) : null,
    h('button', { class: 'round-btn primary', title: 'Send (Enter)', disabled: ui.chat.sending, onclick: () => sendChat((document.getElementById('chat-input') as HTMLTextAreaElement).value) }, icon('send', 15)));
  const note = $('#model-note');
  if (note) {
    note.hidden = !switching();
    note.replaceChildren(icon('sparkle', 12), h('span', { text: `Your next message starts a new conversation with ${shortModel(nextModel())}. Recent messages carry over.` }));
  }
}

function openModelMenu(anchor: HTMLElement) {
  const id = ui.selectedId;
  if (!id) return;
  const current = nextModel();
  const pick = (value: string) => () => {
    modelChoice.set(id, value);
    preferredModel = value;
    void host.storage.set('model', value).catch(() => {});
    renderComposerBar();
  };
  const list = models?.models ?? [];
  const byProvider = new Map<string, ModelOption[]>();
  for (const m of list) byProvider.set(m.provider, [...(byProvider.get(m.provider) ?? []), m]);
  const items: MenuItem[] = [{ label: modelLabel(''), icon: current === '' ? 'check' : undefined, onSelect: pick('') }];
  for (const [provider, ms] of byProvider) {
    items.push('sep', { label: provider, disabled: true, onSelect: () => {} });
    for (const m of ms) items.push({ label: m.label, icon: current === m.value ? 'check' : undefined, hint: m.value === ui.chat.model ? 'in use' : m.source === 'recent' ? 'recent' : undefined, onSelect: pick(m.value) });
  }
  items.push('sep', { label: 'Other model…', icon: 'pencil', onSelect: async () => {
    const v = await textDialog('Use another model', { label: 'Provider and model', placeholder: 'provider/model-id', value: current, hint: 'As OpenCode names it, for example anthropic/claude-sonnet-5-5.', confirmLabel: 'Use model' });
    if (v && v.includes('/')) pick(v.trim())();
    else if (v) toastError(new Error('Write it as provider/model.'));
  } });
  openMenu(anchor, items, 'left');
  // Long lists scroll; open upwards from the composer.
  const menu = document.querySelector('.menu') as HTMLElement | null;
  if (menu) {
    const r = anchor.getBoundingClientRect();
    menu.classList.add('model-menu');
    menu.style.top = '';
    menu.style.bottom = `${window.innerHeight - r.top + 6}px`;
    menu.style.maxHeight = `${Math.max(200, r.top - 24)}px`;
  }
}

function autoGrow(t: HTMLTextAreaElement) {
  t.style.height = 'auto';
  t.style.height = `${Math.min(180, t.scrollHeight)}px`;
}

function refreshAgentToggle() {
  const b = $('#agent-toggle');
  if (!b) return;
  b.replaceChildren(icon('sidebar', 16), pending().length ? h('span', { class: 'badge-dot', text: String(pending().length) }) : '');
}

async function sendChat(text: string, label?: string) {
  if (!ui.selectedId) return;
  const id = ui.selectedId;
  const notes = pending();
  if (!text.trim() && notes.length === 0) return;
  if (!ui.agentOpen) toggleAgent(true);
  const message = [notes.length ? annotationsPrompt(notes) : '', text.trim()].filter(Boolean).join('\n\n');
  ui.chat.sending = true;
  pushHistory(id, {
    role: 'user', at: Date.now(), text: label ?? text.trim(), sent: message.slice(0, 160),
    notes: notes.map((a) => ({ tag: a.tag, label: a.text ? a.text.slice(0, 48) : a.selector, comment: a.comment })),
  });
  // Show the message straight away; the transcript catches up.
  if (ui.chat.transcript) chatItems.set(id, [...(chatItems.get(id) ?? []), { id: `tmp${Date.now()}`, role: 'user', text: message, at: Date.now() }]);
  ui.annotations.delete(id);
  syncMarks();
  refreshAgentToggle();
  const input = document.getElementById('chat-input') as HTMLTextAreaElement | null;
  if (input) { input.value = ''; autoGrow(input); }
  if (notes.length) renderAgent(); else { renderAgentHead(); renderChatThread(true); renderComposerBar(); }
  renderList();
  try {
    if (!ui.details?.work) {
      await svc('POST', `/artifacts/${aid()}/checkout`, {});
      await quietRefresh();
    }
    const model = modelChoice.has(id) ? modelChoice.get(id) : ui.chat.sessionId ? undefined : preferredModel ?? '';
    const r = await svc<{ sessionId: string; started: boolean; switched?: boolean }>('POST', `/artifacts/${encodeURIComponent(id)}/chat`, { text: message, projectId: ui.config.projectId || undefined, model });
    if (ui.selectedId === id) {
      if (r.started) chatItems.set(id, [{ id: `tmp${Date.now()}`, role: 'user', text: message, at: Date.now() }]);
      ui.chat.sessionId = r.sessionId;
      ui.chat.status = 'busy';
      ui.chat.asks = [];
      if (r.started) ui.chat.model = model ?? '';
      modelChoice.delete(id);
    }
    if (notes.length && ui.saveToServer) void saveAnnotationsAsComments(notes);
  } catch (e) {
    toastError(e);
    if (notes.length) ui.annotations.set(id, notes);
  } finally {
    ui.chat.sending = false;
    if (ui.selectedId === id) { renderAgentHead(); renderChatThread(); renderAsks(); renderComposerBar(); }
    refreshAgentToggle();
    renderList();
    void pollChat();
  }
}

async function forgetChat() {
  if (!ui.chat.sessionId && !(ui.history.get(ui.selectedId!) ?? []).length) return;
  if (!(await confirmDialog('Start a new conversation?', 'The next message starts a fresh agent session. The old one stays in your session list in OpenChamber.', 'Start new'))) return;
  await svc('DELETE', `/artifacts/${aid()}/chat`).catch(toastError);
  ui.chat = emptyChat();
  chatItems.delete(ui.selectedId!);
  ui.history.set(ui.selectedId!, []);
  void host.storage.delete(`chat:${ui.selectedId}`).catch(() => {});
  renderAgent();
}

let lastItemsSig = '';
let pollGen = 0;
async function pollChat(initial = false) {
  if (chatTimer) clearTimeout(chatTimer);
  chatTimer = null;
  const id = ui.selectedId;
  if (!id) return;
  // Only the newest poll schedules the next one, so loops never pile up.
  const gen = ++pollGen;
  try {
    const prev = ui.chat.status;
    const s = await svc<{ sessionId: string | null; status: string | null; reply: string | null; asks: Ask[]; model: string; transcript: boolean }>('GET', `/artifacts/${encodeURIComponent(id)}/chat`);
    if (ui.selectedId !== id) return;
    const headChanged = s.status !== ui.chat.status || s.sessionId !== ui.chat.sessionId || s.model !== ui.chat.model;
    ui.chat = { ...ui.chat, ...s, asks: s.asks ?? [] };
    let threadChanged = false;
    if (s.transcript && s.sessionId && (initial || busyNow() || headChanged || prev !== s.status || !chatItems.has(id))) {
      const r = await svc<{ items: ChatItem[] }>('GET', `/artifacts/${encodeURIComponent(id)}/chat/messages`).catch(() => null);
      if (r && ui.selectedId === id) {
        const sig = JSON.stringify(r.items);
        threadChanged = sig !== lastItemsSig || initial;
        lastItemsSig = sig;
        chatItems.set(id, r.items);
      }
    } else if (!s.transcript) {
      // Without transcript access: keep the last reply in local history.
      const msgs = ui.history.get(id) ?? [];
      const lastAgent = [...msgs].reverse().find((m) => m.role === 'agent');
      if (s.reply && s.status !== 'busy' && s.reply !== lastAgent?.text) {
        const lastUser = [...msgs].reverse().find((m) => m.role === 'user');
        if (!initial || msgs.length === 0 || (lastUser && (!lastAgent || lastUser.at > lastAgent.at))) {
          pushHistory(id, { role: 'agent', text: s.reply, at: Date.now() });
          threadChanged = true;
        }
      }
    }
    if (headChanged) { renderAgentHead(); renderComposerBar(); renderList(); }
    if (headChanged || threadChanged) renderChatThread(initial);
    renderAsks();
    if (!initial && prev === 'busy' && s.status !== 'busy') {
      if (ui.editorDirty) toastOk('The agent finished. Save or reopen the file to see its changes.');
      else await refreshDetails();
    }
  } catch {
    /* keep polling quietly */
  }
  if (gen !== pollGen || ui.selectedId !== id) return;
  kindView?.setAgentBusy?.(ui.chat.status === 'busy');
  const delay = ui.chat.status === 'busy' || ui.chat.sending ? 1500 : ui.chat.status === 'waiting' ? 4000 : 10000;
  chatTimer = window.setTimeout(() => void pollChat(), delay);
}

// The service tells open pages when the agent asks something or finishes a turn.
host.onServiceEvent((ev) => {
  if (ev.topic !== 'chat') return;
  const d = ev.data as { artifactId?: string | null } | null;
  if (ui.selectedId && (!d?.artifactId || d.artifactId === ui.selectedId)) void pollChat();
});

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
      ($('#search') as HTMLInputElement | null)?.focus();
    } else if (e.key === 'Escape' && ui.selecting) {
      setSelecting(false);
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
  } else if (/^[1-5]$/.test(e.key) && ui.details) {
    const t = tabsFor(ui.details.artifact.tags)[Number(e.key) - 1];
    if (t) void switchTab(t[0]);
  }
});
