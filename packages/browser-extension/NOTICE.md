# Persona Reference Notice

The capture, annotation, and persistent-attempt workflows were compared with
https://github.com/nwverse/persona, especially `browser-extension/manifest.json`,
`background.js`, `content.js`, `annotation-mode.js`, `popup.js`,
`lib/hub-client.js`, `lib/qr-render.js`, `lib/draft-queue.js`, and `docs/web/browser-extension.md`.
This extension is independently implemented for Paseo's authenticated local HTTP
transport. QR pairing delegates to the parent's authorization scheme; it does not
implement a parallel Persona authentication server or chat protocol.

Persona reference license:

Copyright (c) 2026 nwverse

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
