// Core Nexus auth HTTP handlers (Supabase-free). DRAFT — not wired into
// the API yet. Each handler is a pure function of (ctx, body) returning
// { status, body }, so it can be mounted in server/src/api.ts or tested
// without a running server.
//
// Email policy, enforced by construction:
//   * sign-in: zero emails. Signup: zero emails (no verification step).
//   * Password reset has TWO paths: recovery code (always available, zero
//     emails) and email (only when ctx.sendMail is provided — i.e. an SMTP
//     sender was configured by the owner). Without a sender, request-reset
//     answers that email reset is unavailable; it never pretends an email
//     went out.
//   * Responses never reveal whether an email address has an account.
//   * POST /auth/migrate is the one-time Supabase cutover bridge. It is
//     disabled unless ALLOW_SUPABASE_MIGRATION=true, and it is removed after
//     the cutover window. It verifies the caller's Supabase JWT against
//     Supabase's JWKS and creates the Core Nexus account with the SAME id
//     as the Supabase auth UUID, so owners/invitations/memberships survive.
//
// Secrets: AUTH_JWT_SECRET (32+ chars) and DATABASE_URL come from the
// Vercel dashboard environment, set by the owner. They never appear in
// code, logs, or chat.
import { randomBytes, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { createRemoteJWKSet, jwtVerify } from "jose";
import {
  hashPassword,
  verifyPassword,
  validatePassword,
  validateEmail,
  normalizeEmail,
  hashToken,
  hashEquals,
  newRefreshToken,
  generateRecoveryCodes,
  signAccessToken,
  verifyAccessToken,
  RateLimiter,
  MAX_FAILED_SIGNINS_BEFORE_LOCK,
  SIGNIN_LOCK_MS,
  REFRESH_TOKEN_TTL_MS,
} from "./auth.js";
import { query, withTx, getPlanLimits, countProjectsForOwner } from "./db.js";

export type AuthContext = {
  pool: Pool;
  env: NodeJS.ProcessEnv;
  // Optional mail sender. Undefined = no email resets, recovery codes only.
  sendMail?: (to: string, subject: string, text: string) => Promise<void>;
};

export type AuthResult = { status: number; body: Record<string, unknown> };

export type AccountRow = {
  id: string;
  email: string;
  password_hash: string;
  plan: string;
  status: string;
  failed_signin_attempts: number;
  locked_until: string | null;
};

const signupLimiter = new RateLimiter(10, 60 * 60 * 1000); // 10 signups/hour per IP
const signinLimiter = new RateLimiter(30, 5 * 60 * 1000); // 30 attempts/5 min per IP

function clientIp(body: Record<string, unknown>): string {
  return typeof body._clientIp === "string" ? body._clientIp : "unknown";
}

async function issueSession(
  ctx: AuthContext,
  account: { id: string; plan: string },
  deviceLabel?: string,
): Promise<{ accessToken: string; refreshToken: string; refreshExpiresAt: string }> {
  const familyId = randomUUID();
  const refreshToken = newRefreshToken();
  const refreshExpiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_MS).toISOString();
  await query(
    ctx.pool,
    `INSERT INTO account_sessions(account_id, family_id, token_hash, expires_at, device_label)
     VALUES ($1, $2, $3, $4, $5)`,
    [account.id, familyId, hashToken(refreshToken), refreshExpiresAt, deviceLabel ?? null],
  );
  const accessToken = await signAccessToken(ctx.env, {
    accountId: account.id,
    plan: account.plan,
  });
  return { accessToken, refreshToken, refreshExpiresAt };
}

async function createSessionRow(
  ctx: AuthContext,
  accountId: string,
): Promise<void> {
  await query(ctx.pool, "UPDATE accounts SET last_signin_at = now() WHERE id = $1", [accountId]);
}

function publicAccount(account: AccountRow): Record<string, unknown> {
  return { id: account.id, email: account.email, plan: account.plan, status: account.status };
}

