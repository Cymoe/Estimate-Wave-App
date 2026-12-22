// The public repo may expose dispatch inputs. Use standard JWE for both
// the short-lived private key (runner only) and the agent's prospect data.
import { hkdfSync } from "node:crypto";
import {
  CompactEncrypt,
  compactDecrypt,
  generateKeyPair,
  exportJWK,
  importJWK,
} from "jose";

const encode = (obj) => new TextEncoder().encode(JSON.stringify(obj));
const decode = (data) => JSON.parse(new TextDecoder().decode(data));
const enc = "A256GCM";
const alg = "ECDH-ES";
const wrappingKey = (secret) =>
  new Uint8Array(hkdfSync("sha256", secret, "outreach", "research-key-v1", 32));

export async function issue(secret) {
  const { publicKey, privateKey } = await generateKeyPair(alg, {
    crv: "P-256",
    extractable: true,
  });
  const wrapped = await new CompactEncrypt(
    encode({ key: await exportJWK(privateKey), expires: Date.now() + 900000 }),
  )
    .setProtectedHeader({ alg: "dir", enc })
    .encrypt(wrappingKey(secret));
  return { wrapped, recipient: await exportJWK(publicKey) };
}

export async function seal({ wrapped, recipient }, request) {
  const data = await new CompactEncrypt(encode(request))
    .setProtectedHeader({ alg, enc })
    .encrypt(await importJWK(recipient, alg));
  return JSON.stringify({ wrapped, data });
}

export async function unseal(secret, envelope) {
  const { wrapped, data } = JSON.parse(envelope);
  const { key, expires } = decode(
    (
      await compactDecrypt(wrapped, wrappingKey(secret), {
        keyManagementAlgorithms: ["dir"],
        contentEncryptionAlgorithms: [enc],
      })
    ).plaintext,
  );
  if (!(expires > Date.now())) throw Error("Expired");
  return decode(
    (
      await compactDecrypt(data, await importJWK(key, alg), {
        keyManagementAlgorithms: [alg],
        contentEncryptionAlgorithms: [enc],
      })
    ).plaintext,
  );
}
