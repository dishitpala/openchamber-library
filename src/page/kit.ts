// Small DOM kit for the Artifacts page: elements, icons, dialogs, menus, markdown.

export type Child = Node | string | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, any> = {}, ...children: Child[]) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'style' && typeof v === 'object') {
      for (const [sk, sv] of Object.entries(v)) {
        if (sk.startsWith('--')) el.style.setProperty(sk, String(sv));
        else (el.style as unknown as Record<string, unknown>)[sk] = sv;
      }
    }
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

export function fill(el: Element, ...children: Child[]) {
  el.replaceChildren(...(children.filter((c) => c !== null && c !== undefined && c !== false) as (Node | string)[]));
}

// ------------------------------------------------------------------ icons (24px, stroke)

const ICONS: Record<string, string> = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>',
  settings: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  more: '<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  code: '<path d="m8 7-5 5 5 5M16 7l5 5-5 5"/>',
  comment: '<path d="M20 12a8 8 0 0 1-11.6 7.1L4 20l1-4.4A8 8 0 1 1 20 12z"/>',
  history: '<path d="M3 12a9 9 0 1 0 2.6-6.4L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/>',
  target: '<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>',
  monitor: '<rect x="3" y="4" width="18" height="12" rx="1.5"/><path d="M8 20h8M12 16v4"/>',
  tablet: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M11 18h2"/>',
  phone: '<rect x="7" y="3" width="10" height="18" rx="2"/><path d="M11 18h2"/>',
  send: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="1.5"/>',
  sparkle: '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/><path d="M19 16l.7 1.8 1.8.7-1.8.7L19 21l-.7-1.8-1.8-.7 1.8-.7z"/>',
  upload: '<path d="M12 15V4M7 9l5-5 5 5M5 20h14"/>',
  pencil: '<path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7"/>',
  file: '<path d="M14 3H7a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V7z"/><path d="M14 3v4h4"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  sidebar: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M9.5 4v16"/><path d="M5.5 8h1.5M5.5 11h1.5"/>',
  panel: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  sort: '<path d="M4 6h11M4 12h7M4 18h4"/><path d="M18 8v12M15 17l3 3 3-3"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  folder: '<path d="M3 7a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M17 6l3 3M15 8l2 2"/>',
  chat: '<path d="M4 5h16v11H9l-5 4z"/>',
  box: '<path d="M12 3 3 7.5v9L12 21l9-4.5v-9z"/><path d="M3 7.5 12 12l9-4.5M12 12v9"/>',
  reply: '<path d="M10 8 5 12l5 4"/><path d="M5 12h9a5 5 0 0 1 5 5v1"/>',
  back: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
  filter: '<path d="M4 6h16M7 12h10M10 18h4"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r=".8"/><circle cx="4.5" cy="12" r=".8"/><circle cx="4.5" cy="18" r=".8"/>',
  grid: '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>',
  doc: '<path d="M13.5 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5z"/><path d="M13.5 3v5.5H19"/>',
  slides: '<rect x="3" y="4" width="18" height="12" rx="1.5"/><path d="M12 16v3M8 21l4-2 4 2"/>',
  sheet: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 9.5h16M4 15h16M10 4v16"/>',
  palette: '<path d="M12 3a9 9 0 1 0 0 18c1.1 0 1.8-.8 1.8-1.8 0-.5-.2-.9-.5-1.2-.3-.3-.5-.7-.5-1.2 0-1 .8-1.8 1.8-1.8H17a4 4 0 0 0 4-4C21 6.6 17 3 12 3z"/><circle cx="7.5" cy="11" r="1.1"/><circle cx="10" cy="7" r="1.1"/><circle cx="14.5" cy="7" r="1.1"/>',
  chart: '<rect x="4" y="11" width="4" height="9" rx="1"/><rect x="10" y="4" width="4" height="16" rx="1"/><rect x="16" y="8" width="4" height="12" rx="1"/>',
  shapes: '<rect x="3.5" y="10" width="10.5" height="10.5" rx="2"/><circle cx="15" cy="9" r="5.5"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  users: '<circle cx="9" cy="8" r="3.2"/><path d="M3.5 19a5.5 5.5 0 0 1 11 0"/><path d="M16 5.2a3 3 0 0 1 0 5.6M17.5 14a5 5 0 0 1 3 5"/>',
  pin: '<path d="M9 4h6l-1 6 3 3H7l3-3z"/><path d="M12 13v7"/>',
  archive: '<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9M10 13h4"/>',
  share: '<path d="M12 15V3M7 8l5-5 5 5"/><path d="M5 12v7a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-7"/>',
  download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
  bold: '<path d="M7 5h6a3.5 3.5 0 0 1 0 7H7zM7 12h7a3.5 3.5 0 0 1 0 7H7z"/>',
  italic: '<path d="M14 5h-4M14 19h-4M14 5l-4 14"/>',
  listul: '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1"/><circle cx="4.5" cy="12" r="1"/><circle cx="4.5" cy="18" r="1"/>',
  listol: '<path d="M10 6h10M10 12h10M10 18h10M4 5l1.5-1V9M3.5 14.5a1.5 1.5 0 1 1 2.5 1.2L3.5 19H6"/>',
  quote: '<path d="M6 17c-1.5-1-2-2.5-2-4.5C4 9 6 7 9 6M15 17c-1.5-1-2-2.5-2-4.5 0-3.5 2-5.5 5-6.5"/>',
  heading: '<path d="M6 4v16M18 4v16M6 12h12"/>',
  tabs: '<rect x="3" y="5" width="18" height="15" rx="2"/><path d="M3 9h18M9 5v4"/>',
  width: '<path d="M3 12h18M7 8l-4 4 4 4M17 8l4 4-4 4"/>',
  minus: '<path d="M5 12h14"/>',
  cursor: '<path d="M5 3l14 7-6 2-2 6z"/>',
  hand: '<path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V12M11 11V4.5a1.5 1.5 0 0 1 3 0V12M14 11V6a1.5 1.5 0 0 1 3 0v7c0 4-2.5 7-6 7-2.5 0-4-1-5.5-3L4 13.5a1.5 1.5 0 0 1 2.4-1.8L8 13.5"/>',
  layers: '<path d="M12 3 2 8l10 5 10-5z"/><path d="m2 13 10 5 10-5"/>',
  sliders: '<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>',
  grid3: '<path d="M3 9h18M3 15h18M9 3v18M15 3v18"/>',
  fit: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  keyboard: '<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h0M10 10h0M14 10h0M18 10h0M7 14h10"/>',
};

