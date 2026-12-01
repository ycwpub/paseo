# Local File Previews

Preview PDF and Office attachments from a connected Host without sending them to an external
Office viewer. The desktop/browser client needs a direct HTTP(S) Host connection and an embedded
PDF viewer. Native clients and Relay-only Hosts show an explicit unavailable state.

Office conversion requires a maintained local LibreOffice installation. Discovery uses
`PASEO_LIBREOFFICE_PATH`, the macOS application, then the existing executable resolver for
`libreoffice` and `soffice`. Conversion uses a private disposable profile with macros disabled
and untrusted links blocked. This is not an OS sandbox: keep LibreOffice patched and use Host
process isolation for documents from untrusted sources. Two concurrent conversions, a 30-second
deadline, and 20 MB source/output limits bound resource use.

HTML feedback uses the existing opaque-origin, script-enabled iframe. The bridge must execute
before page scripts because it captures selection commands without exposing their nonces to the
document. Never add `allow-same-origin`. Changing the document, session, preview/source mode, or
panel visibility invalidates selection. Self-navigation disables feedback until the authorized
preview is reloaded. Feedback attaches through the existing browser-element composer path; it is
session-scoped, not shared across Workspace conversations.

## Rebase Checks

Preserve these thin integration points:

- `file-pane/pane.tsx`: mounts `FilePreviewExtensions` in readonly and editable panes.
- `composer/index.tsx`: includes the preview feedback scope and file attachment preview buttons.
- `components/message.tsx`: mounts the sent attachment preview button.
- `server/bootstrap.ts`: mounts the preview route after bearer authentication using the existing
  single-use download capability store.

Run the focused app preview tests and the server `file-preview` tests. Real conversion is opt-in:

```bash
PASEO_TEST_LOCAL_OFFICE=1 npx vitest run src/server/file-preview/local-document-converter.real.test.ts
```

Run the app browser project for `html-selection-feedback.browser.test.tsx` and
the full-Chromium PDF configuration for `document-preview.browser.test.tsx`:

```bash
npx vitest run --project browser src/file-pane/html-selection-feedback.browser.test.tsx
npx vitest run --config src/file-pane/preview-browser.vitest.config.ts
```

The default Playwright headless shell does not provide a PDF plugin, so the PDF rendering test
skips there. These tests exercise trusted iframe clicks, actual composer
submission formatting, stale-session rejection, and local PDF Blob lifecycle. A packaged
Electron/mobile check and daemon installation remain separate integration gates.
