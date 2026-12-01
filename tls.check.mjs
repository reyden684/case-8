import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, rmdirSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";

const folder = mkdtempSync(join(tmpdir(), "library-test-tls-"));
const cert = join(folder, "cert.pem");
const key = join(folder, "key.pem");
let server;
try {
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
    "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost", "-keyout", key, "-out", cert],
  { stdio: "pipe" });
  let calls = 0;
  server = createServer({ cert: readFileSync(cert), key: readFileSync(key) }, (req, res) => {
    calls++;
    assert.equal(req.headers.authorization, "Basic c2VydmljZTp0ZXN0");
    assert.equal(req.url, "/library/hs/library/v1/config");
    res.end(JSON.stringify({ work_date: "2026-12-14", default_loan_days: 14 }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  const script = `
    import assert from "node:assert/strict";
    import { httpClient } from "./upstream.ts";
    const response = httpClient({ method:"GET", path:"/config", query:{}, actor:"test", id:"trace", body:{} });
    if (process.env.LIBRARY_TEST_EXPECT_OK === "1") {
      assert.equal((await response).default_loan_days, 14);
    } else await assert.rejects(response, { status: 502, code: "UPSTREAM_UNAVAILABLE" });
  `;
  for (const [host, ca, ok] of [["localhost", "", "0"], ["127.0.0.1", cert, "0"], ["localhost", cert, "1"]]) {
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
      env: { ...process.env, NODE_TLS_REJECT_UNAUTHORIZED: "1", NODE_EXTRA_CA_CERTS: ca,
        ONEC_URL: "https://" + host + ":" + port + "/library/hs/library/v1",
        ONEC_USER: "service", ONEC_PASSWORD: "test", LIBRARY_TEST_EXPECT_OK: ok },
      stdio: "inherit",
    });
    const [exit] = await once(child, "exit");
    assert.equal(exit, 0);
  }
  assert.equal(calls, 1);
  console.log("HTTPS Basic, trusted certificate, untrusted certificate and hostname mismatch: OK");
} finally {
  if (server) { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
  rmSync(key, { force: true });
  rmSync(cert, { force: true });
  rmdirSync(folder);
}
