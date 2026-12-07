import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { query } from '../db.js';
import { requireUser } from '../middleware/require-user.js';
import { effectiveWeekFor } from './entries.js';
import type { AuthenticatedRequest } from '../types.js';

export const groupsRouter = Router();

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

const joinGroupSchema = z.object({
  contestId: z.string().uuid(),
  joinCode: z.string().optional()
});

const joinPrivateGroupSchema = z.object({
  contestId: z.string().uuid(),
  name: z.string().trim().min(2),
  password: z.string().trim().min(1)
});

groupsRouter.post('/groups', requireUser, async (req: AuthenticatedRequest, res, next) => {
  try {
    const parsed = createGroupSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.flatten() });
      return;
    }

    const contestResult = await query<{ id: string }>('select id from contests where id = $1', [parsed.data.contestId]);
    if (!contestResult.rows[0]) {
      res.status(404).json({ error: 'Contest not found' });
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

  const result = await query(
    `select g.id, g.name, g.visibility, g.join_code as "joinCode", gm.role,
            g.owner_user_id as "ownerUserId", g.created_at as "createdAt",
            gc.contest_id as "contestId"
     from group_members gm
     join groups g on g.id = gm.group_id
     join group_contests gc on gc.group_id = g.id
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

  const contestResult = await query<{ id: string }>('select id from contests where id = $1', [parsed.data.contestId]);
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

  const contestResult = await query<{ id: string }>('select id from contests where id = $1', [parsed.data.contestId]);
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

  await query(
    'insert into group_members (group_id, user_id, role) values ($1, $2, $3) on conflict (group_id, user_id) do nothing',
    [req.params.groupId, req.userId, 'MEMBER']
  );

  res.json({ ok: true, contestId: parsed.data.contestId });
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
      submittedAt: string | null;
    }>(
      `select e.user_id as "userId", u.display_name as "displayName",
              e.current_streak as "currentStreak", e.best_streak as "bestStreak",
              coalesce(w.wins, 0) as "wins", e.submitted_at as "submittedAt"
         from entries e
         join users u on u.id = e.user_id
         join group_members gm on gm.user_id = e.user_id
         left join (
           select entry_id, count(*)::int as wins from streak_picks where status = 'WON' group by entry_id
         ) w on w.entry_id = e.id
        where gm.group_id = $1 and e.contest_id = $2
        order by e.best_streak desc, e.current_streak desc, e.submitted_at asc nulls last`,
      [req.params.groupId, contestId]
    );

    res.json({ groupId: req.params.groupId, contestId, leaderboard: streakRows.rows });
    return;
  }

  const rows = await query<{
    userId: string;
    displayName: string;
    totalPoints: number;
    submittedAt: string | null;
  }>(
    `select e.user_id as "userId", u.display_name as "displayName", e.total_points as "totalPoints", e.submitted_at as "submittedAt"
     from entries e
     join users u on u.id = e.user_id
     join group_members gm on gm.user_id = e.user_id
     where gm.group_id = $1 and e.contest_id = $2
     order by e.total_points desc, e.submitted_at asc nulls last`,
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

  const contestResult = await query<{ type: string }>('select type from contests where id = $1', [contestId]);
  const contest = contestResult.rows[0];
  if (!contest) {
    res.status(404).json({ error: 'Contest not found' });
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
  }>(
    'select id, contest_id as "contestId", week, winner, status from games where contest_id = $1',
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
      entry.picks[row.gameId] = { pickedWinner: row.pickedWinner, isCorrect: row.isCorrect };
      entry.weekPoints += row.pointsAwarded ?? 0;
    }
  }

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
        [week ?? 0, entryIds]
      )
    : { rows: [] as Array<{ entryId: string; prompt: string; answer: string; numericGuess: number | null }> };
  const tiebreakersByEntryId = new Map(tiebreakersResult.rows.map((row) => [row.entryId, row]));

  const rows = Array.from(rowsByUser.values())
    .map((row) => ({
      userId: row.userId,
      displayName: row.displayName,
      weekPoints: row.weekPoints,
      picks: row.picks,
      tiebreaker: tiebreakersByEntryId.get(row.entryId) ?? null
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
