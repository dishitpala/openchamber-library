# Artifacts — OpenChamber extension

A full-screen **Artifacts** page for OpenChamber backed by your own Artifact Server.
Enter its URL (for example `https://artifacts.example.com`) and an API key on first run.

What it does:

- **Library**: everything grouped by day (Pinned, Today, Yesterday, …), filters for Type,
  Sharing, Project and Status (Active / Editing / Has comments / Archived), search (`/`), a
  **New** menu with templates (Doc, Slides, Design, Data, Sheet, Whiteboard), a ··· menu per
  item (Open, Pin, Rename, Share, Copy link, Download .zip, Archive, Delete), and Select mode
  for bulk Pin / Archive / Delete. Pin, Archive and Rename are kept by this extension (the
  Artifact Server has no rename); Delete removes the artifact from the server.
- **Docs** (artifacts tagged `doc`): edit the page directly. Doc tabs, Normal / Wide width,
  a floating toolbar on selection (text style, lists, bold, italic, link, Comment, Edit with
  agent), Markdown shortcuts, autosave to the working copy. Comments anchor to the selected
  text, are highlighted in the doc, and "Send to agent" (on by default, or @agent) has the
  agent make the edit. Format: `<main data-oc-doc>` with one `<section data-tab="…">` per tab.
- **Designs** (artifacts tagged `design`): artboards on a zoomable canvas (wheel / ⌘-wheel,
  Space or H to pan, 0 to fit, ⇧G guides). Select an element to edit text, type, colour (with
  a contrast rating), fill and layout; double-click text to edit in place; Layers; **Tweaks**
  turns the design's `:root` CSS custom properties into sliders and colour pickers. Comments
  pin to elements. Edits autosave. Format: `<main data-oc-canvas>` with
  `<section data-artboard="…">` per artboard.
- **Share**: who has access (only people invited / members of your server / anyone with the
  link) and copy link. **Export**: Docs to Markdown, Word (.doc), PDF (print), HTML, plain
  text, or copy as Markdown; other artifacts to standalone HTML, PDF or .zip. Files go to
  `~/Downloads`.
- **Agent sidebar** (left, A to show or hide): the full conversation (replies, thinking,
  tool steps), a **model picker** (models from your OpenCode config and ones you used
  recently, or any `provider/model`), and the agent's **questions and permission requests**
  answered right in the panel (Allow once / Deny, or the question's form). A session's model
  is fixed when it starts, so picking another model starts a new conversation that carries
  the recent messages over.
- **Designs** show only the screens on the canvas, with no page around them.
- **Safe editing**: the doc is read-only while the agent edits it, saves never overwrite a file
  changed elsewhere, and pending edits are saved before you switch artifacts or publish.
- **Fits OpenChamber**: colours, syntax colours and text size come from your OpenChamber theme
  and settings; works on phones; the Library's chats carry a book mark in the sessions sidebar.
- Every artifact also has Preview, Code (built-in editor), Comments, Versions (preview, make
  current, edit from here), **Publish new version**, and an agent chat that edits the working
  copy. The agent lives in a collapsible panel on the left (A to show or hide).

## Build

    npm install
    npm run build

## Install

In OpenChamber, open Settings → Extensions → Add and paste
`https://github.com/dishitpala/openchamber-library`, or choose a local clone of
this folder. Approve the requested capabilities (sessions, local service,
session control and answers, session events, transcript, read-only OpenCode access), then open **Your library** from the sidebar pages.

Installing the extension also installs the bundled **Claude Desktop Dark** theme
(its service runs in the background for this). Turn it on in Settings → Appearance,
under the dark theme. If you delete the theme, it stays deleted until a new
version of the extension ships an updated theme.

First run asks for your Artifact Server URL and an API key (Artifact Server → Settings → API keys,
with artifact:read, artifact:create, artifact:publish:any, comment:write).

## License

MIT, see [LICENSE](LICENSE).
