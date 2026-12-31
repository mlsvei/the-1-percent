import { randomUUID } from 'node:crypto';
import { createRouter } from '../services/async-router.js';
import { z } from 'zod';
import { query } from '../db.js';
import { gradeContest, regradeStreakPicks } from '../services/grading.js';
import { ensureGamesWeekColumn, ensureGamesFavoriteColumn, ensureGamesResultOverriddenColumn, syncContestGames } from '../services/game-ingest.js';
import { ensureStreakSchema, buildStreakLeaderboardPickStatus, type StreakLeaderboardActivePickRow } from '../services/streak.js';
import { refreshContestStatuses } from '../services/contest-status.js';
import { buildUpcomingSpotMatches } from '../services/cbb-spot-matcher.js';
import { requireContestCreator } from '../middleware/require-contest-creator.js';
import { requireUser } from '../middleware/require-user.js';
import { ensureContestShareColumns, generateUniqueSlug, isValidSlug } from '../services/contest-share.js';
import { getTopOneLeaderboardRows, computeTiers } from '../services/top-one-leaderboard.js';
import { entryHasPicksSql } from '../services/entry-rules.js';
import { combinedPointsSql, hasOverallTiebreaker, tiebreakerNudgeSql } from '../services/overall-tiebreaker.js';
import { getWeeklyWinners } from '../services/weekly-winners.js';
import { ensureEntryTiebreakersTable } from './entries.js';
import type { AuthenticatedRequest } from '../types.js';

export const contestsRouter = createRouter();

// The Eastern calendar day a draft is planned to open. Setting one lists the
// draft under Upcoming Contests for everyone; publishing is still manual.
const goLiveOnSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((key) => {
    const date = new Date(`${key}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === key;
  }, 'Enter a valid date.')
  .nullable();

const setGoLiveSchema = z.object({ goLiveOn: goLiveOnSchema });

const createContestSchema = z.object({
  name: z.string().min(2),
  type: z.enum(['PICKEM_NFL', 'PICKEM_NBA', 'PICKEM_NHL', 'BRACKET_NCAAM', 'STREAK']),
  season: z.number().int().min(2020),
  startsAt: z.string().datetime(),
  lockMode: z.enum(['PER_GAME', 'FULL_BRACKET', 'PER_ROUND']),
  scoringConfig: z.record(z.unknown()),
  goLiveOn: goLiveOnSchema.optional(),
  groupIds: z.array(z.string().uuid()).default([]),
  status: z.enum(['DRAFT', 'OPEN']).default('DRAFT')
});

const cloneContestSchema = z.object({
  name: z.string().min(2),
  season: z.number().int().min(2020),
  startsAt: z.string().datetime(),
  includeGames: z.boolean().optional(),
  status: z.enum(['DRAFT', 'OPEN']).default('DRAFT')
});

const adminGameSchema = z.object({
  providerGameId: z.string().min(1),
  sport: z.enum(['NFL', 'NBA', 'NCAAM', 'NHL']).default('NBA'),
  homeTeam: z.string().min(1),
  awayTeam: z.string().min(1),
  startTime: z.string().datetime(),
  status: z.string().min(1).default('Scheduled'),
  homeScore: z.number().int().nullable().optional(),
  awayScore: z.number().int().nullable().optional(),
  winner: z.string().nullable().optional(),
  week: z.number().int().nullable().optional()
});

const bulkGamesSchema = z.object({
  games: z.array(adminGameSchema).min(1)
});

const setContestStatusSchema = z.object({
  status: z.enum(['DRAFT', 'OPEN'])
});

const updateContestShareSchema = z.object({
  slug: z.string().min(1).max(60).optional(),
  description: z.string().max(500).nullable().optional()
});

const overrideGameResultSchema = z
  .object({
    status: z.string().min(1).optional(),
    homeScore: z.number().int().nullable().optional(),
    awayScore: z.number().int().nullable().optional(),
    winner: z.string().min(1).nullable().optional(),
    unlock: z.literal(true).optional()
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'Provide at least one field to override'
  });

const upcomingSpotQuerySchema = z.object({
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  days: z.coerce.number().int().min(1).max(14).default(7),
  historyDays: z.coerce.number().int().min(0).max(180).default(14)
});


// Drafts aren't part of the automatic score sync, so a new NFL contest's games
// are loaded right away here (and again on publish). Never fails the request:
// once published, the regular sync picks up anything missed.
async function loadNflGames(contestId: string): Promise<number> {
  try {
    const [result] = await syncContestGames({ contestId });
    return result?.syncedGames ?? 0;
  } catch (error) {
    console.error(`[contests] Failed loading NFL games for ${contestId}:`, error);
    return 0;
  }
}

contestsRouter.post('/contests', requireUser, requireContestCreator, async (req, res) => {
  const parsed = createContestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  if (parsed.data.type === 'STREAK') {
    await ensureStreakSchema();
  }

  await ensureContestShareColumns();

  const contestId = randomUUID();
  const { groupIds, status, ...contest } = parsed.data;
  const slug = await generateUniqueSlug(contest.name);

  await query(
    `insert into contests (id, name, type, season, starts_at, lock_mode, scoring_config, status, slug, go_live_on)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      contestId,
      contest.name,
      contest.type,
      contest.season,
      contest.startsAt,
      contest.lockMode,
      JSON.stringify(contest.scoringConfig),
      status,
      slug,
      contest.goLiveOn ?? null
    ]
  );

  for (const groupId of groupIds) {
    await query(
      'insert into group_contests (group_id, contest_id) values ($1, $2) on conflict do nothing',
      [groupId, contestId]
    );
  }

  const gamesLoaded = contest.type === 'PICKEM_NFL' ? await loadNflGames(contestId) : undefined;
  res.status(201).json({ id: contestId, status, gamesLoaded });
});

