// Tests for the auth core. DRAFT — run with `npm run test:api` (tsx --test).
// These tests need no database and no network: password policy, email
// validation, Argon2id round-trip, JWT sign/verify, recovery codes, and the
// in-memory rate limiter. DB-backed flows (signup/signin/refresh/recovery)
// need a test Postgres (Neon branch or local Postgres) and are not covered
// here; add them when the test database exists.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  validatePassword,
  validateEmail,
  normalizeEmail,
  hashPassword,
  verifyPassword,
  generateRecoveryCodes,
  hashToken,
  hashEquals,
  signAccessToken,
  verifyAccessToken,
  RateLimiter,
} from "../src/auth.js";

const TEST_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  AUTH_JWT_SECRET: "test-secret-that-is-at-least-32-chars-long",
};

describe("password policy", () => {
  it("rejects short passwords", () => {
    assert.equal(validatePassword("short"), "Use a password of at least 10 characters.");
  });
  it("accepts a 10+ character password", () => {
    assert.equal(validatePassword("correct horse"), null);
  });
  it("rejects overlong passwords", () => {
    assert.equal(validatePassword("x".repeat(129)), "Use a password of at most 128 characters.");
  });
  it("rejects non-strings", () => {
    assert.equal(validatePassword(undefined), "A password is required.");
  });
});

describe("email validation", () => {
  it("accepts a normal address", () => {
    assert.equal(validateEmail("a.i.intergrated.services@gmail.com"), null);
  });
  it("rejects a missing domain", () => {
    assert.equal(validateEmail("donny@"), "Enter a valid email address.");
  });
  it("normalizes case and whitespace", () => {
    assert.equal(normalizeEmail("  Donny@Example.COM "), "donny@example.com");
  });
});

describe("argon2id password hashing", () => {
  it("verifies the right password and rejects the wrong one", async () => {
    const hash = await hashPassword("correct horse battery");
    assert.equal(await verifyPassword(hash, "correct horse battery"), true);
    assert.equal(await verifyPassword(hash, "wrong horse battery"), false);
  });
  it("rejects a garbage hash", async () => {
    assert.equal(await verifyPassword("not-a-hash", "whatever"), false);
  });
});

describe("recovery codes", () => {
  it("generates 10 unique codes in XXXX-XXXX-XXXX-XXXX form", () => {
    const codes = generateRecoveryCodes();
    assert.equal(codes.length, 10);
    assert.equal(new Set(codes).size, 10);
    for (const code of codes) {
      assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    }
  });
  it("hashes deterministically and compares in constant time", () => {
    const code = "ABCD-EFGH-JKLM-NPQR";
    assert.equal(hashToken(code), hashToken(code));
    assert.equal(hashEquals(hashToken(code), hashToken(code)), true);
    assert.equal(hashEquals(hashToken(code), hashToken("ABCD-EFGH-JKLM-NPQS")), false);
  });
});

describe("access tokens", () => {
  it("signs and verifies a token round-trip", async () => {
    const token = await signAccessToken(TEST_ENV, { accountId: "00000000-0000-0000-0000-000000000001", plan: "free" });
    const claims = await verifyAccessToken(TEST_ENV, token);
    assert.deepEqual(claims, { accountId: "00000000-0000-0000-0000-000000000001", plan: "free" });
  });
  it("rejects a token signed with a different secret", async () => {
    const token = await signAccessToken(TEST_ENV, { accountId: "x", plan: "free" });
    const otherEnv: NodeJS.ProcessEnv = { ...process.env, AUTH_JWT_SECRET: "a-different-secret-that-is-long-enough" };
    assert.equal(await verifyAccessToken(otherEnv, token), null);
  });
  it("rejects garbage", async () => {
    assert.equal(await verifyAccessToken(TEST_ENV, "not.a.token"), null);
  });
});

describe("rate limiter", () => {
  it("allows N attempts then denies until the window passes", () => {
    const limiter = new RateLimiter(3, 60_000);
    assert.equal(limiter.allow("k", 0), true);
    assert.equal(limiter.allow("k", 1), true);
    assert.equal(limiter.allow("k", 2), true);
    assert.equal(limiter.allow("k", 3), false);
    assert.equal(limiter.allow("k", 60_001), true);
  });
});
