import { randomUUID } from 'node:crypto';
import { createRouter } from '../services/async-router.js';
import { z } from 'zod';
import { query } from '../db.js';
import { refreshContestStatuses } from '../services/contest-status.js';
import { ensureStreakSchema, hasGameLikelyStarted } from '../services/streak.js';
import { ensureContestShareColumns } from '../services/contest-share.js';
import { hasOverallTiebreaker } from '../services/overall-tiebreaker.js';
import { tiebreakerGameFor } from '../services/weekly-winners.js';
import { requireUser } from '../middleware/require-user.js';
import type { AuthenticatedRequest } from '../types.js';

export const entriesRouter = createRouter();

const entryTiebreakerSchema = z.object({
  week: z.number().int().min(0).default(0),
  prompt: z.string().min(1),
  answer: z.string().trim().regex(/^\d{1,6}$/, 'Enter a whole number for the tiebreaker.')
});

let tiebreakersTableEnsured = false;

export async function ensureEntryTiebreakersTable() {
  if (tiebreakersTableEnsured) return;

  await query(`
    create table if not exists entry_tiebreakers (
      entry_id uuid not null references entries(id) on delete cascade,
      week smallint not null default 0,
      prompt text not null,
      answer text not null,
      numeric_guess int,
      updated_at timestamptz not null default now(),
      primary key (entry_id, week)
    )
  `);

  // Upgrade an older single-tiebreaker-per-entry table shape in place.
  await query('alter table entry_tiebreakers add column if not exists week smallint not null default 0');

  const pk = await query<{ pkCols: string | null }>(`
    select string_agg(a.attname, ',' order by a.attnum) as "pkCols"
    from pg_index i
    join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
    where i.indrelid = 'entry_tiebreakers'::regclass and i.indisprimary
  `);
  if (pk.rows[0]?.pkCols === 'entry_id') {
    await query('alter table entry_tiebreakers drop constraint entry_tiebreakers_pkey');
    await query('alter table entry_tiebreakers add primary key (entry_id, week)');
  }

  tiebreakersTableEnsured = true;
}

export function isFinalGameStatus(status: string): boolean {
  return /final|complete/i.test(status);
}

export type GameRow = { id: string; contestId: string; week: number | null; winner: string | null; status: string; startTime: string };

export function effectiveWeekFor(games: GameRow[]): number | null {
  const weeks = games.map((g) => g.week).filter((w): w is number => w != null);
  if (weeks.length === 0) return null;

  // A game that started long ago but never got a result doesn't hold the week
  // back. Keep in sync with effectiveWeek in frontend/src/App.tsx.
  const stillGoingSince = Date.now() - 12 * 60 * 60 * 1000;
  const incompleteWeeks = games
    .filter((g) => g.week != null && g.winner == null && !isFinalGameStatus(g.status) && new Date(g.startTime).getTime() > stillGoingSince)
    .map((g) => g.week as number);

  if (incompleteWeeks.length > 0) return Math.min(...incompleteWeeks);
  return Math.max(...weeks);
}

const TIEBREAKER_LOCKED_MESSAGE = 'The tiebreaker is locked because its game has started';

type TiebreakerContest = {
  type: string;
  scoringConfig: { tiebreakers?: Record<string, string>; tiebreaker?: { prompt?: string } } | null;
};

// A tiebreaker answer locks when the game it asks about kicks off - or, for a
// bracket or an overall tiebreaker, at the contest's first game. `games` are
// that week's games (all of them when there are no weeks), earliest first.
function hasTiebreakerStarted(
  contest: TiebreakerContest,
  week: number,
  games: { homeTeam: string; awayTeam: string; startTime: string }[]
): boolean {
  const prompt = week > 0 ? contest.scoringConfig?.tiebreakers?.[String(week)] : contest.scoringConfig?.tiebreaker?.prompt;
  const game = contest.type === 'BRACKET_NCAAM' || hasOverallTiebreaker(contest) ? games[0] : tiebreakerGameFor(prompt, games);
  return game != null && new Date(game.startTime).getTime() <= Date.now();
}

