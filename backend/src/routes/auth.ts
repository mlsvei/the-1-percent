import { randomUUID } from 'node:crypto';
import { createRouter } from '../services/async-router.js';
import { z } from 'zod';
import { config } from '../config.js';
import { query } from '../db.js';
import { requireUser } from '../middleware/require-user.js';
import {
  consumePasswordResetToken,
  createPasswordResetToken,
  ensureAuthTables,
  ensurePasswordResetTable,
  forgetCachedPassword,
  hashPassword,
  issueAuthToken,
  verifyPassword
} from '../services/auth.js';
import { sendEmail } from '../services/email.js';
import { AttemptLimiter, clientIp, sendTooManyAttempts } from '../services/rate-limit.js';
import type { AuthenticatedRequest } from '../types.js';

export const authRouter = createRouter();

const MINUTE = 60 * 1000;
// Wrong passwords for one account from one place.
const loginLimiter = new AttemptLimiter(10, 15 * MINUTE);
// Wrong passwords for one account from everywhere. Higher, so a stranger can't
// easily lock someone out of their own account.
const accountLoginLimiter = new AttemptLimiter(50, 15 * MINUTE);
// Wrong passwords from one place across all accounts. Many people can share an
// address (a school, an office), so it's generous.
const ipLoginLimiter = new AttemptLimiter(100, 15 * MINUTE);
const registerLimiter = new AttemptLimiter(30, 60 * MINUTE);
const resetEmailLimiter = new AttemptLimiter(5, 60 * MINUTE);
const ipResetEmailLimiter = new AttemptLimiter(30, 60 * MINUTE);

const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  displayName: z.string().min(1).max(24, 'Display name must be 24 characters or fewer'),
  timezone: z.string().default('America/New_York')
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1)
});

const devLoginSchema = z.object({
  email: z.string().email(),
  displayName: z.string().min(1).max(24, 'Display name must be 24 characters or fewer'),
  timezone: z.string().default('America/New_York')
});

const forgotPasswordSchema = z.object({
  email: z.string().email()
});

const resetPasswordSchema = z.object({
  token: z.string().min(1),
  newPassword: z.string().min(8)
});

type UserRow = {
  id: string;
  email: string;
  displayName: string;
  timezone: string;
  createdAt: string;
  passwordHash?: string | null;
};

async function loadUserByEmail(email: string) {
  const normalized = email.trim().toLowerCase();
  const result = await query<UserRow>(
    `select u.id,
            u.email,
            u.display_name as "displayName",
            u.timezone,
            u.created_at as "createdAt",
            uc.password_hash as "passwordHash"
     from users u
     left join user_credentials uc on uc.user_id = u.id
     where lower(u.email) = $1
     limit 1`,
    [normalized]
  );
  return result.rows[0] ?? null;
}

async function loadUserById(userId: string) {
  const result = await query<UserRow>(
    `select u.id,
            u.email,
            u.display_name as "displayName",
            u.timezone,
            u.created_at as "createdAt",
            uc.password_hash as "passwordHash"
     from users u
     left join user_credentials uc on uc.user_id = u.id
     where u.id = $1
     limit 1`,
    [userId]
  );
  return result.rows[0] ?? null;
}

function authResponse(user: UserRow & { passwordHash: string }) {
  return {
    token: issueAuthToken({ id: user.id, email: user.email, passwordHash: user.passwordHash }),
    user: {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      timezone: user.timezone,
      createdAt: user.createdAt
    }
  };
}

authRouter.post('/auth/register', async (req, res) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  const waitMs = registerLimiter.take(clientIp(req));
  if (waitMs > 0) {
    sendTooManyAttempts(res, waitMs, 'new accounts from this connection');
    return;
  }

  await ensureAuthTables();

  const email = parsed.data.email.trim().toLowerCase();
  const passwordHash = hashPassword(parsed.data.password);
  const existing = await loadUserByEmail(email);

  if (existing?.passwordHash) {
    res.status(409).json({ error: 'An account with this email already exists' });
    return;
  }

  let user: UserRow & { passwordHash: string };
  if (existing) {
    await query(
      'update users set display_name = $2, timezone = $3 where id = $1',
      [existing.id, parsed.data.displayName, parsed.data.timezone]
    );
    await query(
      'insert into user_credentials (user_id, password_hash) values ($1, $2) on conflict (user_id) do update set password_hash = excluded.password_hash, updated_at = now()',
      [existing.id, passwordHash]
    );
    forgetCachedPassword(existing.id);
    user = {
      ...existing,
      displayName: parsed.data.displayName,
      timezone: parsed.data.timezone,
      passwordHash
    };
  } else {
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    await query(
      'insert into users (id, email, display_name, timezone, created_at) values ($1, $2, $3, $4, $5)',
      [id, email, parsed.data.displayName, parsed.data.timezone, createdAt]
    );
    await query('insert into user_credentials (user_id, password_hash) values ($1, $2)', [id, passwordHash]);
    user = {
      id,
      email,
      displayName: parsed.data.displayName,
      timezone: parsed.data.timezone,
      createdAt,
      passwordHash
    };
  }

  res.status(201).json(authResponse(user));
});

