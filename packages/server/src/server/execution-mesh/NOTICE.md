# Persona Attribution

These Paseo compatibility modules independently adapt protocol and algorithm
behavior from the actual Persona source snapshot at
`/Users/bytedance/paseo/persona`, upstream https://github.com/nwverse/persona.
Reference areas: process SDK, contribution registry, scope/revoke and sandbox,
signed market and retained installation plans, external MV3 capture, runtime
history, execution pools, mesh/path selection and subscriptions.
This notice must accompany redistributed source and the unpacked MV3 client.
No Persona branding, bundled binaries, or third-party PAKE implementation is included.
The Go PAKE adapter reference derives from Persona's internal/passwordpake and
hub/password_login and calls github.com/bytemare/opaque v0.18.0. Its dependency
must be supplied and licensed by the parent; no cryptographic algorithm is reimplemented.

## Original License

MIT License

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
