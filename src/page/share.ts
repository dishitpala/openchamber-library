// Share dialog and exports, after Claude's Share / Export controls.
import { h, fill, icon } from './kit';
import { host, svc, toastError, toastOk } from './api';

// ------------------------------------------------------------------ share dialog

export type AccessSetting = 'restricted' | 'account_required' | 'public_link';

const OPTIONS: { id: AccessSetting; icon: string; title: string; text: (server: string) => string }[] = [
  { id: 'restricted', icon: 'lock', title: 'Only people invited', text: () => 'Only you and people the Artifact Server lets in can open it.' },
  { id: 'account_required', icon: 'users', title: 'Members of your Artifact Server', text: (s) => `Anyone who can sign in to ${s} can open it.` },
  { id: 'public_link', icon: 'globe', title: 'Anyone with the link', text: () => 'No sign-in needed. Anyone who gets the link can view it.' },
];

export function openShareDialog(o: {
  name: string;
  access: AccessSetting;
  link: string;
  serverUrl: string;
  onChange: (next: AccessSetting) => Promise<{ warning?: string | null }>;
}) {
  const server = (() => { try { return new URL(o.serverUrl).host; } catch { return 'the Artifact Server'; } })();
  let access = o.access;
  let busy = false;
  const list = h('div', { class: 'share-options', role: 'radiogroup', 'aria-label': 'Who has access' });
  const note = h('div', { class: 'share-note', hidden: true });
  const draw = () => fill(list, ...OPTIONS.map((opt) =>
    h('button', { class: `share-opt ${access === opt.id ? 'on' : ''}`, role: 'radio', 'aria-checked': access === opt.id ? 'true' : 'false', disabled: busy, onclick: () => choose(opt.id) },
      h('span', { class: 'share-ic' }, icon(opt.icon, 16)),
      h('span', { class: 'grow' }, h('span', { class: 'share-title', text: opt.title }), h('span', { class: 'share-text', text: opt.text(server) })),
      access === opt.id ? icon('check', 16) : h('span', { class: 'ic', style: { width: '16px' } }))));
  const choose = async (next: AccessSetting) => {
    if (next === access || busy) return;
    const prev = access;
    access = next;
    busy = true;
    draw();
    try {
      const r = await o.onChange(next);
      note.hidden = !r.warning;
      note.textContent = r.warning ?? '';
      toastOk(next === 'public_link' ? 'Anyone with the link can view it now' : 'Sharing updated');
    } catch (e) {
      access = prev;
      toastError(e);
    } finally {
      busy = false;
      draw();
    }
  };
  draw();
  const linkInput = h('input', { class: 'input', readonly: true, value: o.link, onfocus: (e: Event) => (e.target as HTMLInputElement).select() }) as HTMLInputElement;
  const overlay = h('div', { class: 'modal-overlay', onmousedown: (e: MouseEvent) => e.target === overlay && close() },
    h('div', { class: 'modal share', role: 'dialog', 'aria-modal': 'true', 'aria-label': `Share ${o.name}` },
      h('div', { class: 'modal-head' }, h('h3', { class: 'ellipsis', text: `Share “${o.name}”` }), h('span', { class: 'grow' }),
        h('button', { class: 'icon-btn', title: 'Close', 'aria-label': 'Close', onclick: () => close() }, icon('x'))),
      h('div', { class: 'share-label', text: 'Who has access' }),
      list,
      note,
      h('div', { class: 'share-label', text: 'Link' }),
      h('div', { class: 'share-link' }, linkInput,
        h('button', { class: 'btn', onclick: () => host.writeClipboard(o.link).then(() => toastOk('Link copied')).catch(toastError) }, icon('link', 14), 'Copy link')),
      h('p', { class: 'hint' }, 'People and roles are managed on the Artifact Server. ',
        h('button', { class: 'link-btn inline', onclick: () => void host.openUrl(o.serverUrl) }, `Open ${server}`, icon('external', 11))),
      h('div', { class: 'modal-actions' }, h('button', { class: 'btn primary', onclick: () => close() }, 'Done'))));
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  function close() {
    overlay.remove();
    document.removeEventListener('keydown', onKey, true);
  }
  document.body.append(overlay);
  document.addEventListener('keydown', onKey, true);
  (list.querySelector('.share-opt.on') as HTMLElement | null)?.focus();
}

// ------------------------------------------------------------------ saving exports

export async function saveExport(name: string, data: string | Uint8Array) {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const res = await host.serviceRequest({ method: 'PUT', path: '/downloads', query: { name }, bytes: copy });
  if (res.status >= 400) throw new Error(`Could not save the export (${res.status})`);
  const out = JSON.parse(res.body ?? '{}') as { path: string };
  savedToast(out.path);
  return out.path;
}

