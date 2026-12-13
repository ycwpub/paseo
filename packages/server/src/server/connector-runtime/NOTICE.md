# Persona attribution

`imessage-reader.ts` adapts the typedstream NSString decoding algorithm from
`Persona/server/internal/modules/imessage/typedstream.go`.

Mail and browser behavior was compared with Persona's
`server/internal/modules/mail/{service,imap,send}.go`,
`docs/extensions/mail.md`, `browser-extension/{manifest.json,background.js,content.js}`,
`browser-extension/lib/draft-queue.js`, and `docs/web/browser-extension.md`.
The new TypeScript adapters and JavaScript queue are independently implemented for Paseo's
Inbox and existing parent authentication, rather than copying Persona's hub/auth APIs.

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
