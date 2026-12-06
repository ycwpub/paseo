import { once } from "node:events";
import https from "node:https";
import type { AddressInfo } from "node:net";
import tls from "node:tls";
import { expect, it } from "vitest";
import { generateMitmCertificateAuthority, signMitmLeafCertificate } from "./project-mitm-ca.js";
import { requestPinnedAddress } from "./project-proxy-http-transport.js";

it("uses bracketed IPv6 Host, omits IP SNI and verifies the canonical IP certificate", async () => {
  const ca = await generateMitmCertificateAuthority();
  const leaf = signMitmLeafCertificate(ca, "2001:db8::1", true);
  const roots = tls.getCACertificates("default");
  const observed: Array<{ host?: string; sni: string | false; path?: string }> = [];
  const origin = https.createServer({ key: leaf.keyPem, cert: leaf.certPem }, (req, res) => {
    observed.push({
      host: req.headers.host,
      sni: (req.socket as tls.TLSSocket).servername,
      path: req.url,
    });
    res.end("verified IPv6");
  });
  try {
    tls.setDefaultCACertificates([...roots, ca.certPem]);
    origin.listen(0, "::1");
    await once(origin, "listening");
    const port = (origin.address() as AddressInfo).port;
    const selected = { address: "::1", family: 6 };
    const response = await requestPinnedAddress(
      new URL(`https://[2001:db8::1]:${port}/v1/a%20b?sig=a%2Fb`),
      selected,
      undefined,
    );
    expect(await response.text()).toBe("verified IPv6");
    expect(observed).toEqual([
      {
        host: `[2001:db8::1]:${port}`,
        sni: false,
        path: "/v1/a%20b?sig=a%2Fb",
      },
    ]);
    await expect(
      requestPinnedAddress(new URL(`https://[2001:db8::2]:${port}/wrong`), selected, {
        headers: { connection: "close" },
      }),
    ).rejects.toThrow();
    expect(observed).toHaveLength(1);
  } finally {
    origin.closeAllConnections();
    await new Promise<void>((resolve) => origin.close(() => resolve()));
    tls.setDefaultCACertificates(roots);
  }
});
