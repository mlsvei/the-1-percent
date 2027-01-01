import { randomUUID } from 'node:crypto';
import type { Response } from 'express';
import { createRouter } from '../services/async-router.js';
import { z } from 'zod';
import { query } from '../db.js';
import { requireUser } from '../middleware/require-user.js';
import { ensureContestShareColumns } from '../services/contest-share.js';
import { hasOverallTiebreaker, tiebreakerNudgeSql } from '../services/overall-tiebreaker.js';
import { tiebreakerGameFor } from '../services/weekly-winners.js';
import { effectiveWeekFor } from './entries.js';
import { hasGameLikelyStarted, buildStreakLeaderboardPickStatus, type StreakLeaderboardActivePickRow } from '../services/streak.js';
import { ensureGroupRemovalsTable, isRemovedFromGroup } from '../services/group-removals.js';
import type { AuthenticatedRequest } from '../types.js';

export const groupsRouter = createRouter();

const REMOVED_MESSAGE = "The group owner removed you from this group, so you can't rejoin unless they allow you back.";

const FINISHED_CREATE_MESSAGE = "This contest has finished, so new groups can't be created for it.";
const FINISHED_JOIN_MESSAGE = "This contest has finished, so its groups can't be joined anymore.";

const uuidSchema = z.string().uuid();

const createGroupSchema = z.object({
  contestId: z.string().uuid(),
  name: z.string().trim().min(2),
  visibility: z.enum(['PUBLIC', 'PRIVATE']),
  password: z.string().trim().optional()
}).superRefine((value, ctx) => {
  if (value.visibility === 'PRIVATE' && (!value.password || value.password.length < 4)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['password'],
      message: 'Private groups require a password with at least 4 characters'
    });
  }
});

const updateGroupSchema = z.object({
  name: z.string().trim().min(2),
  visibility: z.enum(['PUBLIC', 'PRIVATE']),
  password: z.string().trim().optional()
});

const joinGroupSchema = z.object({
  contestId: z.string().uuid(),
  joinCode: z.string().optional()
});

const joinPrivateGroupSchema = z.object({
  contestId: z.string().uuid(),
  name: z.string().trim().min(2),
  password: z.string().trim().min(1)
});

async function isGroupMember(groupId: string, userId: string): Promise<boolean> {
  const result = await query('select 1 from group_members where group_id = $1 and user_id = $2', [groupId, userId]);
  return result.rows.length > 0;
}

groupsRouter.post('/groups', requireUser, async (req: AuthenticatedRequest, res, next) => {
  try {
    const parsed = createGroupSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.flatten() });
      return;
    }

    const contestResult = await query<{ id: string; status: string }>('select id, status from contests where id = $1', [parsed.data.contestId]);
    if (!contestResult.rows[0]) {
      res.status(404).json({ error: 'Contest not found' });
      return;
    }
    if (contestResult.rows[0].status === 'COMPLETE') {
      res.status(409).json({ error: FINISHED_CREATE_MESSAGE });
      return;
    }

    const existingByName = await query<{ id: string }>(
      `select g.id
         from groups g
         join group_contests gc on gc.group_id = g.id
        where gc.contest_id = $1 and lower(g.name) = lower($2)
        limit 1`,
      [parsed.data.contestId, parsed.data.name]
    );
    if (existingByName.rows[0]) {
      res.status(409).json({ error: 'A group with that name already exists for this contest' });
      return;
    }

    const groupId = randomUUID();
    const joinCode = parsed.data.visibility === 'PRIVATE' ? parsed.data.password!.trim() : null;

    await query(
      'insert into groups (id, owner_user_id, name, visibility, join_code) values ($1, $2, $3, $4, $5)',
      [groupId, req.userId, parsed.data.name, parsed.data.visibility, joinCode]
    );

    await query('insert into group_members (group_id, user_id, role) values ($1, $2, $3)', [groupId, req.userId, 'OWNER']);
    await query('insert into group_contests (group_id, contest_id) values ($1, $2)', [groupId, parsed.data.contestId]);

    res.status(201).json({ id: groupId, contestId: parsed.data.contestId, name: parsed.data.name, visibility: parsed.data.visibility });
  } catch (error) {
    next(error);
  }
});

