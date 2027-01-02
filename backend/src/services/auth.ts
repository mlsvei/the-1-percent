import { createHash, createHmac, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { config } from '../config.js';
import { query } from '../db.js';

export type AuthUser = {
  id: string;
  email: string;
  displayName: string;
  timezone: string;
  createdAt?: string;
};

type AuthTokenPayload = {
  sub: string;
  email: string;
  iat: number;
  exp: number;
  // Marks which password the login was made with. Missing on older logins.
  pwv?: string;
};

let warnedFallbackSecret = false;

function authSecret(): string {
  if (config.jwt.secret) return config.jwt.secret;

  if (!warnedFallbackSecret) {
    warnedFallbackSecret = true;
    console.warn('[auth] APP_JWT_SECRET not set; deriving JWT secret from DATABASE_URL. Set APP_JWT_SECRET explicitly in production.');
  }

  return createHash('sha256').update(`${config.databaseUrl}|the1-jwt`).digest('hex');
}

function encodeBase64Url(input: string | Buffer): string {
  return Buffer.from(input).toString('base64url');
}

function decodeBase64Url(input: string): string {
  return Buffer.from(input, 'base64url').toString('utf8');
}

function signHmac(input: string): string {
  return createHmac('sha256', authSecret()).update(input).digest('base64url');
}

// Changes whenever the password does. Keyed, so the token gives nothing away
// about the stored hash.
function passwordVersion(passwordHash: string): string {
  return signHmac(`pwv:${passwordHash}`).slice(0, 16);
}

export function issueAuthToken(user: Pick<AuthUser, 'id' | 'email'> & { passwordHash: string }): string {
  const now = Math.floor(Date.now() / 1000);
  const payload: AuthTokenPayload = {
    sub: user.id,
    email: user.email,
    iat: now,
    exp: now + config.jwt.tokenTtlHours * 60 * 60,
    pwv: passwordVersion(user.passwordHash)
  };

  const header = encodeBase64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = encodeBase64Url(JSON.stringify(payload));
  const signature = signHmac(`${header}.${body}`);
  return `${header}.${body}.${signature}`;
}

export function verifyAuthToken(token: string): AuthTokenPayload {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Invalid token format');
  }

  const [header, body, signature] = parts;
  const expected = signHmac(`${header}.${body}`);
  const actualBuf = Buffer.from(signature);
  const expectedBuf = Buffer.from(expected);
  if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
    throw new Error('Invalid token signature');
  }

  const payload = JSON.parse(decodeBase64Url(body)) as AuthTokenPayload;
  if (!payload.sub || !payload.email || !payload.exp) {
    throw new Error('Invalid token payload');
  }

  const now = Math.floor(Date.now() / 1000);
  if (payload.exp <= now) {
    throw new Error('Token expired');
  }

  return payload;
}

type CurrentPassword = { version: string; changedAt: number } | null;

const PASSWORD_CACHE_MS = 30 * 1000;
const passwordCache = new Map<string, { value: CurrentPassword; loadedAt: number }>();

async function currentPassword(userId: string): Promise<CurrentPassword> {
  const cached = passwordCache.get(userId);
  if (cached && Date.now() - cached.loadedAt < PASSWORD_CACHE_MS) return cached.value;

  const loadedAt = Date.now();
  const result = await query<{ passwordHash: string; updatedAt: Date }>(
    'select password_hash as "passwordHash", updated_at as "updatedAt" from user_credentials where user_id = $1',
    [userId]
  );
  const row = result.rows[0];
  const value = row ? { version: passwordVersion(row.passwordHash), changedAt: new Date(row.updatedAt).getTime() } : null;
  if (passwordCache.size > 5000) passwordCache.clear();
  passwordCache.set(userId, { value, loadedAt });
  return value;
}

export function forgetCachedPassword(userId: string): void {
  passwordCache.delete(userId);
}

