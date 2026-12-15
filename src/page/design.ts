// Design canvas: artboards on a zoomable, pannable canvas. Select an element to edit its
// properties, double-click text to edit it, adjust the design's CSS custom properties
// ("tweaks"), browse layers, and pin comments to elements. Edits autosave to the working copy.
// File format: <main data-oc-canvas> with <section data-artboard="Name"> per artboard (see service/templates.ts).
import { h, fill, icon, iconButton, timeAgo } from './kit';
import { toastError } from './api';
import type { MountedView, Thread, ViewCtx } from './view';

type Sel = {
  selector: string; tag: string; label: string; artboard: string; text: string | null;
  rect: { x: number; y: number; w: number; h: number };
  styles: Record<string, string>; behind: string;
};
type Layer = { selector: string; label: string; depth: number; artboard: boolean };
type Var = { name: string; value: string };
type Edit = { kind: 'style'; selector: string; tag?: string; prop: string; value: string } | { kind: 'text'; selector: string; tag?: string; text: string } | { kind: 'var'; name: string; value: string };

// ------------------------------------------------------------------ runs inside the canvas frame (self-contained)

export function designScript(file: string, dark = false) {
  let mode = 'select';
  let selected: Element | null = null;
  let hover: Element | null = null;
  let guides = false;
  let editing: HTMLElement | null = null;
  let marks: { n: number; selector: string }[] = [];
  let pins: { n: number; selector: string; body: string }[] = [];
  const Z = '2147483647';
  const post = (m: unknown) => parent.postMessage(m, '*');
  const setup = () => {
    const ui = (css: string) => { const d = document.createElement('div'); d.setAttribute('data-oc-ui', ''); d.style.cssText = `position:absolute;pointer-events:none;z-index:${Z};${css}`; document.documentElement.append(d); return d; };
    const hoverBox = ui('border:1.5px solid #3b82f6;display:none');
    const selBox = ui('border:2px solid #3b82f6;display:none;box-shadow:0 0 0 1px rgba(255,255,255,.6)');
    const sizeTag = ui('background:#3b82f6;color:#fff;font:600 11px/1.5 system-ui,sans-serif;padding:0 6px;border-radius:4px;display:none;white-space:nowrap');
    const labels = ui('left:0;top:0');
    const gridLayer = ui('left:0;top:0');
    const markLayer = ui('left:0;top:0');
    const pinLayer = document.createElement('div');
    pinLayer.setAttribute('data-oc-ui', '');
    pinLayer.style.cssText = `position:absolute;left:0;top:0;z-index:${Z}`;
    document.documentElement.append(pinLayer);
    document.documentElement.style.overflow = 'hidden';
    // On the canvas only the screens show: the page around them is see-through.
    const isCanvas = !!document.querySelector('main[data-oc-canvas]');
    if (isCanvas) {
      const st = document.createElement('style');
      st.setAttribute('data-oc-ui', '');
      st.textContent = `:root{color-scheme:light!important}html,body,main[data-oc-canvas]{background:transparent!important;background-image:none!important}main[data-oc-canvas]{min-height:0!important}section[data-artboard]{box-shadow:0 0 0 1px rgba(0,0,0,.07),0 12px 40px rgba(0,0,0,${dark ? '.45' : '.14'})!important}`;
      document.head.append(st);
    }
    const isEmpty = (el: Element | null) => !el || el === document.documentElement || el === document.body || el.matches('main[data-oc-canvas]');

    const isOurs = (el: Element | null) => !!el && !!el.closest('[data-oc-ui]');
    const unique = (s: string) => { try { return document.querySelectorAll(s).length === 1; } catch { return false; } };
    const selectorOf = (start: Element) => {
      const parts: string[] = [];
      let el: Element | null = start;
      while (el && el !== document.documentElement) {
        if (el.id && unique('#' + CSS.escape(el.id))) { parts.unshift('#' + CSS.escape(el.id)); break; }
        let s = el.tagName.toLowerCase();
        const p: Element | null = el.parentElement;
        if (p) {
          const same = Array.from(p.children).filter((c) => c.tagName === el!.tagName);
          if (same.length > 1) s += `:nth-of-type(${same.indexOf(el) + 1})`;
        }
        parts.unshift(s);
        el = p;
      }
      return parts.join(' > ');
    };
    const labelOf = (el: Element) => {
      if (el.hasAttribute('data-artboard')) return el.getAttribute('data-artboard') || 'Artboard';
      const cls = typeof (el as HTMLElement).className === 'string' ? (el as HTMLElement).className.trim().split(/\s+/)[0] : '';
      const own = Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ').replace(/\s+/g, ' ').trim();
      return el.tagName.toLowerCase() + (cls ? '.' + cls : '') + (own ? `  “${own.slice(0, 28)}”` : '');
    };
    const boards = () => { const b = Array.from(document.querySelectorAll('[data-artboard]')); return b.length ? b : [document.body]; };
    const boardOf = (el: Element) => (el.closest('[data-artboard]')?.getAttribute('data-artboard')) || 'Page';
    const box = (el: Element) => { const r = el.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height }; };
    const place = (d: HTMLElement, el: Element | null) => {
      if (!el) { d.style.display = 'none'; return; }
      const b = box(el);
      Object.assign(d.style, { display: 'block', left: b.x + 'px', top: b.y + 'px', width: b.w + 'px', height: b.h + 'px' });
    };
    const bgBehind = (el: Element | null): string => {
      while (el) {
        const c = getComputedStyle(el).backgroundColor;
        if (c && c !== 'transparent' && !/rgba\(.*,\s*0\)$/.test(c)) return c;
        el = el.parentElement;
      }
      return 'rgb(255, 255, 255)';
    };
    const sizeOf = () => {
      const m = document.querySelector('main[data-oc-canvas]') as HTMLElement | null;
      return { w: Math.ceil(Math.max(m ? m.scrollWidth : 0, document.documentElement.scrollWidth)), h: Math.ceil(Math.max(m ? m.scrollHeight : 0, document.documentElement.scrollHeight)) };
    };
    const info = (el: Element) => {
      const cs = getComputedStyle(el);
      const leaf = el.children.length === 0 && !!el.textContent?.trim();
      return {
        selector: selectorOf(el), tag: el.tagName.toLowerCase(), label: labelOf(el), artboard: boardOf(el),
        text: leaf ? el.textContent : null, rect: box(el), behind: bgBehind(el.parentElement),
        styles: {
          color: cs.color, 'background-color': cs.backgroundColor, 'font-size': cs.fontSize, 'font-weight': cs.fontWeight, 'line-height': cs.lineHeight,
          'border-radius': cs.borderTopLeftRadius, padding: cs.padding, gap: cs.gap, opacity: cs.opacity, width: cs.width, height: cs.height, 'text-align': cs.textAlign,
        },
      };
    };
    const select = (el: Element | null) => {
      selected = el;
      place(selBox, el);
      if (el) {
        const b = box(el);
        sizeTag.textContent = `${Math.round(b.w)} × ${Math.round(b.h)}`;
        Object.assign(sizeTag.style, { display: 'block', left: b.x + 'px', top: b.y + b.h + 6 + 'px' });
        post({ type: 'oc-d-select', sel: info(el) });
      } else {
        sizeTag.style.display = 'none';
        post({ type: 'oc-d-select', sel: null });
      }
    };
    const drawLabels = () => {
      labels.replaceChildren();
      const bs = document.querySelectorAll('[data-artboard]');
      bs.forEach((b) => {
        const r = box(b);
        const l = document.createElement('div');
        l.textContent = b.getAttribute('data-artboard') || 'Artboard';
        l.style.cssText = `position:absolute;left:${r.x}px;top:${r.y - 24}px;font:500 13px system-ui,sans-serif;color:${dark ? '#a8a6a0' : '#6b675f'};white-space:nowrap`;
        labels.append(l);
      });
    };
    const drawGrid = () => {
      gridLayer.replaceChildren();
      if (!guides) return;
      for (const b of boards()) {
        const r = box(b);
        const g = document.createElement('div');
        g.style.cssText = `position:absolute;left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px;outline:1px dashed rgba(217,119,87,.8);background-image:linear-gradient(rgba(217,119,87,.12) 1px,transparent 1px),linear-gradient(90deg,rgba(217,119,87,.12) 1px,transparent 1px);background-size:8px 8px`;
        gridLayer.append(g);
      }
    };
    const drawMarks = () => {
      markLayer.replaceChildren();
      for (const m of marks) {
        let el: Element | null = null;
        try { el = document.querySelector(m.selector); } catch {}
        if (!el) continue;
        const r = box(el);
        const o = document.createElement('div');
        o.style.cssText = `position:absolute;left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px;border:2px dashed #f59e0b;border-radius:2px`;
        markLayer.append(o);
      }
      pinLayer.replaceChildren();
      for (const p of pins) {
        let el: Element | null = null;
        try { el = document.querySelector(p.selector); } catch {}
        if (!el) continue;
        const r = box(el);
        const pin = document.createElement('button');
        pin.textContent = String(p.n);
        pin.title = p.body;
        pin.style.cssText = `position:absolute;left:${r.x + r.w - 10}px;top:${r.y - 12}px;width:24px;height:24px;border-radius:12px 12px 12px 3px;border:2px solid #fff;background:#d97757;color:#fff;font:700 11px/20px system-ui,sans-serif;text-align:center;cursor:pointer;box-shadow:0 2px 6px rgba(0,0,0,.25);padding:0`;
        pin.onclick = (e) => { e.stopPropagation(); post({ type: 'oc-d-pin', n: p.n }); };
        pinLayer.append(pin);
      }
    };
    const tree = () => {
      const out: { selector: string; label: string; depth: number; artboard: boolean }[] = [];
      const walk = (el: Element, depth: number) => {
        if (out.length > 500 || isOurs(el) || ['SCRIPT', 'STYLE', 'BR'].includes(el.tagName)) return;
        out.push({ selector: selectorOf(el), label: labelOf(el), depth, artboard: el.hasAttribute('data-artboard') });
        if (depth < 9) for (const c of Array.from(el.children)) walk(c, depth + 1);
      };
      for (const b of boards()) walk(b, 0);
      return out;
    };
    const vars = () => {
      const out: { name: string; value: string }[] = [];
      const seen = new Set<string>();
      for (const sheet of Array.from(document.styleSheets)) {
        let rules: CSSRuleList | null = null;
        try { rules = sheet.cssRules; } catch { continue; }
        for (const rule of Array.from(rules ?? [])) {
          const sr = rule as CSSStyleRule;
          if (sr.selectorText !== ':root' && sr.selectorText !== 'html') continue;
          for (let i = 0; i < sr.style.length; i++) {
            const n = sr.style[i];
            if (n.startsWith('--') && !seen.has(n)) { seen.add(n); out.push({ name: n, value: getComputedStyle(document.documentElement).getPropertyValue(n).trim() || sr.style.getPropertyValue(n).trim() }); }
          }
        }
      }
      return out;
    };
    const report = () => {
      post({ type: 'oc-d-size', ...sizeOf() });
      drawLabels(); drawGrid(); drawMarks();
      if (selected) { place(selBox, selected); const b = box(selected); Object.assign(sizeTag.style, { left: b.x + 'px', top: b.y + b.h + 6 + 'px' }); sizeTag.textContent = `${Math.round(b.w)} × ${Math.round(b.h)}`; }
    };

    // input
    const block = (e: Event) => { if (!isOurs(e.target as Element) && !editing?.contains(e.target as Node)) { e.preventDefault(); e.stopPropagation(); } };
    for (const t of ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'submit', 'auxclick']) document.addEventListener(t, block, true);
    document.addEventListener('mousemove', (e) => {
      const t = e.target as Element;
      if (isOurs(t) || editing) return;
      hover = isEmpty(t) ? null : t;
      place(hoverBox, mode === 'hand' ? null : hover);
      hoverBox.style.borderColor = mode === 'comment' ? '#f59e0b' : '#3b82f6';
    }, true);
    document.addEventListener('mouseleave', () => place(hoverBox, null));
    document.addEventListener('click', (e) => {
      const el = e.target as Element;
      if (isOurs(el) || editing?.contains(el)) return;
      e.preventDefault(); e.stopPropagation();
      if (editing) finishEdit(true);
      if (mode === 'comment') {
        const r = el.getBoundingClientRect();
        const W = Math.max(document.documentElement.scrollWidth, 1), H = Math.max(document.documentElement.scrollHeight, 1);
        post({ type: 'oc-pick', file, selector: selectorOf(el), tag: el.tagName.toLowerCase(), text: ((el as HTMLElement).innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 240), html: el.outerHTML.replace(/\s+/g, ' ').slice(0, 700), point: { x: (r.left + r.width / 2 + scrollX) / W, y: (r.top + r.height / 2 + scrollY) / H } });
        return;
      }
      if (mode !== 'select') return;
      select(isEmpty(el) ? null : el);
    }, true);
    const finishEdit = (commit: boolean) => {
      const el = editing;
      if (!el) return;
      editing = null;
      el.contentEditable = 'false';
      el.removeAttribute('contenteditable');
      if (commit) {
        post({ type: 'oc-d-text', selector: selectorOf(el), tag: el.tagName.toLowerCase(), text: el.textContent ?? '' });
        select(el);
      }
    };
    document.addEventListener('dblclick', (e) => {
      if (mode !== 'select') return;
      const el = e.target as HTMLElement;
      if (isOurs(el) || el.children.length || !el.textContent?.trim()) return;
      e.preventDefault();
      editing = el;
      el.contentEditable = 'true';
      el.focus();
      const r = document.createRange();
      r.selectNodeContents(el);
      getSelection()?.removeAllRanges();
      getSelection()?.addRange(r);
      place(hoverBox, null);
      el.addEventListener('blur', () => finishEdit(true), { once: true });
    }, true);
    document.addEventListener('keydown', (e) => {
      if (editing) {
        if (e.key === 'Escape' || (e.key === 'Enter' && !e.shiftKey)) { e.preventDefault(); editing.blur(); }
        return;
      }
      post({ type: 'oc-d-key', key: e.key, shift: e.shiftKey, mod: e.metaKey || e.ctrlKey, alt: e.altKey });
      if (['+', '=', '-', '0', ' '].includes(e.key) || ((e.metaKey || e.ctrlKey) && e.key === '\\')) e.preventDefault();
    }, true);
    let panFrom: { x: number; y: number } | null = null;
    document.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || editing || !isEmpty(e.target as Element)) return;
      panFrom = { x: e.screenX, y: e.screenY };
      try { document.documentElement.setPointerCapture(e.pointerId); } catch {}
    }, true);
    document.addEventListener('pointermove', (e) => {
      if (!panFrom) return;
      const dx = e.screenX - panFrom.x, dy = e.screenY - panFrom.y;
      if (!dx && !dy) return;
      panFrom = { x: e.screenX, y: e.screenY };
      post({ type: 'oc-d-pan', dx, dy });
    }, true);
    document.addEventListener('pointerup', () => { panFrom = null; }, true);
    document.addEventListener('keyup', (e) => { if (e.key === ' ') post({ type: 'oc-d-keyup', key: ' ' }); }, true);
    addEventListener('wheel', (e) => {
      e.preventDefault();
      post({ type: 'oc-d-wheel', dx: e.deltaX, dy: e.deltaY, mode: e.deltaMode, zoom: e.ctrlKey || e.metaKey, x: e.clientX, y: e.clientY });
    }, { passive: false });

    addEventListener('message', (e) => {
      if (e.source !== parent) return;
      const d = e.data || {};
      const find = (s: string) => { try { return document.querySelector(s); } catch { return null; } };
      if (d.type === 'oc-d-mode') { mode = d.mode; place(hoverBox, null); document.documentElement.style.cursor = mode === 'comment' ? 'crosshair' : ''; }
      else if (d.type === 'oc-picker') { mode = d.active ? 'comment' : 'select'; document.documentElement.style.cursor = d.active ? 'crosshair' : ''; }
      else if (d.type === 'oc-d-style') { const el = find(d.selector) as HTMLElement | null; if (el) { el.style.setProperty(d.prop, d.value); report(); if (el === selected) post({ type: 'oc-d-select', sel: info(el), keep: true }); } }
      else if (d.type === 'oc-d-text') { const el = find(d.selector); if (el) { el.textContent = d.text; report(); } }
      else if (d.type === 'oc-d-var') { document.documentElement.style.setProperty(d.name, d.value); report(); if (selected) post({ type: 'oc-d-select', sel: info(selected), keep: true }); }
      else if (d.type === 'oc-d-pick') { const el = find(d.selector); select(el); if (el) post({ type: 'oc-d-reveal', rect: box(el) }); }
      else if (d.type === 'oc-d-guides') { guides = !!d.on; drawGrid(); }
      else if (d.type === 'oc-d-deselect') select(null);
      else if (d.type === 'oc-marks') { marks = (d.marks || []).filter((m: { file: string }) => m.file === file); drawMarks(); }
      else if (d.type === 'oc-d-pins') { pins = d.pins || []; drawMarks(); }
      else if (d.type === 'oc-d-refresh') { post({ type: 'oc-d-tree', layers: tree() }); post({ type: 'oc-d-vars', vars: vars() }); }
    });
    const ro = new ResizeObserver(() => report());
    ro.observe(document.documentElement);
    if (document.body) ro.observe(document.body);
    addEventListener('load', () => { report(); post({ type: 'oc-d-tree', layers: tree() }); post({ type: 'oc-d-vars', vars: vars() }); });
    report();
    post({ type: 'oc-d-ready', canvas: !!document.querySelector('main[data-oc-canvas]'), boards: document.querySelectorAll('[data-artboard]').length });
    post({ type: 'oc-picker-ready', file });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', setup);
  else setup();
}