groupsRouter.get('/groups', requireUser, async (req: AuthenticatedRequest, res) => {
  const contestIdParam = req.query.contestId;
  if (contestIdParam !== undefined && typeof contestIdParam !== 'string') {
    res.status(400).json({ error: 'contestId must be a UUID' });
    return;
  }

  if (typeof contestIdParam === 'string') {
    const contestIdValidation = uuidSchema.safeParse(contestIdParam);
    if (!contestIdValidation.success) {
      res.status(400).json({ error: 'contestId must be a UUID' });
      return;
    }
  }

  await ensureContestShareColumns();
  const result = await query(
    `select g.id, g.name, g.visibility, g.join_code as "joinCode", gm.role,
            g.owner_user_id as "ownerUserId", g.created_at as "createdAt",
            gc.contest_id as "contestId",
            (select count(*)::int from group_members gm_all where gm_all.group_id = g.id) as "memberCount"
     from group_members gm
     join groups g on g.id = gm.group_id
     join group_contests gc on gc.group_id = g.id
     join contests c on c.id = gc.contest_id and not c.hidden
     where gm.user_id = $1 and ($2::uuid is null or gc.contest_id = $2::uuid)
     order by g.created_at desc`,
    [req.userId, contestIdParam ?? null]
  );

  res.json({ groups: result.rows });
});

groupsRouter.get('/groups/public', requireUser, async (req: AuthenticatedRequest, res) => {
  const contestIdParam = req.query.contestId;
  if (typeof contestIdParam !== 'string') {
    res.status(400).json({ error: 'contestId query parameter is required' });
    return;
  }

  const contestIdValidation = uuidSchema.safeParse(contestIdParam);
  if (!contestIdValidation.success) {
    res.status(400).json({ error: 'contestId must be a UUID' });
    return;
  }

  const result = await query<{
    id: string;
    contestId: string;
    name: string;
    visibility: 'PUBLIC';
    memberCount: number;
    isMember: boolean;
  }>(
    `select g.id,
            gc.contest_id as "contestId",
            g.name,
            g.visibility,
            count(distinct gm_all.user_id)::int as "memberCount",
            bool_or(gm_me.user_id is not null) as "isMember"
     from groups g
     join group_contests gc on gc.group_id = g.id
     left join group_members gm_all on gm_all.group_id = g.id
     left join group_members gm_me on gm_me.group_id = g.id and gm_me.user_id = $2
     where gc.contest_id = $1 and g.visibility = 'PUBLIC'
     group by g.id, gc.contest_id, g.name, g.visibility
     order by count(distinct gm_all.user_id) desc, g.created_at desc`,
    [contestIdParam, req.userId]
  );

  res.json({ groups: result.rows });
});

groupsRouter.get('/groups/search', requireUser, async (req: AuthenticatedRequest, res) => {
  const contestIdParam = req.query.contestId;
  if (typeof contestIdParam !== 'string') {
    res.status(400).json({ error: 'contestId query parameter is required' });
    return;
  }

  const contestIdValidation = uuidSchema.safeParse(contestIdParam);
  if (!contestIdValidation.success) {
    res.status(400).json({ error: 'contestId must be a UUID' });
    return;
  }

  const qParam = req.query.q;
  const q = typeof qParam === 'string' ? qParam.trim() : '';
  if (!q) {
    res.json({ groups: [] });
    return;
  }

  const result = await query<{
    id: string;
    contestId: string;
    name: string;
    visibility: 'PUBLIC' | 'PRIVATE';
    memberCount: number;
    isMember: boolean;
  }>(
    `select g.id,
            gc.contest_id as "contestId",
            g.name,
            g.visibility,
            count(distinct gm_all.user_id)::int as "memberCount",
            bool_or(gm_me.user_id is not null) as "isMember"
     from groups g
     join group_contests gc on gc.group_id = g.id
     left join group_members gm_all on gm_all.group_id = g.id
     left join group_members gm_me on gm_me.group_id = g.id and gm_me.user_id = $3
     where gc.contest_id = $1 and g.name ilike '%' || $2 || '%'
     group by g.id, gc.contest_id, g.name, g.visibility
     order by count(distinct gm_all.user_id) desc, g.name asc
     limit 20`,
    [contestIdParam, q, req.userId]
  );

  res.json({ groups: result.rows });
});

