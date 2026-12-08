// AES-256-GCM vault for social OAuth tokens. Format: v1:<iv b64url>:<tag b64url>:<ciphertext b64url>.
// Decrypt only inside worker memory at publish/refresh time; never log or serialize to DTOs.
import crypto from "node:crypto";

const VERSION = "v1";

function key(hex = process.env.OAUTH_TOKEN_ENC_KEY): Buffer {
  if (!hex || !/^[0-9a-fA-F]{64}$/.test(hex)) throw new Error("OAUTH_TOKEN_ENC_KEY must be 32 bytes of hex");
  return Buffer.from(hex, "hex");
}

export function encryptToken(plaintext: string, keyHex?: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key(keyHex), iv);
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString("base64url"), tag.toString("base64url"), ct.toString("base64url")].join(":");
}

export function decryptToken(blob: string, keyHex?: string): string {
  const [version, iv, tag, ct] = blob.split(":");
  if (version !== VERSION || !iv || !tag || ct === undefined) throw new Error("Unsupported token envelope");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key(keyHex), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ct, "base64url")), decipher.final()]).toString("utf8");
}
