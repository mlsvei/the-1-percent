import type { Request, Response } from 'express';

// Counts attempts in memory: the site runs as a single server, and a restart
// clearing the counts is fine.
export class AttemptLimiter {
  private readonly attempts = new Map<string, number[]>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number
  ) {}

  // Records an attempt. Returns 0 if it's allowed, else how many ms to wait.
  // Counted before the password is checked, so a burst of guesses sent at the
  // same moment can't all slip through.
  take(key: string, now = Date.now()): number {
    const recent = (this.attempts.get(key) ?? []).filter((time) => time > now - this.windowMs);
    if (recent.length >= this.max) {
      this.attempts.set(key, recent);
      return recent[0] + this.windowMs - now;
    }
    recent.push(now);
    this.attempts.set(key, recent);
    if (this.attempts.size > 10000) this.dropExpired(now);
    return 0;
  }

  // Takes back the latest attempt, for one that turned out to be legitimate.
  refund(key: string): void {
    this.attempts.get(key)?.pop();
  }

  clear(key: string): void {
    this.attempts.delete(key);
  }

  private dropExpired(now: number): void {
    for (const [key, times] of this.attempts) {
      if (times.every((time) => time <= now - this.windowMs)) this.attempts.delete(key);
    }
  }
}

// Render sits behind Cloudflare, which sets this header itself, so unlike
// X-Forwarded-For a visitor can't fake it.
export function clientIp(req: Request): string {
  return req.header('cf-connecting-ip') ?? req.ip ?? 'unknown';
}

export function sendTooManyAttempts(res: Response, waitMs: number, what: string): void {
  const minutes = Math.max(1, Math.ceil(waitMs / 60000));
  res.setHeader('Retry-After', String(Math.ceil(waitMs / 1000)));
  res.status(429).json({ error: `Too many ${what}. Please try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.` });
}