export function icon(name: string, size = 16) {
  const span = document.createElement('span');
  span.className = 'ic';
  span.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] ?? ''}</svg>`;
  return span;
}

export function iconButton(name: string, title: string, onclick: (ev: MouseEvent) => void, extra = '') {
  return h('button', { class: `icon-btn ${extra}`, title, 'aria-label': title, onclick }, icon(name));
}

// ------------------------------------------------------------------ dialogs
// Extension frames are sandboxed without allow-modals, so prompt()/confirm() do nothing there.

type DialogAction = { label: string; kind?: 'primary' | 'danger' | 'plain'; value: unknown };

function openDialog(title: string, body: Node[], actions: DialogAction[], getValue?: () => unknown): Promise<unknown> {
  return new Promise((resolve) => {
    const prevFocus = document.activeElement as HTMLElement | null;
    const close = (value: unknown) => {
      overlay.remove();
      document.removeEventListener('keydown', onKey, true);
      prevFocus?.focus?.();
      resolve(value);
    };
    const primary = actions.find((a) => a.kind === 'primary' || a.kind === 'danger');
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close(null);
      } else if (e.key === 'Enter' && primary && !(e.target instanceof HTMLTextAreaElement)) {
        e.preventDefault();
        close(getValue ? getValue() : primary.value);
      }
    };
    const overlay = h('div', { class: 'modal-overlay', onmousedown: (e: MouseEvent) => e.target === overlay && close(null) },
      h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
        h('h3', { text: title }),
        ...body,
        h('div', { class: 'modal-actions' },
          ...actions.map((a) =>
            h('button', {
              class: `btn ${a.kind === 'primary' ? 'primary' : a.kind === 'danger' ? 'danger' : ''}`,
              onclick: () => close(a.kind === 'primary' && getValue ? getValue() : a.value),
            }, a.label)))));
    document.body.append(overlay);
    document.addEventListener('keydown', onKey, true);
    const focusable = overlay.querySelector('input, textarea, select') as HTMLElement | null;
    (focusable ?? (overlay.querySelector('.btn.primary, .btn.danger') as HTMLElement | null))?.focus();
  });
}

export async function confirmDialog(title: string, message: string, confirmLabel = 'Confirm', danger = false) {
  const r = await openDialog(title, [h('p', { class: 'modal-text', text: message })], [
    { label: 'Cancel', value: false },
    { label: confirmLabel, kind: danger ? 'danger' : 'primary', value: true },
  ]);
  return r === true;
}

export async function textDialog(title: string, opts: { label?: string; placeholder?: string; value?: string; hint?: string; confirmLabel?: string } = {}) {
  const input = h('input', { class: 'input', placeholder: opts.placeholder ?? '', value: opts.value ?? '' }) as HTMLInputElement;
  const r = await openDialog(title, [
    h('label', { class: 'field' }, opts.label ? h('span', { text: opts.label }) : null, input, opts.hint ? h('span', { class: 'hint', text: opts.hint }) : null),
  ], [
    { label: 'Cancel', value: null },
    { label: opts.confirmLabel ?? 'OK', kind: 'primary', value: null },
  ], () => input.value.trim() || null);
  return (r as string | null) ?? null;
}

// ------------------------------------------------------------------ dropdown menu

export type MenuItem = { label: string; icon?: string; onSelect: () => void; danger?: boolean; disabled?: boolean; hint?: string } | 'sep';

export function openMenu(anchor: HTMLElement, items: MenuItem[], align: 'left' | 'right' = 'right') {
  document.querySelector('.menu')?.remove();
  const r = anchor.getBoundingClientRect();
  const menu = h('div', { class: 'menu', role: 'menu' },
    ...items.map((it) =>
      it === 'sep'
        ? h('div', { class: 'menu-sep' })
        : h('button', {
            class: `menu-item ${it.danger ? 'danger' : ''}`, role: 'menuitem', disabled: it.disabled,
            onclick: () => { menu.remove(); cleanup(); it.onSelect(); },
          }, it.icon ? icon(it.icon) : h('span', { class: 'ic' }), h('span', { class: 'grow', text: it.label }), it.hint ? h('span', { class: 'menu-hint', text: it.hint }) : null)));
  menu.style.top = `${r.bottom + 4}px`;
  if (align === 'right') menu.style.right = `${Math.max(8, window.innerWidth - r.right)}px`;
  else menu.style.left = `${r.left}px`;
  document.body.append(menu);
  const onDoc = (e: Event) => {
    if (!menu.contains(e.target as Node) && e.target !== anchor && !anchor.contains(e.target as Node)) {
      menu.remove();
      cleanup();
    }
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      menu.remove();
      cleanup();
      anchor.focus?.();
    }
  };
  const cleanup = () => {
    document.removeEventListener('mousedown', onDoc, true);
    document.removeEventListener('keydown', onKey, true);
  };
  setTimeout(() => {
    document.addEventListener('mousedown', onDoc, true);
    document.addEventListener('keydown', onKey, true);
  });
  (menu.querySelector('.menu-item:not([disabled])') as HTMLElement | null)?.focus();
}

// ------------------------------------------------------------------ markdown (safe subset)

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function inline(s: string) {
  const codes: string[] = [];
  let out = esc(s).replace(/`([^`]+)`/g, (_, c) => `\u0000${codes.push(c) - 1}\u0000`);
  out = out
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, t, u) => `<a href="#" data-url="${u}">${t}</a>`)
    .replace(/(^|\s)(https?:\/\/[^\s<]+[^\s<.,;:!?)])/g, (_, pre, u) => `${pre}<a href="#" data-url="${u}">${u}</a>`);
  return out.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[Number(i)]}</code>`);
}

export function markdown(text: string, onLink: (url: string) => void) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const html: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fence = line.match(/^```\s*([\w-]*)/);
    if (fence) {
      const buf: string[] = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
      i++;
      html.push(`<pre><code>${esc(buf.join('\n'))}</code></pre>`);
      continue;
    }
    const heading = line.match(/^(#{1,4})\s+(.*)/);
    if (heading) {
      html.push(`<h${heading[1].length + 2}>${inline(heading[2])}</h${heading[1].length + 2}>`);
      i++;
      continue;
    }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d/.test(line);
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
        items.push(`<li>${inline(lines[i].replace(/^\s*([-*+]|\d+[.)])\s+/, ''))}</li>`);
        i++;
      }
      html.push(ordered ? `<ol>${items.join('')}</ol>` : `<ul>${items.join('')}</ul>`);
      continue;
    }
    if (/^>\s?/.test(line)) {
      const buf: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ''));
      html.push(`<blockquote>${inline(buf.join(' '))}</blockquote>`);
      continue;
    }
    if (!line.trim()) {
      i++;
      continue;
    }
    const buf: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(```|#{1,4}\s|>\s?|\s*([-*+]|\d+[.)])\s+)/.test(lines[i])) buf.push(lines[i++]);
    html.push(`<p>${buf.map(inline).join('<br>')}</p>`);
  }
  const div = h('div', { class: 'md' });
  div.innerHTML = html.join('');
  div.addEventListener('click', (e) => {
    const a = (e.target as HTMLElement).closest('a[data-url]') as HTMLAnchorElement | null;
    if (a) {
      e.preventDefault();
      onLink(a.dataset.url!);
    }
  });
  return div;
}

// ------------------------------------------------------------------ misc

export function timeAgo(iso: string | number) {
  const t = typeof iso === 'number' ? iso : new Date(iso).getTime();
  const s = (Date.now() - t) / 1000;
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  if (s < 86400 * 7) return `${Math.round(s / 86400)}d ago`;
  const d = new Date(t);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
}

/** A stable hue for an artifact, for its tile. */
export function hueOf(id: string) {
  let x = 2166136261;
  for (let i = 0; i < id.length; i++) x = Math.imul(x ^ id.charCodeAt(i), 16777619);
  x = Math.imul(x ^ (x >>> 15), 2246822507);
  x ^= x >>> 13;
  return (x >>> 0) % 360;
}

export function initials(name: string) {
  const words = name.replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/).filter(Boolean);
  return ((words[0]?.[0] ?? '?') + (words[1]?.[0] ?? '')).toUpperCase();
}

// ------------------------------------------------------------------ edit a name in place

/** An input that looks like text. Enter or leaving it saves; Escape puts the old name back. */
export function nameInput(value: string, onCommit: (next: string) => void | Promise<void>, opts: { class?: string; label?: string; placeholder?: string } = {}) {
  let committed = value;
  const input = h('input', { class: `name-input ${opts.class ?? ''}`, value, spellcheck: 'false', 'aria-label': opts.label ?? 'Name', placeholder: opts.placeholder ?? 'Untitled', title: 'Click to rename' }) as HTMLInputElement;
  let cancelled = false;
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
    else if (e.key === 'Escape') { e.preventDefault(); cancelled = true; input.value = committed; input.blur(); }
  });
  for (const t of ['click', 'mousedown', 'dblclick']) input.addEventListener(t, (e) => e.stopPropagation());
  input.addEventListener('blur', () => {
    const next = input.value.trim();
    if (cancelled || !next || next === committed) { input.value = committed; cancelled = false; return; }
    committed = next;
    input.value = next;
    void onCommit(next);
  });
  return input;
}

/** Swap a piece of text for a name input until the edit ends. */
export function editInPlace(target: HTMLElement, value: string, onCommit: (next: string) => void | Promise<void>) {
  const input = nameInput(value, onCommit, { class: 'inline' });
  input.addEventListener('blur', () => setTimeout(() => input.replaceWith(target)), { once: false });
  target.replaceWith(input);
  input.focus();
  input.select();
}