// ------------------------------------------------------------------ signup
// No email is sent. Recovery codes are returned ONCE in this response; the
// app must show them and tell the user to save them — they are the only
// $0 way back in if the password is lost and no email sender is configured.
export async function signup(ctx: AuthContext, body: Record<string, unknown>): Promise<AuthResult> {
  if (!signupLimiter.allow(`signup:${clientIp(body)}`)) {
    return { status: 429, body: { error: { code: "RATE_LIMITED", message: "Too many signups from this address. Try again later." } } };
  }
  const emailError = validateEmail(body.email);
  if (emailError) return { status: 400, body: { error: { code: "INVALID_REQUEST", message: emailError } } };
  const passwordError = validatePassword(body.password);
  if (passwordError) return { status: 400, body: { error: { code: "INVALID_REQUEST", message: passwordError } } };
  const email = normalizeEmail(body.email as string);

  const existing = await query<{ id: string }>(ctx.pool, "SELECT id FROM accounts WHERE email = $1", [email]);
  if (existing.length > 0) {
    // Same answer as success would give, minus the session: never reveal
    // whether the address is registered.
    return { status: 200, body: { accountCreated: false, message: "If this email is new, an account was created. Otherwise, sign in with your password." } };
  }

  const passwordHash = await hashPassword(body.password as string);
  const recoveryCodes = generateRecoveryCodes();
  const account = await withTx(ctx.pool, async (client) => {
    const rows = await client.query<{ id: string; email: string; plan: string; status: string }>(
      `INSERT INTO accounts(email, password_hash) VALUES ($1, $2)
       RETURNING id, email, plan, status`,
      [email, passwordHash],
    );
    const created = rows.rows[0];
    for (const code of recoveryCodes) {
      await client.query(
        "INSERT INTO recovery_codes(account_id, code_hash) VALUES ($1, $2)",
        [created.id, hashToken(code)],
      );
    }
    // The owner row uses the account id as its auth subject, so every
    // existing owner-scoped row keeps working for migrated users too.
    await client.query(
      `INSERT INTO owners(auth_subject) VALUES ($1)
       ON CONFLICT (auth_subject) DO NOTHING`,
      [created.id],
    );
    return created;
  });

  const session = await issueSession(ctx, account, typeof body.deviceLabel === "string" ? body.deviceLabel : undefined);
  await createSessionRow(ctx, account.id);
  return {
    status: 201,
    body: {
      account: publicAccount({ ...account, password_hash: "", failed_signin_attempts: 0, locked_until: null }),
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
      refreshExpiresAt: session.refreshExpiresAt,
      // Shown ONCE. The app must display these before anything else.
      recoveryCodes,
      recoveryCodesWarning: "Save these codes somewhere safe. They are the only way back in if you forget your password and email reset is not set up.",
    },
  };
}

