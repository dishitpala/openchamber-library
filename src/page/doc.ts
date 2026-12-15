// Doc editor: a rich-text page with doc tabs, a floating format toolbar,
// comments on selected text (with "Send to agent"), and autosave to the working copy.
// File format: <main data-oc-doc> with one <section data-tab="Name"> per tab (see service/templates.ts).
import { h, fill, icon, iconButton, openMenu, textDialog, confirmDialog, timeAgo, hueOf, initials, editInPlace } from './kit';
import { toastError } from './api';
import { DOC_STYLE } from '../service/templates';
import type { MountedView, Thread, ViewCtx } from './view';

type Tab = { name: string; html: string };
type TextAnchor = { kind: 'text'; tab: string; quote: string; prefix?: string; suffix?: string };

// ------------------------------------------------------------------ sanitising

const BLOCKS = new Set(['H1', 'H2', 'H3', 'H4', 'P', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'PRE', 'HR', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD', 'FIGURE', 'FIGCAPTION']);
const INLINES = new Set(['STRONG', 'B', 'EM', 'I', 'S', 'U', 'CODE', 'A', 'BR', 'IMG', 'SUP', 'SUB', 'SPAN']);
const DROP = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'TEMPLATE', 'NOSCRIPT', 'LINK', 'META', 'FORM', 'INPUT', 'BUTTON', 'SELECT', 'TEXTAREA', 'SVG', 'CANVAS', 'VIDEO', 'AUDIO']);

function cleanNode(node: Node) {
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType === Node.COMMENT_NODE) { child.remove(); continue; }
    if (!(child instanceof Element)) continue;
    const tag = child.tagName;
    if (DROP.has(tag)) { child.remove(); continue; }
    cleanNode(child);
    if (!BLOCKS.has(tag) && !INLINES.has(tag)) {
      // Unknown wrappers (div, section, header…) keep their content.
      if (tag === 'DIV' || tag === 'SECTION' || tag === 'ARTICLE' || tag === 'HEADER' || tag === 'FOOTER' || tag === 'MAIN' || tag === 'ASIDE' || tag === 'NAV') {
        const p = child.ownerDocument.createElement('div');
        p.append(...Array.from(child.childNodes));
        child.replaceWith(...Array.from(p.childNodes));
      } else child.replaceWith(...Array.from(child.childNodes));
      continue;
    }
    if (tag === 'SPAN') { child.replaceWith(...Array.from(child.childNodes)); continue; }
    for (const attr of Array.from(child.attributes)) {
      const n = attr.name.toLowerCase();
      const ok = (tag === 'A' && n === 'href' && /^(https?:|mailto:|#)/i.test(attr.value))
        || (tag === 'IMG' && n === 'src' && /^(https?:|data:image\/)/i.test(attr.value))
        || (tag === 'IMG' && n === 'alt')
        || ((tag === 'TD' || tag === 'TH') && (n === 'colspan' || n === 'rowspan'));
      if (!ok) child.removeAttribute(attr.name);
    }
  }
}

export function cleanHtml(html: string) {
  const t = document.createElement('template');
  t.innerHTML = html;
  cleanNode(t.content);
  // Loose text at the top level goes into paragraphs.
  for (const n of Array.from(t.content.childNodes)) {
    if (n.nodeType === Node.TEXT_NODE && n.textContent!.trim()) {
      const p = document.createElement('p');
      n.replaceWith(p);
      p.append(n);
    } else if (n.nodeType === Node.TEXT_NODE) n.remove();
  }
  return t.innerHTML;
}

// ------------------------------------------------------------------ text positions (for comment anchors)

function textNodes(root: Node) {
  const out: Text[] = [];
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) out.push(n as Text);
  return out;
}

function offsetOf(root: Node, node: Node, offset: number) {
  let pos = 0;
  for (const t of textNodes(root)) {
    if (t === node) return pos + offset;
    pos += t.data.length;
  }
  // The boundary is an element: count text before its offset-th child.
  if (node instanceof Element || node === root) {
    const r = document.createRange();
    r.setStart(root, 0);
    r.setEnd(node, offset);
    return r.toString().length;
  }
  return pos;
}

function rangeAt(root: Node, start: number, end: number) {
  const r = document.createRange();
  let pos = 0;
  let started = false;
  for (const t of textNodes(root)) {
    const len = t.data.length;
    if (!started && start <= pos + len) { r.setStart(t, Math.max(0, start - pos)); started = true; }
    if (started && end <= pos + len) { r.setEnd(t, Math.max(0, end - pos)); return r; }
    pos += len;
  }
  return null;
}

