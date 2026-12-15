// Development stand-in for `@openchamber/sdk` so the page can run outside OpenChamber
// (headless screenshots, quick UI iteration). It fakes the host and the local service.
export class HostRequestError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

const params = new URLSearchParams(location.search);
const mode = (params.get('mode') ?? 'dark') as 'dark' | 'light';
const empty = params.has('empty');
const unconfigured = params.has('unconfigured');

// Mirrors themes/claude-desktop-dark.json as the host would hand it over.
const dark = {
  background: '#1f1f1e', elevated: '#2a2a28', foreground: '#f5f4ef', muted: '#97958c', subtle: '#262624', border: '#33322f',
  hover: '#2a2a28', selection: '#3a3936', focus: '#d97757', primary: '#d97757', mutedSurface: '#191918', elevatedForeground: '#f5f4ef',
  active: '#30302d', selectionForeground: '#fff', primaryForeground: '#ffffff', primaryText: '#e08a6d', successText: '#7fb069',
  warningText: '#d4a03a', errorText: '#e5604f', infoText: '#6aa6e8', success: '#7fb069', warning: '#d4a03a', error: '#e5604f', info: '#3886e5',
  font: 'Inter, system-ui, sans-serif', fontSize: '0.875rem', mono: '"JetBrains Mono", ui-monospace, monospace', radius: '8px',
};
const light = {
  ...dark, background: '#fbfaf8', elevated: '#ffffff', foreground: '#1f1b18', muted: '#6f6862', subtle: '#f1efea', border: '#e6e1dc', hover: '#f1eeea',
  selection: '#efe3cf', mutedSurface: '#f5f2ee', elevatedForeground: '#1f1b18', active: '#ebe6e0', primary: '#a8742a', primaryText: '#8a5c1c',
  primaryForeground: '#fff', successText: '#2f7a2b', warningText: '#946200', errorText: '#b33a30', infoText: '#2b65a3', focus: '#a8742a',
};

const now = Date.now();
const iso = (minsAgo: number) => new Date(now - minsAgo * 60000).toISOString();
const page = (title: string, accent: string, body: string) => `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="styles.css"><title>${title}</title></head><body style="--accent:${accent}">${body}</body></html>`;
const css = `body{font-family:system-ui,sans-serif;margin:0;color:#1d1d1f;background:#f6f5f2}header{background:var(--accent);color:#fff;padding:48px 56px}header h1{margin:0 0 8px;font-size:34px}header p{margin:0;opacity:.85}main{padding:32px 56px;display:grid;grid-template-columns:repeat(3,1fr);gap:20px}.card{background:#fff;border-radius:12px;padding:20px;box-shadow:0 1px 3px rgba(0,0,0,.08)}.card h3{margin:0 0 6px}.card p{margin:0;color:#666;font-size:14px}button{background:var(--accent);color:#fff;border:0;border-radius:8px;padding:10px 16px;font-weight:600}`;
const cards = (items: string[]) => `<main>${items.map((t, i) => `<div class="card"><h3>${t}</h3><p>Short description of ${t.toLowerCase()} for the plan.</p>${i === 0 ? '<p style="margin-top:12px"><button>Get started</button></p>' : ''}</div>`).join('')}</main>`;

