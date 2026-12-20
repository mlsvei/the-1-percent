import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { query } from '../db.js';
import { requireUser } from '../middleware/require-user.js';
import { ensureUserShareColumns } from '../services/user-share.js';
import { getTopOneLeaderboardRows, computeTiers } from '../services/top-one-leaderboard.js';
import type { AuthenticatedRequest } from '../types.js';

export const usersRouter = Router();

const createUserSchema = z.object({
  email: z.string().email(),
  displayName: z.string().min(1).max(24, 'Display name must be 24 characters or fewer'),
  timezone: z.string().default('America/New_York')
});

type ContestEntryRow = {
  contestId: string;
  contestName: string;
  contestStatus: string;
  startsAt: string;
  userId: string;
  totalPoints: number;
  submittedAt: string | null;
};

type ContestUserMetric = {
  contestId: string;
  contestName: string;
  contestStatus: string;
  startsAt: string;
  year: number;
  totalPoints: number;
  rank: number;
  totalEntries: number;
  percentile: number;
  isWin: boolean;
  isTopOne: boolean;
  isTopTen: boolean;
};

function rankFromPoints(rows: Array<{ totalPoints: number }>, index: number): number {
  if (index === 0) return 1;
  let rank = 1;
  for (let i = 1; i <= index; i += 1) {
    if (rows[i].totalPoints < rows[i - 1].totalPoints) {
      rank = i + 1;
    }
  }
  return rank;
}

function percentileFromRank(totalEntries: number, rank: number): number {
  if (totalEntries <= 1) return 100;
  const percentile = ((totalEntries - rank) / (totalEntries - 1)) * 100;
  return Math.max(0, Math.min(100, percentile));
}

function topOneCutoffPoints(rows: Array<{ totalPoints: number }>): number {
  if (rows.length === 0) return Number.POSITIVE_INFINITY;
  const topCount = Math.max(1, Math.ceil(rows.length * 0.01));
  return rows[Math.min(rows.length - 1, topCount - 1)].totalPoints;
}

function topTenCutoffPoints(rows: Array<{ totalPoints: number }>): number {
  if (rows.length === 0) return Number.POSITIVE_INFINITY;
  const topCount = Math.max(1, Math.ceil(rows.length * 0.1));
  return rows[Math.min(rows.length - 1, topCount - 1)].totalPoints;
}

usersRouter.post('/users', async (req, res) => {
  const parsed = createUserSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  const id = randomUUID();
  const { email, displayName, timezone } = parsed.data;

  try {
    await query(
      'insert into users (id, email, display_name, timezone) values ($1, $2, $3, $4)',
      [id, email, displayName, timezone]
    );
    res.status(201).json({ id, email, displayName, timezone });
  } catch (error) {
    res.status(409).json({ error: 'User already exists', detail: `${error}` });
  }
});

const updateDisplayNameSchema = z.object({
  displayName: z.string().trim().min(1).max(24, 'Display name must be 24 characters or fewer')
});

usersRouter.patch('/users/me/display-name', requireUser, async (req: AuthenticatedRequest, res) => {
  const parsed = updateDisplayNameSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  await query('update users set display_name = $2 where id = $1', [req.userId, parsed.data.displayName]);
  res.json({ id: req.userId, displayName: parsed.data.displayName });
});

usersRouter.get('/users/:id', async (req, res) => {
  const result = await query(
    'select id, email, display_name as "displayName", timezone, created_at as "createdAt" from users where id = $1',
    [req.params.id]
  );

  if (!result.rows[0]) {
    res.status(404).json({ error: 'User not found' });
    return;
  }

  res.json(result.rows[0]);
});

