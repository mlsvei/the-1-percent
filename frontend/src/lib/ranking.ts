import type { LeaderboardRow } from '../api';

// A contest only awards Top 1% / Top 10% Finishes (and the 1% logo on its
// leaderboard) once it has this many entries, and never for a score of zero. Keep in sync with
// backend/src/services/top-one-leaderboard.ts.
export const MIN_ENTRIES_FOR_TOP_FINISH = 100;

export function leaderboardDisplayName(row: LeaderboardRow): string {
  return row.displayName;
}

type PointsRow = { totalPoints: number; rankScore?: number };

// What a row is ranked on: its points, with a finished contest's overall
// tiebreaker applied when it has one.
const standing = (row: PointsRow) => row.rankScore ?? row.totalPoints;

export function rankFromPoints(rows: PointsRow[], index: number): number {
  if (index === 0) return 1;
  let rank = 1;
  for (let i = 1; i <= index; i += 1) {
    if (standing(rows[i]) < standing(rows[i - 1])) {
      rank = i + 1;
    }
  }
  return rank;
}


export function rankForUserByPoints(rows: Array<PointsRow & { userId: string }>, rowUserId: string): number | null {
  const index = rows.findIndex((row) => row.userId.trim().toLowerCase() === rowUserId.trim().toLowerCase());
  if (index < 0) return null;
  return rankFromPoints(rows, index);
}

export function percentileFromRank(totalEntries: number, rank: number): number {
  if (totalEntries <= 1) return 100;
  const percentile = ((totalEntries - rank) / (totalEntries - 1)) * 100;
  return Math.max(0, Math.min(100, percentile));
}

export function topOneCutoffPoints(rows: PointsRow[]): number {
  if (rows.length < MIN_ENTRIES_FOR_TOP_FINISH) return Number.POSITIVE_INFINITY;
  const topCount = Math.max(1, Math.ceil(rows.length * 0.01));
  return standing(rows[Math.min(rows.length - 1, topCount - 1)]);
}

export function isTopOnePercentEntry(rows: PointsRow[], row: PointsRow): boolean {
  const cutoff = topOneCutoffPoints(rows);
  return row.totalPoints > 0 && standing(row) >= cutoff;
}

// Generic versions of the above, parameterized by whichever metric a row is
// ranked on - used so the Streak leaderboard can give longest-streak and
// wins each their own independent rank/percentile/top-1% badge, regardless
// of which column the board is currently sorted/displayed by.
function rankByMetric<T>(sortedDesc: T[], index: number, getValue: (row: T) => number): number {
  if (index === 0) return 1;
  let rank = 1;
  for (let i = 1; i <= index; i += 1) {
    if (getValue(sortedDesc[i]) < getValue(sortedDesc[i - 1])) rank = i + 1;
  }
  return rank;
}

export function percentileForMetric<T extends { userId: string }>(rows: T[], row: T, getValue: (row: T) => number): number {
  if (rows.length <= 1) return 100;
  const sorted = [...rows].sort((a, b) => getValue(b) - getValue(a));
  const index = sorted.findIndex((r) => r.userId.trim().toLowerCase() === row.userId.trim().toLowerCase());
  if (index < 0) return 0;
  const rank = rankByMetric(sorted, index, getValue);
  return percentileFromRank(rows.length, rank);
}

export function topOneCutoffByMetric<T>(rows: T[], getValue: (row: T) => number): number {
  if (rows.length < MIN_ENTRIES_FOR_TOP_FINISH) return Number.POSITIVE_INFINITY;
  const topCount = Math.max(1, Math.ceil(rows.length * 0.01));
  const sorted = rows.map(getValue).sort((a, b) => b - a);
  return sorted[Math.min(rows.length - 1, topCount - 1)];
}

export function isTopOnePercentByMetric<T>(rows: T[], row: T, getValue: (row: T) => number): boolean {
  return getValue(row) > 0 && getValue(row) >= topOneCutoffByMetric(rows, getValue);
}

// Number(...) guards against a numeric value arriving as a string (e.g. a
// bigint count() column serialized by the pg driver) - plain `?? 0` would
// silently fall through to a lexicographic string comparison ("4" >= "10"
// is true) instead of a numeric one.
const getBestStreak = (row: { bestStreak?: number | null }) => Number(row.bestStreak ?? 0);
const getWins = (row: { wins?: number | null }) => Number(row.wins ?? 0);

export function topOneCutoffByStreak(rows: Array<{ bestStreak?: number | null }>): number {
  return topOneCutoffByMetric(rows, getBestStreak);
}

export function isTopOnePercentStreakEntry(rows: Array<{ bestStreak?: number | null }>, row: { bestStreak?: number | null }): boolean {
  return isTopOnePercentByMetric(rows, row, getBestStreak);
}

export function isTopOnePercentWinsEntry(rows: Array<{ wins?: number | null }>, row: { wins?: number | null }): boolean {
  return isTopOnePercentByMetric(rows, row, getWins);
}

export function streakPercentile<T extends { userId: string; bestStreak?: number | null }>(rows: T[], row: T): number {
  return percentileForMetric(rows, row, getBestStreak);
}

export function winsPercentile<T extends { userId: string; wins?: number | null }>(rows: T[], row: T): number {
  return percentileForMetric(rows, row, getWins);
}
