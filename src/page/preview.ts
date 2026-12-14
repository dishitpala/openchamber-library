import { pickerScript } from './picker';

// Renders an artifact's files for the sandboxed preview frame.
// The frame has an opaque origin, so it cannot load blob: URLs this page creates.
// Sub-resources (CSS, JS, images, fonts, other pages) are embedded as data: URLs;
// only the entry document is handed over as a blob URL for the frame to navigate to.

const MIME: Record<string, string> = {
  html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', json: 'application/json',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
  ico: 'image/x-icon', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', mp4: 'video/mp4', webm: 'video/webm',
  mp3: 'audio/mpeg', wav: 'audio/wav', md: 'text/markdown', txt: 'text/plain', pdf: 'application/pdf', csv: 'text/csv', xml: 'application/xml',
};
export const mimeOf = (p: string) => MIME[p.split('.').pop()!.toLowerCase()] ?? 'application/octet-stream';

function base64(bytes: Uint8Array) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
const dataUrl = (path: string, bytes: Uint8Array) => `data:${mimeOf(path)};base64,${base64(bytes)}`;
const textDataUrl = (path: string, text: string) => dataUrl(path, new TextEncoder().encode(text));

export function resolveRel(fromPath: string, ref: string): string | null {
  if (!ref || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(ref)) return null;
  const clean = ref.split('#')[0].split('?')[0];
  if (!clean) return null;
  const parts = clean.startsWith('/') ? [] : fromPath.split('/').slice(0, -1);
  for (const seg of clean.replace(/^\/+/, '').split('/')) {
    if (seg === '..') parts.pop();
    else if (seg !== '.' && seg !== '') parts.push(seg);
  }
  try {
    return decodeURIComponent(parts.join('/'));
  } catch {
    return parts.join('/');
  }
}

export type BuiltPreview = { url: string; revoke: () => void };

export async function buildPreview(paths: string[], entry: string, read: (p: string) => Promise<Uint8Array>, inject?: (file: string) => string): Promise<BuiltPreview> {
  const bytes = new Map<string, Uint8Array>();
  await Promise.all(paths.map(async (p) => bytes.set(p, await read(p))));
  if (!bytes.has(entry)) throw new Error(`The entry file ${entry} is missing.`);
  const dec = new TextDecoder();
  const urls = new Map<string, string>();

  for (const p of paths) if (!/\.(html?|css)$/i.test(p)) urls.set(p, dataUrl(p, bytes.get(p)!));

  const rewriteCss = (from: string, text: string) =>
    text.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (m, q, ref) => {
      const target = resolveRel(from, ref);
      return target && urls.has(target) ? `url(${q}${urls.get(target)}${q})` : m;
    }).replace(/@import\s+(['"])([^'"]+)\1/g, (m, q, ref) => {
      const target = resolveRel(from, ref);
      return target && urls.has(target) ? `@import ${q}${urls.get(target)}${q}` : m;
    });
  // CSS can import CSS; two passes resolve one level of nesting.
  for (let pass = 0; pass < 2; pass++) {
    for (const p of paths) if (/\.css$/i.test(p)) urls.set(p, textDataUrl(p, rewriteCss(p, dec.decode(bytes.get(p)!))));
  }

  const rewriteHtml = (from: string, text: string) => {
    const doc = new DOMParser().parseFromString(text, 'text/html');
    for (const el of Array.from(doc.querySelectorAll('[src],[href],[poster],[data]'))) {
      for (const attr of ['src', 'href', 'poster', 'data']) {
        const v = el.getAttribute(attr);
        if (!v) continue;
        const target = resolveRel(from, v);
        if (target && urls.has(target)) el.setAttribute(attr, urls.get(target)!);
      }
    }
    for (const el of Array.from(doc.querySelectorAll('[srcset]'))) {
      el.setAttribute('srcset', el.getAttribute('srcset')!.split(',').map((part) => {
        const [u, ...rest] = part.trim().split(/\s+/);
        const target = resolveRel(from, u);
        return [target && urls.has(target) ? urls.get(target) : u, ...rest].join(' ');
      }).join(', '));
    }
    for (const el of Array.from(doc.querySelectorAll('style'))) el.textContent = rewriteCss(from, el.textContent ?? '');
    for (const el of Array.from(doc.querySelectorAll('[style]'))) el.setAttribute('style', rewriteCss(from, el.getAttribute('style')!));
    const picker = doc.createElement('script');
    picker.setAttribute('data-oc-picker', '');
    picker.textContent = inject ? inject(from) : `(${pickerScript.toString()})(${JSON.stringify(from)});`;
    if (picker.textContent) (doc.head ?? doc.documentElement).prepend(picker);
    return '<!doctype html>\n' + doc.documentElement.outerHTML;
  };

  const pages = paths.filter((p) => /\.html?$/i.test(p) && p !== entry);
  // Pages link to each other; give every page a placeholder first so links resolve, then fill them in.
  for (const p of pages) urls.set(p, textDataUrl(p, '<!doctype html><title>Loading</title>'));
  for (const p of pages) urls.set(p, textDataUrl(p, rewriteHtml(p, dec.decode(bytes.get(p)!))));

  if (!/\.html?$/i.test(entry)) {
    const url = URL.createObjectURL(new Blob([bytes.get(entry)! as BlobPart], { type: mimeOf(entry) }));
    return { url, revoke: () => URL.revokeObjectURL(url) };
  }
  const url = URL.createObjectURL(new Blob([rewriteHtml(entry, dec.decode(bytes.get(entry)!))], { type: 'text/html' }));
  return { url, revoke: () => URL.revokeObjectURL(url) };
}
