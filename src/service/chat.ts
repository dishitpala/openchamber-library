// Agent chat for the sidebar: transcript, model list, and the agent's questions and permissions.
// Reads OpenCode through the read-only connection OpenChamber gives an approved `opencode` service,
// and hears asks through `contributes.sessionEvents`.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { readSessionEventRequest, type ServiceFormValues } from '@openchamber/sdk';

// ------------------------------------------------------------------ OpenCode reads

const OC_URL = process.env.OPENCHAMBER_OPENCODE_URL ?? '';
const TOKEN = process.env.OPENCHAMBER_SERVICE_TOKEN ?? '';

export const canReadOpenCode = () => Boolean(OC_URL && TOKEN);

export async function ocGet(path: string, query?: Record<string, string>): Promise<any> {
  if (!canReadOpenCode()) throw Object.assign(new Error('OpenCode access is not approved for this extension.'), { status: 503 });
  const url = new URL(OC_URL.replace(/\/+$/, '') + path);
  for (const [k, v] of Object.entries(query ?? {})) url.searchParams.set(k, v);
  const res = await fetch(url, { headers: { authorization: `Bearer ${TOKEN}`, accept: 'application/json' }, redirect: 'manual' });
  if (!res.ok) throw Object.assign(new Error(`OpenCode answered ${res.status}`), { status: res.status });
  return res.json();
}

type ModelRef = { id: string; providerID: string; variant?: string };
export const modelKey = (m?: ModelRef | null) => (m?.providerID && m.id ? `${m.providerID}/${m.id}` : '');

/** The model a session last used, or '' when unknown. */
export async function sessionModel(sessionId: string): Promise<string> {
  try {
    const r = await ocGet(`/api/session/${encodeURIComponent(sessionId)}`);
    const info = r?.data ?? r;
    if (info?.model) return modelKey(info.model);
  } catch {}
  try {
    const r = await ocGet(`/api/session/${encodeURIComponent(sessionId)}/message`, { type: 'assistant', order: 'desc', limit: '1' });
    return modelKey(r?.data?.[0]?.model);
  } catch {}
  return '';
}

// ------------------------------------------------------------------ transcript

export type ChatTool = { name: string; status: string; target: string | null; error?: string };
export type ChatItem =
  | { id: string; role: 'user'; text: string; at: number }
  | { id: string; role: 'assistant'; at: number; model: string; parts: ({ kind: 'text'; text: string } | { kind: 'reasoning'; text: string; done: boolean } | { kind: 'tool'; tool: ChatTool })[]; error?: string; done: boolean }
  | { id: string; role: 'note'; at: number; text: string };

const PREAMBLE_END = '\n\nRequest:\n';

function toolTarget(input: Record<string, unknown> | string | undefined) {
  if (!input || typeof input === 'string') return null;
  const v = input.filePath ?? input.path ?? input.file ?? input.pattern ?? input.url ?? input.query ?? input.description;
  if (typeof v !== 'string') return null;
  return v.replace(/^.*\/(?=[^/]+\/[^/]+$)/, '').slice(0, 120);
}

const ms = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) || 0 : 0);

export async function transcript(sessionId: string): Promise<ChatItem[]> {
  const items: ChatItem[] = [];
  let cursor: string | undefined;
  const raw: any[] = [];
  // Newest first, so a long conversation still shows its latest turns; at most 400 messages.
  for (let page = 0; page < 2; page++) {
    const r = await ocGet(`/api/session/${encodeURIComponent(sessionId)}/message`, { limit: '200', order: 'desc', ...(cursor ? { cursor } : {}) });
    raw.push(...(r?.data ?? []));
    cursor = r?.cursor?.next;
    if (!cursor || !(r?.data ?? []).length) break;
  }
  raw.reverse();
  for (const m of raw) {
    const at = ms(m.time?.created);
    if (m.type === 'user') {
      let text = String(m.text ?? '');
      const cut = text.indexOf(PREAMBLE_END);
      if (cut >= 0 && text.startsWith('You are helping edit the artifact')) text = text.slice(cut + PREAMBLE_END.length);
      items.push({ id: m.id, role: 'user', text, at });
    } else if (m.type === 'assistant') {
      const parts: Extract<ChatItem, { role: 'assistant' }>['parts'] = [];
      for (const c of m.content ?? []) {
        if (c.type === 'text' && c.text?.trim()) parts.push({ kind: 'text', text: c.text });
        else if (c.type === 'reasoning' && c.text?.trim()) parts.push({ kind: 'reasoning', text: c.text, done: Boolean(c.time?.completed) || Boolean(m.time?.completed) });
        else if (c.type === 'tool') {
          parts.push({ kind: 'tool', tool: { name: String(c.name), status: String(c.state?.status ?? 'running'), target: toolTarget(c.state?.input), ...(c.state?.status === 'error' ? { error: String(c.state?.error?.message ?? 'failed').slice(0, 300) } : {}) } });
        }
      }
      items.push({ id: m.id, role: 'assistant', at, model: modelKey(m.model), parts, done: Boolean(m.time?.completed), ...(m.error ? { error: String(m.error.message ?? m.error.type ?? 'Error').slice(0, 500) } : {}) });
    } else if (m.type === 'model-switched') {
      items.push({ id: m.id, role: 'note', at, text: `Model: ${modelKey(m.model)}` });
    } else if (m.type === 'compaction' && m.status === 'completed') {
      items.push({ id: m.id, role: 'note', at, text: 'Earlier messages were summarised to save space' });
    }
  }
  return items;
}