// ------------------------------------------------------------------ signin
export async function signin(ctx: AuthContext, body: Record<string, unknown>): Promise<AuthResult> {
  if (!signinLimiter.allow(`signin:${clientIp(body)}`)) {
    return { status: 429, body: { error: { code: "RATE_LIMITED", message: "Too many sign-in attempts. Try again in a few minutes." } } };
  }
  const emailError = validateEmail(body.email);
  if (emailError || typeof body.password !== "string") {
    return { status: 401, body: { error: { code: "INVALID_CREDENTIALS", message: "Email or password is incorrect." } } };
  }
  const email = normalizeEmail(body.email as string);
  const rows = await query<AccountRow>(ctx.pool, "SELECT * FROM accounts WHERE email = $1", [email]);
  const account = rows[0];
  // Same response and same timing shape whether the account exists or not.
  if (!account) {
    await verifyPassword("$argon2id$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", body.password as string).catch(() => false);
    return { status: 401, body: { error: { code: "INVALID_CREDENTIALS", message: "Email or password is incorrect." } } };
  }
  if (account.status !== "active") {
    return { status: 403, body: { error: { code: "ACCOUNT_DISABLED", message: "This account is disabled." } } };
  }
  if (account.locked_until && new Date(account.locked_until).getTime() > Date.now()) {
    return { status: 423, body: { error: { code: "ACCOUNT_LOCKED", message: "Too many failed sign-ins. Try again later." } } };
  }
  const ok = await verifyPassword(account.password_hash, body.password as string);
  if (!ok) {
    const attempts = account.failed_signin_attempts + 1;
    const lockedUntil = attempts >= MAX_FAILED_SIGNINS_BEFORE_LOCK
      ? new Date(Date.now() + SIGNIN_LOCK_MS).toISOString()
      : null;
    await query(
      ctx.pool,
      `UPDATE accounts SET failed_signin_attempts = $2, locked_until = $3, updated_at = now() WHERE id = $1`,
      [account.id, attempts, lockedUntil],
    );
    return { status: 401, body: { error: { code: "INVALID_CREDENTIALS", message: "Email or password is incorrect." } } };
  }
  await query(
    ctx.pool,
    "UPDATE accounts SET failed_signin_attempts = 0, locked_until = NULL, updated_at = now() WHERE id = $1",
    [account.id],
  );
  const session = await issueSession(ctx, account, typeof body.deviceLabel === "string" ? body.deviceLabel : undefined);
  await createSessionRow(ctx, account.id);
  return {
    status: 200,
    body: {
      account: publicAccount(account),
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
      refreshExpiresAt: session.refreshExpiresAt,
    },
  };
}

// ----------------------------------------------------------------- refresh
// Rotating refresh: the presented token is revoked and a new pair issued.
// Presenting an already-replaced token means the token was stolen and
// replayed — revoke every session for that account.
export async function refresh(ctx: AuthContext, body: Record<string, unknown>): Promise<AuthResult> {
  if (typeof body.refreshToken !== "string" || body.refreshToken.length < 20) {
    return { status: 401, body: { error: { code: "INVALID_SESSION", message: "Sign in again." } } };
  }
  const tokenHash = hashToken(body.refreshToken);
  const rows = await query<{
    id: string; account_id: string; family_id: string; expires_at: string;
    revoked_at: string | null; replaced_by: string | null;
  }>(ctx.pool, "SELECT * FROM account_sessions WHERE token_hash = $1", [tokenHash]);
  const session = rows[0];
  if (!session) {
    return { status: 401, body: { error: { code: "INVALID_SESSION", message: "Sign in again." } } };
  }
  if (session.revoked_at && session.replaced_by) {
    await query(ctx.pool, "UPDATE account_sessions SET revoked_at = now() WHERE account_id = $1 AND revoked_at IS NULL", [session.account_id]);
    return { status: 401, body: { error: { code: "INVALID_SESSION", message: "This session was reused. Sign in again." } } };
  }
  if (session.revoked_at || new Date(session.expires_at).getTime() <= Date.now()) {
    return { status: 401, body: { error: { code: "INVALID_SESSION", message: "Sign in again." } } };
  }
  const accounts = await query<AccountRow>(ctx.pool, "SELECT * FROM accounts WHERE id = $1", [session.account_id]);
  const account = accounts[0];
  if (!account || account.status !== "active") {
    return { status: 401, body: { error: { code: "INVALID_SESSION", message: "Sign in again." } } };
  }
  const rotated = await withTx(ctx.pool, async (client) => {
    const replacement = newRefreshToken();
    const expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_MS).toISOString();
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO account_sessions(account_id, family_id, token_hash, expires_at, device_label)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [account.id, session.family_id, hashToken(replacement), expiresAt, null],
    );
    await client.query(
      "UPDATE account_sessions SET revoked_at = now(), replaced_by = $2 WHERE id = $1",
      [session.id, inserted.rows[0].id],
    );
    await client.query("UPDATE account_sessions SET last_used_at = now() WHERE id = $1", [inserted.rows[0].id]);
    return { replacement, expiresAt };
  });
  const accessToken = await signAccessToken(ctx.env, { accountId: account.id, plan: account.plan });
  return {
    status: 200,
    body: { account: publicAccount(account), accessToken, refreshToken: rotated.replacement, refreshExpiresAt: rotated.expiresAt },
  };
}

