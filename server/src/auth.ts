// Core Nexus auth core: password hashing, JWT sessions, recovery codes,
// and the per-instance rate limiter. DRAFT — not wired into the API yet.
//
// Design decisions (see AUTH-REPLACEMENT.md):
//   * Argon2id (OWASP first choice): memory 19 MiB, iterations 2, lanes 1.
//   * Access tokens: HS256 JWT, 15 minutes, signed with AUTH_JWT_SECRET.
//     Refresh tokens: 32 random bytes, SHA-256 hashed in the DB, 30 days,
//     rotating on every use, with reuse detection (see auth-routes.ts).
//   * No email anywhere in this module. Sign-in, signup and recovery-code
//     reset send zero emails by construction.
//   * The in-memory rate limiter is best-effort per serverless instance.
//     The durable control is the DB lockout (failed_signin_attempts +
//     locked_until in accounts). Never rely on the in-memory limiter alone.
//
// Dependencies to add (see package.json in this directory):
//   argon2, jose
import { randomBytes, createHash, randomInt, timingSafeEqual } from "node:crypto";
import * as argon2 from "argon2";
import { SignJWT, jwtVerify, type JWTPayload } from "jose";

export const ACCESS_TOKEN_TTL_MS = 15 * 60 * 1000;
export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_FAILED_SIGNINS_BEFORE_LOCK = 5;
export const SIGNIN_LOCK_MS = 15 * 60 * 1000;
export const RECOVERY_CODE_COUNT = 10;

// ------------------------------------------------------------------ policy
// NIST-style: length is the control, not character-class puzzles. Minimum 10
// keeps weak passwords out without punishing real users; maximum 128 bounds
// the hashing work. Passwords are never logged, never echoed in errors.
export function validatePassword(password: unknown): string | null {
  if (typeof password !== "string") return "A password is required.";
  if (password.length < 10) return "Use a password of at least 10 characters.";
  if (password.length > 128) return "Use a password of at most 128 characters.";
  if (password.trim() !== password) return "A password cannot start or end with a space.";
  return null;
}

export function validateEmail(email: unknown): string | null {
  if (typeof email !== "string") return "An email address is required.";
  const value = email.trim();
  if (value.length === 0 || value.length > 254) return "Enter a valid email address.";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value)) return "Enter a valid email address.";
  return null;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

// ------------------------------------------------------------------ hashing
export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, {
    type: argon2.argon2id,
    memoryCost: 19456, // 19 MiB — OWASP Argon2id first-choice parameter
    timeCost: 2,
    parallelism: 1,
  });
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}

// ------------------------------------------------------- tokens and codes
export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function hashEquals(aHex: string, bHex: string): boolean {
  const a = Buffer.from(aHex, "hex");
  const b = Buffer.from(bHex, "hex");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function newRefreshToken(): string {
  return randomBytes(32).toString("base64url");
}

const RECOVERY_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O/1/I/L

export function generateRecoveryCodes(count: number = RECOVERY_CODE_COUNT): string[] {
  const codes: string[] = [];
  const alphabetSize = RECOVERY_ALPHABET.length;
  // crypto.randomInt is uniform by construction over [0, alphabetSize),
  // so no manual byte math touches random data at all — no modulo, no
  // division/rounding of crypto-random bytes. This is what CodeQL's
  // js/biased-cryptographic-random rule wants: the earlier modulo version
  // tripped it as alert #1, and the rejection-sampling rewrite tripped
  // the same rule again as alert #2 (division on random bytes).
  while (codes.length < count) {
    const chars: string[] = [];
    while (chars.length < 16) {
      chars.push(RECOVERY_ALPHABET[randomInt(0, alphabetSize)]);
    }
    const code = `${chars.slice(0, 4).join("")}-${chars.slice(4, 8).join("")}-${chars.slice(8, 12).join("")}-${chars.slice(12, 16).join("")}`;
    if (!codes.includes(code)) codes.push(code);
  }
  return codes;
}

// --------------------------------------------------------------------- JWT
export type AccessClaims = { accountId: string; plan: string };

function jwtSecret(env: NodeJS.ProcessEnv): Uint8Array {
  const secret = env.AUTH_JWT_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("AUTH_JWT_SECRET is not configured (at least 32 characters).");
  }
  return new TextEncoder().encode(secret);
}

export async function signAccessToken(
  env: NodeJS.ProcessEnv,
  claims: AccessClaims,
): Promise<string> {
  return new SignJWT({ plan: claims.plan } satisfies JWTPayload)
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(claims.accountId)
    .setIssuer("core-nexus")
    .setAudience("core-nexus-api")
    .setIssuedAt()
    .setExpirationTime(new Date(Date.now() + ACCESS_TOKEN_TTL_MS))
    .sign(jwtSecret(env));
}

export async function verifyAccessToken(
  env: NodeJS.ProcessEnv,
  token: string,
): Promise<AccessClaims | null> {
  try {
    const { payload } = await jwtVerify(token, jwtSecret(env), {
      issuer: "core-nexus",
      audience: "core-nexus-api",
    });
    if (typeof payload.sub !== "string" || typeof payload.plan !== "string") return null;
    return { accountId: payload.sub, plan: payload.plan };
  } catch {
    return null;
  }
}

// ------------------------------------------------- per-instance rate limit
// Best-effort only: Vercel serverless instances do not share this memory.
// The durable sign-in lockout lives in the accounts table.
export class RateLimiter {
  private readonly buckets = new Map<string, { count: number; windowStart: number }>();

  constructor(
    private readonly maxAttempts: number,
    private readonly windowMs: number,
  ) {}

  allow(key: string, now: number = Date.now()): boolean {
    const bucket = this.buckets.get(key);
    if (!bucket || now - bucket.windowStart >= this.windowMs) {
      this.buckets.set(key, { count: 1, windowStart: now });
      return true;
    }
    if (bucket.count >= this.maxAttempts) return false;
    bucket.count += 1;
    return true;
  }
}