async function isTiebreakerLocked(contestId: string, week: number): Promise<boolean> {
  const contestResult = await query<TiebreakerContest>('select type, scoring_config as "scoringConfig" from contests where id = $1', [contestId]);
  const contest = contestResult.rows[0];
  if (!contest) return true;
  const isOverall = hasOverallTiebreaker(contest);

  const gamesResult = await query<{ homeTeam: string; awayTeam: string; startTime: string }>(
    `select home_team as "homeTeam", away_team as "awayTeam", start_time as "startTime"
       from games where contest_id = $1 and ($2::int = 0 or week = $2::int)
      order by start_time asc`,
    [contestId, isOverall ? 0 : week]
  );
  return hasTiebreakerStarted(contest, week, gamesResult.rows);
}

entriesRouter.post('/contests/:contestId/entries', requireUser, async (req: AuthenticatedRequest, res) => {
  await refreshContestStatuses(req.params.contestId);

  const contestResult = await query('select id, status from contests where id = $1', [req.params.contestId]);
  if (!contestResult.rows[0]) {
    res.status(404).json({ error: 'Contest not found' });
    return;
  }

  const contestStatus = String((contestResult.rows[0] as { status?: string }).status ?? '').toUpperCase();
  if (contestStatus === 'DRAFT') {
    res.status(409).json({ error: 'Contest is not open yet' });
    return;
  }

  const existing = await query<{ id: string }>(
    'select id from entries where contest_id = $1 and user_id = $2 limit 1',
    [req.params.contestId, req.userId]
  );

  if (existing.rows[0]) {
    res.status(409).json({ error: 'Entry already exists', id: existing.rows[0].id });
    return;
  }

  if (contestStatus !== 'OPEN') {
    res.status(409).json({ error: 'This contest is closed to new entries' });
    return;
  }

  const entryId = randomUUID();
  const submittedAt = new Date().toISOString();

  await query(
    'insert into entries (id, contest_id, user_id, submitted_at) values ($1, $2, $3, $4)',
    [entryId, req.params.contestId, req.userId, submittedAt]
  );

  res.status(201).json({ id: entryId, contestId: req.params.contestId, userId: req.userId, submittedAt });
});

