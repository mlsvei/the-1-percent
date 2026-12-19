import { query } from '../db.js';

let backfilled = false;

export async function ensureUserShareColumns() {
  await query('alter table users add column if not exists slug text unique');

  if (backfilled) return;
  backfilled = true;

  const missing = await query<{ id: string; displayName: string }>(
    'select id, display_name as "displayName" from users where slug is null'
  );
  for (const row of missing.rows) {
    const slug = await generateUniqueUserSlug(row.displayName);
    await query('update users set slug = $2 where id = $1', [row.id, slug]);
  }
}

export function slugifyDisplayName(name: string): string {
  return name
    .toLowerCase()
    .replace(/'/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '') || 'player';
}

export async function generateUniqueUserSlug(displayName: string): Promise<string> {
  const base = slugifyDisplayName(displayName);
  let candidate = base;
  let suffix = 2;
  while (true) {
    const existing = await query('select 1 from users where slug = $1', [candidate]);
    if (existing.rows.length === 0) return candidate;
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }
}
