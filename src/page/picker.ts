// ------------------------------------------------------------------ element picker (runs inside the preview frame)

/** Injected into every previewed HTML page. Must be self-contained: it is serialised with toString(). */
export function pickerScript(file: string) {
  let active = false;
  let hover: Element | null = null;
  let marks: { n: number; selector: string }[] = [];
  const Z = '2147483647';
  const post = (msg: unknown) => parent.postMessage(msg, '*');
  const setup = () => {
    const box = document.createElement('div');
    box.setAttribute('data-oc-ui', '');
    box.style.cssText = `position:fixed;pointer-events:none;z-index:${Z};border:2px solid #3b82f6;background:rgba(59,130,246,.12);border-radius:2px;display:none;transition:all .05s`;
    const tag = document.createElement('div');
    tag.setAttribute('data-oc-ui', '');
    tag.style.cssText = `position:fixed;pointer-events:none;z-index:${Z};background:#3b82f6;color:#fff;font:11px/1.4 ui-monospace,monospace;padding:1px 5px;border-radius:3px;display:none;max-width:60vw;overflow:hidden;text-overflow:ellipsis;white-space:nowrap`;
    const layer = document.createElement('div');
    layer.setAttribute('data-oc-ui', '');
    layer.style.cssText = `position:absolute;left:0;top:0;width:0;height:0;z-index:${Z};pointer-events:none`;
    document.documentElement.append(box, tag, layer);

    const isOurs = (el: Element | null) => !!el && !!el.closest('[data-oc-ui]');
    const unique = (s: string) => {
      try { return document.querySelectorAll(s).length === 1; } catch { return false; }
    };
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
    const place = (el: Element | null) => {
      if (!el || !active) { box.style.display = tag.style.display = 'none'; return; }
      const r = el.getBoundingClientRect();
      Object.assign(box.style, { display: 'block', left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
      const cls = typeof (el as HTMLElement).className === 'string' && (el as HTMLElement).className.trim() ? '.' + (el as HTMLElement).className.trim().split(/\s+/).slice(0, 2).join('.') : '';
      tag.textContent = el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + cls;
      Object.assign(tag.style, { display: 'block', left: Math.max(0, r.left) + 'px', top: Math.max(0, r.top - 20) + 'px' });
    };
    const drawMarks = () => {
      layer.replaceChildren();
      for (const m of marks) {
        let el: Element | null = null;
        try { el = document.querySelector(m.selector); } catch {}
        if (!el) continue;
        const r = el.getBoundingClientRect();
        const outline = document.createElement('div');
        outline.style.cssText = `position:absolute;left:${r.left + scrollX}px;top:${r.top + scrollY}px;width:${r.width}px;height:${r.height}px;border:2px dashed #f59e0b;border-radius:2px`;
        const pin = document.createElement('div');
        pin.textContent = String(m.n);
        pin.style.cssText = `position:absolute;left:${r.left + scrollX - 9}px;top:${r.top + scrollY - 9}px;width:18px;height:18px;border-radius:9px;background:#f59e0b;color:#000;font:600 11px/18px system-ui,sans-serif;text-align:center;box-shadow:0 1px 3px rgba(0,0,0,.4)`;
        layer.append(outline, pin);
      }
    };
    const stop = (e: Event) => { if (active && !isOurs(e.target as Element)) { e.preventDefault(); e.stopPropagation(); } };
    document.addEventListener('mousemove', (e) => {
      if (!active) return;
      const t = e.target as Element;
      if (isOurs(t)) return;
      hover = t;
      place(hover);
    }, true);
    for (const type of ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'submit', 'dblclick']) document.addEventListener(type, stop, true);
    document.addEventListener('click', (e) => {
      if (!active) return;
      const el = e.target as Element;
      if (isOurs(el)) return;
      e.preventDefault();
      e.stopPropagation();
      const r = el.getBoundingClientRect();
      const W = Math.max(document.documentElement.scrollWidth, 1);
      const H = Math.max(document.documentElement.scrollHeight, 1);
      const clamp = (v: number) => Math.min(1, Math.max(0, v));
      active = false;
      place(null);
      document.documentElement.style.cursor = '';
      post({
        type: 'oc-pick',
        file,
        selector: selectorOf(el),
        tag: el.tagName.toLowerCase(),
        text: ((el as HTMLElement).innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 240),
        html: el.outerHTML.replace(/\s+/g, ' ').slice(0, 700),
        point: { x: clamp((r.left + r.width / 2 + scrollX) / W), y: clamp((r.top + r.height / 2 + scrollY) / H) },
      });
    }, true);
    document.addEventListener('keydown', (e) => {
      if (active && e.key === 'Escape') {
        active = false;
        place(null);
        document.documentElement.style.cursor = '';
        post({ type: 'oc-pick-cancel' });
      }
    }, true);
    addEventListener('scroll', () => place(hover), true);
    addEventListener('resize', () => { place(hover); drawMarks(); });
    addEventListener('message', (e) => {
      if (e.source !== parent) return;
      const d = e.data || {};
      if (d.type === 'oc-picker') {
        active = !!d.active;
        document.documentElement.style.cursor = active ? 'crosshair' : '';
        if (!active) place(null);
      } else if (d.type === 'oc-marks') {
        marks = (d.marks || []).filter((m: { file: string }) => m.file === file);
        drawMarks();
      }
    });
    addEventListener('load', drawMarks);
    post({ type: 'oc-picker-ready', file });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', setup);
  else setup();
}

