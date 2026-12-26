// Certificados de prueba con la misma forma que los de Apple (raíz → intermedio → firma), para tools/test-apple.mjs. Se crean con openssl en
// una carpeta temporal y se borran.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createPrivateKey, sign, X509Certificate } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function testChain({ marks = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "florvia-"));
  const f = (n) => join(dir, n);
  const ssl = (...a) => execFileSync("openssl", a, { stdio: "pipe" });
  try {
    const mark = (oid) => (marks ? `${oid}=DER:0500\n` : "");
    writeFileSync(f("root.ext"), "basicConstraints=critical,CA:TRUE\n");
    writeFileSync(f("inter.ext"), `basicConstraints=critical,CA:TRUE\n${mark("1.2.840.113635.100.6.2.1")}`);
    writeFileSync(f("leaf.ext"), `basicConstraints=critical,CA:FALSE\n${mark("1.2.840.113635.100.6.11.1")}`);
    for (const [n, curve, by] of [["root", "secp384r1"], ["inter", "secp384r1", "root"], ["leaf", "prime256v1", "inter"]]) {
      ssl("ecparam", "-name", curve, "-genkey", "-noout", "-out", f(`${n}.key`));
      ssl("req", "-new", "-key", f(`${n}.key`), "-subj", `/CN=Prueba ${n}`, "-out", f(`${n}.csr`));
      ssl("x509", "-req", "-in", f(`${n}.csr`), ...(by ? ["-CA", f(`${by}.pem`), "-CAkey", f(`${by}.key`)] : ["-signkey", f("root.key")]), "-set_serial", String(Math.floor(Math.random() * 1e9) + 1), "-days", "30", "-sha256", "-extfile", f(`${n}.ext`), "-out", f(`${n}.pem`));
    }
    const certs = ["leaf", "inter", "root"].map((n) => new X509Certificate(readFileSync(f(`${n}.pem`))));
    const key = createPrivateKey(readFileSync(f("leaf.key")));
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const head = b64({ alg: "ES256", x5c: certs.map((c) => c.raw.toString("base64")) });
    return {
      root: certs[2].fingerprint256,
      sign: (data) => { const body = `${head}.${b64(data)}`; return `${body}.${sign("sha256", Buffer.from(body), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`; },
    };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
