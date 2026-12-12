import assert from "node:assert/strict";
import test from "node:test";
import {
  decodeBase32,
  encodeBase32,
  generateBackupCodes,
  generateTotpSecret,
  hashBackupCode,
  matchedTotpStep,
  otpauthUrl,
  totpCode,
} from "./sbfp-totp.ts";

/** RFC 6238's test secret: the ASCII string "12345678901234567890". */
const RFC_SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

test("base32 round-trips the RFC secret", () => {
  assert.equal(encodeBase32(Buffer.from("12345678901234567890")), RFC_SECRET);
  assert.equal(Buffer.from(decodeBase32(RFC_SECRET)).toString(), "12345678901234567890");
});

test("codes match the RFC 6238 vectors, cut to six digits", () => {
  const vectors: [number, string][] = [
    [59, "287082"],
    [1111111109, "081804"],
    [1234567890, "005924"],
    [2000000000, "279037"],
  ];
  for (const [seconds, expected] of vectors) {
    assert.equal(totpCode(RFC_SECRET, seconds * 1000), expected, `time ${seconds}`);
  }
});

test("a code is accepted inside one step of drift", () => {
  const at = 1_234_567_890_000;
  const code = totpCode(RFC_SECRET, at);
  const step = matchedTotpStep(RFC_SECRET, code, at);
  assert.equal(typeof step, "number");
  assert.equal(matchedTotpStep(RFC_SECRET, code, at + 29_000), step);
  assert.equal(matchedTotpStep(RFC_SECRET, code, at - 29_000), step);
  // More than one step away is refused.
  assert.equal(matchedTotpStep(RFC_SECRET, code, at + 3 * 30_000), null);
  // A mistyped code is refused.
  assert.equal(matchedTotpStep(RFC_SECRET, "000000", at), null);
  assert.equal(matchedTotpStep(RFC_SECRET, "12ab56", at), null);
});

test("a fresh secret is 32 base32 characters", () => {
  const secret = generateTotpSecret();
  assert.match(secret, /^[A-Z2-7]{32}$/);
  assert.notEqual(secret, generateTotpSecret());
});

test("the otpauth address names the issuer and the account", () => {
  const url = otpauthUrl("division@example.gov.ph", RFC_SECRET);
  assert.match(url, /^otpauth:\/\/totp\//);
  assert.match(url, /secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ/);
  assert.match(url, /issuer=SBFP\+Urdaneta\+City/);
});

test("backup codes are eight unique single-use shaped codes", () => {
  const codes = generateBackupCodes();
  assert.equal(codes.length, 8);
  assert.equal(new Set(codes).size, 8);
  for (const code of codes) assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
});

test("a backup code hashes the same however it is typed", () => {
  assert.equal(hashBackupCode("k7pq-m2xd"), hashBackupCode("K7PQ M2XD"));
  assert.notEqual(hashBackupCode("k7pq-m2xd"), hashBackupCode("k7pq-m2xe"));
});