/** The last few exchanges as plain text, to carry into a new session when the model changes. */
export function carryOver(items: ChatItem[], max = 8) {
  const lines: string[] = [];
  for (const it of items.slice(-max)) {
    if (it.role === 'user') lines.push(`User: ${it.text.slice(0, 1500)}`);
    else if (it.role === 'assistant') {
      const text = it.parts.filter((p) => p.kind === 'text').map((p) => (p as { text: string }).text).join('\n').trim();
      if (text) lines.push(`Assistant: ${text.slice(0, 1500)}`);
    }
  }
  return lines.join('\n\n');
}

// ------------------------------------------------------------------ models

export type ModelOption = { value: string; label: string; provider: string; source: 'config' | 'recent' };

/** JSONC to JSON: drops comments and trailing commas, leaving string contents alone. */
export function stripJsonc(text: string) {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? text.length : end + 1;
    } else if (c === ',') {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) j++;
      if (text[j] !== '}' && text[j] !== ']') out += c;
    } else out += c;
  }
  return out;
}

async function readOpenCodeConfig(): Promise<any> {
  const dir = join(homedir(), '.config', 'opencode');
  for (const f of ['opencode.jsonc', 'opencode.json', 'config.json']) {
    const text = await readFile(join(dir, f), 'utf8').catch(() => null);
    if (!text) continue;
    try { return JSON.parse(stripJsonc(text)); } catch {}
  }
  return null;
}

let modelsCache: { at: number; value: { defaultModel: string; models: ModelOption[] } } | null = null;

export async function listModels() {
  if (modelsCache && Date.now() - modelsCache.at < 60_000) return modelsCache.value;
  const out = new Map<string, ModelOption>();
  const cfg = await readOpenCodeConfig();
  const providers = (cfg?.providers ?? cfg?.provider ?? {}) as Record<string, any>;
  for (const [pid, p] of Object.entries(providers)) {
    for (const [mid, m] of Object.entries((p?.models ?? {}) as Record<string, any>)) {
      out.set(`${pid}/${mid}`, { value: `${pid}/${mid}`, label: String(m?.name ?? mid), provider: String(p?.name ?? pid), source: 'config' });
    }
  }
  // Models used in recent sessions, newest first.
  try {
    const r = await ocGet('/api/session', { limit: '100' });
    for (const s of r?.data ?? []) {
      const key = modelKey(s.model);
      if (!key || out.has(key)) continue;
      const [pid, ...rest] = key.split('/');
      out.set(key, { value: key, label: rest.join('/'), provider: pid, source: 'recent' });
    }
  } catch {}
  const defaultModel = typeof cfg?.model === 'string' ? cfg.model : '';
  if (defaultModel && !out.has(defaultModel)) {
    const [pid, ...rest] = defaultModel.split('/');
    out.set(defaultModel, { value: defaultModel, label: rest.join('/'), provider: pid, source: 'config' });
  }
  const value = { defaultModel, models: [...out.values()] };
  modelsCache = { at: Date.now(), value };
  return value;
}

// ------------------------------------------------------------------ the agent's asks

export type Ask =
  | { kind: 'permission'; requestId: string; action: string; resources: string[]; message: string | null; at: number }
  | { kind: 'form'; id: string; title: string; fields: unknown[]; at: number }
  | { kind: 'page'; id: string; title: string; at: number };

const asks = new Map<string, Ask[]>(); // sessionId -> open asks

export const asksFor = (sessionId: string) => asks.get(sessionId) ?? [];
export function clearAsks(sessionId: string, kinds?: Ask['kind'][]) {
  if (!kinds) { asks.delete(sessionId); return; }
  const left = asksFor(sessionId).filter((a) => !kinds.includes(a.kind));
  if (left.length) asks.set(sessionId, left); else asks.delete(sessionId);
}
export function dropAsk(sessionId: string, id: string) {
  const left = asksFor(sessionId).filter((a) => (a.kind === 'permission' ? a.requestId : a.id) !== id);
  if (left.length) asks.set(sessionId, left); else asks.delete(sessionId);
}

/** Handles POST /session-events. Returns the session id it concerned, if any. */
export function onSessionEvent(body: string, known: (sessionId: string) => boolean): { result: { ok: true } | { ok: false; error: string }; sessionId?: string } {
  const req = readSessionEventRequest(body);
  if (!req) return { result: { ok: false, error: 'bad request' } };
  const { event, content } = req;
  const sid = event.session.id;
  if (!known(sid)) return { result: { ok: true } };
  const at = event.at || Date.now();
  if (event.type === 'permission-asked' && event.permission) {
    const c = content?.type === 'permission-asked' ? content : null;
    const list = asksFor(sid).filter((a) => !(a.kind === 'permission' && a.requestId === event.permission!.requestId));
    asks.set(sid, [...list, { kind: 'permission', requestId: event.permission.requestId, action: c?.action ?? 'Run a tool', resources: c?.resources ?? [], message: c?.message ?? null, at }]);
  } else if (event.type === 'question-asked' && event.question) {
    const c = content?.type === 'question-asked' ? content.ask : null;
    const list = asksFor(sid).filter((a) => a.kind === 'permission' || a.id !== event.question!.id);
    if (c?.kind === 'form') list.push({ kind: 'form', id: c.id, title: c.title, fields: c.fields, at });
    else list.push({ kind: 'page', id: event.question.id, title: c?.title ?? 'The agent is waiting for you', at });
    asks.set(sid, list);
  } else if (event.type === 'turn-finished' || event.type === 'turn-failed') {
    clearAsks(sid);
  }
  return { result: { ok: true }, sessionId: sid };
}

export type AnswerBody =
  | { kind: 'permission'; requestId: string; decision: 'allow' | 'deny'; message?: string }
  | { kind: 'form'; formId: string; values: ServiceFormValues | null; message?: string };