import { docTemplate, designTemplate } from '../src/service/templates';
type MockArtifact = { id: string; project?: string; name: string; tags: string[]; created: number; versions: number; comments: number; files: Record<string, string>; local: boolean; dirty: boolean; access?: string };
const docHtml = docTemplate('Pocket 2.0 product brief').replace(/<section data-tab="Overview">[\s\S]*?<\/section>/, `<section data-tab="Overview">
      <h1>Pocket 2.0 product brief</h1>
      <p>Pocket helps people understand their money by <strong>narrating what happens</strong> as it happens. Version 2.0 focuses on shared budgets for households and a calmer, more readable timeline.</p>
      <h2>Goals</h2>
      <ul><li>Let two people share one budget without sharing every account.</li><li>Cut the time to answer “where did it go?” to under ten seconds.</li><li>Ship to the beta group by the end of February.</li></ul>
      <h2>What we are not doing</h2>
      <p>No investment tracking and no bill payments in this release. Both come up often in interviews, but they would double the scope.</p>
      <blockquote>“I don’t want a spreadsheet. I want someone to tell me what changed.” — beta user</blockquote>
      <h2>Milestones</h2>
      <table><tr><th>Milestone</th><th>Owner</th><th>Date</th></tr><tr><td>Shared budgets alpha</td><td>Priya</td><td>Jan 15</td></tr><tr><td>Timeline redesign</td><td>Dishit</td><td>Feb 1</td></tr><tr><td>Beta</td><td>Team</td><td>Feb 28</td></tr></table>
    </section>
    <section data-tab="Research">
      <h1>Research notes</h1>
      <p>Twelve interviews in November. Most people check their balance daily but only review spending monthly.</p>
    </section>
    <section data-tab="Open questions">
      <h1>Open questions</h1>
      <p>Do shared budgets need their own notifications, or do they follow each person’s settings?</p>
    </section>`);
const designHtml = designTemplate('Pocket onboarding');
const artifacts: MockArtifact[] = empty ? [] : [
  { id: 'art_1', name: 'Q1 Launch Plan', tags: ['plan', 'marketing'], created: 42, versions: 4, comments: 3, local: true, dirty: true,
    files: { 'index.html': page('Q1 Launch Plan', '#2f6fde', `<header><h1>Q1 Launch Plan</h1><p>Milestones, owners and the rollout checklist.</p></header>` + cards(['Positioning', 'Pricing', 'Channels', 'Timeline', 'Risks', 'Metrics'])), 'styles.css': css } },
  { id: 'art_8', name: 'Pocket 2.0 product brief', tags: ['doc'], created: 18, versions: 3, comments: 2, local: true, dirty: false, files: { 'index.html': docHtml } },
  { id: 'art_2', name: 'Onboarding flow — mobile mockups', tags: ['design'], created: 60 * 5, versions: 2, comments: 1, local: true, dirty: false, files: { 'index.html': designHtml } },
  { id: 'art_3', access: 'public_link', name: 'Incident review: API latency', tags: ['doc', 'postmortem'], created: 60 * 26, versions: 1, comments: 7, local: false, dirty: false,
    files: { 'index.html': page('Incident review', '#c2410c', `<header><h1>Incident review</h1><p>p99 latency regression on Dec 9.</p></header>` + cards(['Timeline', 'Root cause', 'Fix', 'Follow-ups'])), 'styles.css': css } },
  { id: 'art_5', project: 'prj_pocket', name: 'Pocket — money that narrates itself', tags: ['design'], created: 60 * 24 * 2, versions: 3, comments: 0, local: false, dirty: false,
    files: { 'index.html': page('Pocket', '#111827', `<header><h1>Money that narrates itself.</h1><p>Personal finance, explained as it happens.</p></header>` + cards(['Overview', 'Accounts', 'Insights'])), 'styles.css': css } },
  { id: 'art_6', project: 'prj_pocket', name: 'Pocket 2.0 slides', tags: ['slides'], created: 60 * 24 * 2 + 30, versions: 1, comments: 0, local: false, dirty: false,
    files: { 'index.html': page('Pocket 2.0', '#be185d', `<header><h1>Pocket 2.0</h1><p>Roadmap review.</p></header>` + cards(['Why', 'What', 'When'])), 'styles.css': css } },
  { id: 'art_7', project: 'prj_news', name: 'News digest dashboard', tags: ['data'], created: 60 * 24 * 6, versions: 5, comments: 2, local: false, dirty: false,
    files: { 'index.html': page('News', '#9e1c2b', `<header><h1>News digest</h1><p>Stories by source and topic.</p></header>` + cards(['Sources', 'Topics', 'Trends', 'Alerts', 'Archive', 'Settings'])), 'styles.css': css } },
  { id: 'art_4', access: 'restricted', name: 'Pricing page prototype', tags: ['prototype', 'web'], created: 60 * 24 * 3, versions: 9, comments: 1, local: false, dirty: false,
    files: { 'index.html': page('Pricing', '#0f766e', `<header><h1>Simple pricing</h1><p>Three plans, no surprises.</p></header>` + cards(['Starter', 'Team', 'Enterprise'])), 'styles.css': css } },
];
const chats: Record<string, { status: string; reply: string | null }> = {
  art_1: { status: 'idle', reply: 'Done. I made the header sticky and tightened the card grid:\n\n- `header` is now `position: sticky; top: 0`\n- Cards use a 3-column grid that falls back to 1 column under 700px\n- The primary button uses the accent colour\n\nThe preview should show the changes.' },
};
const threads = [
  { id: 't1', body: 'The timeline card should list the actual dates, not just phases.', state: 'open', path: 'index.html', versionId: 'ver_art_1_4', createdAt: iso(30), replyCount: 1, author: { displayName: 'Dishit', principalKind: 'human' }, anchor: { selector: 'main > div:nth-of-type(4) > h3', tag: 'h3', text: 'Timeline' } },
  { id: 't2', body: 'Can we make the accent a bit less saturated?', state: 'open', path: null, versionId: 'ver_art_1_3', createdAt: iso(200), replyCount: 0, author: { displayName: 'Priya', principalKind: 'human' } },
  { id: 't3', body: 'Typo in the pricing card.', state: 'resolved', path: 'index.html', versionId: 'ver_art_1_2', createdAt: iso(3000), replyCount: 0, author: { displayName: 'Dishit', principalKind: 'human' } },
];