entriesRouter.get('/entries/me', requireUser, async (req: AuthenticatedRequest, res) => {
  await ensureContestShareColumns();
  await ensureEntryTiebreakersTable();
  await ensureStreakSchema();

  const entriesResult = await query<{
    id: string;
    contestId: string;
    userId: string;
    submittedAt: string;
    totalPoints: number;
    currentStreak: number;
    bestStreak: number;
    contestType: 'PICKEM_NFL' | 'PICKEM_NBA' | 'PICKEM_NHL' | 'BRACKET_NCAAM' | 'STREAK';
    contestStatus: string;
    lockMode: string;
    contestStartsAt: string;
    scoringConfig: Record<string, unknown> | null;
  }>(
    `select e.id,
            e.contest_id as "contestId",
            e.user_id as "userId",
            e.submitted_at as "submittedAt",
            e.total_points as "totalPoints",
            e.current_streak as "currentStreak",
            e.best_streak as "bestStreak",
            c.type as "contestType",
            c.status as "contestStatus",
            c.lock_mode as "lockMode",
            c.starts_at as "contestStartsAt",
            c.scoring_config as "scoringConfig"
     from entries e
     join contests c on c.id = e.contest_id
     where e.user_id = $1 and not c.hidden
     order by e.submitted_at desc`,
    [req.userId]
  );

  const entries = entriesResult.rows;
  if (entries.length === 0) {
    res.json({ entries: [] });
    return;
  }

  const entryIds = entries.map((e) => e.id);
  const contestIds = [...new Set(entries.map((e) => e.contestId))];

  const [gamesResult, picksResult, bracketPicksResult, tiebreakerResult, activeStreakPicksResult] = await Promise.all([
    query<GameRow & { homeTeam: string; awayTeam: string }>(
      `select id, contest_id as "contestId", week, winner, status, start_time as "startTime",
              home_team as "homeTeam", away_team as "awayTeam"
         from games where contest_id = any($1) order by start_time asc`,
      [contestIds]
    ),
    query<{ entryId: string; gameId: string }>(
      'select entry_id as "entryId", game_id as "gameId" from picks where entry_id = any($1)',
      [entryIds]
    ),
    query<{ entryId: string; count: string }>(
      'select entry_id as "entryId", count(*)::text as count from bracket_picks where entry_id = any($1) group by entry_id',
      [entryIds]
    ),
    query<{ entryId: string; week: number }>(
      'select entry_id as "entryId", week from entry_tiebreakers where entry_id = any($1)',
      [entryIds]
    ),
    query<{ entryId: string }>(
      "select entry_id as \"entryId\" from streak_picks where entry_id = any($1) and status = 'ACTIVE'",
      [entryIds]
    )
  ]);
  const entriesWithActiveStreakPick = new Set(activeStreakPicksResult.rows.map((row) => row.entryId));

  const gamesByContest = new Map<string, (typeof gamesResult.rows)[number][]>();
  for (const game of gamesResult.rows) {
    const list = gamesByContest.get(game.contestId) ?? [];
    list.push(game);
    gamesByContest.set(game.contestId, list);
  }

  const picksByEntry = new Map<string, Set<string>>();
  for (const pick of picksResult.rows) {
    const set = picksByEntry.get(pick.entryId) ?? new Set<string>();
    set.add(pick.gameId);
    picksByEntry.set(pick.entryId, set);
  }

  const bracketCountByEntry = new Map(bracketPicksResult.rows.map((row) => [row.entryId, Number(row.count)]));

  const tiebreakerWeeksByEntry = new Map<string, Set<number>>();
  for (const row of tiebreakerResult.rows) {
    const set = tiebreakerWeeksByEntry.get(row.entryId) ?? new Set<number>();
    set.add(row.week);
    tiebreakerWeeksByEntry.set(row.entryId, set);
  }

  const out = entries.map((entry) => {
    const games = gamesByContest.get(entry.contestId) ?? [];
    const effectiveWeek = effectiveWeekFor(games);
    const relevantGames = effectiveWeek == null ? games : games.filter((g) => g.week == null || g.week === effectiveWeek);
    const gameCount = relevantGames.length;
    const pickedGameIds = picksByEntry.get(entry.id) ?? new Set<string>();

    // Only picks that can still be made count as missing: a game that started
    // without one can't be fixed. Same locking rule as POST /picks.
    const now = Date.now();
    const contestClosed = entry.contestStatus === 'LOCKED' || entry.contestStatus === 'COMPLETE';
    const hasStarted = (iso: string) => new Date(iso).getTime() <= now;
    const missingPicks = contestClosed
      ? []
      : relevantGames.filter(
          (g) => !pickedGameIds.has(g.id) && !hasStarted(entry.lockMode === 'PER_GAME' ? g.startTime : entry.contestStartsAt)
        );

    const scoringConfig = entry.scoringConfig ?? {};
    const tiebreakersMap = (scoringConfig as { tiebreakers?: Record<string, unknown> }).tiebreakers;
    const legacyPrompt = (scoringConfig as { tiebreaker?: { prompt?: unknown } }).tiebreaker?.prompt;
    const isOverall = hasOverallTiebreaker({ type: entry.contestType, scoringConfig: entry.scoringConfig });
    const tiebreakerWeek = isOverall ? 0 : effectiveWeek ?? 0;

    const hasTiebreakerQuestion =
      isOverall ||
      (tiebreakersMap && typeof tiebreakersMap === 'object' && Boolean(tiebreakersMap[String(tiebreakerWeek)])) ||
      (effectiveWeek == null && Boolean(legacyPrompt));
    // A tiebreaker that has locked can't be answered anymore, so it doesn't
    // leave the entry looking unfinished.
    const tiebreakerRequired =
      hasTiebreakerQuestion &&
      !contestClosed &&
      !hasTiebreakerStarted(
        { type: entry.contestType, scoringConfig: entry.scoringConfig as TiebreakerContest['scoringConfig'] },
        tiebreakerWeek,
        isOverall ? games : relevantGames
      );

    const hasTiebreaker = tiebreakerRequired ? (tiebreakerWeeksByEntry.get(entry.id)?.has(tiebreakerWeek) ?? false) : true;

    let isComplete = false;
    if (entry.contestType === 'PICKEM_NFL' || entry.contestType === 'PICKEM_NBA' || entry.contestType === 'PICKEM_NHL') {
      isComplete = gameCount > 0 && missingPicks.length === 0 && hasTiebreaker;
    } else if (entry.contestType === 'BRACKET_NCAAM') {
      const bracketCount = bracketCountByEntry.get(entry.id) ?? 0;
      isComplete = contestClosed || (bracketCount >= Math.max(gameCount, 1) && hasTiebreaker);
    } else if (entry.contestType === 'STREAK') {
      // There's no fixed game set to finish picking - just whether there's
      // currently a live/active pick in flight.
      isComplete = entriesWithActiveStreakPick.has(entry.id);
    }

    return {
      id: entry.id,
      contestId: entry.contestId,
      userId: entry.userId,
      submittedAt: entry.submittedAt,
      totalPoints: entry.totalPoints,
      currentStreak: entry.currentStreak,
      bestStreak: entry.bestStreak,
      isComplete
    };
  });

  res.json({ entries: out });
});