// ------------------------------------------------------------------ colour helpers

function parseColor(c: string): [number, number, number, number] | null {
  const m = c.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?\s*\)/);
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : Number(m[4])];
  const x = c.trim().match(/^#([0-9a-f]{3,8})$/i);
  if (!x) return null;
  let s = x[1];
  if (s.length <= 4) s = s.split('').map((ch) => ch + ch).join('');
  return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16), s.length === 8 ? parseInt(s.slice(6, 8), 16) / 255 : 1];
}
const hex = (c: string) => { const p = parseColor(c); return p ? '#' + p.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, '0')).join('') : '#000000'; };
const isColor = (v: string) => /^(#[0-9a-f]{3,8}|rgba?\(|hsla?\()/i.test(v.trim());
function contrast(a: string, b: string) {
  const lum = (c: string) => { const p = parseColor(c) ?? [0, 0, 0, 1]; const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(p[0]) + 0.7152 * f(p[1]) + 0.0722 * f(p[2]); };
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}

// ------------------------------------------------------------------ the canvas view

export function mountDesign(root: HTMLElement, ctx: ViewCtx): MountedView {
  let destroyed = false;
  let frame: HTMLIFrameElement | null = null;
  let revoke: (() => void) | null = null;
  let mode: 'select' | 'comment' | 'hand' = 'select';
  let spaceHeld = false;
  let z = 0.5, tx = 40, ty = 40;
  let size = { w: 1280, h: 800 };
  let fitted = false;
  let moved = false; // keep fitting to the content until the user pans or zooms
  let guides = false;
  let panelOpen = root.clientWidth > 900;
  let panelTab: 'props' | 'layers' | 'tweaks' = 'props';
  let sel: Sel | null = null;
  let layers: Layer[] = [];
  let vars: Var[] = [];
  let threads: Thread[] = [];
  let pending: Edit[] = [];
  let saveTimer: number | undefined;
  let saving: Promise<void> | null = null;

  const world = h('div', { class: 'cv-world' });
  const shield = h('div', { class: 'cv-shield', hidden: true });
  const viewport = h('div', { class: 'cv-viewport' }, world, shield,
    h('div', { id: 'pick-hint', class: 'pick-hint', hidden: true }, icon('target', 14), 'Click any element to comment on it', h('kbd', { text: 'Esc' })),
    h('div', { id: 'pick-composer', class: 'pick-composer', hidden: true }));
  const panel = h('aside', { class: 'cv-panel' });
  const bar = h('div', { class: 'cv-bar' });
  const status = h('span', { class: 'doc-status small saved' });
  root.replaceChildren(h('div', { class: 'cv' }, bar, h('div', { class: 'cv-body' }, viewport, panel)));

  const post = (m: unknown) => frame?.contentWindow?.postMessage(m, '*');
  const apply = () => { world.style.transform = `translate(${tx}px, ${ty}px) scale(${z})`; const zl = bar.querySelector('.cv-zoom'); if (zl) zl.textContent = `${Math.round(z * 100)}%`; };
  const setStatus = (s: 'saved' | 'saving' | 'unsaved' | 'error') => {
    status.className = `doc-status small ${s}`;
    status.textContent = { saved: ctx.hasWork() ? 'Saved' : 'Published version', saving: 'Saving…', unsaved: 'Edited', error: 'Not saved' }[s];
  };

  function zoomAt(nz: number, vx: number, vy: number) {
    moved = true;
    nz = Math.min(4, Math.max(0.05, nz));
    tx = vx - (vx - tx) * (nz / z);
    ty = vy - (vy - ty) * (nz / z);
    z = nz;
    apply();
  }
  function fit() {

    const W = viewport.clientWidth, H = viewport.clientHeight;
    if (!W || !H) return;
    z = Math.min(1, Math.min((W - 80) / size.w, (H - 80) / size.h));
    tx = (W - size.w * z) / 2;
    ty = Math.max(24, (H - size.h * z) / 2);
    apply();
  }
  const zoomBy = (f: number) => zoomAt(z * f, viewport.clientWidth / 2, viewport.clientHeight / 2);

  function setMode(m: typeof mode) {
    mode = m;
    post({ type: 'oc-d-mode', mode: m === 'hand' ? 'hand' : m });
    shield.hidden = !(m === 'hand' || spaceHeld);
    if (m === 'comment') ctx.setFrame(frame);
    drawBar();
  }

  function drawBar() {
    const seg = (m: typeof mode, ic: string, title: string) => h('button', { class: mode === m ? 'on' : '', title, 'aria-label': title, onclick: () => setMode(m) }, icon(ic, 15));
    fill(bar,
      h('div', { class: 'seg icons', role: 'group', 'aria-label': 'Tool' }, seg('select', 'cursor', 'Select (V)'), seg('comment', 'comment', 'Comment (C)'), seg('hand', 'hand', 'Pan (H, or hold Space)')),
      h('span', { class: 'vsep' }),
      iconButton('minus', 'Zoom out (−)', () => zoomBy(1 / 1.25)),
      h('button', { class: 'btn small ghost cv-zoom', title: 'Zoom to 100%', onclick: () => zoomAt(1, viewport.clientWidth / 2, viewport.clientHeight / 2) }, `${Math.round(z * 100)}%`),
      iconButton('plus', 'Zoom in (+)', () => zoomBy(1.25)),
      iconButton('fit', 'Fit to window (0)', () => fit()),
      h('button', { class: `icon-btn ${guides ? 'on' : ''}`, title: 'Layout guides (⇧G)', 'aria-label': 'Layout guides', onclick: () => toggleGuides() }, icon('grid3', 15)),
      h('span', { class: 'grow' }),
      status,
      h('button', { class: `btn small ghost ${panelOpen ? 'on' : ''}`, title: 'Properties (⌘\\)', onclick: () => togglePanel() }, icon('sliders', 14), 'Properties'));
  }

  function toggleGuides() { guides = !guides; post({ type: 'oc-d-guides', on: guides }); drawBar(); }
  function togglePanel() { panelOpen = !panelOpen; drawPanel(); drawBar(); }

  // ---- frame

  async function load() {
    viewport.classList.add('loading');
    try {
      const built = await ctx.preview((file) => `(${designScript.toString()})(${JSON.stringify(file)}, ${ctx.dark});`);
      if (destroyed) { built.revoke(); return; }
      const old = revoke;
      revoke = built.revoke;
      const f = h('iframe', { class: 'cv-frame', sandbox: 'allow-scripts', src: built.url, title: 'Design canvas', allowtransparency: 'true', style: { width: `${size.w}px`, height: `${size.h}px`, colorScheme: 'light' } }) as HTMLIFrameElement;
      f.addEventListener('load', () => setTimeout(() => old?.(), 500), { once: true });
      world.replaceChildren(f);
      frame = f;
      ctx.setFrame(f);
    } catch (e) {
      world.replaceChildren(h('div', { class: 'frame-error' }, h('p', { class: 'error', text: String((e as Error).message ?? e) })));
    } finally {
      viewport.classList.remove('loading');
    }
  }

  const onMessage = (e: MessageEvent) => {
    if (!frame || e.source !== frame.contentWindow) return;
    const d = e.data ?? {};
    switch (d.type) {
      case 'oc-d-size': {
        size = { w: Math.max(200, Number(d.w) || 1280), h: Math.max(200, Number(d.h) || 800) };
        frame.style.width = `${size.w}px`;
        frame.style.height = `${size.h}px`;
        if (!fitted || !moved) { fitted = true; fit(); }
        break;
      }
      case 'oc-d-ready': post({ type: 'oc-d-mode', mode }); if (guides) post({ type: 'oc-d-guides', on: true }); sendPins(); break;
      case 'oc-d-select': sel = d.sel; if (sel && !d.keep && panelTab !== 'props' && panelOpen) panelTab = 'props'; drawPanel(); break;
      case 'oc-d-tree': layers = d.layers ?? []; if (panelTab === 'layers') drawPanel(); break;
      case 'oc-d-vars': vars = d.vars ?? []; if (panelTab === 'tweaks') drawPanel(); break;
      case 'oc-d-text': queue({ kind: 'text', selector: String(d.selector), tag: d.tag ? String(d.tag) : undefined, text: String(d.text) }); post({ type: 'oc-d-refresh' }); break;
      case 'oc-d-wheel': {
        const unit = d.mode === 1 ? 16 : 1;
        const vx = tx + Number(d.x) * z, vy = ty + Number(d.y) * z;
        if (d.zoom) zoomAt(z * Math.exp(-Number(d.dy) * unit * 0.01), vx, vy);
        else { moved = true; tx -= Number(d.dx) * unit; ty -= Number(d.dy) * unit; apply(); }
        break;
      }
      case 'oc-d-key': onKey(d.key, d.shift, d.mod); break;
      case 'oc-d-pan': moved = true; tx += Number(d.dx) || 0; ty += Number(d.dy) || 0; apply(); break;
      case 'oc-pick': mode = 'select'; drawBar(); setTimeout(() => void loadThreads(), 2500); break;
      case 'oc-d-keyup': if (d.key === ' ') { spaceHeld = false; shield.hidden = mode !== 'hand'; } break;
      case 'oc-d-reveal': {
        const r = d.rect;
        const vx = tx + (r.x + r.w / 2) * z, vy = ty + (r.y + r.h / 2) * z;
        if (vx < 0 || vy < 0 || vx > viewport.clientWidth || vy > viewport.clientHeight) { tx += viewport.clientWidth / 2 - vx; ty += viewport.clientHeight / 2 - vy; apply(); }
        break;
      }
      case 'oc-d-pin': { panelOpen = true; panelTab = 'props'; drawPanel(); drawBar(); panel.querySelector(`[data-pin="${d.n}"]`)?.scrollIntoView({ block: 'nearest' }); break; }
    }
  };
  window.addEventListener('message', onMessage);

  function onKey(key: string, shift: boolean, mod: boolean) {
    if (mod && key === '\\') togglePanel();
    else if (mod) return;
    else if (key === 'v' || key === 'V') setMode('select');
    else if (key === 'c') setMode('comment');
    else if (key === 'h') setMode('hand');
    else if (shift && (key === 'G' || key === 'g')) toggleGuides();
    else if (key === '0') fit();
    else if (key === '+' || key === '=') zoomBy(1.25);
    else if (key === '-') zoomBy(1 / 1.25);
    else if (key === ' ') { spaceHeld = true; shield.hidden = false; }
    else if (key === 'Escape') { post({ type: 'oc-d-deselect' }); if (mode === 'comment') setMode('select'); }
  }
  const onDocKey = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement;
    if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || t.isContentEditable) return;
    if (!root.isConnected || document.querySelector('.modal-overlay')) return;
    if ((e.metaKey || e.ctrlKey) && e.key === '\\') { e.preventDefault(); togglePanel(); return; }
    if (e.key === 'Escape' && (mode !== 'select' || sel)) { e.preventDefault(); e.stopPropagation(); onKey('Escape', false, false); if (mode !== 'select') setMode('select'); return; }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (['v', 'V', 'c', 'h', 'G', '0', '+', '=', '-', ' '].includes(e.key)) { e.preventDefault(); e.stopPropagation(); onKey(e.key, e.shiftKey, false); }
  };
  const onDocKeyUp = (e: KeyboardEvent) => { if (e.key === ' ') { spaceHeld = false; shield.hidden = mode !== 'hand'; } };
  document.addEventListener('keydown', onDocKey, true);
  document.addEventListener('keyup', onDocKeyUp, true);

  viewport.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = viewport.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) zoomAt(z * Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top);
    else { moved = true; tx -= e.deltaX; ty -= e.deltaY; apply(); }
  }, { passive: false });
  // Drag to pan: on the empty canvas, with the hand tool, or while holding Space.
  const startPan = (e: PointerEvent) => {
    if (e.button !== 0 && e.button !== 1) return;
    if (e.target !== viewport && e.target !== shield) return;
    if (e.target === viewport && e.button === 0 && mode === 'select') post({ type: 'oc-d-deselect' });
    const sx = e.clientX, sy = e.clientY, ox = tx, oy = ty;
    const target = e.target as HTMLElement;
    target.setPointerCapture(e.pointerId);
    viewport.classList.add('panning');
    const move = (ev: PointerEvent) => { moved = true; tx = ox + ev.clientX - sx; ty = oy + ev.clientY - sy; apply(); };
    const up = () => { target.removeEventListener('pointermove', move); target.removeEventListener('pointerup', up); viewport.classList.remove('panning'); };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
  };
  viewport.addEventListener('pointerdown', startPan);

  // ---- properties panel

  function drawPanel() {
    panel.hidden = !panelOpen;
    if (!panelOpen) return;
    const tab = (id: typeof panelTab, label: string) => h('button', { class: panelTab === id ? 'on' : '', onclick: () => { panelTab = id; if (id !== 'props') post({ type: 'oc-d-refresh' }); drawPanel(); } }, label);
    const body = panelTab === 'props' ? propsView() : panelTab === 'layers' ? layersView() : tweaksView();
    fill(panel,
      h('div', { class: 'cv-panel-head' }, h('div', { class: 'seg' }, tab('props', 'Design'), tab('layers', 'Layers'), tab('tweaks', 'Tweaks')), h('span', { class: 'grow' }), iconButton('x', 'Close (⌘\\)', () => togglePanel())),
      h('div', { class: 'cv-panel-body' }, body));
  }

  function field(label: string, control: Node, extra?: Node | null) {
    return h('label', { class: 'pf' }, h('span', { class: 'pf-label', text: label }), control, extra ?? null);
  }

  function styleInput(prop: string, value: string, kind: 'px' | 'text' | 'color' | 'select', opts?: string[]) {
    if (!sel) return h('span');
    const selector = sel.selector;
    const tag = sel.tag;
    const set = (v: string) => { post({ type: 'oc-d-style', selector, prop, value: v }); queue({ kind: 'style', selector, tag, prop, value: v }); };
    if (kind === 'color') {
      const none = parseColor(value)?.[3] === 0;
      const text = h('input', { class: 'input pf-hex', value: none ? '' : hex(value), placeholder: 'None', spellcheck: 'false' }) as HTMLInputElement;
      const pick = h('input', { type: 'color', class: `pf-swatch ${none ? 'none' : ''}`, value: none ? '#ffffff' : hex(value), title: none ? 'No fill' : undefined }) as HTMLInputElement;
      pick.addEventListener('input', () => { pick.classList.remove('none'); text.value = pick.value; set(pick.value); });
      text.addEventListener('change', () => {
        if (!text.value.trim()) { pick.classList.add('none'); set('transparent'); }
        else if (isColor(text.value)) { pick.classList.remove('none'); pick.value = hex(text.value); set(text.value); }
      });
      return h('div', { class: 'pf-color' }, pick, text);
    }
    if (kind === 'select') {
      const s = h('select', { class: 'input' }, ...opts!.map((o) => h('option', { value: o, text: o, selected: o === value }))) as HTMLSelectElement;
      s.addEventListener('change', () => set(s.value));
      return s;
    }
    const shown = kind === 'px' ? value.replace(/px$/, '').replace(/^(-?\d+\.\d)\d+$/, '$1') : value.replace(/(\d+\.\d)\d+px/g, '$1px');
    const input = h('input', { class: 'input', value: shown, spellcheck: 'false' }) as HTMLInputElement;
    input.addEventListener('change', () => { const v = input.value.trim(); set(kind === 'px' && /^-?[\d.]+$/.test(v) ? `${v}px` : v); });
    input.addEventListener('keydown', (e) => {
      if (kind !== 'px' || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
      const n = parseFloat(input.value);
      if (Number.isNaN(n)) return;
      e.preventDefault();
      input.value = String(+(n + (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : 1)).toFixed(2));
      set(`${input.value}px`);
    });
    return input;
  }

  function contrastBadge(fg: string, bg: string) {
    const fgC = parseColor(fg), bgC = parseColor(bg);
    if (!fgC || !bgC || fgC[3] === 0) return null;
    const r = contrast(fg, bg);
    const grade = r >= 7 ? 'AAA' : r >= 4.5 ? 'AA' : r >= 3 ? 'AA large' : 'Low';
    return h('span', { class: `pf-contrast ${r >= 4.5 ? 'ok' : r >= 3 ? 'mid' : 'bad'}`, title: `Contrast ${r.toFixed(2)}:1 against the background behind it` }, `${grade} ${r.toFixed(1)}`);
  }

  function propsView() {
    const pins = threads.filter((t) => t.state === 'open' && (t.anchor as { selector?: string } | undefined)?.selector);
    if (!sel) {
      return h('div', { class: 'pf-empty' },
        h('p', { class: 'muted', text: 'Select an element on the canvas to edit it. Double-click text to change it.' }),
        h('div', { class: 'kbd-list small' }, ...[['Select', 'V'], ['Comment', 'C'], ['Pan', 'H / Space'], ['Fit', '0'], ['Guides', '⇧G'], ['Panel', '⌘\\']].map(([a, b]) => h('div', { class: 'kbd-row' }, h('span', { text: a }), h('kbd', { text: b })))),
        pins.length ? pinList(pins) : null);
    }
    const s = sel.styles;
    const bgSet = parseColor(s['background-color'])?.[3] !== 0;
    const mine = pins.filter((t) => (t.anchor as { selector?: string }).selector === sel!.selector);
    return h('div', { class: 'pf-list' },
      h('div', { class: 'pf-sel' }, h('span', { class: 'pf-tag', text: sel.tag }), h('span', { class: 'ellipsis grow', text: sel.label.replace(/^\S+\s*/, '') || sel.label }), h('span', { class: 'muted small', text: sel.artboard })),
      h('div', { class: 'row-actions' },
        h('button', { class: 'btn small', onclick: () => { ctx.setFrame(frame); post({ type: 'oc-picker', active: true }); setMode('comment'); } }, icon('comment', 13), 'Comment'),
        h('button', { class: 'btn small', onclick: () => void askAgent() }, icon('sparkle', 13), 'Ask agent')),
      sel.text !== null ? h('div', { class: 'pf-group' }, h('div', { class: 'pf-title', text: 'Text' }), textField()) : null,
      h('div', { class: 'pf-group' }, h('div', { class: 'pf-title', text: 'Typography' }),
        h('div', { class: 'pf-grid' },
          field('Size', styleInput('font-size', s['font-size'], 'px')),
          field('Weight', styleInput('font-weight', s['font-weight'], 'select', ['300', '400', '500', '600', '700', '800'])),
          field('Line height', styleInput('line-height', s['line-height'], 'text')),
          field('Align', styleInput('text-align', s['text-align'], 'select', ['left', 'center', 'right', 'start', 'end', 'justify']))),
        field('Color', styleInput('color', s.color, 'color'), contrastBadge(s.color, bgSet ? s['background-color'] : sel.behind))),
      h('div', { class: 'pf-group' }, h('div', { class: 'pf-title', text: 'Fill' }), field('Background', styleInput('background-color', s['background-color'], 'color'))),
      h('div', { class: 'pf-group' }, h('div', { class: 'pf-title', text: 'Layout' }),
        h('div', { class: 'pf-grid' },
          field('Width', styleInput('width', s.width, 'px')),
          field('Height', styleInput('height', s.height, 'px')),
          field('Padding', styleInput('padding', s.padding, 'text')),
          field('Gap', styleInput('gap', s.gap === 'normal' ? '0px' : s.gap, 'px')),
          field('Radius', styleInput('border-radius', s['border-radius'], 'px')),
          field('Opacity', styleInput('opacity', s.opacity, 'text')))),
      mine.length ? pinList(mine) : null);
  }

  function pinList(list: Thread[]) {
    return h('div', { class: 'pf-group' }, h('div', { class: 'pf-title', text: 'Comments' }),
      ...list.map((t) => h('div', { class: 'pf-comment', 'data-pin': String(threads.indexOf(t) + 1), onclick: () => post({ type: 'oc-d-pick', selector: (t.anchor as { selector: string }).selector }) },
        h('span', { class: 'pf-pin', text: String(threads.indexOf(t) + 1) }),
        h('div', { class: 'grow' }, h('div', { class: 'small muted', text: `${t.author.displayName} · ${timeAgo(t.createdAt)}` }), h('div', { text: t.body })))));
  }

  function textField() {
    const ta = h('textarea', { class: 'input', rows: 2, text: sel!.text ?? '' }) as HTMLTextAreaElement;
    const selector = sel!.selector;
    const tag = sel!.tag;
    ta.addEventListener('input', () => { post({ type: 'oc-d-text', selector, text: ta.value }); queue({ kind: 'text', selector, tag, text: ta.value }); });
    return ta;
  }

  async function askAgent() {
    if (!sel) return;
    const t = sel;
    const input = h('textarea', { class: 'input', rows: 3, placeholder: 'What should change about this element?' }) as HTMLTextAreaElement;
    const box = panel.querySelector('.pf-list');
    const card = h('div', { class: 'pf-ask' }, input, h('div', { class: 'row-actions' }, h('span', { class: 'grow' }),
      h('button', { class: 'btn small ghost', onclick: () => card.remove() }, 'Cancel'),
      h('button', { class: 'btn small primary', onclick: async () => {
        const ask = input.value.trim();
        if (!ask) return;
        card.remove();
        await flush();
        await ctx.sendToAgent(`In the design (${ctx.entryPath()}), on artboard "${t.artboard}", change the element <${t.tag}> \`${t.selector}\`${t.text ? ` ("${t.text.slice(0, 80)}")` : ''}:\n${ask}`, `Design: ${ask}`);
      } }, icon('send', 13), 'Send')));
    box?.prepend(card);
    input.focus();
  }

  function layersView() {
    if (!layers.length) return h('p', { class: 'muted pf-empty', text: 'Loading layers…' });
    return h('div', { class: 'layers' }, ...layers.map((l) => h('button', {
      class: `layer ${sel?.selector === l.selector ? 'on' : ''} ${l.artboard ? 'board' : ''}`, style: { paddingLeft: `${8 + l.depth * 12}px` },
      title: l.selector, onclick: () => post({ type: 'oc-d-pick', selector: l.selector }),
    }, icon(l.artboard ? 'monitor' : /^(h\d|p|span|a|button|li|label)\b/.test(l.label) ? 'heading' : 'box', 12), h('span', { class: 'ellipsis', text: l.label }))));
  }

  function tweaksView() {
    const ask = h('button', { class: 'btn small', onclick: async () => {
      await flush();
      await ctx.sendToAgent(`Make this design easier to adjust: move its key values (brand and text colours, spacing scale, corner radius, type sizes) into CSS custom properties on :root with clear names, and use them throughout ${ctx.entryPath()}. Keep the look the same.`, 'Add adjustment controls');
    } }, icon('sparkle', 13), 'Ask agent for more');
    if (!vars.length) {
      return h('div', { class: 'pf-empty' }, h('p', { class: 'muted', text: 'Tweaks are the design’s CSS custom properties on :root. This design has none yet.' }), ask);
    }
    return h('div', { class: 'pf-list' }, ...vars.map((v) => tweak(v)), h('div', { class: 'row-actions' }, ask));
  }

  function tweak(v: Var) {
    const label = v.name.replace(/^--/, '').replace(/[-_]+/g, ' ');
    const set = (value: string) => { v.value = value; post({ type: 'oc-d-var', name: v.name, value }); queue({ kind: 'var', name: v.name, value }); };
    if (isColor(v.value)) {
      const text = h('input', { class: 'input pf-hex', value: v.value, spellcheck: 'false' }) as HTMLInputElement;
      const pick = h('input', { type: 'color', class: 'pf-swatch', value: hex(v.value) }) as HTMLInputElement;
      pick.addEventListener('input', () => { text.value = pick.value; set(pick.value); });
      text.addEventListener('change', () => { if (isColor(text.value)) { pick.value = hex(text.value); set(text.value.trim()); } });
      return field(label, h('div', { class: 'pf-color' }, pick, text));
    }
    const m = v.value.match(/^(-?[\d.]+)(px|rem|em|%|vw|vh|)$/);
    if (m) {
      const n = parseFloat(m[1]), unit = m[2];
      const max = unit === 'px' ? Math.max(48, Math.ceil(n * 3)) : unit === '' ? Math.max(2, n * 3) : Math.max(4, n * 3);
      const step = unit === 'px' || unit === '%' ? 1 : 0.05;
      const out = h('span', { class: 'pf-val', text: v.value });
      const range = h('input', { type: 'range', min: '0', max: String(max), step: String(step), value: String(n) }) as HTMLInputElement;
      range.addEventListener('input', () => { const val = `${+Number(range.value).toFixed(2)}${unit}`; out.textContent = val; set(val); });
      return field(label, h('div', { class: 'pf-slider' }, range, out));
    }
    const input = h('input', { class: 'input', value: v.value, spellcheck: 'false' }) as HTMLInputElement;
    input.addEventListener('change', () => set(input.value.trim()));
    return field(label, input);
  }

  // ---- saving edits back into the source

  function queue(e: Edit) {
    // Later edits to the same thing replace earlier ones.
    pending = pending.filter((p) => !(p.kind === e.kind && (p.kind === 'var' ? p.name === (e as typeof p).name : p.selector === (e as { selector: string }).selector && (p.kind !== 'style' || p.prop === (e as typeof p).prop))));
    pending.push(e);
    setStatus('unsaved');
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => void flush(), 700);
  }

  async function flush(): Promise<void> {
    clearTimeout(saveTimer);
    if (saving) { await saving; if (!pending.length) return; }
    if (!pending.length) return;
    const edits = pending;
    pending = [];
    setStatus('saving');
    saving = (async () => {
      const path = ctx.entryPath();
      let text = new TextDecoder().decode(await ctx.read(path));
      const domEdits = edits.filter((e) => e.kind !== 'var');
      if (domEdits.length) {
        const doc = new DOMParser().parseFromString(text, 'text/html');
        let missed = 0;
        for (const e of domEdits) {
          let el: HTMLElement | null = null;
          try { el = doc.querySelector((e as { selector: string }).selector); } catch {}
          // The page's own scripts can reorder elements; skip rather than edit the wrong one.
          const tag = (e as { tag?: string }).tag;
          if (!el || (tag && el.tagName.toLowerCase() !== tag)) { missed++; continue; }
          if (e.kind === 'style') el.style.setProperty(e.prop, e.value);
          else if (e.kind === 'text') el.textContent = e.text;
        }
        if (missed) toastError(new Error(`${missed} change${missed === 1 ? '' : 's'} could not be matched to the file (the page builds that part with a script). Ask the agent to make ${missed === 1 ? 'it' : 'them'} instead.`));
        text = '<!doctype html>\n' + doc.documentElement.outerHTML + '\n';
      }
      for (const e of edits) {
        if (e.kind !== 'var') continue;
        const re = new RegExp(`(${e.name.replace(/[-\\^$*+?.()|[\]{}]/g, '\\$&')}\\s*:\\s*)([^;}{]+)`);
        if (re.test(text)) text = text.replace(re, (_, a) => `${a}${e.value}`);
        else text = text.replace(/<\/head>/i, `<style>:root { ${e.name}: ${e.value}; }</style>\n</head>`);
      }
      await ctx.write(path, text);
    })()
      .then(() => { if (!destroyed) setStatus(pending.length ? 'unsaved' : 'saved'); })
      .catch((err) => { pending = [...edits, ...pending]; if (!destroyed) setStatus('error'); toastError(err); })
      .finally(() => { saving = null; });
    return saving;
  }

  // ---- comment pins

  async function loadThreads() {
    try { threads = await ctx.comments.list(); } catch { threads = []; }
    sendPins();
    if (panelTab === 'props') drawPanel();
  }
  function sendPins() {
    post({ type: 'oc-d-pins', pins: threads.map((t, i) => ({ t, n: i + 1 })).filter(({ t }) => t.state === 'open' && (t.anchor as { selector?: string } | undefined)?.selector).map(({ t, n }) => ({ n, selector: (t.anchor as { selector: string }).selector, body: t.body })) });
  }

  const ro = new ResizeObserver(() => { if (!moved) fit(); });
  ro.observe(viewport);

  drawBar();
  drawPanel();
  setStatus('saved');
  apply();
  void load();
  void loadThreads();

  return {
    flush,
    cancel() {
      clearTimeout(saveTimer);
      pending = [];
    },
    destroy() {
      destroyed = true;
      if (pending.length) void flush();
      window.removeEventListener('message', onMessage);
      document.removeEventListener('keydown', onDocKey, true);
      document.removeEventListener('keyup', onDocKeyUp, true);
      ro.disconnect();
      ctx.setFrame(null);
      setTimeout(() => revoke?.(), 1000);
    },
  };
}