contestsRouter.post('/contests/:contestId/clone', requireUser, requireContestCreator, async (req, res) => {
  const parsed = cloneContestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  const sourceResult = await query<{
    id: string;
    type: 'PICKEM_NFL' | 'PICKEM_NBA' | 'PICKEM_NHL' | 'BRACKET_NCAAM';
    lock_mode: 'PER_GAME' | 'FULL_BRACKET' | 'PER_ROUND';
    scoring_config: Record<string, unknown>;
    starts_at: string;
  }>(
    'select id, type, lock_mode, scoring_config, starts_at from contests where id = $1',
    [req.params.contestId]
  );

  const source = sourceResult.rows[0];
  if (!source) {
    res.status(404).json({ error: 'Source contest not found' });
    return;
  }

  const cloneId = randomUUID();
  const includeGames = parsed.data.includeGames === true;
  const sourceStartMs = new Date(source.starts_at).getTime();
  const cloneStartMs = new Date(parsed.data.startsAt).getTime();
  const shiftMs = cloneStartMs - sourceStartMs;

  const cloneScoringConfig: Record<string, unknown> = {
    ...(source.scoring_config ?? {}),
    ingestDisabled: includeGames ? false : true
  };

  await ensureContestShareColumns();
  const cloneSlug = await generateUniqueSlug(parsed.data.name);

  await query(
    `insert into contests (id, name, type, season, starts_at, lock_mode, scoring_config, status, slug)
     values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9)`,
    [
      cloneId,
      parsed.data.name,
      source.type,
      parsed.data.season,
      parsed.data.startsAt,
      source.lock_mode,
      JSON.stringify(cloneScoringConfig),
      parsed.data.status,
      cloneSlug
    ]
  );

  if (includeGames) {
    const games = await query<{
      provider_game_id: string;
      sport: string;
      home_team: string;
      away_team: string;
      start_time: string;
    }>(
      `select provider_game_id, sport, home_team, away_team, start_time
       from games
       where contest_id = $1
       order by start_time asc`,
      [req.params.contestId]
    );

    for (const game of games.rows) {
      const shiftedStart = new Date(new Date(game.start_time).getTime() + shiftMs).toISOString();
      await query(
        `insert into games (id, contest_id, provider_game_id, sport, home_team, away_team, start_time, status, home_score, away_score, winner)
         values ($1, $2, $3, $4, $5, $6, $7, 'Scheduled', null, null, null)`,
        [randomUUID(), cloneId, game.provider_game_id, game.sport, game.home_team, game.away_team, shiftedStart]
      );
    }
  }

  res.status(201).json({
    id: cloneId,
    sourceContestId: req.params.contestId,
    includeGames,
    status: parsed.data.status
  });
});