entriesRouter.get('/contests/:contestId/users/:targetUserId/entry', requireUser, async (req: AuthenticatedRequest, res) => {
  await refreshContestStatuses(req.params.contestId);

  const contestResult = await query<{
    id: string;
    type: 'PICKEM_NFL' | 'PICKEM_NBA' | 'PICKEM_NHL' | 'BRACKET_NCAAM' | 'STREAK';
    status: 'DRAFT' | 'OPEN' | 'LOCKED' | 'COMPLETE';
    scoringConfig: Record<string, unknown> | null;
  }>(
    'select id, type, status, scoring_config as "scoringConfig" from contests where id = $1',
    [req.params.contestId]
  );
  const contest = contestResult.rows[0];

  if (!contest) {
    res.status(404).json({ error: 'Contest not found' });
    return;
  }

  const isOwnEntry = req.params.targetUserId === req.userId;
  const hasPerGameEmbargo = contest.type === 'PICKEM_NFL' || contest.type === 'PICKEM_NBA' || contest.type === 'PICKEM_NHL' || contest.type === 'STREAK';
  const isContestLocked = contest.status === 'LOCKED' || contest.status === 'COMPLETE';
  if (!isOwnEntry && !hasPerGameEmbargo && !isContestLocked) {
    res.status(403).json({ error: 'Participant entries become visible after contest lock.' });
    return;
  }
  const revealTiebreaker =
    isOwnEntry || isContestLocked || (hasOverallTiebreaker(contest) && (await isTiebreakerLocked(req.params.contestId, 0)));

  const entryResult = await query<{
    id: string;
    contestId: string;
    userId: string;
    displayName: string;
    submittedAt: string;
    totalPoints: number;
    currentStreak: number;
    bestStreak: number;
  }>(
    `select e.id,
            e.contest_id as "contestId",
            e.user_id as "userId",
            u.display_name as "displayName",
            e.submitted_at as "submittedAt",
            e.total_points as "totalPoints",
            e.current_streak as "currentStreak",
            e.best_streak as "bestStreak"
     from entries e
     join users u on u.id = e.user_id
     where e.contest_id = $1 and e.user_id = $2
     limit 1`,
    [req.params.contestId, req.params.targetUserId]
  );

  const entry = entryResult.rows[0];
  if (!entry) {
    res.status(404).json({ error: 'Entry not found for selected participant' });
    return;
  }

  await ensureEntryTiebreakersTable();
  const tiebreakerResult = await query<{
    week: number;
    prompt: string;
    answer: string;
    numericGuess: number | null;
  }>(
    `select week, prompt, answer, numeric_guess as "numericGuess"
     from entry_tiebreakers
     where entry_id = $1
     order by week asc`,
    [entry.id]
  );
  const tiebreakers = revealTiebreaker ? tiebreakerResult.rows : [];
  const tiebreaker = tiebreakers[0] ?? null;

  if (contest.type === 'STREAK') {
    const winsResult = await query<{ count: string }>(
      "select count(*) from streak_picks where entry_id = $1 and status = 'WON'",
      [entry.id]
    );

    const picksResult = await query<{
      gameId: string;
      pickedWinner: string;
      status: string;
      startTime: string;
      homeTeam: string;
      awayTeam: string;
      gameStatus: string;
      propLabel: string | null;
      optionAKey: string | null;
      optionALabel: string | null;
      optionBKey: string | null;
      optionBLabel: string | null;
    }>(
      `select sp.game_id as "gameId",
              sp.picked_winner as "pickedWinner",
              sp.status as "status",
              g.start_time as "startTime",
              g.home_team as "homeTeam",
              g.away_team as "awayTeam",
              g.status as "gameStatus",
              p.label as "propLabel",
              p.option_a_key as "optionAKey",
              p.option_a_label as "optionALabel",
              p.option_b_key as "optionBKey",
              p.option_b_label as "optionBLabel"
       from streak_picks sp
       join games g on g.id = sp.game_id
       left join streak_props p on p.id = sp.prop_id
       where sp.entry_id = $1
       order by g.start_time asc`,
      [entry.id]
    );

    const picks = picksResult.rows
      .filter((row) => isOwnEntry || hasGameLikelyStarted(row.gameStatus, row.startTime))
      .map((row) => ({
        gameId: row.gameId,
        pickedWinner: row.pickedWinner,
        status: row.status,
        startTime: row.startTime,
        homeTeam: row.homeTeam,
        awayTeam: row.awayTeam,
        propLabel: row.propLabel,
        selectedOptionLabel:
          row.optionAKey != null
            ? row.pickedWinner === row.optionAKey
              ? row.optionALabel
              : row.pickedWinner === row.optionBKey
                ? row.optionBLabel
                : null
            : null
      }));

    res.json({
      contestId: req.params.contestId,
      contestType: contest.type,
      entry: { ...entry, wins: Number(winsResult.rows[0]?.count ?? 0) },
      picks,
      tiebreaker: null,
      tiebreakers: []
    });
    return;
  }

  if (contest.type === 'PICKEM_NFL' || contest.type === 'PICKEM_NBA' || contest.type === 'PICKEM_NHL') {
    const picksResult = await query<{
      gameId: string;
      pickedWinner: string;
      confidencePoints: number | null;
      isCorrect: boolean | null;
      pointsAwarded: number;
      homeTeam: string;
      awayTeam: string;
      startTime: string;
      week: number | null;
      gameStatus: string;
    }>(
      `select p.game_id as "gameId",
              p.picked_winner as "pickedWinner",
              p.confidence_points as "confidencePoints",
              p.is_correct as "isCorrect",
              p.points_awarded as "pointsAwarded",
              g.home_team as "homeTeam",
              g.away_team as "awayTeam",
              g.start_time as "startTime",
              g.week as "week",
              g.status as "gameStatus"
       from picks p
       join games g on g.id = p.game_id
       where p.entry_id = $1
       order by g.start_time asc`,
      [entry.id]
    );

    const picks = picksResult.rows
      .filter((row) => isOwnEntry || hasGameLikelyStarted(row.gameStatus, row.startTime))
      .map(({ gameStatus, ...pick }) => pick);

    res.json({
      contestId: req.params.contestId,
      contestType: contest.type,
      entry,
      picks,
      tiebreaker,
      tiebreakers
    });
    return;
  }

  const bracketResult = await query<{
    gameSlot: string;
    pickedTeam: string;
    round: number;
    isCorrect: boolean | null;
    pointsAwarded: number;
  }>(
    `select game_slot as "gameSlot",
            picked_team as "pickedTeam",
            round,
            is_correct as "isCorrect",
            points_awarded as "pointsAwarded"
     from bracket_picks
     where entry_id = $1
     order by round asc, game_slot asc`,
    [entry.id]
  );

  res.json({
    contestId: req.params.contestId,
    contestType: contest.type,
    entry,
    picks: bracketResult.rows,
    tiebreaker,
    tiebreakers
  });
});

