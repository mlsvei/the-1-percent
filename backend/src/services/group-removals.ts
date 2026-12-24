import { query } from '../db.js';

let tableReady: Promise<unknown> | null = null;

// Who a group's owner has removed. A row here blocks rejoining (by public
// join, password, or invite link) until the owner allows them back.
export async function ensureGroupRemovalsTable() {
  tableReady ??= query(
    `create table if not exists group_removed_members (
       group_id uuid not null references groups(id) on delete cascade,
       user_id uuid not null references users(id) on delete cascade,
       removed_at timestamptz not null default now(),
       primary key (group_id, user_id)
     )`
  ).catch((error) => {
    tableReady = null;
    throw error;
  });
  await tableReady;
}

export async function isRemovedFromGroup(groupId: string, userId: string): Promise<boolean> {
  await ensureGroupRemovalsTable();
  const result = await query('select 1 from group_removed_members where group_id = $1 and user_id = $2', [groupId, userId]);
  return result.rows.length > 0;
}