usersRouter.get('/users/:id/stats', requireUser, async (req: AuthenticatedRequest, res) => {
  await ensureUserShareColumns();

  const userResult = await query<{ id: string; displayName: string; createdAt: string; slug: string }>(
    'select id, display_name as "displayName", created_at as "createdAt", slug from users where id = $1',
    [req.params.id]
  );
  const targetUser = userResult.rows[0];

  if (!targetUser) {
    res.status(404).json({ error: 'User not found' });
    return;
  }

  const entryRows = await query<ContestEntryRow>(
    `select e.contest_id as "contestId",
            c.name as "contestName",
            c.status as "contestStatus",
            c.starts_at as "startsAt",
            e.user_id as "userId",
            e.total_points as "totalPoints",
            e.submitted_at as "submittedAt"
     from entries e
     join contests c on c.id = e.contest_id
     order by c.starts_at desc, e.contest_id asc, e.total_points desc, e.submitted_at asc nulls last`
  );

  const byContest = new Map<string, ContestEntryRow[]>();
  for (const row of entryRows.rows) {
    const list = byContest.get(row.contestId) ?? [];
    list.push(row);
    byContest.set(row.contestId, list);
  }

  const targetResults: ContestUserMetric[] = [];

  for (const rows of byContest.values()) {
    rows.sort((a, b) => {
      if (b.totalPoints !== a.totalPoints) return b.totalPoints - a.totalPoints;

      const aSubmitted = a.submittedAt ? Date.parse(a.submittedAt) : Number.POSITIVE_INFINITY;
      const bSubmitted = b.submittedAt ? Date.parse(b.submittedAt) : Number.POSITIVE_INFINITY;
      return aSubmitted - bSubmitted;
    });

    const topOneCutoff = topOneCutoffPoints(rows);
    const topTenCutoff = topTenCutoffPoints(rows);
    const totalEntries = rows.length;

    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (row.userId !== targetUser.id) continue;

      const rank = rankFromPoints(rows, i);
      const percentile = percentileFromRank(totalEntries, rank);
      const year = Number.isFinite(Date.parse(row.startsAt)) ? new Date(row.startsAt).getUTCFullYear() : 0;

      targetResults.push({
        contestId: row.contestId,
        contestName: row.contestName,
        contestStatus: row.contestStatus,
        startsAt: row.startsAt,
        year,
        totalPoints: row.totalPoints,
        rank,
        totalEntries,
        percentile,
        isWin: rank === 1,
        isTopOne: row.totalPoints >= topOneCutoff,
        isTopTen: row.totalPoints >= topTenCutoff
      });
    }
  }

  const makeAggregate = () => ({
    contestsEntered: 0,
    contestsWon: 0,
    topOneFinishes: 0,
    topTenFinishes: 0,
    totalPoints: 0,
    percentileSum: 0,
    bestPercentile: 0
  });

  const lifetime = makeAggregate();
  const yearly = new Map<number, ReturnType<typeof makeAggregate>>();

  for (const result of targetResults) {
    lifetime.contestsEntered += 1;
    lifetime.totalPoints += result.totalPoints;
    lifetime.percentileSum += result.percentile;
    lifetime.bestPercentile = Math.max(lifetime.bestPercentile, result.percentile);
    if (result.isWin) lifetime.contestsWon += 1;
    if (result.isTopOne) lifetime.topOneFinishes += 1;
    if (result.isTopTen) lifetime.topTenFinishes += 1;

    const bucket = yearly.get(result.year) ?? makeAggregate();
    bucket.contestsEntered += 1;
    bucket.totalPoints += result.totalPoints;
    bucket.percentileSum += result.percentile;
    bucket.bestPercentile = Math.max(bucket.bestPercentile, result.percentile);
    if (result.isWin) bucket.contestsWon += 1;
    if (result.isTopOne) bucket.topOneFinishes += 1;
    if (result.isTopTen) bucket.topTenFinishes += 1;
    yearly.set(result.year, bucket);
  }

  const lifetimeAvgPercentile =
    lifetime.contestsEntered > 0 ? lifetime.percentileSum / lifetime.contestsEntered : 0;

  const byYear = Array.from(yearly.entries())
    .sort((a, b) => b[0] - a[0])
    .map(([year, agg]) => ({
      year,
      contestsEntered: agg.contestsEntered,
      contestsWon: agg.contestsWon,
      topOneFinishes: agg.topOneFinishes,
      topTenFinishes: agg.topTenFinishes,
      totalPoints: agg.totalPoints,
      avgPercentile: agg.contestsEntered > 0 ? agg.percentileSum / agg.contestsEntered : 0,
      bestPercentile: agg.bestPercentile
    }));

  const recentContests = [...targetResults]
    .sort((a, b) => Date.parse(b.startsAt) - Date.parse(a.startsAt))
    .slice(0, 20);

  const streakLifetimeResult = await query<{ contestsEntered: string; longestStreak: number; wins: number; losses: number }>(
    `select count(e.id)::int as "contestsEntered",
            coalesce(max(e.best_streak), 0) as "longestStreak",
            coalesce(sum(w.wins), 0)::int as wins,
            coalesce(sum(w.losses), 0)::int as losses
     from entries e
     join contests c on c.id = e.contest_id and c.type = 'STREAK'
     left join (
       select entry_id,
              count(*) filter (where status = 'WON')::int as wins,
              count(*) filter (where status = 'LOST')::int as losses
       from streak_picks group by entry_id
     ) w on w.entry_id = e.id
     where e.user_id = $1`,
    [targetUser.id]
  );
  const streakLifetimeRow = streakLifetimeResult.rows[0];

  const streakBySportResult = await query<{ sport: string; wins: number; losses: number }>(
    `select g.sport as sport,
            count(*) filter (where sp.status = 'WON')::int as wins,
            count(*) filter (where sp.status = 'LOST')::int as losses
     from entries e
     join contests c on c.id = e.contest_id and c.type = 'STREAK'
     join streak_picks sp on sp.entry_id = e.id and sp.status in ('WON', 'LOST')
     join games g on g.id = sp.game_id
     where e.user_id = $1
     group by g.sport
     order by count(*) desc`,
    [targetUser.id]
  );
  const streakBySport = streakBySportResult.rows.map((row) => ({
    sport: row.sport,
    wins: Number(row.wins),
    losses: Number(row.losses)
  }));

  const topOneRows = await getTopOneLeaderboardRows();
  const tiers = computeTiers(topOneRows);
  const tierInfo = tiers.get(targetUser.id) ?? { nationalRank: null, qualifiedTotal: 0, tier: null };
  const qualifyingContests = targetResults.filter((result) => result.contestStatus === 'COMPLETE').length;

  res.json({
    userId: targetUser.id,
    displayName: targetUser.displayName,
    memberSince: targetUser.createdAt,
    slug: targetUser.slug,
    nationalRank: tierInfo.nationalRank,
    qualifiedTotal: tierInfo.qualifiedTotal,
    tier: tierInfo.tier,
    qualifyingContests,
    lifetime: {
      contestsEntered: lifetime.contestsEntered,
      contestsWon: lifetime.contestsWon,
      topOneFinishes: lifetime.topOneFinishes,
      topTenFinishes: lifetime.topTenFinishes,
      totalPoints: lifetime.totalPoints,
      avgPercentile: lifetimeAvgPercentile,
      bestPercentile: lifetime.bestPercentile
    },
    streakLifetime: {
      contestsEntered: Number(streakLifetimeRow?.contestsEntered ?? 0),
      longestStreak: Number(streakLifetimeRow?.longestStreak ?? 0),
      wins: Number(streakLifetimeRow?.wins ?? 0),
      losses: Number(streakLifetimeRow?.losses ?? 0)
    },
    streakBySport,
    byYear,
    recentContests
  });
});