entriesRouter.get('/contests/:contestId/entries/:entryId/tiebreaker', requireUser, async (req: AuthenticatedRequest, res) => {
  const ownerCheck = await query<{ id: string }>(
    'select id from entries where id = $1 and contest_id = $2 and user_id = $3',
    [req.params.entryId, req.params.contestId, req.userId]
  );
  if (!ownerCheck.rows[0]) {
    res.status(404).json({ error: 'Entry not found for current user' });
    return;
  }

  await ensureEntryTiebreakersTable();
  const week = Number(req.query.week ?? 0) || 0;
  const result = await query<{
    prompt: string;
    answer: string;
    numericGuess: number | null;
  }>(
    `select prompt, answer, numeric_guess as "numericGuess"
     from entry_tiebreakers
     where entry_id = $1 and week = $2`,
    [req.params.entryId, week]
  );

  res.json({ entryId: req.params.entryId, week, tiebreaker: result.rows[0] ?? null });
});

entriesRouter.post('/contests/:contestId/entries/:entryId/tiebreaker', requireUser, async (req: AuthenticatedRequest, res) => {
  const ownerCheck = await query<{ id: string }>(
    'select id from entries where id = $1 and contest_id = $2 and user_id = $3',
    [req.params.entryId, req.params.contestId, req.userId]
  );
  if (!ownerCheck.rows[0]) {
    res.status(404).json({ error: 'Entry not found for current user' });
    return;
  }

  const parsed = entryTiebreakerSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  if (await isTiebreakerLocked(req.params.contestId, parsed.data.week)) {
    res.status(423).json({ error: TIEBREAKER_LOCKED_MESSAGE });
    return;
  }

  const numericGuess = Number(parsed.data.answer);

  await ensureEntryTiebreakersTable();
  await query(
    `insert into entry_tiebreakers (entry_id, week, prompt, answer, numeric_guess, updated_at)
     values ($1, $2, $3, $4, $5, now())
     on conflict (entry_id, week)
     do update set prompt = excluded.prompt, answer = excluded.answer, numeric_guess = excluded.numeric_guess, updated_at = now()`,
    [req.params.entryId, parsed.data.week, parsed.data.prompt, parsed.data.answer, numericGuess]
  );

  res.status(201).json({ entryId: req.params.entryId, tiebreaker: { ...parsed.data, numericGuess } });
});