groupsRouter.post('/groups/private/join', requireUser, async (req: AuthenticatedRequest, res) => {
  const parsed = joinPrivateGroupSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  const contestResult = await query<{ id: string; status: string }>('select id, status from contests where id = $1', [parsed.data.contestId]);
  if (!contestResult.rows[0]) {
    res.status(404).json({ error: 'Contest not found' });
    return;
  }

  const groupResult = await query<{ id: string; join_code: string | null }>(
    `select g.id, g.join_code
       from groups g
       join group_contests gc on gc.group_id = g.id
      where gc.contest_id = $1 and g.visibility = 'PRIVATE' and lower(g.name) = lower($2)
      limit 1`,
    [parsed.data.contestId, parsed.data.name]
  );

  const group = groupResult.rows[0];
  if (!group) {
    res.status(404).json({ error: 'Private group not found' });
    return;
  }

  if ((group.join_code ?? '') !== parsed.data.password) {
    res.status(403).json({ error: 'Invalid group password' });
    return;
  }

  if (contestResult.rows[0].status === 'COMPLETE' && !(await isGroupMember(group.id, req.userId!))) {
    res.status(409).json({ error: FINISHED_JOIN_MESSAGE });
    return;
  }

  if (await isRemovedFromGroup(group.id, req.userId!)) {
    res.status(403).json({ error: REMOVED_MESSAGE });
    return;
  }

  await query(
    'insert into group_members (group_id, user_id, role) values ($1, $2, $3) on conflict (group_id, user_id) do nothing',
    [group.id, req.userId, 'MEMBER']
  );

  res.json({ ok: true, contestId: parsed.data.contestId, groupId: group.id });
});

groupsRouter.post('/groups/:groupId/join', requireUser, async (req: AuthenticatedRequest, res) => {
  const groupIdValidation = uuidSchema.safeParse(req.params.groupId);
  if (!groupIdValidation.success) {
    res.status(400).json({ error: 'groupId must be a UUID' });
    return;
  }

  const parsed = joinGroupSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  const contestResult = await query<{ id: string; status: string }>('select id, status from contests where id = $1', [parsed.data.contestId]);
  if (!contestResult.rows[0]) {
    res.status(404).json({ error: 'Contest not found' });
    return;
  }

  const groupResult = await query<{ visibility: 'PUBLIC' | 'PRIVATE' }>(
    'select visibility from groups where id = $1',
    [req.params.groupId]
  );

  const group = groupResult.rows[0];
  if (!group) {
    res.status(404).json({ error: 'Group not found' });
    return;
  }

  const linkResult = await query<{ group_id: string }>(
    'select group_id from group_contests where group_id = $1 and contest_id = $2',
    [req.params.groupId, parsed.data.contestId]
  );
  if (!linkResult.rows[0]) {
    res.status(403).json({ error: 'Group is not available for this contest' });
    return;
  }

  if (group.visibility !== 'PUBLIC') {
    res.status(403).json({ error: 'Private groups must be joined by group name and password' });
    return;
  }

  if (contestResult.rows[0].status === 'COMPLETE' && !(await isGroupMember(req.params.groupId, req.userId!))) {
    res.status(409).json({ error: FINISHED_JOIN_MESSAGE });
    return;
  }

  if (await isRemovedFromGroup(req.params.groupId, req.userId!)) {
    res.status(403).json({ error: REMOVED_MESSAGE });
    return;
  }

  await query(
    'insert into group_members (group_id, user_id, role) values ($1, $2, $3) on conflict (group_id, user_id) do nothing',
    [req.params.groupId, req.userId, 'MEMBER']
  );

  res.json({ ok: true, contestId: parsed.data.contestId });
});