function findQuote(root: Node, a: TextAnchor) {
  const full = textNodes(root).map((t) => t.data).join('');
  let i = -1;
  if (a.prefix) { const j = full.indexOf(a.prefix + a.quote); if (j >= 0) i = j + a.prefix.length; }
  if (i < 0) i = full.indexOf(a.quote);
  return i < 0 ? null : rangeAt(root, i, i + a.quote.length);
}

// ------------------------------------------------------------------ the editor

const BLOCK_STYLES: [string, string, string][] = [['p', 'Text', 'P'], ['h1', 'Heading 1', 'H1'], ['h2', 'Heading 2', 'H2'], ['h3', 'Heading 3', 'H3'], ['blockquote', 'Quote', 'BLOCKQUOTE'], ['pre', 'Code', 'PRE']];
const SHORTCUTS: [string, string][] = [
  ['Bold', '⌘B'], ['Italic', '⌘I'], ['Link', '⌘K'], ['Comment on selection', '⌘⌥M'], ['Ask the agent about the selection', '⌘⇧E'],
  ['Save now', '⌘S'], ['Heading 1 / 2 / 3', '# / ## / ### then space'], ['Bulleted list', '- then space'], ['Numbered list', '1. then space'], ['Quote', '> then space'],
  ['Keyboard shortcuts', '⌘/'],
];

