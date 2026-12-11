# Botmux attribution

The Botmux capability migration references [deepcoldy/botmux](https://github.com/deepcoldy/botmux),
commit `4113c5da2`. Any source or test portions adapted from that project retain the following
copyright and license. Referencing a capability does not mean its implementation or acceptance
is complete; the migration checklist records those separately.

The 2026-12-10 WeCom onboarding implementation also references Botmux's QR authorization,
private-message identity challenge, allowed-user permissions, and WebSocket protocol.
The independently integrated Paseo implementation lives in
`packages/server/src/server/channels/wecom/`; its user flow and acceptance boundary are
documented in `docs/product-extensions/wecom-onboarding.md`. This reference does not
constitute real WeCom platform acceptance.

```text
MIT License

Copyright (c) 2026 botmux contributors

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
```
