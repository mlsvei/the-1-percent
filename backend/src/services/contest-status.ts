import { query } from '../db.js';
import { NFL_SUPER_BOWL_WEEK } from '../integrations/espn.js';
import { isCanceledGameStatus, isPermanentlyVoidGameStatus } from './streak.js';

type ContestStatus = 'DRAFT' | 'OPEN' | 'LOCKED' | 'COMPLETE';

type ContestAggregate = {
  id: string;
  type: string;
  status: ContestStatus;
  starts_at: string;
  lock_mode: 'PER_GAME' | 'FULL_BRACKET' | 'PER_ROUND';
  scoring_config: Record<string, unknown> | null;
  game_count: number;
  final_count: number;
  earliest_start: string | null;
  latest_start: string | null;
  max_week: number | null;
};

// Set by the Create Contest form (scoring_config.nfl.phase).
export function isNflPlayoffContest(contest: { type: string; scoring_config: Record<string, unknown> | null }): boolean {
  const nfl = contest.scoring_config?.nfl as { phase?: unknown } | undefined;
  return contest.type === 'PICKEM_NFL' && nfl?.phase === 'POSTSEASON';
}

// Midnight Eastern at the start of the day after `dateKey` - i.e. the exact
// moment `dateKey` ends in Eastern time, DST-aware.
function easternEndOfDay(dateKey: string): Date {
  const [y, m, d] = dateKey.split('-').map(Number);
  const nextDayKey = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
  const probe = new Date(`${nextDayKey}T12:00:00Z`);
  const offsetPart =
    new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'shortOffset' })
      .formatToParts(probe)
      .find((p) => p.type === 'timeZoneName')?.value ?? 'GMT-5';
  const hours = Number(offsetPart.match(/GMT([+-]\d+)/)?.[1] ?? -5);
  return new Date(Date.parse(`${nextDayKey}T00:00:00Z`) - hours * 60 * 60000);
}

function isFinalLikeStatus(status: string | null): boolean {
  if (!status) return false;
  const normalized = status.trim().toLowerCase();
  return (
    normalized.includes('final') ||
    normalized === 'off' ||
    normalized.startsWith('f/') ||
    normalized.startsWith('f ') ||
    normalized.includes('complete') ||
    normalized.startsWith('ft') // soccer's "Full Time" status, including extra-time/penalties variants like "FT-Pens"
  );
}

function nextContestStatus(contest: ContestAggregate, now: Date): ContestStatus {
  if (contest.status === 'DRAFT') return 'DRAFT';

  if (contest.type === 'STREAK') {
    // Streak for the Peak keeps ingesting new games every day for the whole
    // month in general, so it has no fixed game set - its OPEN/DRAFT state is
    // the admin's manual Publish/Send-to-Draft toggle. The one exception is a
    // contest capped to a calendar-day window (scoring_config.streakWindowEnd,
    // set when a successor contest takes over): once that day has passed, so
    // no further games will ever be added, and every game it ever got is
    // final, the contest has genuinely finished - which matters for things
    // like the Top 1% Finishes leaderboard only counting real finishes.
    if (contest.status === 'OPEN') {
      const windowEnd = contest.scoring_config?.streakWindowEnd as string | undefined;
      if (windowEnd) {
        const windowClosed = now.getTime() >= easternEndOfDay(windowEnd).getTime();
        if (windowClosed && contest.game_count > 0 && contest.final_count >= contest.game_count) {
          return 'COMPLETE';
        }
      }
    }
    return contest.status;
  }

  // Later playoff rounds don't exist until the earlier ones are played, so
  // every game so far being over doesn't mean the contest is. It stays open
  // between rounds until the Super Bowl is on the board.
  if (isNflPlayoffContest(contest) && (contest.max_week ?? 0) < NFL_SUPER_BOWL_WEEK) {
    return 'OPEN';
  }

  if (contest.game_count > 0 && contest.final_count >= contest.game_count) {
    return 'COMPLETE';
  }

  if (contest.game_count > 0) {
    const lockAtRaw =
      contest.lock_mode === 'PER_GAME'
        ? contest.latest_start
        : contest.earliest_start;

    if (lockAtRaw && new Date(lockAtRaw) <= now) {
      return 'LOCKED';
    }
  }

  return 'OPEN';
}

export async function refreshContestStatuses(contestId?: string): Promise<void> {
  const params: string[] = [];
  const where = contestId ? 'where c.id = $1' : '';
  if (contestId) params.push(contestId);

  const aggregates = await query<ContestAggregate>(
    `select
       c.id,
       c.type,
       c.status,
       c.starts_at,
       c.lock_mode,
       c.scoring_config,
       count(g.id)::int as game_count,
       count(*) filter (
         where g.id is not null and (
           g.winner is not null
           or lower(coalesce(g.status, '')) like '%final%'
           or lower(coalesce(g.status, '')) = 'off'
           or lower(coalesce(g.status, '')) like 'f/%'
           or lower(coalesce(g.status, '')) like 'f %'
           or lower(coalesce(g.status, '')) like '%complete%'
           or lower(coalesce(g.status, '')) = 'ft'
         )
       )::int as final_count,
       min(g.start_time) as earliest_start,
       max(g.start_time) as latest_start,
       max(g.week)::int as max_week
     from contests c
     left join games g on g.contest_id = c.id
     ${where}
     group by c.id, c.type, c.status, c.starts_at, c.lock_mode, c.scoring_config`,
    params
  );

  const now = new Date();

  for (const contest of aggregates.rows) {
    let effectiveFinalCount = contest.final_count;

    if (effectiveFinalCount < contest.game_count) {
      // A canceled game will never have a result, so it mustn't keep the
      // contest from finishing. A postponed one still might be played, except
      // that Streak has already voided every pick on it.
      const isOver = contest.type === 'STREAK' ? isPermanentlyVoidGameStatus : isCanceledGameStatus;
      const statusRows = await query<{ status: string | null; winner: string | null }>(
        'select status, winner from games where contest_id = $1',
        [contest.id]
      );
      effectiveFinalCount = statusRows.rows.filter(
        (row) => row.winner !== null || isFinalLikeStatus(row.status) || isOver(row.status ?? '')
      ).length;
    }

    const next = nextContestStatus({ ...contest, final_count: effectiveFinalCount }, now);
    if (next !== contest.status) {
      await query('update contests set status = $2 where id = $1', [contest.id, next]);
    }
  }
}
