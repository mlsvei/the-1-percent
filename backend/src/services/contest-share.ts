import { query } from '../db.js';

let ensured = false;

export async function ensureContestShareColumns() {
  if (ensured) return;

  // A hidden contest is left out of every contest, entry and group list, for
  // everyone, and doesn't count in stats or the Top 1% Finishes leaderboard.
  // Its entries and results are kept.
  await query(
    `alter table contests
       add column if not exists slug text unique,
       add column if not exists description text,
       add column if not exists go_live_on date,
       add column if not exists hidden boolean not null default false`
  );

  const missing = await query<{ id: string; name: string }>('select id, name from contests where slug is null');
  for (const row of missing.rows) {
    const slug = await generateUniqueSlug(row.name);
    await query('update contests set slug = $2 where id = $1', [row.id, slug]);
  }
  ensured = true;
}

export function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/'/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '') || 'contest';
}

export async function generateUniqueSlug(name: string): Promise<string> {
  const base = slugify(name);
  let candidate = base;
  let suffix = 2;
  while (true) {
    const existing = await query('select 1 from contests where slug = $1', [candidate]);
    if (existing.rows.length === 0) return candidate;
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }
}

export function isValidSlug(slug: string): boolean {
  return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) && slug.length <= 60;
}