entriesRouter.delete('/contests/:contestId/entries/:entryId/tiebreaker', requireUser, async (req: AuthenticatedRequest, res) => {
  const ownerCheck = await query<{ id: string }>(
    'select id from entries where id = $1 and contest_id = $2 and user_id = $3',
    [req.params.entryId, req.params.contestId, req.userId]
  );
  if (!ownerCheck.rows[0]) {
    res.status(404).json({ error: 'Entry not found for current user' });
    return;
  }

  const week = Number(req.query.week ?? 0) || 0;
  if (await isTiebreakerLocked(req.params.contestId, week)) {
    res.status(423).json({ error: TIEBREAKER_LOCKED_MESSAGE });
    return;
  }

  await ensureEntryTiebreakersTable();
  await query('delete from entry_tiebreakers where entry_id = $1 and week = $2', [req.params.entryId, week]);

  res.status(204).end();
});

entriesRouter.get('/contests/:contestId/entries/:entryId', requireUser, async (req: AuthenticatedRequest, res) => {
  const result = await query(
    `select id, contest_id as "contestId", user_id as "userId", submitted_at as "submittedAt", total_points as "totalPoints"
     from entries
     where id = $1 and contest_id = $2 and user_id = $3`,
    [req.params.entryId, req.params.contestId, req.userId]
  );

  if (!result.rows[0]) {
    res.status(404).json({ error: 'Entry not found for current user' });
    return;
  }

  res.json(result.rows[0]);
});