contestsRouter.post('/contests/:contestId/games/bulk', requireUser, requireContestCreator, async (req, res) => {
  const parsed = bulkGamesSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  const contestResult = await query<{ id: string }>('select id from contests where id = $1', [req.params.contestId]);
  if (!contestResult.rows[0]) {
    res.status(404).json({ error: 'Contest not found' });
    return;
  }

  await ensureGamesWeekColumn();

  for (const game of parsed.data.games) {
    await query(
      `insert into games (id, contest_id, provider_game_id, sport, home_team, away_team, start_time, status, home_score, away_score, winner, week)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       on conflict (contest_id, provider_game_id)
       do update set
         sport = excluded.sport,
         home_team = excluded.home_team,
         away_team = excluded.away_team,
         start_time = excluded.start_time,
         status = excluded.status,
         home_score = excluded.home_score,
         away_score = excluded.away_score,
         winner = excluded.winner,
         week = coalesce(excluded.week, games.week)`,
      [
        randomUUID(),
        req.params.contestId,
        game.providerGameId,
        game.sport,
        game.homeTeam,
        game.awayTeam,
        game.startTime,
        game.status,
        game.homeScore ?? null,
        game.awayScore ?? null,
        game.winner ?? null,
        game.week ?? null
      ]
    );
  }

  await gradeContest(req.params.contestId, 'ADMIN_GAME_BULK');

  res.status(201).json({ ok: true, count: parsed.data.games.length });
});

contestsRouter.patch('/contests/:contestId/games/:providerGameId/result', requireUser, requireContestCreator, async (req, res) => {
  const parsed = overrideGameResultSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  const contestResult = await query<{ id: string; type: string }>('select id, type from contests where id = $1', [req.params.contestId]);
  if (!contestResult.rows[0]) {
    res.status(404).json({ error: 'Contest not found' });
    return;
  }

  await ensureGamesResultOverriddenColumn();

  const payload = parsed.data;
  const hasStatus = Object.prototype.hasOwnProperty.call(payload, 'status');
  const hasHomeScore = Object.prototype.hasOwnProperty.call(payload, 'homeScore');
  const hasAwayScore = Object.prototype.hasOwnProperty.call(payload, 'awayScore');
  const hasWinner = Object.prototype.hasOwnProperty.call(payload, 'winner');

  const updated = await query<{
    id: string;
    providerGameId: string;
    status: string;
    homeScore: number | null;
    awayScore: number | null;
    winner: string | null;
  }>(
    'update games ' +
      'set status = case when $3 then $4 else status end, ' +
      'home_score = case when $5 then $6 else home_score end, ' +
      'away_score = case when $7 then $8 else away_score end, ' +
      'winner = case when $9 then $10 else winner end, ' +
      'result_overridden = $11 ' +
      'where contest_id = $1 and provider_game_id = $2 ' +
      'returning id, provider_game_id as "providerGameId", status, home_score as "homeScore", away_score as "awayScore", winner',
    [
      req.params.contestId,
      req.params.providerGameId,
      hasStatus,
      payload.status ?? null,
      hasHomeScore,
      payload.homeScore ?? null,
      hasAwayScore,
      payload.awayScore ?? null,
      hasWinner,
      payload.winner ?? null,
      !payload.unlock
    ]
  );

  if (!updated.rows[0]) {
    res.status(404).json({ error: 'Game not found for contest' });
    return;
  }

  if (hasWinner && contestResult.rows[0].type === 'STREAK') {
    await regradeStreakPicks({ gameId: updated.rows[0].id }, payload.winner ?? null);
  }
  await gradeContest(req.params.contestId, 'ADMIN_GAME_OVERRIDE');

  res.json({ ok: true, game: updated.rows[0] });
});