const docThreads = [
  { id: 'd1', body: 'Can we say what “calmer” means here? Fewer notifications?', state: 'open', path: 'index.html', versionId: 'ver_art_8_3', createdAt: iso(25), replyCount: 0, author: { displayName: 'Priya', principalKind: 'human' }, anchor: { kind: 'text', tab: 'Overview', quote: 'a calmer, more readable timeline', prefix: 'households and ' } },
  { id: 'd2', body: 'Feb 28 is tight with the holidays. Push to Mar 7?', state: 'open', path: 'index.html', versionId: 'ver_art_8_3', createdAt: iso(90), replyCount: 1, author: { displayName: 'Dishit', principalKind: 'human' }, anchor: { kind: 'text', tab: 'Overview', quote: 'Ship to the beta group by the end of February.' } },
];
const designThreads = [
  { id: 'g1', body: 'Button feels heavy on mobile; try the outline style.', state: 'open', path: 'index.html', versionId: 'ver_art_2_2', createdAt: iso(40), replyCount: 0, author: { displayName: 'Priya', principalKind: 'human' }, anchor: { kind: 'element', selector: 'body > main > section:nth-of-type(1) > div > button', tag: 'button', text: 'Get started' } },
];
const meta: Record<string, Record<string, unknown>> = { art_4: { pinned: true } };
const askMode = params.get('ask');
const transcriptFor: Record<string, unknown[]> = {
  art_8: [
    { id: 'm1', role: 'user', at: now - 9 * 60000, text: 'Tighten the Goals section and turn the milestones into a table with owners.' },
    { id: 'm2', role: 'assistant', at: now - 9 * 60000 + 4000, model: 'llamacpp/qwen4-35b-a3b', done: true, parts: [
      { kind: 'reasoning', text: 'The goals list has three items; the third is a date, which belongs in milestones.', done: true },
      { kind: 'tool', tool: { name: 'read', status: 'completed', target: 'index.html' } },
      { kind: 'tool', tool: { name: 'edit', status: 'completed', target: 'index.html' } },
      { kind: 'text', text: 'Done. I made two changes:\n\n- **Goals** now has two short items; the date moved to Milestones.\n- **Milestones** is a table with *Milestone*, *Owner* and *Date* columns.' },
    ] },
    { id: 'm3', role: 'user', at: now - 2 * 60000, text: 'Can you also check the research tab for anything outdated?' },
    { id: 'm4', role: 'assistant', at: now - 2 * 60000 + 3000, model: 'llamacpp/qwen4-35b-a3b', done: false, parts: [
      { kind: 'tool', tool: { name: 'read', status: 'completed', target: 'index.html' } },
      { kind: 'text', text: 'The research notes cite November interviews. Before I rewrite anything, one question.' },
    ] },
  ],
};
const askList = askMode === 'form'
  ? [{ kind: 'form', id: 'f1', title: 'How should I handle the outdated notes?', at: now, fields: [
      { key: 'action', type: 'multiselect', title: 'What should I do?', description: null, required: true, custom: true, options: [{ value: 'mark', label: 'Mark them as outdated' }, { value: 'rewrite', label: 'Rewrite with current numbers' }, { value: 'remove', label: 'Remove them' }] },
      { key: 'note', type: 'string', title: 'Anything else?', description: 'Optional', required: false },
    ] }]
  : askMode === 'permission'
    ? [{ kind: 'permission', requestId: 'p1', action: 'bash', resources: ['npx prettier --write index.html'], message: 'Format the document after editing', at: now }]
    : [];
