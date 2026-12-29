import dotenv from 'dotenv';

dotenv.config();

function readEnv(key: string, fallback?: string): string {
  const value = process.env[key] ?? fallback;
  if (!value) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value;
}

function readOptionalEnv(key: string, fallback?: string): string {
  return process.env[key] ?? fallback ?? '';
}

function readBoolEnv(key: string, fallback: boolean): boolean {
  const raw = readOptionalEnv(key);
  if (!raw) return fallback;

  const normalized = raw.trim().toLowerCase();
  if (['1', 'true', 'yes', 'y', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'n', 'off'].includes(normalized)) return false;
  return fallback;
}

function readNumberEnv(key: string, fallback: number): number {
  const raw = readOptionalEnv(key);
  if (!raw) return fallback;

  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function readCsvLowercase(key: string): string[] {
  const raw = readOptionalEnv(key);
  return raw
    .split(',')
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
}

export const config = {
  nodeEnv: readOptionalEnv('NODE_ENV', 'development'),
  port: Number(readEnv('PORT', '4000')),
  host: readOptionalEnv('HOST', '0.0.0.0'),
  databaseUrl: readOptionalEnv('DATABASE_URL', 'memory://local'),
  creatorEmails: readCsvLowercase('APP_CREATOR_EMAILS'),
  ingest: {
    enabled: readBoolEnv('INGEST_ENABLED', true),
    intervalSeconds: readNumberEnv('INGEST_INTERVAL_SECONDS', 30),
    includeBracketAutoIngest: readBoolEnv('INGEST_INCLUDE_BRACKET_AUTO', false)
  },
  jwt: {
    secret: readOptionalEnv('APP_JWT_SECRET'),
    tokenTtlHours: readNumberEnv('APP_JWT_TTL_HOURS', 24 * 30)
  },
  appBaseUrl: readOptionalEnv('APP_BASE_URL', 'http://localhost:5173'),
  email: {
    resendApiKey: readOptionalEnv('RESEND_API_KEY'),
    fromAddress: readOptionalEnv('EMAIL_FROM_ADDRESS', 'The 1% <onboarding@resend.dev>')
  }
};