export function mountDoc(root: HTMLElement, ctx: ViewCtx): MountedView {
  let destroyed = false;
  let srcDoc: Document | null = null;
  let tabs: Tab[] = [];
  let active = 0;
  let shown = -1; // the tab whose HTML is in the page right now
  let wide = false;
  let convertible = true;
  let needsConvert = false;
  let saveTimer: number | undefined;
  let saving: Promise<void> | null = null;
  let dirty = false;
  let lastText = ''; // the file as this editor last read or wrote it
  let agentBusy = false;
  let threads: Thread[] = [];
  let activeThread: string | null = null;
  let composer: TextAnchor | null = null;
  let showRail = true;
  let showMargin = root.clientWidth > 980;

  const status = h('span', { class: 'doc-status muted small' });
  const page = h('div', { class: 'doc-page', contenteditable: 'true', spellcheck: 'true', 'data-placeholder': 'Start writing…' });
  const paper = h('div', { class: 'doc-paper' }, page);
  const scroller = h('div', { class: 'doc-scroll' }, paper);
  const rail = h('nav', { class: 'doc-rail', 'aria-label': 'Doc tabs' });
  const margin = h('aside', { class: 'doc-margin', 'aria-label': 'Comments' });
  const fmt = h('div', { class: 'fmt-bar', hidden: true, role: 'toolbar', 'aria-label': 'Format' });
  const bar = h('div', { class: 'doc-bar' });
  const body = h('div', { class: 'doc-body' }, rail, scroller, margin);
  scroller.append(fmt);
  root.replaceChildren(h('div', { class: 'docview' }, bar, body));

  const setStatus = (s: 'saved' | 'saving' | 'unsaved' | 'error' | 'view') => {
    status.className = `doc-status small ${s}`;
    status.textContent = { saved: ctx.hasWork() ? 'Saved' : 'Published version', saving: 'Saving…', unsaved: 'Edited', error: 'Not saved', view: 'Published version · editing makes a working copy' }[s];
  };

  // ---- load

  async function load() {
    page.replaceChildren(h('div', { class: 'sk line' }), h('div', { class: 'sk line' }), h('div', { class: 'sk line short' }));
    try {
      const text = new TextDecoder().decode(await ctx.read(ctx.entryPath()));
      if (destroyed) return;
      lastText = text;
      shown = -1;
      srcDoc = new DOMParser().parseFromString(text, 'text/html');
      const main = srcDoc.querySelector('main[data-oc-doc]');
      if (main) {
        wide = main.getAttribute('data-width') === 'wide';
        const secs = Array.from(main.querySelectorAll(':scope > section[data-tab]'));
        tabs = secs.length ? secs.map((s, i) => ({ name: s.getAttribute('data-tab') || `Tab ${i + 1}`, html: cleanHtml(s.innerHTML) })) : [{ name: 'Overview', html: cleanHtml(main.innerHTML) }];
      } else {
        convertible = !srcDoc.body.querySelector('script');
        needsConvert = true;
        tabs = [{ name: srcDoc.title || 'Overview', html: cleanHtml(srcDoc.body.innerHTML) }];
      }
      active = Math.min(active, tabs.length - 1);
      setStatus(ctx.hasWork() ? 'saved' : 'view');
      agentBusy = ctx.agentBusy();
      drawBar();
      drawRail();
      showTab(active);
      void loadComments();
    } catch (e) {
      page.replaceChildren(h('p', { class: 'error', text: String((e as Error).message ?? e) }));
    }
  }

  // ---- toolbar above the page

  function drawBar() {
    const open = threads.filter((t) => t.state === 'open').length;
    fill(bar,
      h('button', { class: `btn small ghost ${showRail ? 'on' : ''}`, title: 'Doc tabs', onclick: () => { showRail = !showRail; drawRail(); drawBar(); } }, icon('tabs', 14), h('span', { class: 'ellipsis doc-tabname', text: tabs[active]?.name ?? '' })),
      h('span', { class: 'grow' }),
      status,
      h('div', { class: 'seg', role: 'group', 'aria-label': 'Page width' },
        h('button', { class: !wide ? 'on' : '', onclick: () => setWide(false) }, 'Normal'),
        h('button', { class: wide ? 'on' : '', onclick: () => setWide(true) }, 'Wide')),
      h('button', { class: `btn small ghost ${showMargin ? 'on' : ''}`, title: 'Comments', onclick: () => { showMargin = !showMargin; drawMargin(); drawBar(); } }, icon('comment', 14), open ? String(open) : 'Comments'),
      iconButton('keyboard', 'Keyboard shortcuts (⌘/)', () => shortcuts()));
    paper.classList.toggle('wide', wide);
  }

  function setWide(v: boolean) {
    if (wide === v) return;
    wide = v;
    drawBar();
    queueSave(true);
  }

  // ---- tabs rail

  function drawRail() {
    rail.hidden = !showRail;
    fill(rail,
      h('div', { class: 'rail-head' }, h('span', { class: 'section-label', text: 'Tabs' }), h('span', { class: 'grow' }), iconButton('plus', 'Add tab', () => addTab())),
      ...tabs.map((t, i) => h('div', { class: `rail-item ${i === active ? 'on' : ''}`, role: 'button', tabindex: '0',
        onclick: () => showTab(i), ondblclick: () => renameTab(i), onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') showTab(i); } },
        h('span', { class: 'ellipsis grow', text: t.name }),
        h('button', { class: 'icon-btn rail-more', title: 'Tab options', 'aria-label': 'Tab options', onclick: (e: MouseEvent) => { e.stopPropagation(); tabMenu(e.currentTarget as HTMLElement, i); } }, icon('more', 14)))));
  }

  function tabMenu(anchor: HTMLElement, i: number) {
    openMenu(anchor, [
      { label: 'Rename', icon: 'pencil', onSelect: () => renameTab(i) },
      { label: 'Move up', icon: 'send', disabled: i === 0, onSelect: () => moveTab(i, -1) },
      { label: 'Move down', icon: 'chevron', disabled: i === tabs.length - 1, onSelect: () => moveTab(i, 1) },
      'sep',
      { label: 'Delete tab', icon: 'trash', danger: true, disabled: tabs.length < 2, onSelect: () => deleteTab(i) },
    ], 'left');
  }

  function syncActive() {
    if (shown >= 0 && tabs[shown]) tabs[shown].html = page.innerHTML;
  }

  function showTab(i: number) {
    syncActive();
    active = i;
    shown = i;
    page.innerHTML = tabs[i]?.html ?? '';
    if (!page.innerHTML.trim()) page.innerHTML = '<p><br></p>';
    page.contentEditable = (!needsConvert || convertible) && !agentBusy ? 'true' : 'false';
    drawRail();
    drawBar();
    scroller.scrollTop = 0;
    paintHighlights();
    drawConvertNotice();
  }

  function addTab() {
    syncActive();
    tabs.push({ name: 'Untitled tab', html: '<p><br></p>' });
    showTab(tabs.length - 1);
    queueSave(true);
    requestAnimationFrame(() => renameTab(tabs.length - 1));
  }

  function renameTab(i: number) {
    const label = rail.querySelectorAll('.rail-item')[i]?.querySelector('.ellipsis') as HTMLElement | null;
    if (!label) return;
    editInPlace(label, tabs[i].name, (next) => {
      if (tabs.some((t, j) => j !== i && t.name === next)) { toastError(new Error('Another tab already has that name.')); return; }
      tabs[i].name = next;
      drawRail();
      drawBar();
      queueSave(true);
    });
  }

  function moveTab(i: number, d: number) {
    syncActive();
    const [t] = tabs.splice(i, 1);
    tabs.splice(i + d, 0, t);
    active = i === active ? i + d : i + d === active ? i : active;
    shown = -1;
    showTab(active);
    queueSave(true);
  }

  async function deleteTab(i: number) {
    if (!(await confirmDialog(`Delete “${tabs[i].name}”?`, 'Its text is removed from the doc. You can get it back from an earlier version.', 'Delete', true))) return;
    syncActive();
    tabs.splice(i, 1);
    shown = -1;
    showTab(Math.min(active, tabs.length - 1));
    queueSave(true);
  }

  // ---- docs that aren't in the Doc format yet

  function drawConvertNotice() {
    scroller.querySelector('.doc-convert')?.remove();
    if (agentBusy) {
      paper.before(h('div', { class: 'doc-convert busy' }, h('span', { class: 'spinner small' }),
        h('div', { class: 'grow' }, h('strong', { text: 'The agent is editing this doc.' }), h('div', { class: 'muted small', text: 'It’s read-only until the agent finishes, so neither of you overwrites the other.' }))));
      return;
    }
    if (!needsConvert) return;
    paper.before(h('div', { class: 'doc-convert' },
      icon('doc', 16),
      h('div', { class: 'grow' },
        h('strong', { text: convertible ? 'This page isn’t in the Doc format yet.' : 'This page has scripts, so it can’t be edited as a doc.' }),
        h('div', { class: 'muted small', text: convertible ? 'Your first edit turns it into a Doc: the text stays, its own layout styles are replaced with the Doc style.' : 'Edit it in Code, or ask the agent to rewrite it as a Doc.' })),
      !convertible ? h('button', { class: 'btn small', onclick: () => void ctx.sendToAgent('Rewrite this artifact as a Doc: move all the content into <main data-oc-doc> with one <section data-tab="…"> per logical part, plain semantic HTML only, no scripts.', 'Convert to a Doc') }, icon('sparkle', 13), 'Ask agent to convert') : null));
  }

  // ---- saving

  function serialize() {
    syncActive();
    const d = srcDoc!;
    let main = d.querySelector('main[data-oc-doc]') as HTMLElement | null;
    if (!main) {
      main = d.createElement('main');
      main.setAttribute('data-oc-doc', '');
      d.body.replaceChildren(main);
      d.head.querySelectorAll('style, link[rel="stylesheet"]').forEach((s) => s.remove());
      const st = d.createElement('style');
      st.textContent = DOC_STYLE + '\n  ';
      d.head.append(st);
      needsConvert = false;
      drawConvertNotice();
    }
    if (wide) main.setAttribute('data-width', 'wide'); else main.removeAttribute('data-width');
    main.replaceChildren(...tabs.map((t) => {
      const s = d.createElement('section');
      s.setAttribute('data-tab', t.name);
      s.innerHTML = '\n' + cleanHtml(t.html).replace(/(<\/(h[1-4]|p|ul|ol|blockquote|pre|table|hr)>)/g, '$1\n') + '\n';
      return s;
    }));
    return '<!doctype html>\n' + d.documentElement.outerHTML + '\n';
  }

  function queueSave(soon = false) {
    if ((needsConvert && !convertible) || agentBusy) return;
    dirty = true;
    setStatus('unsaved');
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => void save(), soon ? 200 : 900);
  }

  async function save() {
    clearTimeout(saveTimer);
    if (!dirty || !srcDoc) return saving ?? undefined;
    if (saving) { await saving; return save(); }
    dirty = false;
    setStatus('saving');
    const path = ctx.entryPath();
    const next = serialize();
    saving = (async () => {
      // Never overwrite changes made outside this editor (the agent, the Code tab).
      if (ctx.hasWork()) {
        const onDisk = new TextDecoder().decode(await ctx.read(path));
        if (onDisk !== lastText) {
          if (!destroyed) {
            toastError(new Error('This doc was changed elsewhere (probably by the agent), so it was reloaded. Your last few seconds of typing were not saved.'));
            void load();
          }
          return;
        }
      }
      await ctx.write(path, next);
      lastText = next;
    })()
      .then(() => { if (!destroyed) setStatus(dirty ? 'unsaved' : 'saved'); })
      .catch((e) => { dirty = true; if (!destroyed) setStatus('error'); toastError(e); })
      .finally(() => { saving = null; });
    return saving;
  }

  // ---- editing behaviour

  page.addEventListener('input', () => {
    markdownShortcuts();
    queueSave();
    paintHighlights();
  });

  function currentBlock(): HTMLElement | null {
    const sel = getSelection();
    if (!sel?.anchorNode) return null;
    let n: Node | null = sel.anchorNode;
    while (n && n.parentNode !== page) n = n.parentNode;
    return n instanceof HTMLElement ? n : null;
  }

  function markdownShortcuts() {
    const block = currentBlock();
    if (!block || block.tagName !== 'P') return;
    const text = block.textContent ?? '';
    const m = text.match(/^(#{1,3}|-|\*|1\.|>) |^(#{1,3}|-|\*|1\.|>) /);
    if (!m) return;
    const token = (m[1] ?? m[2])!;
    const rest = block.innerHTML.replace(/^(#{1,3}|-|\*|1\.|&gt;)(&nbsp;|\s)/, '');
    let el: HTMLElement;
    if (token.startsWith('#')) el = h(`h${token.length}` as 'h1');
    else if (token === '>') el = h('blockquote');
    else el = h(token === '1.' ? 'ol' : 'ul', {}, h('li'));
    const target = el.tagName === 'UL' || el.tagName === 'OL' ? el.firstElementChild as HTMLElement : el;
    target.innerHTML = rest || '<br>';
    block.replaceWith(el);
    const r = document.createRange();
    r.selectNodeContents(target);
    r.collapse(false);
    getSelection()?.removeAllRanges();
    getSelection()?.addRange(r);
  }

  page.addEventListener('paste', (e) => {
    const html = e.clipboardData?.getData('text/html');
    if (!html) return;
    e.preventDefault();
    document.execCommand('insertHTML', false, cleanHtml(html));
  });

  page.addEventListener('keydown', (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); void save(); }
    else if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); void addLink(); }
    else if (mod && e.altKey && (e.key.toLowerCase() === 'm' || e.code === 'KeyM')) { e.preventDefault(); startComment(); }
    else if (mod && e.shiftKey && e.key.toLowerCase() === 'e') { e.preventDefault(); void editWithAgent(); }
    else if (mod && e.key === '/') { e.preventDefault(); shortcuts(); }
    else if (e.key === 'Escape') { fmt.hidden = true; }
  });

  page.addEventListener('click', (e) => {
    const a = (e.target as HTMLElement).closest('a');
    if (a && (e.metaKey || e.ctrlKey)) { e.preventDefault(); ctx.openUrl(a.href); return; }
    // Clicking highlighted text opens its comment.
    const sel = getSelection();
    if (!sel?.anchorNode || !sel.isCollapsed) return;
    for (const t of threads) {
      const r = rangeFor(t);
      if (r && r.isPointInRange(sel.anchorNode, sel.anchorOffset)) {
        activeThread = t.id;
        if (!showMargin) { showMargin = true; drawBar(); }
        drawMargin();
        paintHighlights();
        return;
      }
    }
  });

  // ---- floating format toolbar

  let savedRange: Range | null = null;
  const onSelection = () => {
    if (destroyed) return;
    const sel = getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount || !page.contains(sel.anchorNode) || page.contentEditable !== 'true') { fmt.hidden = true; return; }
    const r = sel.getRangeAt(0);
    const rect = r.getBoundingClientRect();
    const host = scroller.getBoundingClientRect();
    drawFmt();
    fmt.hidden = false;
    const w = fmt.offsetWidth;
    const left = Math.min(Math.max(8, rect.left - host.left + rect.width / 2 - w / 2), scroller.clientWidth - w - 8);
    const above = rect.top - host.top + scroller.scrollTop - fmt.offsetHeight - 8;
    fmt.style.left = `${left}px`;
    fmt.style.top = `${above < scroller.scrollTop + 4 ? rect.bottom - host.top + scroller.scrollTop + 8 : above}px`;
  };
  document.addEventListener('selectionchange', onSelection);

  const keep = (fn: () => void) => (e: MouseEvent) => { e.preventDefault(); fn(); };

  function blockTag() {
    const b = currentBlock();
    if (!b) return 'P';
    if (b.tagName === 'UL' || b.tagName === 'OL') return b.tagName;
    return b.tagName;
  }

  function drawFmt() {
    const tag = blockTag();
    const style = BLOCK_STYLES.find((s) => s[2] === tag)?.[1] ?? 'Text';
    const isList = tag === 'UL' || tag === 'OL';
    fill(fmt,
      h('button', { class: 'fmt-btn wide', onmousedown: keep(() => styleMenu()) }, h('span', { text: style }), icon('chevron', 12)),
      h('button', { class: `fmt-btn ${isList ? 'on' : ''}`, title: 'List', onmousedown: keep(() => listMenu()) }, icon(tag === 'OL' ? 'listol' : 'listul', 15), icon('chevron', 12)),
      h('span', { class: 'fmt-sep' }),
      h('button', { class: `fmt-btn ${document.queryCommandState('bold') ? 'on' : ''}`, title: 'Bold (⌘B)', onmousedown: keep(() => { document.execCommand('bold'); drawFmt(); }) }, icon('bold', 15)),
      h('button', { class: `fmt-btn ${document.queryCommandState('italic') ? 'on' : ''}`, title: 'Italic (⌘I)', onmousedown: keep(() => { document.execCommand('italic'); drawFmt(); }) }, icon('italic', 15)),
      h('button', { class: 'fmt-btn', title: 'Link (⌘K)', onmousedown: keep(() => void addLink()) }, icon('link', 15)),
      h('span', { class: 'fmt-sep' }),
      h('button', { class: 'fmt-btn', title: 'Comment (⌘⌥M)', onmousedown: keep(() => startComment()) }, icon('comment', 15), h('span', { text: 'Comment' })),
      h('button', { class: 'fmt-btn agent', title: 'Ask the agent to edit this (⌘⇧E)', onmousedown: keep(() => void editWithAgent()) }, icon('sparkle', 15), h('span', { text: 'Ask agent' })));
  }

  function remember() {
    const sel = getSelection();
    savedRange = sel && sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
  }
  function restore() {
    if (!savedRange) return;
    page.focus();
    const sel = getSelection()!;
    sel.removeAllRanges();
    sel.addRange(savedRange);
  }

  function styleMenu() {
    remember();
    openMenu(fmt.firstElementChild as HTMLElement, BLOCK_STYLES.map(([tag, label]) => ({
      label, icon: blockTag() === tag.toUpperCase() ? 'check' : undefined,
      onSelect: () => { restore(); document.execCommand('formatBlock', false, `<${tag}>`); queueSave(); },
    })), 'left');
  }

  function listMenu() {
    remember();
    openMenu(fmt.children[1] as HTMLElement, [
      { label: 'Bulleted list', icon: 'listul', onSelect: () => { restore(); document.execCommand('insertUnorderedList'); queueSave(); } },
      { label: 'Numbered list', icon: 'listol', onSelect: () => { restore(); document.execCommand('insertOrderedList'); queueSave(); } },
    ], 'left');
  }

  async function addLink() {
    remember();
    const url = await textDialog('Add link', { label: 'URL', placeholder: 'https://…', confirmLabel: 'Add link' });
    restore();
    if (!url) return;
    document.execCommand('createLink', false, /^[a-z]+:/i.test(url) ? url : `https://${url}`);
    queueSave();
  }

  function selectionAnchor(): TextAnchor | null {
    const sel = getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount || !page.contains(sel.anchorNode)) return null;
    const r = sel.getRangeAt(0);
    const s = offsetOf(page, r.startContainer, r.startOffset);
    const e = offsetOf(page, r.endContainer, r.endOffset);
    const full = textNodes(page).map((t) => t.data).join('');
    const quote = full.slice(s, e);
    if (!quote.trim()) return null;
    return { kind: 'text', tab: tabs[active].name, quote: quote.slice(0, 500), prefix: full.slice(Math.max(0, s - 32), s), suffix: full.slice(e, e + 32) };
  }

  async function editWithAgent() {
    const a = selectionAnchor();
    if (!a) return;
    fmt.hidden = true;
    const ask = await textDialog('Ask the agent to edit', { label: `“${a.quote.slice(0, 90)}${a.quote.length > 90 ? '…' : ''}”`, placeholder: 'e.g. Make this shorter and more direct', confirmLabel: 'Send' });
    if (!ask) return;
    await save();
    await ctx.sendToAgent(`In the doc tab "${a.tab}", change this passage:\n\n"${a.quote}"\n\nRequest: ${ask}\n\nEdit only that passage in ${ctx.entryPath()}; keep the rest of the doc as it is.`, `Edit: ${ask}`);
  }

  // ---- comments

  async function loadComments() {
    try {
      threads = await ctx.comments.list();
    } catch {
      threads = [];
    }
    if (destroyed) return;
    drawBar();
    drawMargin();
    paintHighlights();
  }

  const anchorOf = (t: Thread) => (t.anchor && typeof t.anchor === 'object' && (t.anchor as TextAnchor).kind === 'text' ? (t.anchor as TextAnchor) : null);
  function rangeFor(t: Thread) {
    const a = anchorOf(t);
    if (!a || a.tab !== tabs[active]?.name || t.state !== 'open') return null;
    return findQuote(page, a);
  }

  function paintHighlights() {
    const reg = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
    const HL = (window as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
    if (!reg || !HL) return;
    const all: Range[] = [];
    const on: Range[] = [];
    for (const t of threads) {
      const r = rangeFor(t);
      if (!r) continue;
      (t.id === activeThread ? on : all).push(r);
    }
    if (composer) { const r = findQuote(page, composer); if (r) on.push(r); }
    reg.set('oc-comment', new HL(...all));
    reg.set('oc-comment-on', new HL(...on));
  }

  function startComment() {
    const a = selectionAnchor();
    if (!a) return;
    composer = a;
    fmt.hidden = true;
    showMargin = true;
    drawBar();
    drawMargin();
    paintHighlights();
    requestAnimationFrame(() => (margin.querySelector('.cm-new textarea') as HTMLTextAreaElement | null)?.focus());
  }

  function avatar(name: string) {
    const hue = hueOf(name);
    return h('span', { class: 'avatar', style: { background: `hsl(${hue} 45% ${ctx.dark ? 32 : 85}%)`, color: `hsl(${hue} 70% ${ctx.dark ? 85 : 25}%)` } }, initials(name));
  }

  function drawMargin() {
    margin.hidden = !showMargin;
    if (!showMargin) return;
    const tabName = tabs[active]?.name;
    const open = threads.filter((t) => t.state === 'open');
    const here = open.filter((t) => anchorOf(t)?.tab === tabName);
    const elsewhere = open.filter((t) => anchorOf(t) && anchorOf(t)!.tab !== tabName);
    const general = open.filter((t) => !anchorOf(t));
    // Order comments on this tab by where they are in the text.
    const pos = (t: Thread) => { const r = rangeFor(t); return r ? r.getBoundingClientRect().top : Infinity; };
    here.sort((a, b) => pos(a) - pos(b));
    const resolved = threads.filter((t) => t.state === 'resolved').length;
    fill(margin,
      h('div', { class: 'cm-head' }, h('span', { class: 'section-label', text: 'Comments' }), h('span', { class: 'grow' }),
        open.length ? h('button', { class: 'btn small ghost', title: 'Ask the agent to address every open comment', onclick: () => void askAll(open) }, icon('sparkle', 13), 'Address all') : null,
        iconButton('x', 'Hide comments', () => { showMargin = false; drawMargin(); drawBar(); })),
      composer ? newCommentCard(composer) : null,
      !composer && !open.length ? h('div', { class: 'cm-empty muted' }, h('p', { text: 'No open comments.' }), h('p', { class: 'small', text: 'Select text and choose Comment, or press ⌘⌥M.' })) : null,
      ...here.map((t) => threadCard(t)),
      general.length ? h('div', { class: 'cm-group', text: 'On the whole doc' }) : null,
      ...general.map((t) => threadCard(t)),
      elsewhere.length ? h('div', { class: 'cm-group', text: 'On other tabs' }) : null,
      ...elsewhere.map((t) => threadCard(t)),
      resolved ? h('div', { class: 'cm-foot muted small', text: `${resolved} resolved — see the Comments tab` }) : null);
  }

  function newCommentCard(a: TextAnchor) {
    const input = h('textarea', { class: 'input', rows: 3, placeholder: 'Add a comment… mention @agent to have it make the edit' }) as HTMLTextAreaElement;
    const toAgent = h('input', { type: 'checkbox', checked: true }) as HTMLInputElement;
    const send = async () => {
      const body = input.value.trim();
      if (!body) { input.focus(); return; }
      composer = null;
      drawMargin();
      paintHighlights();
      try {
        await ctx.comments.post(body, a, ctx.entryPath());
        if (toAgent.checked || /@agent\b/i.test(body)) {
          await save();
          await ctx.sendToAgent(`A comment on the doc tab "${a.tab}", on this passage:\n\n"${a.quote}"\n\nComment: ${body}\n\nMake the change it asks for in ${ctx.entryPath()} (only that passage unless it says otherwise), then reply with what you changed.`, `Comment: ${body}`);
        }
      } catch (e) {
        toastError(e);
      }
      void loadComments();
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void send(); }
      if (e.key === 'Escape') { composer = null; drawMargin(); paintHighlights(); }
    });
    return h('div', { class: 'cm-card cm-new on' },
      h('div', { class: 'cm-quote', text: a.quote }),
      input,
      h('div', { class: 'cm-actions' },
        h('label', { class: 'check small', title: 'The agent makes the change the comment asks for' }, toAgent, 'Send to agent'),
        h('span', { class: 'grow' }),
        h('button', { class: 'btn small ghost', onclick: () => { composer = null; drawMargin(); paintHighlights(); } }, 'Cancel'),
        h('button', { class: 'btn small primary', onclick: () => void send(), title: '⌘Enter' }, 'Comment')));
  }

  function threadCard(t: Thread) {
    const a = anchorOf(t);
    const on = t.id === activeThread;
    const replies = h('div', { class: 'cm-replies' });
    const reply = h('input', { class: 'input cm-reply', placeholder: 'Reply…' }) as HTMLInputElement;
    reply.addEventListener('keydown', async (e) => {
      if (e.key !== 'Enter' || !reply.value.trim()) return;
      const body = reply.value.trim();
      reply.value = '';
      try {
        await ctx.comments.reply(t.id, body);
        if (/@agent\b/i.test(body)) await ctx.sendToAgent(`Reply on a doc comment${a ? ` about "${a.quote}"` : ''}: ${body}`, `Reply: ${body}`);
        await loadReplies();
      } catch (err) { toastError(err); }
    });
    const loadReplies = async () => {
      try {
        const list = await ctx.comments.replies(t.id);
        fill(replies, ...list.map((r) => h('div', { class: 'cm-reply-item' }, avatar(r.author.displayName),
          h('div', { class: 'grow' }, h('div', { class: 'cm-who' }, h('strong', { text: r.author.displayName }), h('span', { class: 'muted', text: timeAgo(r.createdAt) })), h('div', { class: 'cm-text', text: r.body })))));
      } catch {}
    };
    if (t.replyCount > 0) void loadReplies();
    const card = h('div', { class: `cm-card ${on ? 'on' : ''}`, onclick: (e: MouseEvent) => {
      if ((e.target as HTMLElement).closest('button, input')) return;
      activeThread = t.id;
      if (a && a.tab !== tabs[active]?.name) { const i = tabs.findIndex((x) => x.name === a.tab); if (i >= 0) showTab(i); }
      const r = rangeFor(t);
      (r?.startContainer.parentElement)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      drawMargin();
      paintHighlights();
    } },
      h('div', { class: 'cm-who' }, avatar(t.author.displayName), h('strong', { class: 'ellipsis', text: t.author.displayName }), h('span', { class: 'muted', text: timeAgo(t.createdAt) }), h('span', { class: 'grow' }),
        iconButton('sparkle', 'Ask the agent to address this', () => void askAll([t])),
        iconButton('check', 'Resolve', async () => { try { await ctx.comments.setState(t.id, 'resolved'); void loadComments(); } catch (e) { toastError(e); } })),
      a ? h('div', { class: 'cm-quote', text: a.quote }) : null,
      h('div', { class: 'cm-text', text: t.body }),
      replies,
      on ? reply : null);
    return card;
  }

  async function askAll(list: Thread[]) {
    await save();
    const lines = list.map((t, i) => { const a = anchorOf(t); return `${i + 1}. ${a ? `[tab "${a.tab}", on "${a.quote.slice(0, 160)}"] ` : ''}${t.body} (by ${t.author.displayName})`; });
    await ctx.sendToAgent(`Address these open comments on the doc (${ctx.entryPath()}):\n${lines.join('\n')}`, `Address ${list.length} comment${list.length === 1 ? '' : 's'}`);
  }

  function shortcuts() {
    const overlay = h('div', { class: 'modal-overlay', onmousedown: (e: MouseEvent) => e.target === overlay && overlay.remove() },
      h('div', { class: 'modal', role: 'dialog', 'aria-label': 'Keyboard shortcuts' },
        h('h3', { text: 'Keyboard shortcuts' }),
        h('div', { class: 'kbd-list' }, ...SHORTCUTS.map(([label, keys]) => h('div', { class: 'kbd-row' }, h('span', { text: label }), h('kbd', { text: keys })))),
        h('div', { class: 'modal-actions' }, h('button', { class: 'btn primary', onclick: () => overlay.remove() }, 'Done'))));
    document.body.append(overlay);
    (overlay.querySelector('.btn') as HTMLElement).focus();
  }

  const onResize = () => { paintHighlights(); };
  window.addEventListener('resize', onResize);

  void load();

  return {
    async flush() { await save(); },
    cancel() {
      clearTimeout(saveTimer);
      dirty = false;
    },
    setAgentBusy(busy: boolean) {
      if (busy === agentBusy) return;
      if (busy) {
        void save().finally(() => {
          agentBusy = true;
          page.contentEditable = 'false';
          fmt.hidden = true;
          drawConvertNotice();
        });
      } else {
        agentBusy = false;
        void load(); // pick up what the agent wrote
      }
    },
    destroy() {
      destroyed = true;
      if (dirty) void save();
      document.removeEventListener('selectionchange', onSelection);
      window.removeEventListener('resize', onResize);
      const reg = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
      reg?.delete('oc-comment');
      reg?.delete('oc-comment-on');
    },
  };
}
