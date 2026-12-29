import { pool } from '../db.js';
import { ensureAuthTables, ensurePasswordResetTable } from './auth.js';
import { ensureGroupRemovalsTable } from './group-removals.js';

type Queryable = Pick<typeof pool, 'query'>;

type OwnedGroupRow = { id: string; name: string; newOwnerId: string | null; newOwnerName: string | null };

// Every group the user owns, with the longest-standing other member, who takes
// it over. No other member means the group goes with the account.
async function loadOwnedGroups(db: Queryable, userId: string): Promise<OwnedGroupRow[]> {
  const result = await db.query<OwnedGroupRow>(
    `select g.id, g.name, heir.id as "newOwnerId", heir.display_name as "newOwnerName"
     from groups g
     left join lateral (
       select u.id, u.display_name
       from group_members gm
       join users u on u.id = gm.user_id
       where gm.group_id = g.id and gm.user_id <> $1
       order by gm.joined_at, u.id
       limit 1
     ) heir on true
     where g.owner_user_id = $1
     order by g.name`,
    [userId]
  );
  return result.rows;
}

export async function previewAccountDeletion(userId: string) {
  const groups = await loadOwnedGroups(pool, userId);
  return {
    groupsToTransfer: groups.filter((g) => g.newOwnerId).map((g) => ({ name: g.name, newOwnerName: g.newOwnerName })),
    groupsToDelete: groups.filter((g) => !g.newOwnerId).map((g) => g.name)
  };
}

// All or nothing: any failure leaves the account exactly as it was.
export async function deleteAccount(userId: string): Promise<void> {
  await ensureAuthTables();
  await ensurePasswordResetTable();
  await ensureGroupRemovalsTable();

  const client = await pool.connect();
  try {
    await client.query('begin');
    // Locked first so a pick, group join or score update landing mid-delete
    // waits instead of attaching new rows to what's being removed.
    await client.query('select 1 from users where id = $1 for update', [userId]);
    await client.query('select 1 from groups where owner_user_id = $1 for update', [userId]);
    const entries = await client.query<{ id: string }>('select id from entries where user_id = $1 for update', [userId]);
    const entryIds = entries.rows.map((row) => row.id);

    for (const group of await loadOwnedGroups(client, userId)) {
      if (group.newOwnerId) {
        await client.query('update groups set owner_user_id = $2 where id = $1', [group.id, group.newOwnerId]);
        await client.query(`update group_members set role = 'OWNER' where group_id = $1 and user_id = $2`, [group.id, group.newOwnerId]);
        continue;
      }
      for (const table of ['leaderboard_snapshots', 'group_contests', 'group_members', 'group_removed_members']) {
        await client.query(`delete from ${table} where group_id = $1`, [group.id]);
      }
      await client.query('delete from groups where id = $1', [group.id]);
    }

    for (const table of ['picks', 'bracket_picks', 'streak_picks', 'entry_tiebreakers', 'score_events']) {
      await client.query(`delete from ${table} where entry_id = any($1::uuid[])`, [entryIds]);
    }
    await client.query('delete from entries where user_id = $1', [userId]);

    // Saved leaderboard copies hold each player's name.
    await client.query(
      `update leaderboard_snapshots
       set payload = jsonb_set(payload, '{rows}', (
         select coalesce(jsonb_agg(r.value order by r.ordinality), '[]'::jsonb)
         from jsonb_array_elements(payload->'rows') with ordinality r
         where position($1 in r.value::text) = 0
       ))
       where jsonb_typeof(payload->'rows') = 'array' and position($1 in payload::text) > 0`,
      [userId]
    );

    for (const table of ['group_members', 'group_removed_members', 'password_reset_tokens', 'user_credentials']) {
      await client.query(`delete from ${table} where user_id = $1`, [userId]);
    }
    await client.query('delete from users where id = $1', [userId]);
    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}