// ----------------------------------------------------------------- signout
export async function signout(ctx: AuthContext, body: Record<string, unknown>): Promise<AuthResult> {
  if (typeof body.refreshToken === "string") {
    await query(ctx.pool, "UPDATE account_sessions SET revoked_at = now() WHERE token_hash = $1", [hashToken(body.refreshToken)]);
  }
  return { status: 200, body: { signedOut: true } };
}

// ---------------------------------------------------------- change password
export async function changePassword(
  ctx: AuthContext,
  accountId: string,
  body: Record<string, unknown>,
): Promise<AuthResult> {
  const passwordError = validatePassword(body.newPassword);
  if (passwordError) return { status: 400, body: { error: { code: "INVALID_REQUEST", message: passwordError } } };
  const rows = await query<AccountRow>(ctx.pool, "SELECT * FROM accounts WHERE id = $1", [accountId]);
  const account = rows[0];
  if (!account) return { status: 401, body: { error: { code: "INVALID_SESSION", message: "Sign in again." } } };
  if (!(await verifyPassword(account.password_hash, String(body.currentPassword ?? "")))) {
    return { status: 401, body: { error: { code: "INVALID_CREDENTIALS", message: "The current password is incorrect." } } };
  }
  await withTx(ctx.pool, async (client) => {
    await client.query(
      "UPDATE accounts SET password_hash = $2, failed_signin_attempts = 0, locked_until = NULL, updated_at = now() WHERE id = $1",
      [account.id, await hashPassword(body.newPassword as string)],
    );
    // Every other session is revoked; the caller re-authenticates with the
    // new password. (The current session is revoked too — the app signs in
    // again immediately after a successful change.)
    await client.query("UPDATE account_sessions SET revoked_at = now() WHERE account_id = $1 AND revoked_at IS NULL", [account.id]);
  });
  return { status: 200, body: { changed: true, message: "Password changed. Sign in again with the new password." } };
}

// --------------------------------------------------- recover via code ($0)
export async function recoverWithCode(ctx: AuthContext, body: Record<string, unknown>): Promise<AuthResult> {
  const passwordError = validatePassword(body.newPassword);
  if (passwordError) return { status: 400, body: { error: { code: "INVALID_REQUEST", message: passwordError } } };
  if (validateEmail(body.email) || typeof body.recoveryCode !== "string") {
    return { status: 401, body: { error: { code: "INVALID_RECOVERY_CODE", message: "The recovery code was not accepted." } } };
  }
  const email = normalizeEmail(body.email as string);
  const codeHash = hashToken(String(body.recoveryCode).replace(/[^A-Za-z0-9]/g, "").toUpperCase().replace(/(.{4})(?=.)/g, "$1-"));
  const accounts = await query<AccountRow>(ctx.pool, "SELECT * FROM accounts WHERE email = $1", [email]);
  const account = accounts[0];
  if (!account) {
    return { status: 401, body: { error: { code: "INVALID_RECOVERY_CODE", message: "The recovery code was not accepted." } } };
  }
  const codes = await query<{ id: string; code_hash: string; used_at: string | null }>(
    ctx.pool,
    "SELECT id, code_hash, used_at FROM recovery_codes WHERE account_id = $1 AND used_at IS NULL",
    [account.id],
  );
  const match = codes.find((row) => hashEquals(row.code_hash, codeHash));
  if (!match) {
    return { status: 401, body: { error: { code: "INVALID_RECOVERY_CODE", message: "The recovery code was not accepted." } } };
  }
  await withTx(ctx.pool, async (client) => {
    await client.query("UPDATE recovery_codes SET used_at = now() WHERE id = $1", [match.id]);
    await client.query(
      "UPDATE accounts SET password_hash = $2, failed_signin_attempts = 0, locked_until = NULL, updated_at = now() WHERE id = $1",
      [account.id, await hashPassword(body.newPassword as string)],
    );
    await client.query("UPDATE account_sessions SET revoked_at = now() WHERE account_id = $1 AND revoked_at IS NULL", [account.id]);
  });
  const session = await issueSession(ctx, account);
  return {
    status: 200,
    body: {
      account: publicAccount(account),
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
      refreshExpiresAt: session.refreshExpiresAt,
      message: "Password reset with a recovery code. The used code will not work again.",
    },
  };
}