contestsRouter.post('/contests/:contestId/grade', requireUser, requireContestCreator, async (req, res) => {
  const contestResult = await query<{ id: string }>('select id from contests where id = $1', [req.params.contestId]);
  if (!contestResult.rows[0]) {
    res.status(404).json({ error: 'Contest not found' });
    return;
  }

  const result = await gradeContest(req.params.contestId, 'ADMIN_MANUAL_GRADE');
  res.json({ ok: true, ...result });
});

contestsRouter.get('/cbb/spot-matches/upcoming', async (req, res) => {
  const parsed = upcomingSpotQuerySchema.safeParse(req.query ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  const from = parsed.data.from ?? new Date().toISOString().slice(0, 10);

  try {
    const result = await buildUpcomingSpotMatches({
      from,
      days: parsed.data.days,
      historyDays: parsed.data.historyDays
    });

    res.json(result);
  } catch (error) {
    res.status(502).json({ error: (error as Error).message || 'Failed to fetch upcoming CBB spot matches' });
  }
});

contestsRouter.get('/contests/admin', requireUser, requireContestCreator, async (_req, res) => {
  await refreshContestStatuses();
  await ensureContestShareColumns();

  const result = await query(
    `select c.id,
            c.name,
            c.type,
            c.season,
            c.starts_at as "startsAt",
            c.lock_mode as "lockMode",
            c.status,
            c.scoring_config as "scoringConfig",
            c.slug,
            c.description,
            to_char(c.go_live_on, 'YYYY-MM-DD') as "goLiveOn",
            coalesce(min(g.start_time), c.starts_at) as "startTime",
            case
              when c.lock_mode = 'PER_GAME' then coalesce(max(g.start_time), c.starts_at)
              else coalesce(min(g.start_time), c.starts_at)
            end as "lockAt",
            coalesce(max(g.start_time), c.starts_at) as "endAt",
            min(g.start_time) filter (where g.start_time > now()) as "nextGameLockAt",
            (select count(*)::int from entries e where e.contest_id = c.id and ${entryHasPicksSql('e')}) as "entryCount"
     from contests c
     left join games g on g.contest_id = c.id
     where not c.hidden
     group by c.id, c.name, c.type, c.season, c.starts_at, c.lock_mode, c.status, c.scoring_config, c.slug, c.description
     order by c.starts_at asc`
  );

  res.json({ contests: result.rows });
});

contestsRouter.patch('/contests/:contestId/status', requireUser, requireContestCreator, async (req, res) => {
  const parsed = setContestStatusSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  const current = await query<{ id: string; type: string; status: 'DRAFT' | 'OPEN' | 'LOCKED' | 'COMPLETE' }>(
    'select id, type, status from contests where id = $1',
    [req.params.contestId]
  );
  const row = current.rows[0];

  if (!row) {
    res.status(404).json({ error: 'Contest not found' });
    return;
  }

  if (row.status === 'LOCKED' || row.status === 'COMPLETE') {
    res.status(409).json({ error: 'Cannot change status for locked or complete contests' });
    return;
  }

  await query('update contests set status = $2 where id = $1', [req.params.contestId, parsed.data.status]);
  if (row.type === 'PICKEM_NFL' && parsed.data.status === 'OPEN') {
    await loadNflGames(row.id);
  }
  res.json({ id: req.params.contestId, status: parsed.data.status });
});

contestsRouter.patch('/contests/:contestId/go-live', requireUser, requireContestCreator, async (req, res) => {
  const parsed = setGoLiveSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  await ensureContestShareColumns();
  const updated = await query('update contests set go_live_on = $2 where id = $1 returning id', [req.params.contestId, parsed.data.goLiveOn]);
  if (!updated.rows[0]) {
    res.status(404).json({ error: 'Contest not found' });
    return;
  }

  res.json({ id: req.params.contestId, goLiveOn: parsed.data.goLiveOn });
});

contestsRouter.patch('/contests/:contestId/share', requireUser, requireContestCreator, async (req, res) => {
  const parsed = updateContestShareSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  await ensureContestShareColumns();

  const current = await query<{ id: string }>('select id from contests where id = $1', [req.params.contestId]);
  if (!current.rows[0]) {
    res.status(404).json({ error: 'Contest not found' });
    return;
  }

  if (parsed.data.slug !== undefined) {
    if (!isValidSlug(parsed.data.slug)) {
      res.status(400).json({ error: 'Slug must be lowercase letters, numbers, and hyphens only' });
      return;
    }
    const existing = await query(
      'select id from contests where slug = $1 and id <> $2',
      [parsed.data.slug, req.params.contestId]
    );
    if (existing.rows.length > 0) {
      res.status(409).json({ error: 'That slug is already in use by another contest' });
      return;
    }
    await query('update contests set slug = $2 where id = $1', [req.params.contestId, parsed.data.slug]);
  }

  if (parsed.data.description !== undefined) {
    await query('update contests set description = $2 where id = $1', [req.params.contestId, parsed.data.description]);
  }

  const updated = await query(
    'select id, slug, description from contests where id = $1',
    [req.params.contestId]
  );
  res.json(updated.rows[0]);
});

contestsRouter.get('/contests/by-slug/:slug', async (req, res) => {
  await ensureContestShareColumns();
  await refreshContestStatuses();

  const result = await query(
    `select c.id,
            c.name,
            c.type,
            c.season,
            c.starts_at as "startsAt",
            c.lock_mode as "lockMode",
            c.status,
            c.scoring_config as "scoringConfig",
            c.slug,
            c.description,
            coalesce(min(g.start_time), c.starts_at) as "startTime",
            case
              when c.lock_mode = 'PER_GAME' then coalesce(max(g.start_time), c.starts_at)
              else coalesce(min(g.start_time), c.starts_at)
            end as "lockAt",
            coalesce(max(g.start_time), c.starts_at) as "endAt",
            min(g.start_time) filter (where g.start_time > now()) as "nextGameLockAt",
            (select count(*)::int from entries e where e.contest_id = c.id and ${entryHasPicksSql('e')}) as "entryCount"
     from contests c
     left join games g on g.contest_id = c.id
     where c.slug = $1 and c.status <> 'DRAFT' and not c.hidden
     group by c.id, c.name, c.type, c.season, c.starts_at, c.lock_mode, c.status, c.scoring_config, c.slug, c.description`,
    [req.params.slug]
  );

  const contest = result.rows[0];
  if (!contest) {
    res.status(404).json({ error: 'Contest not found' });
    return;
  }

  res.json({ contest });
});

contestsRouter.get('/contests', async (_req, res) => {
  await refreshContestStatuses();
  await ensureContestShareColumns();

  const result = await query(
    `select c.id,
            c.name,
            c.type,
            c.season,
            c.starts_at as "startsAt",
            c.lock_mode as "lockMode",
            c.status,
            c.scoring_config as "scoringConfig",
            c.slug,
            c.description,
            coalesce(min(g.start_time), c.starts_at) as "startTime",
            case
              when c.lock_mode = 'PER_GAME' then coalesce(max(g.start_time), c.starts_at)
              else coalesce(min(g.start_time), c.starts_at)
            end as "lockAt",
            coalesce(max(g.start_time), c.starts_at) as "endAt",
            min(g.start_time) filter (where g.start_time > now()) as "nextGameLockAt",
            (select count(*)::int from entries e where e.contest_id = c.id and ${entryHasPicksSql('e')}) as "entryCount"
     from contests c
     left join games g on g.contest_id = c.id
     where c.status <> 'DRAFT' and not c.hidden
     group by c.id, c.name, c.type, c.season, c.starts_at, c.lock_mode, c.status, c.scoring_config, c.slug, c.description
     order by c.starts_at asc`
  );

  // Drafts with a planned date, as a preview only: no id or link, so there's
  // nothing to open before the contest is published.
  const upcoming = await query(
    `select name, type, to_char(go_live_on, 'YYYY-MM-DD') as "goLiveOn"
       from contests
      where status = 'DRAFT' and go_live_on is not null and not hidden
      order by go_live_on asc, name asc`
  );

  res.json({ contests: result.rows, upcoming: upcoming.rows });
});

contestsRouter.get('/contests/:contestId/games', async (req, res) => {
  await ensureGamesWeekColumn();
  await ensureGamesFavoriteColumn();
  await ensureGamesResultOverriddenColumn();
  const result = await query(
    `select id, provider_game_id as "providerGameId", sport, home_team as "homeTeam", away_team as "awayTeam",
            start_time as "startTime", status, home_score as "homeScore", away_score as "awayScore", winner, week,
            favorite_team as "favoriteTeam", result_overridden as "resultOverridden"
     from games
     where contest_id = $1
     order by start_time asc`,
    [req.params.contestId]
  );

  res.json({ contestId: req.params.contestId, games: result.rows });
});

contestsRouter.get('/contests/:contestId/weekly-winners', async (req, res) => {
  const contestResult = await query<{ type: string; scoringConfig: { tiebreakers?: Record<string, unknown> } | null }>(
    'select type, scoring_config as "scoringConfig" from contests where id = $1',
    [req.params.contestId]
  );
  const contest = contestResult.rows[0];
  if (!contest) {
    res.status(404).json({ error: 'Contest not found' });
    return;
  }

  await ensureEntryTiebreakersTable();
  const weeks = contest.type === 'PICKEM_NFL' ? await getWeeklyWinners(req.params.contestId, contest.scoringConfig?.tiebreakers ?? {}) : [];
  res.json({ contestId: req.params.contestId, weeks });
});

contestsRouter.get('/contests/:contestId/leaderboard', async (req, res) => {
  await refreshContestStatuses(req.params.contestId);

  const contestResult = await query<{ id: string; name: string; type: string; status: string; scoringConfig: Record<string, unknown> | null }>(
    'select id, name, type, status, scoring_config as "scoringConfig" from contests where id = $1',
    [req.params.contestId]
  );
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
       left join (
         select entry_id,
                count(*) filter (where status = 'WON')::int as wins,
                count(*) filter (where status = 'LOST')::int as losses
         from streak_picks group by entry_id
       ) w on w.entry_id = e.id
       left join streak_picks sp on sp.entry_id = e.id and sp.status = 'ACTIVE'
       left join games g on g.id = sp.game_id
       left join streak_props p on p.id = sp.prop_id
       where e.contest_id = $1 and ${entryHasPicksSql('e')}
       order by e.best_streak desc, e.current_streak desc, e.submitted_at asc nulls last`,
      [req.params.contestId]
    );

    res.json({
      contestId: req.params.contestId,
      contestName: contest.name,
      contestStatus: contest.status,
      leaderboard: streakRows.rows.map(({ activePickId, activePickedWinner, activeGameStatus, activeGameStartTime, activeHomeTeam, activeAwayTeam, activeSport, activeFavoriteTeam, activePropLabel, activeOptionAKey, activeOptionALabel, activeOptionBKey, activeOptionBLabel, ...row }) => ({
        ...row,
        ...buildStreakLeaderboardPickStatus({ activePickId, activePickedWinner, activeGameStatus, activeGameStartTime, activeHomeTeam, activeAwayTeam, activeSport, activeFavoriteTeam, activePropLabel, activeOptionAKey, activeOptionALabel, activeOptionBKey, activeOptionBLabel })
      }))
    });
    return;
  }

  await ensureEntryTiebreakersTable();
  const isDecidedByTiebreaker = contest.status === 'COMPLETE' && hasOverallTiebreaker(contest);
  const rows = await query<{
    userId: string;
    displayName: string;
    totalPoints: number;
    rankScore: number;
    submittedAt: string | null;
    wins: number;
    losses: number;
    tiebreakerGuess: number | null;
  }>(
    `select e.user_id as "userId", u.display_name as "displayName", e.total_points as "totalPoints", e.submitted_at as "submittedAt",
            e.total_points - ${tiebreakerNudgeSql('e', 'c')} as "rankScore",
            coalesce(pc.wins, 0) as wins, coalesce(pc.losses, 0) as losses,
            tbg.numeric_guess as "tiebreakerGuess"
     from entries e
     join contests c on c.id = e.contest_id
     left join entry_tiebreakers tbg on $2::boolean and tbg.entry_id = e.id and tbg.week = 0
     join users u on u.id = e.user_id
     left join (
       select entry_id,
              count(*) filter (where is_correct = true)::int as wins,
              count(*) filter (where is_correct = false)::int as losses
       from picks
       group by entry_id
     ) pc on pc.entry_id = e.id
     where e.contest_id = $1 and ${entryHasPicksSql('e')}
     order by "rankScore" desc, e.submitted_at asc nulls last`,
    [req.params.contestId, isDecidedByTiebreaker]
  );
  const tiebreakerTotal = isDecidedByTiebreaker
    ? (await query<{ total: number }>(`select ${combinedPointsSql('$1::uuid')} as total`, [req.params.contestId])).rows[0].total
    : null;

  res.json({
    contestId: req.params.contestId,
    contestName: contest.name,
    contestStatus: contest.status,
    leaderboard: isDecidedByTiebreaker ? rows.rows.map((row) => ({ ...row, tiebreakerTotal })) : rows.rows
  });
});

contestsRouter.get('/contests/:contestId/pick-percentages', async (req, res) => {
  const contestResult = await query<{ id: string; type: 'PICKEM_NFL' | 'PICKEM_NBA' | 'PICKEM_NHL' | 'BRACKET_NCAAM' | 'STREAK' }>(
    'select id, type from contests where id = $1',
    [req.params.contestId]
  );
  const contest = contestResult.rows[0];

  if (!contest) {
    res.status(404).json({ error: 'Contest not found' });
    return;
  }

  let rows: Array<{ gameKey: string; team: string; picks: number }> = [];

  if (contest.type === 'PICKEM_NFL' || contest.type === 'PICKEM_NBA' || contest.type === 'PICKEM_NHL') {
    const pickRows = await query<{ gameKey: string; team: string; picks: number }>(
      `select p.game_id as "gameKey", p.picked_winner as team, count(*)::int as picks
       from picks p
       join entries e on e.id = p.entry_id
       where e.contest_id = $1
       group by p.game_id, p.picked_winner`,
      [req.params.contestId]
    );
    rows = pickRows.rows;
  } else if (contest.type === 'STREAK') {
    const streakRows = await query<{ gameKey: string; team: string; picks: number }>(
      `select sp.game_id as "gameKey", sp.picked_winner as team, count(*)::int as picks
       from streak_picks sp
       join entries e on e.id = sp.entry_id
       where e.contest_id = $1
       group by sp.game_id, sp.picked_winner`,
      [req.params.contestId]
    );
    rows = streakRows.rows;
  } else {
    const bracketRows = await query<{ gameKey: string; team: string; picks: number }>(
      `select bp.game_slot as "gameKey", bp.picked_team as team, count(*)::int as picks
       from bracket_picks bp
       join entries e on e.id = bp.entry_id
       where e.contest_id = $1
       group by bp.game_slot, bp.picked_team`,
      [req.params.contestId]
    );
    rows = bracketRows.rows;
  }

  const totalsByKey = new Map<string, number>();
  for (const row of rows) {
    totalsByKey.set(row.gameKey, (totalsByKey.get(row.gameKey) ?? 0) + row.picks);
  }

  const withPercentages = rows.map((row) => {
    const totalPicks = totalsByKey.get(row.gameKey) ?? 0;
    const percent = totalPicks > 0 ? Math.round((row.picks / totalPicks) * 1000) / 10 : 0;
    return {
      gameKey: row.gameKey,
      team: row.team,
      picks: row.picks,
      totalPicks,
      percent
    };
  });

  res.json({ contestId: req.params.contestId, type: contest.type, rows: withPercentages });
});

contestsRouter.get('/leaderboards/top-one', async (req, res) => {
  const parsedYear = z.coerce.number().int().min(2000).max(2100).optional().safeParse(req.query.year);
  if (!parsedYear.success) {
    res.status(400).json({ error: 'Enter a valid year.' });
    return;
  }

  const year = parsedYear.data ?? null;
  const rows = await getTopOneLeaderboardRows(year);
  const tiers = computeTiers(rows);

  // Tiers are an all-time badge, so a single year's leaderboard has ranks only -
  // otherwise a player could show a different tier here than on their profile.
  res.json({
    leaderboard: rows.map((row) => ({ ...row, ...tiers.get(row.userId), ...(year === null ? {} : { tier: null }) }))
  });
});