export function savedToast(path: string) {
  toastOk(`Saved to ${path.replace(/^\/(home|Users)\/[^/]+/, '~')}`);
}

export async function saveZip(artifactId: string, versionId?: string) {
  const r = await svc<{ path: string }>('POST', `/artifacts/${encodeURIComponent(artifactId)}/export`, undefined, versionId ? { versionId } : undefined);
  savedToast(r.path);
}

// ------------------------------------------------------------------ HTML → Markdown / text / Word

export function slug(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'export';
}

export function htmlToMarkdown(root: Element): string {
  const out: string[] = [];
  const inline = (n: Node): string => {
    if (n.nodeType === Node.TEXT_NODE) return (n.textContent ?? '').replace(/\s+/g, ' ');
    if (!(n instanceof Element)) return '';
    const inner = Array.from(n.childNodes).map(inline).join('');
    switch (n.tagName) {
      case 'STRONG': case 'B': return inner.trim() ? `**${inner.trim()}**` : '';
      case 'EM': case 'I': return inner.trim() ? `*${inner.trim()}*` : '';
      case 'S': case 'DEL': return `~~${inner}~~`;
      case 'CODE': return `\`${n.textContent ?? ''}\``;
      case 'A': return `[${inner}](${n.getAttribute('href') ?? ''})`;
      case 'BR': return '  \n';
      case 'IMG': return `![${n.getAttribute('alt') ?? ''}](${n.getAttribute('src') ?? ''})`;
      default: return inner;
    }
  };
  const block = (el: Element, indent = '') => {
    const t = el.tagName;
    if (/^H[1-6]$/.test(t)) out.push(`${'#'.repeat(Number(t[1]))} ${inline(el).trim()}`, '');
    else if (t === 'P') { const s = inline(el).trim(); if (s) out.push(indent + s, ''); }
    else if (t === 'BLOCKQUOTE') out.push(...inline(el).trim().split('\n').map((l) => `> ${l}`), '');
    else if (t === 'PRE') out.push('```', el.textContent ?? '', '```', '');
    else if (t === 'HR') out.push('---', '');
    else if (t === 'UL' || t === 'OL') {
      Array.from(el.children).forEach((li, i) => {
        const nested = Array.from(li.children).filter((c) => c.tagName === 'UL' || c.tagName === 'OL');
        const text = Array.from(li.childNodes).filter((c) => !(c instanceof Element && nested.includes(c))).map(inline).join('').trim();
        out.push(`${indent}${t === 'OL' ? `${i + 1}.` : '-'} ${text}`);
        for (const n of nested) block(n, indent + '   ');
      });
      if (!indent) out.push('');
    } else if (t === 'TABLE') {
      const rows = Array.from(el.querySelectorAll('tr')).map((r) => Array.from(r.children).map((c) => inline(c).trim().replace(/\|/g, '\\|')));
      if (rows.length) {
        out.push(`| ${rows[0].join(' | ')} |`, `| ${rows[0].map(() => '---').join(' | ')} |`, ...rows.slice(1).map((r) => `| ${r.join(' | ')} |`), '');
      }
    } else if (t === 'SECTION' && el.hasAttribute('data-tab')) {
      Array.from(el.children).forEach((c) => block(c));
    } else if (['DIV', 'SECTION', 'ARTICLE', 'MAIN', 'HEADER', 'FOOTER', 'BODY'].includes(t)) {
      Array.from(el.childNodes).forEach((c) => {
        if (c instanceof Element) block(c, indent);
        else if (c.textContent?.trim()) out.push(c.textContent.trim(), '');
      });
    } else if (!['SCRIPT', 'STYLE', 'TEMPLATE'].includes(t)) {
      const s = inline(el).trim();
      if (s) out.push(s, '');
    }
  };
  block(root);
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

export function htmlToText(root: Element) {
  return htmlToMarkdown(root).replace(/^#+\s/gm, '').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/\*([^*]+)\*/g, '$1').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
}

/** Word opens HTML saved with a .doc name and the Office namespaces. */
export function htmlToWord(title: string, bodyHtml: string, css: string) {
  return `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">
<head><meta charset="utf-8"><title>${title.replace(/</g, '&lt;')}</title>
<!--[if gte mso 9]><xml><w:WordDocument><w:View>Print</w:View><w:Zoom>100</w:Zoom></w:WordDocument></xml><![endif]-->
<style>${css}</style></head><body>${bodyHtml}</body></html>`;
}