groupsRouter.post('/groups/:groupId/leave', requireUser, async (req: AuthenticatedRequest, res) => {
  const groupIdValidation = uuidSchema.safeParse(req.params.groupId);
  if (!groupIdValidation.success) {
    res.status(400).json({ error: 'groupId must be a UUID' });
    return;
  }

  await query('delete from group_members where group_id = $1 and user_id = $2', [req.params.groupId, req.userId]);

  res.json({ ok: true });
});

// Resolves the group and confirms the caller owns it, sending the error
// response itself when not. Ownership comes from groups.owner_user_id, not
// the membership role, since an owner who leaves and rejoins is a MEMBER.
async function requireGroupOwner(req: AuthenticatedRequest, res: Response): Promise<boolean> {
  if (!uuidSchema.safeParse(req.params.groupId).success) {
    res.status(400).json({ error: 'groupId must be a UUID' });
    return false;
  }
  const result = await query<{ ownerUserId: string }>(
    'select owner_user_id as "ownerUserId" from groups where id = $1',
    [req.params.groupId]
  );
  const group = result.rows[0];
  if (!group) {
    res.status(404).json({ error: 'Group not found' });
    return false;
  }
  if (group.ownerUserId !== req.userId) {
    res.status(403).json({ error: 'Only the group owner can do that' });
    return false;
  }
  return true;
}

groupsRouter.patch('/groups/:groupId', requireUser, async (req: AuthenticatedRequest, res) => {
  const parsed = updateGroupSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Enter a group name of at least 2 characters and choose public or private' });
    return;
  }
  if (!(await requireGroupOwner(req, res))) return;

  const { name, visibility, password } = parsed.data;
  if (visibility === 'PRIVATE' && (!password || password.length < 4)) {
    res.status(400).json({ error: 'Private groups require a password with at least 4 characters' });
    return;
  }

  // Names are unique per contest because private groups are joined by name.
  const duplicate = await query(
    `select 1
       from groups g
       join group_contests gc on gc.group_id = g.id
      where gc.contest_id in (select contest_id from group_contests where group_id = $1)
        and g.id <> $1 and lower(g.name) = lower($2)
      limit 1`,
    [req.params.groupId, name]
  );
  if (duplicate.rows[0]) {
    res.status(409).json({ error: 'A group with that name already exists for this contest' });
    return;
  }

  const joinCode = visibility === 'PRIVATE' ? password! : null;
  await query('update groups set name = $2, visibility = $3, join_code = $4 where id = $1', [
    req.params.groupId,
    name,
    visibility,
    joinCode
  ]);

  res.json({ id: req.params.groupId, name, visibility, joinCode });
});

groupsRouter.get('/groups/:groupId/members', requireUser, async (req: AuthenticatedRequest, res) => {
  if (!(await requireGroupOwner(req, res))) return;
  await ensureGroupRemovalsTable();

  const removed = await query(
    `select r.user_id as "userId", u.display_name as "displayName", r.removed_at as "removedAt"
     from group_removed_members r
     join users u on u.id = r.user_id
     where r.group_id = $1
     order by r.removed_at desc`,
    [req.params.groupId]
  );
  const result = await query(
    `select gm.user_id as "userId", u.display_name as "displayName", gm.role, gm.joined_at as "joinedAt"
     from group_members gm
     join users u on u.id = gm.user_id
     where gm.group_id = $1
     order by gm.joined_at, u.display_name`,
    [req.params.groupId]
  );

  res.json({ members: result.rows, removed: removed.rows });
});