authRouter.post('/auth/login', async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  const email = parsed.data.email.trim().toLowerCase();
  const ip = clientIp(req);
  const limits: Array<[AttemptLimiter, string]> = [
    [loginLimiter, `${email}|${ip}`],
    [ipLoginLimiter, ip],
    [accountLoginLimiter, email]
  ];
  for (const [limiter, key] of limits) {
    const waitMs = limiter.take(key);
    if (waitMs > 0) {
      sendTooManyAttempts(res, waitMs, 'login attempts');
      return;
    }
  }

  await ensureAuthTables();

  const user = await loadUserByEmail(email);
  if (!user?.passwordHash || !verifyPassword(parsed.data.password, user.passwordHash)) {
    res.status(401).json({ error: 'Invalid email or password' });
    return;
  }

  // Only wrong passwords count.
  loginLimiter.clear(`${email}|${ip}`);
  ipLoginLimiter.refund(ip);
  accountLoginLimiter.refund(email);

  res.json(authResponse({ ...user, passwordHash: user.passwordHash }));
});


authRouter.get('/auth/me', requireUser, async (req: AuthenticatedRequest, res) => {
  const result = await query(
    'select id, email, display_name as "displayName", timezone, created_at as "createdAt" from users where id = $1',
    [req.userId]
  );

  // 401 so a device still signed in to a deleted account gets signed out.
  if (!result.rows[0]) {
    res.status(401).json({ error: 'User not found' });
    return;
  }

  res.json(result.rows[0]);
});

authRouter.post('/auth/forgot-password', async (req, res) => {
  const parsed = forgotPasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  const waitMs =
    ipResetEmailLimiter.take(clientIp(req)) || resetEmailLimiter.take(parsed.data.email.trim().toLowerCase());
  if (waitMs > 0) {
    sendTooManyAttempts(res, waitMs, 'password reset emails');
    return;
  }

  await ensureAuthTables();
  await ensurePasswordResetTable();

  const user = await loadUserByEmail(parsed.data.email);
  if (user?.passwordHash) {
    const rawToken = await createPasswordResetToken(user.id);
    const resetLink = `${config.appBaseUrl}/?resetToken=${rawToken}`;
    try {
      await sendEmail(
        user.email,
        'Reset your The 1% password',
        `<p>Someone requested a password reset for your The 1% account.</p>
         <p><a href="${resetLink}">Click here to set a new password</a>. This link expires in 1 hour.</p>
         <p>If you didn't request this, you can safely ignore this email.</p>`
      );
    } catch (err) {
      console.error('[auth] Failed to send password reset email', err);
    }
  }

  // Always return the same response, whether or not the account exists,
  // so this endpoint can't be used to find out which emails have accounts.
  res.json({ ok: true });
});

authRouter.post('/auth/reset-password', async (req, res) => {
  const parsed = resetPasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  await ensureAuthTables();
  await ensurePasswordResetTable();

  const userId = await consumePasswordResetToken(parsed.data.token);
  if (!userId) {
    res.status(400).json({ error: 'This reset link is invalid or has expired' });
    return;
  }

  const passwordHash = hashPassword(parsed.data.newPassword);
  await query(
    'insert into user_credentials (user_id, password_hash) values ($1, $2) on conflict (user_id) do update set password_hash = excluded.password_hash, updated_at = now()',
    [userId, passwordHash]
  );
  forgetCachedPassword(userId);

  const user = await loadUserById(userId);
  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }

  // Proving they own the inbox lifts any lock from earlier wrong guesses.
  accountLoginLimiter.clear(user.email.toLowerCase());
  loginLimiter.clear(`${user.email.toLowerCase()}|${clientIp(req)}`);

  res.json(authResponse({ ...user, passwordHash }));
});