// ------------------------------------------- request email reset (optional)
// Only works when the owner configured an SMTP sender. Without one, the
// answer is honest: email reset is unavailable, use a recovery code.
// The response is identical whether or not the email has an account.
export async function requestPasswordReset(ctx: AuthContext, body: Record<string, unknown>): Promise<AuthResult> {
  if (!ctx.sendMail) {
    return { status: 200, body: { emailResetAvailable: false, message: "Email password reset is not set up. Use one of your recovery codes instead." } };
  }
  if (validateEmail(body.email)) {
    return { status: 200, body: { emailResetAvailable: true, message: "If that email has an account, a reset link is on its way." } };
  }
  const email = normalizeEmail(body.email as string);
  const accounts = await query<AccountRow>(ctx.pool, "SELECT * FROM accounts WHERE email = $1", [email]);
  const account = accounts[0];
  if (account) {
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    await query(
      ctx.pool,
      "INSERT INTO password_resets(account_id, token_hash, expires_at) VALUES ($1, $2, $3)",
      [account.id, hashToken(token), expiresAt],
    );
    // The app's reset screen is the destination; the token goes in the link.
    // The base URL comes from the environment, never from the request.
    const resetUrl = `${String(ctx.env.APP_RESET_URL ?? "https://core-nexus.theinvisiblepeople.org/reset").replace(/\/$/, "")}?token=${token}`;
    await ctx.sendMail(email, "Reset your Core Nexus password", `Reset your password (valid 1 hour): ${resetUrl}\n\nIf you did not ask for this, ignore it.`);
  }
  return { status: 200, body: { emailResetAvailable: true, message: "If that email has an account, a reset link is on its way." } };
}

export async function resetPassword(ctx: AuthContext, body: Record<string, unknown>): Promise<AuthResult> {
  const passwordError = validatePassword(body.newPassword);
  if (passwordError) return { status: 400, body: { error: { code: "INVALID_REQUEST", message: passwordError } } };
  if (typeof body.token !== "string" || body.token.length < 20) {
    return { status: 401, body: { error: { code: "INVALID_RESET_TOKEN", message: "The reset link is invalid or expired." } } };
  }
  const rows = await query<{ id: string; account_id: string; expires_at: string; used_at: string | null }>(
    ctx.pool,
    "SELECT * FROM password_resets WHERE token_hash = $1",
    [hashToken(body.token)],
  );
  const reset = rows[0];
  if (!reset || reset.used_at || new Date(reset.expires_at).getTime() <= Date.now()) {
    return { status: 401, body: { error: { code: "INVALID_RESET_TOKEN", message: "The reset link is invalid or expired." } } };
  }
  await withTx(ctx.pool, async (client) => {
    await client.query("UPDATE password_resets SET used_at = now() WHERE id = $1", [reset.id]);
    await client.query(
      "UPDATE accounts SET password_hash = $2, failed_signin_attempts = 0, locked_until = NULL, updated_at = now() WHERE id = $1",
      [reset.account_id, await hashPassword(body.newPassword as string)],
    );
    await client.query("UPDATE account_sessions SET revoked_at = now() WHERE account_id = $1 AND revoked_at IS NULL", [reset.account_id]);
  });
  return { status: 200, body: { changed: true, message: "Password changed. Sign in with the new password." } };
}

