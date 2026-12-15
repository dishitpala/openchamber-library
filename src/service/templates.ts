// Starter files for new artifacts, by kind. Docs and designs use a small HTML
// convention the Library page edits directly:
//   Docs:    <main data-oc-doc> with one <section data-tab="Name"> per doc tab.
//   Designs: <main data-oc-canvas> with one <section data-artboard="Name"> per artboard,
//            and the design's tweakable values as CSS custom properties on :root.

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const DOC_STYLE = `
    :root { --doc-width: 44rem; }
    html { background: #fbfaf7; }
    body { margin: 0; color: #1f1e1c; font: 17px/1.65 "Tiempos Text", "Source Serif 4", Charter, Georgia, serif; }
    main[data-oc-doc] { max-width: var(--doc-width); margin: 0 auto; padding: 4rem 1.5rem 6rem; }
    main[data-oc-doc][data-width="wide"] { --doc-width: 60rem; }
    section[data-tab] + section[data-tab] { margin-top: 4rem; padding-top: 3rem; border-top: 1px solid #e5e2da; }
    h1, h2, h3 { font-family: "Styrene A", Inter, system-ui, sans-serif; line-height: 1.25; letter-spacing: -.01em; }
    h1 { font-size: 2.1rem; font-weight: 600; margin: 0 0 1rem; }
    h2 { font-size: 1.4rem; font-weight: 600; margin: 2.2rem 0 .6rem; }
    h3 { font-size: 1.1rem; font-weight: 600; margin: 1.8rem 0 .4rem; }
    p, ul, ol, blockquote, table { margin: 0 0 1rem; }
    a { color: #b0532f; }
    blockquote { border-left: 3px solid #d97757; padding-left: 1rem; color: #57534c; }
    table { border-collapse: collapse; width: 100%; font-size: .92em; }
    th, td { border: 1px solid #e5e2da; padding: .45rem .6rem; text-align: left; }
    th { background: #f3f1ec; font-family: Inter, system-ui, sans-serif; font-weight: 600; }
    code { font: .88em ui-monospace, Menlo, monospace; background: #f1efe9; padding: .1em .3em; border-radius: 4px; }
    hr { border: 0; border-top: 1px solid #e5e2da; margin: 2rem 0; }
    @media print { html { background: #fff; } main[data-oc-doc] { padding: 0; } section[data-tab] + section[data-tab] { break-before: page; border: 0; } }`;

export function docTemplate(name: string) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(name)}</title>
  <style>${DOC_STYLE}
  </style>
</head>
<body>
  <main data-oc-doc>
    <section data-tab="Overview">
      <h1>${esc(name)}</h1>
      <p>Start writing here, or ask the agent to draft it.</p>
    </section>
  </main>
</body>
</html>
`;
}

export function designTemplate(name: string) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(name)}</title>
  <style>
    :root {
      --accent: #d97757;
      --ink: #1f1e1c;
      --paper: #ffffff;
      --radius: 14px;
      --space: 24px;
      --title-size: 34px;
    }
    body { margin: 0; font-family: Inter, system-ui, sans-serif; color: var(--ink); }
    main[data-oc-canvas] { display: flex; gap: 64px; align-items: flex-start; padding: 64px; box-sizing: border-box; }
    section[data-artboard] { flex: none; background: var(--paper); box-shadow: 0 0 0 1px rgb(0 0 0 / .08), 0 8px 30px rgb(0 0 0 / .12); overflow: hidden; }
    .screen { padding: var(--space); display: flex; flex-direction: column; gap: calc(var(--space) * .66); }
    .screen h1 { font-size: var(--title-size); line-height: 1.1; margin: 48px 0 0; letter-spacing: -.02em; }
    .screen p { margin: 0; color: #6b675f; line-height: 1.5; }
    .button { align-self: flex-start; background: var(--accent); color: #fff; border: 0; border-radius: calc(var(--radius) * .7); padding: 12px 20px; font: 600 15px Inter, system-ui, sans-serif; }
    .card { border-radius: var(--radius); background: #f6f4ef; padding: calc(var(--space) * .75); }
  </style>
</head>
<body>
  <main data-oc-canvas>
    <section data-artboard="Mobile" style="width: 390px; height: 844px;">
      <div class="screen">
        <h1>${esc(name)}</h1>
        <p>A starting artboard. Ask the agent to design it, or select an element to edit it.</p>
        <div class="card">Card</div>
        <button class="button">Get started</button>
      </div>
    </section>
    <section data-artboard="Desktop" style="width: 1280px; height: 800px;">
      <div class="screen" style="padding: 64px;">
        <h1>${esc(name)}</h1>
        <p>The same design on a large screen.</p>
        <button class="button">Get started</button>
      </div>
    </section>
  </main>
</body>
</html>
`;
}

export function blankTemplate(name: string) {
  return `<!doctype html>\n<html lang="en">\n<head>\n  <meta charset="utf-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1">\n  <title>${esc(name)}</title>\n  <style>\n    body { font-family: system-ui, sans-serif; margin: 3rem auto; max-width: 42rem; padding: 0 1rem; line-height: 1.5; }\n  </style>\n</head>\n<body>\n  <h1>${esc(name)}</h1>\n  <p>Start editing this artifact, or ask the agent to build it.</p>\n</body>\n</html>\n`;
}

export function templateFor(name: string, tags: string[]) {
  if (tags.includes('doc')) return docTemplate(name);
  if (tags.includes('design')) return designTemplate(name);
  return blankTemplate(name);
}

/** Extra rules for the agent, by kind, so it keeps the structure the editors rely on. */
export function kindRules(tags: string[]) {
  if (tags.includes('doc')) {
    return [
      '- This is a Doc. Keep the content inside <main data-oc-doc>, one <section data-tab="Tab name"> per doc tab.',
      '- Use plain semantic HTML only inside sections (h1-h3, p, ul/ol, blockquote, table, a, strong, em, code, hr, img). No scripts; no classes or inline styles inside sections.',
      '- Keep the <style> in <head> as it is unless asked to change the look.',
    ];
  }
  if (tags.includes('design')) {
    return [
      '- This is a Design: only the screens matter, with nothing drawn around them (no page background, titles or notes outside the screens). Keep each screen as <section data-artboard="Name" style="width:…px;height:…px"> inside <main data-oc-canvas>.',
      '- Put the values a person may want to tweak (colours, spacing, radius, type sizes) in CSS custom properties on :root and use them in the rules. The Library shows them as adjustment controls.',
      '- Keep it self-contained: no CDNs, inline SVG for icons.',
    ];
  }
  return [];
}