// Whether a login is still good: made with the account's current password, on
// an account that still exists. Resetting a password signs out everywhere else.
export async function isSessionCurrent(payload: AuthTokenPayload): Promise<boolean> {
  const current = await currentPassword(payload.sub);
  if (!current) return false;
  if (payload.pwv) return payload.pwv === current.version;
  // Logins from before pwv existed go by date instead. The minute allows for
  // the server's and the database's clocks disagreeing.
  return payload.iat * 1000 >= current.changedAt - 60 * 1000;
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, expectedHash] = stored.split(':');
  if (!salt || !expectedHash) return false;

  const actualHash = scryptSync(password, salt, 64).toString('hex');
  const actualBuf = Buffer.from(actualHash, 'hex');
  const expectedBuf = Buffer.from(expectedHash, 'hex');
  return actualBuf.length === expectedBuf.length && timingSafeEqual(actualBuf, expectedBuf);
}

let authTablesReady: Promise<void> | null = null;

export function ensureAuthTables(): Promise<void> {
  authTablesReady ??= createAuthTables().catch((error) => {
    authTablesReady = null;
    throw error;
  });
  return authTablesReady;
}

async function createAuthTables() {
  await query(`
    create table if not exists user_credentials (
      user_id uuid primary key references users(id) on delete cascade,
      password_hash text not null,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    )
  `);
  // Accounts from before emails were confirmed count as confirmed: the default
  // fills them in, and is removed again so that new accounts start without.
  await query(`
    alter table users add column if not exists email_verified_at timestamptz default now();
    alter table users alter column email_verified_at drop default;
  `);
  await query(`
    create table if not exists email_verification_tokens (
      token_hash text primary key,
      user_id uuid not null references users(id) on delete cascade,
      expires_at timestamptz not null,
      created_at timestamptz not null default now()
    )
  `);
}

const EMAIL_VERIFICATION_TTL_MS = 3 * 24 * 60 * 60 * 1000;

export async function createEmailVerificationToken(userId: string): Promise<string> {
  const rawToken = randomBytes(32).toString('base64url');
  await query('insert into email_verification_tokens (token_hash, user_id, expires_at) values ($1, $2, $3)', [
    hashToken(rawToken),
    userId,
    new Date(Date.now() + EMAIL_VERIFICATION_TTL_MS).toISOString()
  ]);
  return rawToken;
}

// Opening the same link twice is fine, even after it expired, as long as the
// email was confirmed the first time.
export async function confirmEmail(rawToken: string): Promise<boolean> {
  const result = await query<{ userId: string; isVerified: boolean; isExpired: boolean }>(
    `select u.id as "userId", u.email_verified_at is not null as "isVerified", t.expires_at <= now() as "isExpired"
     from email_verification_tokens t
     join users u on u.id = t.user_id
     where t.token_hash = $1`,
    [hashToken(rawToken)]
  );
  const row = result.rows[0];
  if (!row) return false;
  if (row.isVerified) return true;
  if (row.isExpired) return false;
  await markEmailVerified(row.userId);
  return true;
}

export async function markEmailVerified(userId: string): Promise<void> {
  await query('update users set email_verified_at = now() where id = $1 and email_verified_at is null', [userId]);
}

const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000;

function hashToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex');
}

export async function ensurePasswordResetTable() {
  await query(`
    create table if not exists password_reset_tokens (
      id uuid primary key,
      user_id uuid not null references users(id) on delete cascade,
      token_hash text not null unique,
      expires_at timestamptz not null,
      used_at timestamptz,
      created_at timestamptz not null default now()
    )
  `);
}

export async function createPasswordResetToken(userId: string): Promise<string> {
  const rawToken = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + PASSWORD_RESET_TTL_MS).toISOString();
  await query(
    'insert into password_reset_tokens (id, user_id, token_hash, expires_at) values ($1, $2, $3, $4)',
    [randomUUID(), userId, hashToken(rawToken), expiresAt]
  );
  return rawToken;
}

export async function consumePasswordResetToken(rawToken: string): Promise<string | null> {
  const tokenHash = hashToken(rawToken);
  const result = await query<{ userId: string }>(
    `update password_reset_tokens
     set used_at = now()
     where token_hash = $1 and used_at is null and expires_at > now()
     returning user_id as "userId"`,
    [tokenHash]
  );
  const userId = result.rows[0]?.userId ?? null;
  if (userId) {
    // Any other reset links still sitting in the inbox stop working too.
    await query('update password_reset_tokens set used_at = now() where user_id = $1 and used_at is null', [userId]);
  }
  return userId;
}
