import { randomUUID } from 'node:crypto';
import { createRouter } from '../services/async-router.js';
import { z } from 'zod';
import { config } from '../config.js';
import { query } from '../db.js';
import { requireUser } from '../middleware/require-user.js';
import { deleteAccount, previewAccountDeletion } from '../services/account-deletion.js';
import { forgetCachedPassword, verifyPassword } from '../services/auth.js';
import { AttemptLimiter, sendTooManyAttempts } from '../services/rate-limit.js';
import { ensureContestShareColumns } from '../services/contest-share.js';
import { entryHasPicksSql } from '../services/entry-rules.js';
import { tiebreakerNudgeSql } from '../services/overall-tiebreaker.js';
import { ensureUserShareColumns } from '../services/user-share.js';
import { getTopOneLeaderboardRows, computeTiers, MIN_ENTRIES_FOR_TOP_FINISH } from '../services/top-one-leaderboard.js';
import type { AuthenticatedRequest } from '../types.js';

export const usersRouter = createRouter();

const createUserSchema = z.object({
  email: z.string().email(),
  displayName: z.string().min(1).max(24, 'Display name must be 24 characters or fewer'),
  timezone: z.string().default('America/New_York')
});

type ContestEntryRow = {
  // The year the contest counts toward in yearly stats: the one it ends in.
  season: number;
  contestId: string;
  contestName: string;
  contestStatus: string;
  contestType: string;
  startsAt: string;
  userId: string;
  totalPoints: number;
  finishScore: number;
  rankScore: number;
  submittedAt: string | null;
};

type ContestUserMetric = {
  contestId: string;
  contestName: string;
  contestStatus: string;
  contestType: string;
  startsAt: string;
  year: number;
  totalPoints: number;
  finishScore: number;
  rank: number;
  totalEntries: number;
  percentile: number;
  isWin: boolean;
  isTopOne: boolean;
  isTopTen: boolean;
};

// rankScore is finishScore with any overall tiebreaker applied.
function rankFromScore(rows: Array<{ rankScore: number }>, index: number): number {
  if (index === 0) return 1;
  let rank = 1;
  for (let i = 1; i <= index; i += 1) {
    if (rows[i].rankScore < rows[i - 1].rankScore) {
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

// Lowest rankScore that still lands in the top `fraction` of a contest.
function finishCutoff(rows: ContestEntryRow[], fraction: number): number {
  if (rows.length < MIN_ENTRIES_FOR_TOP_FINISH) return Number.POSITIVE_INFINITY;
  const scores = rows.map((row) => Number(row.rankScore)).sort((a, b) => b - a);
  return scores[Math.max(1, Math.ceil(scores.length * fraction)) - 1];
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

// The site is run from the creator account, so it can't delete itself.
function isCreatorEmail(email: string): boolean {
  return config.creatorEmails.includes(email.toLowerCase());
}

usersRouter.get('/users/me/deletion-preview', requireUser, async (req: AuthenticatedRequest, res) => {
  res.json(await previewAccountDeletion(req.userId as string));
});

const deletePasswordLimiter = new AttemptLimiter(10, 15 * 60 * 1000);

// Wrong password is a 403, not a 401: the app treats 401 as an expired session
// and would sign the person out.
usersRouter.post('/users/me/delete', requireUser, async (req: AuthenticatedRequest, res) => {
  const parsed = z.object({ password: z.string().min(1) }).safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Enter your password.' });
    return;
  }

  try {
    const result = await query<{ email: string; passwordHash: string | null }>(
      `select u.email, c.password_hash as "passwordHash"
       from users u left join user_credentials c on c.user_id = u.id
       where u.id = $1`,
      [req.userId]
    );
    const user = result.rows[0];
    if (!user) {
      res.status(401).json({ error: 'This account no longer exists.' });
      return;
    }
    if (isCreatorEmail(user.email)) {
      res.status(403).json({ error: "The contest creator's account can't be deleted here." });
      return;
    }
    const waitMs = deletePasswordLimiter.take(req.userId as string);
    if (waitMs > 0) {
      sendTooManyAttempts(res, waitMs, 'password attempts');
      return;
    }
    if (!user.passwordHash || !verifyPassword(parsed.data.password, user.passwordHash)) {
      res.status(403).json({ error: "That password isn't right. Please try again." });
      return;
    }

    await deleteAccount(req.userId as string);
    forgetCachedPassword(req.userId as string);
    res.json({ ok: true });
  } catch (error) {
    console.error('[users] Failed deleting account:', error);
    res.status(500).json({ error: "We couldn't delete your account. Nothing was changed, so please try again." });
  }
});

usersRouter.get('/users/:id/stats', requireUser, async (req: AuthenticatedRequest, res) => {
  await ensureUserShareColumns();
  await ensureContestShareColumns();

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
            c.type as "contestType",
            c.starts_at as "startsAt",
            c.season,
            e.user_id as "userId",
            e.total_points as "totalPoints",
            case when c.type = 'STREAK' then e.best_streak else e.total_points end as "finishScore",
            (case when c.type = 'STREAK' then e.best_streak else e.total_points end) - ${tiebreakerNudgeSql('e', 'c')} as "rankScore",
            e.submitted_at as "submittedAt"
     from entries e
     join contests c on c.id = e.contest_id
     where ${entryHasPicksSql('e')} and not c.hidden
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
      if (b.rankScore !== a.rankScore) return b.rankScore - a.rankScore;

      const aSubmitted = a.submittedAt ? Date.parse(a.submittedAt) : Number.POSITIVE_INFINITY;
      const bSubmitted = b.submittedAt ? Date.parse(b.submittedAt) : Number.POSITIVE_INFINITY;
      return aSubmitted - bSubmitted;
    });

    // Same rule as the Top 1% Finishes leaderboard: finished contests only.
    const isComplete = rows[0].contestStatus === 'COMPLETE';
    const topOneCutoff = finishCutoff(rows, 0.01);
    const topTenCutoff = finishCutoff(rows, 0.1);
    const totalEntries = rows.length;

    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (row.userId !== targetUser.id) continue;

      const rank = rankFromScore(rows, i);
      const percentile = percentileFromRank(totalEntries, rank);

      targetResults.push({
        contestId: row.contestId,
        contestName: row.contestName,
        contestStatus: row.contestStatus,
        contestType: row.contestType,
        startsAt: row.startsAt,
        year: row.season,
        totalPoints: row.totalPoints,
        finishScore: row.finishScore,
        rank,
        totalEntries,
        percentile,
        isWin: isComplete && rank === 1 && row.finishScore > 0,
        isTopOne: isComplete && row.finishScore > 0 && Number(row.rankScore) >= topOneCutoff,
        isTopTen: isComplete && row.finishScore > 0 && Number(row.rankScore) >= topTenCutoff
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
     join contests c on c.id = e.contest_id and c.type = 'STREAK' and not c.hidden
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
     join contests c on c.id = e.contest_id and c.type = 'STREAK' and not c.hidden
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
  const qualifyingContests = targetResults.filter(
    (result) => result.contestStatus === 'COMPLETE' && result.totalEntries >= MIN_ENTRIES_FOR_TOP_FINISH
  ).length;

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
     join contests c on c.id = e.contest_id and c.type = 'STREAK' and not c.hidden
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