groupsRouter.delete('/groups/:groupId/members/:userId', requireUser, async (req: AuthenticatedRequest, res) => {
  if (!uuidSchema.safeParse(req.params.userId).success) {
    res.status(400).json({ error: 'userId must be a UUID' });
    return;
  }
  if (!(await requireGroupOwner(req, res))) return;
  if (req.params.userId === req.userId) {
    res.status(400).json({ error: 'Use Leave Group to remove yourself' });
    return;
  }

  // Block first, so there's no gap where they could rejoin in between.
  await ensureGroupRemovalsTable();
  await query(
    `insert into group_removed_members (group_id, user_id)
     select group_id, user_id from group_members where group_id = $1 and user_id = $2
     on conflict (group_id, user_id) do nothing`,
    [req.params.groupId, req.params.userId]
  );

  // Only the membership goes away - their contest entry and picks are theirs.
  await query('delete from group_members where group_id = $1 and user_id = $2', [req.params.groupId, req.params.userId]);

  res.json({ ok: true });
});

// Lifts the block only; the person still has to rejoin themselves.
groupsRouter.delete('/groups/:groupId/removed/:userId', requireUser, async (req: AuthenticatedRequest, res) => {
  if (!uuidSchema.safeParse(req.params.userId).success) {
    res.status(400).json({ error: 'userId must be a UUID' });
    return;
  }
  if (!(await requireGroupOwner(req, res))) return;

  await ensureGroupRemovalsTable();
  await query('delete from group_removed_members where group_id = $1 and user_id = $2', [req.params.groupId, req.params.userId]);

  res.json({ ok: true });
});

groupsRouter.get('/groups/:groupId/leaderboard', requireUser, async (req: AuthenticatedRequest, res) => {
  const groupIdValidation = uuidSchema.safeParse(req.params.groupId);
  if (!groupIdValidation.success) {
    res.status(400).json({ error: 'groupId must be a UUID' });
    return;
  }

  const contestId = req.query.contestId;
  if (typeof contestId !== 'string') {
    res.status(400).json({ error: 'contestId query parameter is required' });
    return;
  }

  const contestIdValidation = uuidSchema.safeParse(contestId);
  if (!contestIdValidation.success) {
    res.status(400).json({ error: 'contestId must be a UUID' });
    return;
  }

  const contestResult = await query<{ type: string }>('select type from contests where id = $1', [contestId]);
  const contest = contestResult.rows[0];
  if (!contest) {
    res.status(404).json({ error: 'Contest not found' });
    return;
  }

  if (contest.type === 'STREAK') {
    const streakRows = await query<{
      userId: string;
      displayName: string;
      currentStreak: number;
      bestStreak: number;
      wins: number;
      losses: number;
      submittedAt: string | null;
    } & StreakLeaderboardActivePickRow>(
      `select e.user_id as "userId", u.display_name as "displayName",
              e.current_streak as "currentStreak", e.best_streak as "bestStreak",
              coalesce(w.wins, 0) as "wins", coalesce(w.losses, 0) as "losses", e.submitted_at as "submittedAt",
              sp.id as "activePickId", sp.picked_winner as "activePickedWinner",
              g.status as "activeGameStatus", g.start_time as "activeGameStartTime",
              g.home_team as "activeHomeTeam", g.away_team as "activeAwayTeam",
              g.sport as "activeSport", g.favorite_team as "activeFavoriteTeam",
              p.label as "activePropLabel",
              p.option_a_key as "activeOptionAKey", p.option_a_label as "activeOptionALabel",
              p.option_b_key as "activeOptionBKey", p.option_b_label as "activeOptionBLabel"
         from entries e
         join users u on u.id = e.user_id
         join group_members gm on gm.user_id = e.user_id
         left join (
           select entry_id,
                  count(*) filter (where status = 'WON')::int as wins,
                  count(*) filter (where status = 'LOST')::int as losses
           from streak_picks group by entry_id
         ) w on w.entry_id = e.id
         left join streak_picks sp on sp.entry_id = e.id and sp.status = 'ACTIVE'
         left join games g on g.id = sp.game_id
         left join streak_props p on p.id = sp.prop_id
        where gm.group_id = $1 and e.contest_id = $2
        order by e.best_streak desc, e.current_streak desc, e.submitted_at asc nulls last`,
      [req.params.groupId, contestId]
    );

    res.json({
      groupId: req.params.groupId,
      contestId,
      leaderboard: streakRows.rows.map(({ activePickId, activePickedWinner, activeGameStatus, activeGameStartTime, activeHomeTeam, activeAwayTeam, activeSport, activeFavoriteTeam, activePropLabel, activeOptionAKey, activeOptionALabel, activeOptionBKey, activeOptionBLabel, ...row }) => ({
        ...row,
        ...buildStreakLeaderboardPickStatus({ activePickId, activePickedWinner, activeGameStatus, activeGameStartTime, activeHomeTeam, activeAwayTeam, activeSport, activeFavoriteTeam, activePropLabel, activeOptionAKey, activeOptionALabel, activeOptionBKey, activeOptionBLabel })
      }))
    });
    return;
  }

  const rows = await query<{
    userId: string;
    displayName: string;
    totalPoints: number;
    rankScore: number;
    submittedAt: string | null;
  }>(
    `select e.user_id as "userId", u.display_name as "displayName", e.total_points as "totalPoints", e.submitted_at as "submittedAt",
            e.total_points - ${tiebreakerNudgeSql('e', 'c')} as "rankScore"
     from entries e
     join contests c on c.id = e.contest_id
     join users u on u.id = e.user_id
     join group_members gm on gm.user_id = e.user_id
     where gm.group_id = $1 and e.contest_id = $2
     order by "rankScore" desc, e.submitted_at asc nulls last`,
    [req.params.groupId, contestId]
  );

  res.json({ groupId: req.params.groupId, contestId, leaderboard: rows.rows });
});

