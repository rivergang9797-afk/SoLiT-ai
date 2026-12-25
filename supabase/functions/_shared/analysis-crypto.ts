import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { Buffer } from "node:buffer";

function keyBytes(secret: string | undefined) {
  if (!secret || !/^[0-9a-f]{64}$/i.test(secret)) throw Error("Invalid analysis key");
  return Buffer.from(secret, "hex");
}

export function seal(value: unknown, context: string, key: string | undefined) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyBytes(key), iv);
  cipher.setAAD(Buffer.from(context));
  const data = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return { _solitEncrypted: 1, iv: iv.toString("base64"), data: data.toString("base64"),
    tag: cipher.getAuthTag().toString("base64") };
}

export function unseal(value: any, context: string, key: string | undefined) {
  // Allow old rows during the rolling migration.
  if (value && typeof value === "object" && !("_solitEncrypted" in value)) return value;
  if (value?._solitEncrypted !== 1) throw Error("Unsupported analysis format");
  const decipher = createDecipheriv("aes-256-gcm", keyBytes(key), Buffer.from(value.iv, "base64"),
    { authTagLength: 16 });
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(Buffer.from(value.tag, "base64"));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(value.data, "base64")),
    decipher.final()]).toString("utf8"));
}
