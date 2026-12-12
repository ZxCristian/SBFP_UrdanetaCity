/**
 * Time-based one-time codes (TOTP, RFC 6238), with no extra dependency.
 *
 * This is what an authenticator app (Google Authenticator, Microsoft
 * Authenticator, 1Password, …) shows: six digits that change every 30 seconds,
 * computed from a shared secret with HMAC-SHA1. The Division Office account can
 * read every learner record, so its sign-in asks for one of these as well as the
 * password (see `@/lib/auth/sign-in-lockout.server`).
 *
 * Server-only (`node:crypto`), but pure: every function takes the time as an
 * argument, so the test can replay the RFC's published vectors.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
/** Codes are readable in five-letter groups, minus the letters that look alike. */
const BACKUP_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** Seconds per code. The standard. */
export const TOTP_STEP_SECONDS = 30;
/** Digits per code. The standard. */
export const TOTP_DIGITS = 6;

export function encodeBase32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

export function decodeBase32(text: string): Uint8Array {
  const clean = text.toUpperCase().replace(/[\s=.-]/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of clean) {
    const index = BASE32.indexOf(char);
    if (index < 0) throw new Error("That is not a base32 secret.");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Uint8Array.from(out);
}

/** A fresh 160-bit secret, the length the RFC recommends. */
export function generateTotpSecret(): string {
  return encodeBase32(randomBytes(20));
}

/** The 30-second counter for a moment in time. */
export function totpStep(at: number = Date.now()): number {
  return Math.floor(at / 1000 / TOTP_STEP_SECONDS);
}

/** The six digits for a secret at a moment in time. */
export function totpCode(secret: string, at: number = Date.now()): string {
  const key = decodeBase32(secret);
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(totpStep(at)));
  const digest = createHmac("sha1", key).update(counter).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary = digest.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, "0");
}

/**
 * The step a typed code belongs to, or null.
 *
 * One step either side is accepted, for a phone clock that is a little off.
 * The step is returned so the caller can refuse a code it has already used.
 */
export function matchedTotpStep(
  secret: string,
  code: string,
  at: number = Date.now(),
  window = 1,
): number | null {
  const typed = code.replace(/[\s-]/g, "");
  if (!new RegExp(`^\\d{${TOTP_DIGITS}}$`).test(typed)) return null;
  const typedBuffer = Buffer.from(typed);
  const current = totpStep(at);
  for (let drift = -window; drift <= window; drift += 1) {
    const step = current + drift;
    if (step < 0) continue;
    const candidate = Buffer.from(totpCode(secret, step * TOTP_STEP_SECONDS * 1000));
    if (timingSafeEqual(candidate, typedBuffer)) return step;
  }
  return null;
}

/** The `otpauth://` address an authenticator app reads (or types in by hand). */
export function otpauthUrl(
  account: string,
  secret: string,
  issuer = "SBFP Urdaneta City",
): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  const query = new URLSearchParams({
    secret,
    issuer,
    algorithm: "SHA1",
    digits: String(TOTP_DIGITS),
    period: String(TOTP_STEP_SECONDS),
  });
  return `otpauth://totp/${label}?${query.toString()}`;
}

/** Eight single-use recovery codes, e.g. "K7PQ-M2XD". */
export function generateBackupCodes(count = 8): string[] {
  return Array.from({ length: count }, () => {
    const raw = Array.from(
      randomBytes(8),
      (byte) => BACKUP_ALPHABET[byte % BACKUP_ALPHABET.length],
    ).join("");
    return `${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
  });
}

/** The stored form of a recovery code: a hash, never the code itself. */
export function hashBackupCode(code: string): string {
  const normalized = code.replace(/[\s-]/g, "").toUpperCase();
  return createHash("sha256").update(normalized).digest("hex");
}