groupsRouter.get('/groups/:groupId/picks-grid', requireUser, async (req: AuthenticatedRequest, res) => {
  const groupIdValidation = uuidSchema.safeParse(req.params.groupId);
  if (!groupIdValidation.success) {
    res.status(400).json({ error: 'groupId must be a UUID' });
    return;
  }

  const contestId = req.query.contestId;
  if (typeof contestId !== 'string') {
    res.status(400).json({ error: 'contestId query parameter is required' });
    return;
  }

  const contestIdValidation = uuidSchema.safeParse(contestId);
  if (!contestIdValidation.success) {
    res.status(400).json({ error: 'contestId must be a UUID' });
    return;
  }

  const weekParam = req.query.week;
  let week: number | null = null;
  if (typeof weekParam === 'string' && weekParam.trim() !== '') {
    const parsedWeek = Number.parseInt(weekParam, 10);
    if (Number.isNaN(parsedWeek)) {
      res.status(400).json({ error: 'week must be a number' });
      return;
    }
    week = parsedWeek;
  }

  const contestResult = await query<{ type: string; scoringConfig: { tiebreakers?: Record<string, string> } | null }>(
    'select type, scoring_config as "scoringConfig" from contests where id = $1',
    [contestId]
  );
  const contest = contestResult.rows[0];
  if (!contest) {
    res.status(404).json({ error: 'Contest not found' });
    return;
  }

  if (contest.type === 'STREAK') {
    const dateKeyOf = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(iso));

    const allGamesResult = await query<{ id: string; startTime: string }>(
      'select id, start_time as "startTime" from games where contest_id = $1',
      [contestId]
    );
    const dates = Array.from(new Set(allGamesResult.rows.map((g) => dateKeyOf(g.startTime)))).sort();

    const dateParam = typeof req.query.date === 'string' ? req.query.date : null;
    let date = dateParam && dates.includes(dateParam) ? dateParam : null;
    if (!date && dates.length > 0) {
      const now = Date.now();
      const datesWithUpcoming = new Set(
        allGamesResult.rows.filter((g) => new Date(g.startTime).getTime() > now).map((g) => dateKeyOf(g.startTime))
      );
      date = dates.find((d) => datesWithUpcoming.has(d)) ?? dates[dates.length - 1];
    }

    const gamesResult = await query<{
      id: string;
      homeTeam: string;
      awayTeam: string;
      startTime: string;
      status: string;
      sport: string;
    }>(
      `select id, home_team as "homeTeam", away_team as "awayTeam", start_time as "startTime", status, sport
         from games where contest_id = $1 order by start_time asc`,
      [contestId]
    );
    const games = date ? gamesResult.rows.filter((g) => dateKeyOf(g.startTime) === date) : [];
    const gameIds = games.map((g) => g.id);
    const lockedGameIds = new Set(games.filter((g) => hasGameLikelyStarted(g.status, g.startTime)).map((g) => g.id));

    const entriesResult = await query<{
      userId: string;
      displayName: string;
      currentStreak: number;
      bestStreak: number;
      gameId: string | null;
      pickedWinner: string | null;
      pickStatus: string | null;
      propLabel: string | null;
      optionAKey: string | null;
      optionALabel: string | null;
      optionBKey: string | null;
      optionBLabel: string | null;
    }>(
      `select e.user_id as "userId", u.display_name as "displayName",
              e.current_streak as "currentStreak", e.best_streak as "bestStreak",
              sp.game_id as "gameId", sp.picked_winner as "pickedWinner", sp.status as "pickStatus",
              p.label as "propLabel", p.option_a_key as "optionAKey", p.option_a_label as "optionALabel",
              p.option_b_key as "optionBKey", p.option_b_label as "optionBLabel"
         from entries e
         join users u on u.id = e.user_id
         join group_members gm on gm.user_id = e.user_id
         left join streak_picks sp on sp.entry_id = e.id and sp.game_id = any($1::uuid[])
         left join streak_props p on p.id = sp.prop_id
        where gm.group_id = $2 and e.contest_id = $3`,
      [gameIds, req.params.groupId, contestId]
    );

    const rowsByUser = new Map<string, {
      userId: string;
      displayName: string;
      currentStreak: number;
      bestStreak: number;
      picks: Record<string, { pickedWinner: string; status: string; propLabel: string | null; selectedOptionLabel: string | null }>;
    }>();
    for (const row of entriesResult.rows) {
      let entry = rowsByUser.get(row.userId);
      if (!entry) {
        entry = { userId: row.userId, displayName: row.displayName, currentStreak: row.currentStreak, bestStreak: row.bestStreak, picks: {} };
        rowsByUser.set(row.userId, entry);
      }
      // Never reveal a pick for a game that hasn't locked/started yet - only
      // populate it once hasGameLikelyStarted confirms kickoff has actually
      // happened, so group members can't copy each other's active picks.
      if (row.gameId && row.pickedWinner && row.pickStatus && lockedGameIds.has(row.gameId)) {
        const selectedOptionLabel = row.optionAKey != null
          ? (row.pickedWinner === row.optionAKey ? row.optionALabel : row.pickedWinner === row.optionBKey ? row.optionBLabel : null)
          : null;
        entry.picks[row.gameId] = { pickedWinner: row.pickedWinner, status: row.pickStatus, propLabel: row.propLabel, selectedOptionLabel };
      }
    }

    res.json({
      groupId: req.params.groupId,
      contestId,
      date,
      dates,
      games,
      rows: Array.from(rowsByUser.values())
    });
    return;
  }

  if (!contest.type.startsWith('PICKEM_')) {
    res.status(400).json({ error: 'Pick grids are only available for pick’em contests' });
    return;
  }

  const allGamesResult = await query<{
    id: string;
    contestId: string;
    week: number | null;
    winner: string | null;
    status: string;
    startTime: string;
  }>(
    'select id, contest_id as "contestId", week, winner, status, start_time as "startTime" from games where contest_id = $1',
    [contestId]
  );
  const weeks = Array.from(
    new Set(allGamesResult.rows.map((row) => row.week).filter((w): w is number => w != null))
  ).sort((a, b) => a - b);

  if (week == null) {
    week = effectiveWeekFor(allGamesResult.rows);
  }

  const gamesResult = await query<{
    id: string;
    homeTeam: string;
    awayTeam: string;
    startTime: string;
    status: string;
    week: number | null;
  }>(
    `select id, home_team as "homeTeam", away_team as "awayTeam", start_time as "startTime", status, week
       from games
      where contest_id = $1
        and ($2::smallint is null or week = $2::smallint)
      order by start_time asc`,
    [contestId, week]
  );
  const games = gamesResult.rows;
  const gameIds = games.map((game) => game.id);
  const lockedGameIds = new Set(games.filter((g) => hasGameLikelyStarted(g.status, g.startTime)).map((g) => g.id));

  const entriesResult = await query<{
    entryId: string;
    userId: string;
    displayName: string;
    gameId: string | null;
    pickedWinner: string | null;
    isCorrect: boolean | null;
    pointsAwarded: number | null;
  }>(
    `select e.id as "entryId", e.user_id as "userId", u.display_name as "displayName",
            p.game_id as "gameId", p.picked_winner as "pickedWinner", p.is_correct as "isCorrect", p.points_awarded as "pointsAwarded"
       from entries e
       join users u on u.id = e.user_id
       join group_members gm on gm.user_id = e.user_id
       left join picks p on p.entry_id = e.id and p.game_id = any($1::uuid[])
      where gm.group_id = $2 and e.contest_id = $3`,
    [gameIds, req.params.groupId, contestId]
  );

  const rowsByUser = new Map<string, {
    userId: string;
    entryId: string;
    displayName: string;
    weekPoints: number;
    picks: Record<string, { pickedWinner: string; isCorrect: boolean | null }>;
  }>();
  for (const row of entriesResult.rows) {
    let entry = rowsByUser.get(row.userId);
    if (!entry) {
      entry = { userId: row.userId, entryId: row.entryId, displayName: row.displayName, weekPoints: 0, picks: {} };
      rowsByUser.set(row.userId, entry);
    }
    if (row.gameId && row.pickedWinner) {
      // Never reveal a pick for a game that hasn't locked/started yet - only
      // populate it once hasGameLikelyStarted confirms kickoff has actually
      // happened, so group members can't copy each other's picks.
      if (lockedGameIds.has(row.gameId)) {
        entry.picks[row.gameId] = { pickedWinner: row.pickedWinner, isCorrect: row.isCorrect };
      }
      entry.weekPoints += row.pointsAwarded ?? 0;
    }
  }

  const isOverallTiebreaker = hasOverallTiebreaker(contest);
  const entryIds = Array.from(rowsByUser.values()).map((row) => row.entryId);
  const tiebreakersResult = entryIds.length
    ? await query<{
        entryId: string;
        prompt: string;
        answer: string;
        numericGuess: number | null;
      }>(
        `select entry_id as "entryId", prompt, answer, numeric_guess as "numericGuess"
           from entry_tiebreakers
          where week = $1 and entry_id = any($2::uuid[])`,
        [isOverallTiebreaker ? 0 : week ?? 0, entryIds]
      )
    : { rows: [] as Array<{ entryId: string; prompt: string; answer: string; numericGuess: number | null }> };
  const tiebreakersByEntryId = new Map(tiebreakersResult.rows.map((row) => [row.entryId, row]));
  // Never reveal another entrant's tiebreaker guess until the game it's about
  // has actually started (or the contest's first game, for an overall one),
  // same as their picks. You can always see your own.
  const tiebreakerGame = tiebreakerGameFor(contest.scoringConfig?.tiebreakers?.[String(week ?? 0)], games);
  const isTiebreakerGameLocked = isOverallTiebreaker
    ? allGamesResult.rows.some((game) => new Date(game.startTime).getTime() <= Date.now())
    : tiebreakerGame ? lockedGameIds.has(tiebreakerGame.id) : false;

  const rows = Array.from(rowsByUser.values())
    .map((row) => ({
      userId: row.userId,
      displayName: row.displayName,
      weekPoints: row.weekPoints,
      picks: row.picks,
      tiebreaker: (row.userId === req.userId || isTiebreakerGameLocked) ? (tiebreakersByEntryId.get(row.entryId) ?? null) : null
    }))
    .sort((a, b) => b.weekPoints - a.weekPoints || a.displayName.localeCompare(b.displayName));

  res.json({
    groupId: req.params.groupId,
    contestId,
    week,
    weeks,
    games,
    rows
  });
});
