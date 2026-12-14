# Artifacts — OpenChamber extension

A full-screen **Artifacts** page for OpenChamber backed by your own Artifact Server.
Enter its URL (for example `https://artifacts.example.com`) and an API key on first run.

- Browse and search artifacts, preview any version
- **Edit locally**: download a version into a working copy, edit files in a built-in
  code editor, then **Publish new version** (optimistic: refuses if someone published meanwhile)
- **Agent chat per artifact**: an OpenChamber session that edits the working copy; the
  page shows its status and last reply and refreshes the preview when it finishes
- Comments: read, reply, resolve, and "Ask agent to address open comments"
- Versions: preview, make current, or start editing from any version
- Live preview of the working copy in the browser panel (served on loopback by the service)

## Build

    npm install
    npm run build

## Install

In OpenChamber, open Settings → Extensions → Add and paste
`https://github.com/dishitpala/openchamber-library`, or choose a local clone of
this folder. Approve the requested capabilities (sessions, local service,
session control), then open **Your library** from the sidebar pages.

Installing the extension also installs the bundled **Claude Desktop Dark** theme
(its service runs in the background for this). Turn it on in Settings → Appearance,
under the dark theme. If you delete the theme, it stays deleted until a new
version of the extension ships an updated theme.

First run asks for your Artifact Server URL and an API key (Artifact Server → Settings → API keys,
with artifact:read, artifact:create, artifact:publish:any, comment:write).

## License

MIT, see [LICENSE](LICENSE).