usersRouter.get('/users/by-slug/:slug/card', async (req, res) => {
  await ensureUserShareColumns();

  const userResult = await query<{ id: string; displayName: string }>(
    'select id, display_name as "displayName" from users where slug = $1',
    [req.params.slug]
  );
  const targetUser = userResult.rows[0];
  if (!targetUser) {
    res.status(404).json({ error: 'Player not found' });
    return;
  }

  const topOneRows = await getTopOneLeaderboardRows();
  const tiers = computeTiers(topOneRows);
  const row = topOneRows.find((candidate) => candidate.userId === targetUser.id);
  const tierInfo = tiers.get(targetUser.id) ?? { nationalRank: null, qualifiedTotal: 0, tier: null };

  const streakLongestResult = await query<{ longestStreak: number }>(
    `select coalesce(max(e.best_streak), 0) as "longestStreak"
     from entries e
     join contests c on c.id = e.contest_id and c.type = 'STREAK'
     where e.user_id = $1`,
    [targetUser.id]
  );

  res.json({
    displayName: targetUser.displayName,
    tier: tierInfo.tier,
    nationalRank: tierInfo.nationalRank,
    qualifiedTotal: tierInfo.qualifiedTotal,
    topOneCount: row?.topOneCount ?? 0,
    topTenCount: row?.topTenCount ?? 0,
    contestsEntered: row?.contestsEntered ?? 0,
    longestStreak: Number(streakLongestResult.rows[0]?.longestStreak ?? 0)
  });
});
