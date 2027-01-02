import { query } from '../db.js';
import { ensureContestShareColumns } from './contest-share.js';
import { entryHasPicksSql } from './entry-rules.js';
import { tiebreakerNudgeSql } from './overall-tiebreaker.js';

export type TopOneLeaderboardRow = {
  userId: string;
  displayName: string;
  topOneCount: number;
  topTenCount: number;
  contestsEntered: number;
  qualifyingContests: number;
};

export type TierKey = 'THE_ONE_PERCENT' | 'DIAMOND' | 'GOLD' | 'SILVER' | 'BRONZE' | 'CHALLENGER';

export type TierInfo = {
  nationalRank: number | null;
  qualifiedTotal: number;
  tier: TierKey | null;
};

// A contest only awards Top 1% / Top 10% Finishes once it has at least this
// many entries - otherwise first place in a one-person contest would count.
// A score of zero never earns one, however many players tie on it.
// Keep in sync with MIN_ENTRIES_FOR_TOP_FINISH in frontend/src/lib/ranking.ts.
export const MIN_ENTRIES_FOR_TOP_FINISH = 100;

// A player needs at least this many COMPLETE contests that met the entry
// minimum above to qualify for an official rank/tier at all - kept low (the
// product call was 1) since the point is to reward showing up.
export const MIN_QUALIFYING_CONTESTS = 1;

// Pass a year to count only that year's contests (a contest's year is its
// `season`, the year it ends in); leave it out for all time.
export async function getTopOneLeaderboardRows(year: number | null = null): Promise<TopOneLeaderboardRow[]> {
  await ensureContestShareColumns();
  const rows = await query<TopOneLeaderboardRow>(
    `with entry_scores as (
       select e.id, e.contest_id, e.user_id, e.submitted_at,
              (case when c.type = 'STREAK' then e.best_streak else e.total_points end) - ${tiebreakerNudgeSql('e', 'c')} as score,
              (case when c.type = 'STREAK' then e.best_streak else e.total_points end) > 0 as has_scored
       from entries e
       join contests c on c.id = e.contest_id
       where c.status = 'COMPLETE' and ${entryHasPicksSql('e')} and not c.hidden
         and ($2::int is null or c.season = $2::int)
     ),
     ordered as (
       select contest_id, user_id, score, has_scored, submitted_at,
              row_number() over (partition by contest_id order by score desc, submitted_at asc nulls last) as rn,
              count(*) over (partition by contest_id) as n
       from entry_scores
     ),
     eligible as (
       select * from ordered where n >= $1
     ),
     cutoffs as (
       select contest_id,
              greatest(1, ceil((n * 0.01)::numeric))::int as top_one_count_cutoff,
              greatest(1, ceil((n * 0.10)::numeric))::int as top_ten_count_cutoff
       from eligible
       group by contest_id, n
     ),
     cutoff_points as (
       select o.contest_id,
              min(o.score) filter (where o.rn <= c.top_one_count_cutoff) as top_one_cutoff_score,
              min(o.score) filter (where o.rn <= c.top_ten_count_cutoff) as top_ten_cutoff_score
       from eligible o
       join cutoffs c on c.contest_id = o.contest_id
       group by o.contest_id
     ),
     top_one_entries as (
       select o.contest_id, o.user_id
       from eligible o
       join cutoff_points cp on cp.contest_id = o.contest_id
       where o.has_scored and o.score >= cp.top_one_cutoff_score
       group by o.contest_id, o.user_id
     ),
     top_ten_entries as (
       select o.contest_id, o.user_id
       from eligible o
       join cutoff_points cp on cp.contest_id = o.contest_id
       where o.has_scored and o.score >= cp.top_ten_cutoff_score
       group by o.contest_id, o.user_id
     ),
     counts as (
       select te.user_id, count(*)::int as top_one_count
       from top_one_entries te
       group by te.user_id
     ),
     counts_ten as (
       select te.user_id, count(*)::int as top_ten_count
       from top_ten_entries te
       group by te.user_id
     ),
     entered as (
       select e.user_id, count(distinct e.contest_id)::int as contests_entered
       from entries e
       join contests c on c.id = e.contest_id
       where ${entryHasPicksSql('e')} and not c.hidden
         and ($2::int is null or c.season = $2::int)
       group by e.user_id
     ),
     qualifying as (
       select user_id, count(distinct contest_id)::int as qualifying_contests
       from eligible
       group by user_id
     )
     select u.id as "userId",
            u.display_name as "displayName",
            coalesce(c.top_one_count, 0)::int as "topOneCount",
            coalesce(ct.top_ten_count, 0)::int as "topTenCount",
            en.contests_entered as "contestsEntered",
            coalesce(q.qualifying_contests, 0)::int as "qualifyingContests"
     from entered en
     join users u on u.id = en.user_id
     left join counts c on c.user_id = en.user_id
     left join counts_ten ct on ct.user_id = en.user_id
     left join qualifying q on q.user_id = en.user_id
     order by "topOneCount" desc, "topTenCount" desc, "contestsEntered" asc, "displayName" asc`,
    [MIN_ENTRIES_FOR_TOP_FINISH, year]
  );

  return rows.rows;
}

// Standard "1, 2, 2, 4" competition ranking. Rows only share a rank when
// they're tied all the way down the same tiebreak chain used to order the
// leaderboard itself (topOneCount, then topTenCount, then fewer contests
// entered) - matching on topOneCount alone isn't enough, since two rows
// can tie there and still be clearly separated by the tiebreakers.
export function computeTiers(rows: TopOneLeaderboardRow[]): Map<string, TierInfo> {
  const result = new Map<string, TierInfo>();
  const qualified = rows
    .filter((row) => row.qualifyingContests >= MIN_QUALIFYING_CONTESTS)
    .sort((a, b) => {
      if (b.topOneCount !== a.topOneCount) return b.topOneCount - a.topOneCount;
      if (b.topTenCount !== a.topTenCount) return b.topTenCount - a.topTenCount;
      return a.contestsEntered - b.contestsEntered;
    });

  const qualifiedTotal = qualified.length;
  const rankByUserId = new Map<string, number>();
  qualified.forEach((row, index) => {
    const previous = qualified[index - 1];
    const tiedWithPrevious =
      index > 0 &&
      row.topOneCount === previous.topOneCount &&
      row.topTenCount === previous.topTenCount &&
      row.contestsEntered === previous.contestsEntered;
    const rank = tiedWithPrevious ? rankByUserId.get(previous.userId)! : index + 1;
    rankByUserId.set(row.userId, rank);
  });

  // The highest tiers also have to be earned with a finish: in a small field,
  // everyone tied on none at all can otherwise share a very high rank.
  const tierFor = (rank: number, row: TopOneLeaderboardRow): TierKey => {
    if (rank <= Math.ceil(qualifiedTotal * 0.01) && row.topOneCount > 0) return 'THE_ONE_PERCENT';
    if (rank <= Math.ceil(qualifiedTotal * 0.05) && row.topTenCount > 0) return 'DIAMOND';
    if (rank <= Math.ceil(qualifiedTotal * 0.1) && row.topTenCount > 0) return 'GOLD';
    if (rank <= Math.ceil(qualifiedTotal * 0.25)) return 'SILVER';
    if (rank <= Math.ceil(qualifiedTotal * 0.5)) return 'BRONZE';
    return 'CHALLENGER';
  };

  for (const row of rows) {
    const rank = rankByUserId.get(row.userId) ?? null;
    result.set(row.userId, {
      nationalRank: rank,
      qualifiedTotal,
      tier: rank === null ? null : tierFor(rank, row)
    });
  }

  return result;
}