const enc = new TextEncoder();
const find = (id: string) => artifacts.find((a) => a.id === id)!;
const details = (a: MockArtifact) => ({
  artifact: { id: a.id, name: a.name, currentVersionId: `ver_${a.id}_${a.versions}`, projectId: a.project ?? 'prj_default', tags: a.tags, createdAt: iso(a.created), accessSetting: a.access ?? 'account_required' },
  meta: meta[a.id] ?? {},
  current: { manifest: { entryPath: 'index.html', entries: Object.keys(a.files).map((p) => ({ path: p, mediaType: 'text/html', size: a.files[p].length, sha256: 'x' })) }, version: { id: `ver_${a.id}_${a.versions}`, number: a.versions, createdAt: iso(a.created) }, links: { review: 'https://example.com/review' } },
  links: { artifact: 'https://example.com' },
  work: a.local ? { dir: `/home/you/Artifacts/${a.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, baseVersionId: `ver_${a.id}_${a.versions}`, baseVersionNumber: a.versions, entryPath: 'index.html', dirty: a.dirty, files: Object.keys(a.files).map((p, i) => ({ path: p, size: a.files[p].length, status: a.dirty && i === 0 ? 'modified' : 'same' })) } : null,
  sessionId: chats[a.id] ? `ses_${a.id}` : null,
});

function route(method: string, path: string, query: Record<string, string>, body: any, bytes?: Uint8Array): unknown {
  const parts = path.split('/').filter(Boolean);
  const [r, id, b, c, d] = parts;
  if (r === 'config') return method === 'GET' ? { serverUrl: 'https://artifacts.example.com', hasKey: !unconfigured, workspaceDir: '~/Artifacts', projectId: '' } : { saved: true };
  if (r === 'session') return { principal: 'you' };
  if (r === 'projects') return { projects: [{ id: 'prj_default', name: 'Default' }, { id: 'prj_pocket', name: 'Pocket' }, { id: 'prj_news', name: 'News' }] };
  if (r === 'models') return { defaultModel: 'llamacpp/qwen4-35b-a3b', models: [
    { value: 'llamacpp/qwen4-35b-a3b', label: 'Qwen4 35B-A3B', provider: 'AREA51', source: 'config' },
    { value: 'llamacpp/qwen3.8-27b', label: 'Qwen 3.8 27B', provider: 'AREA51', source: 'config' },
    { value: 'llamacpp/inkling-2-mini', label: 'Inkling 2 Mini', provider: 'AREA51', source: 'config' },
    { value: 'openrouter/deepseek-v4', label: 'deepseek-v4', provider: 'openrouter', source: 'recent' },
  ] };
  if (r === 'downloads') return { path: `/home/you/Downloads/${query.name}` };
  if (r === 'artifacts' && !id) {
    const q = (query.search ?? '').toLowerCase();
    return { artifacts: artifacts.filter((a) => a.name.toLowerCase().includes(q)).map((a) => ({ artifact: details(a).artifact, commentCount: a.comments, versionCount: a.versions, local: a.local, dirty: a.dirty, meta: meta[a.id] ?? {} })), nextCursor: null };
  }
  const a = find(id);
  if (!b && method === 'DELETE') { artifacts.splice(artifacts.indexOf(a), 1); return {}; }
  if (!b) return details(a);
  if (b === 'meta') { meta[a.id] = { ...(meta[a.id] ?? {}), ...body }; delete meta[a.id].opened; return meta[a.id]; }
  if (b === 'access') { a.access = body.accessSetting; return { warning: body.accessSetting === 'public_link' ? null : 'New public requests are blocked. Copies already downloaded or cached outside Artifact Server cannot be recalled.' }; }
  if (b === 'export') return { path: '/home/you/Downloads/export.zip' };
  if (b === 'work' && c === 'file' && method === 'PUT') { a.files[query.path] = new TextDecoder().decode(bytes); a.local = true; a.dirty = true; return { written: true }; }
  if (b === 'checkout') { a.local = true; return {}; }
  if (b === 'versions' && !c) return { versions: Array.from({ length: a.versions }, (_, i) => ({ version: { id: `ver_${a.id}_${a.versions - i}`, number: a.versions - i, createdAt: iso(a.created + i * 300), publisherPrincipalId: i % 2 ? 'service:key_agent' : 'user:dishit' }, links: { review: 'https://example.com' } })) };
  if (b === 'versions' && c && !d) return { manifest: details(a).current.manifest };
  if (b === 'versions' && d === 'file') return enc.encode(a.files[query.path]);
  if (b === 'work' && c === 'file') return enc.encode(a.files[query.path] ?? '');
  if (b === 'comments' && !c && method === 'POST') return {};
  if (b === 'comments' && !c) return { items: a.id === 'art_1' ? threads : a.id === 'art_8' ? docThreads : a.id === 'art_2' ? designThreads : [] };
  if (b === 'comments' && c) return { replies: [{ id: 'r1', body: 'Agreed — will add Jan 15 / Feb 1 / Mar 3.', createdAt: iso(20), author: { displayName: 'Agent' } }] };
  if (b === 'chat' && c === 'messages') return { items: transcriptFor[a.id] ?? [] };
  if (b === 'chat' && c === 'answer') return { answered: true };
  if (b === 'chat' && transcriptFor[a.id]) return method === 'GET' ? { sessionId: `ses_${a.id}`, status: askList.length ? 'waiting' : params.has('busy') ? 'busy' : 'idle', reply: null, asks: askList, model: 'llamacpp/qwen4-35b-a3b', transcript: true } : { sessionId: `ses_${a.id}`, started: false };
  if (b === 'chat') return method === 'GET' ? { sessionId: chats[a.id] ? `ses_${a.id}` : null, ...(chats[a.id] ?? { status: null, reply: null }), asks: [], model: '', transcript: false } : { sessionId: `ses_${a.id}`, started: false };
  return {};
}

export function connectHost() {
  const storage = new Map<string, unknown>();
  const ctx = { theme: { mode, tokens: mode === 'dark' ? dark : light }, surface: 'page', features: { serviceBytes: true } };
  return {
    onReady: (l: (c: unknown) => void) => (setTimeout(() => l(ctx), 0), () => {}),
    serviceRequest: async (req: { method: string; path: string; query?: Record<string, string>; body?: string; responseType?: string; bytes?: Uint8Array }) => {
      await new Promise((r) => setTimeout(r, 30));
      const out = route(req.method, req.path, req.query ?? {}, req.body ? JSON.parse(req.body) : null, req.bytes);
      if (req.responseType === 'bytes') return { status: 200, bytes: out as Uint8Array };
      return { status: 200, body: JSON.stringify(out) };
    },
    onServiceEvent: () => () => {},
    toast: async (t: { message: string }) => console.log('toast', t.message),
    openUrl: async () => {},
    writeClipboard: async () => {},
    openSession: async () => {},
    listProjects: async () => ({ kind: 'projects', state: 'ready', projects: [{ id: 'p1', name: 'Artifacts', directory: '/home/you/Artifacts' }] }),
    storage: {
      get: async (k: string) => storage.get(k),
      set: async (k: string, v: unknown) => void storage.set(k, v),
      delete: async (k: string) => void storage.delete(k),
      keys: async () => [...storage.keys()],
    },
  };
}