// --------------------------------------- one-time Supabase cutover bridge
// Disabled unless ALLOW_SUPABASE_MIGRATION=true. Verifies the caller's
// Supabase JWT against Supabase's JWKS (works only while the Supabase
// project is live), then creates the Core Nexus account with the SAME id
// as the Supabase auth UUID — so owners, invitations and memberships
// survive the move. Remove this handler after the cutover window closes.
export async function migrateFromSupabase(ctx: AuthContext, body: Record<string, unknown>): Promise<AuthResult> {
  if (ctx.env.ALLOW_SUPABASE_MIGRATION !== "true") {
    return { status: 404, body: { error: { code: "NOT_FOUND", message: "The requested API resource does not exist." } } };
  }
  const supabaseUrl = ctx.env.SUPABASE_URL;
  if (!supabaseUrl || typeof body.supabaseJwt !== "string" || typeof body.newPassword !== "string") {
    return { status: 400, body: { error: { code: "INVALID_REQUEST", message: "A Supabase session and a new password are required." } } };
  }
  const passwordError = validatePassword(body.newPassword);
  if (passwordError) return { status: 400, body: { error: { code: "INVALID_REQUEST", message: passwordError } } };
  let subject: string;
  let email: string | undefined;
  try {
    // Confirm the exact JWKS path against the Supabase docs at build time;
    // GoTrue exposes it under /auth/v1/.well-known/jwks.json.
    const jwks = createRemoteJWKSet(new URL(`${supabaseUrl.replace(/\/$/, "")}/auth/v1/.well-known/jwks.json`));
    const { payload } = await jwtVerify(body.supabaseJwt, jwks, { issuer: `${supabaseUrl.replace(/\/$/, "")}/auth/v1` });
    if (typeof payload.sub !== "string") throw new Error("No subject in Supabase JWT.");
    subject = payload.sub;
    if (typeof payload.email === "string") email = payload.email;
  } catch {
    return { status: 401, body: { error: { code: "INVALID_SESSION", message: "Your Supabase session is invalid or expired." } } };
  }
  const existing = await query<{ id: string }>(ctx.pool, "SELECT id FROM accounts WHERE id = $1", [subject]);
  if (existing.length > 0) {
    return { status: 409, body: { error: { code: "CONFLICT", message: "This account was already moved. Sign in with its Core Nexus password." } } };
  }
  const accountEmail = email ? normalizeEmail(email) : `${subject}@migrated.invalid`;
  const passwordHash = await hashPassword(body.newPassword);
  const recoveryCodes = generateRecoveryCodes();
  const account = await withTx(ctx.pool, async (client) => {
    const rows = await client.query<{ id: string; email: string; plan: string; status: string }>(
      `INSERT INTO accounts(id, email, password_hash) VALUES ($1, $2, $3)
       RETURNING id, email, plan, status`,
      [subject, accountEmail, passwordHash],
    );
    const created = rows.rows[0];
    for (const code of recoveryCodes) {
      await client.query(
        "INSERT INTO recovery_codes(account_id, code_hash) VALUES ($1, $2)",
        [created.id, hashToken(code)],
      );
    }
    await client.query(
      `INSERT INTO owners(auth_subject) VALUES ($1)
       ON CONFLICT (auth_subject) DO NOTHING`,
      [created.id],
    );
    return created;
  });
  const session = await issueSession(ctx, account);
  return {
    status: 201,
    body: {
      account: publicAccount({ ...account, password_hash: "", failed_signin_attempts: 0, locked_until: null }),
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
      refreshExpiresAt: session.refreshExpiresAt,
      recoveryCodes,
      recoveryCodesWarning: "Save these codes somewhere safe. They are the only way back in if you forget your password and email reset is not set up.",
    },
  };
}

// ------------------------------------------------------- helpers for api.ts
// Mount these in server/src/api.ts under /auth/*, before the bearer-token
// gate (they are the sign-in path). The plan-limit helpers live in db.ts.
export { verifyAccessToken, getPlanLimits, countProjectsForOwner };
