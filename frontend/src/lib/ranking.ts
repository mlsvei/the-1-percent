import type { LeaderboardRow } from '../api';

export function leaderboardDisplayName(row: LeaderboardRow): string {
  return row.displayName;
}

export function rankFromPoints(rows: Array<{ totalPoints: number }>, index: number): number {
  if (index === 0) return 1;
  let rank = 1;
  for (let i = 1; i <= index; i += 1) {
    if (rows[i].totalPoints < rows[i - 1].totalPoints) {
      rank = i + 1;
    }
  }
  return rank;
}

export function rankFromTopOneCount(rows: Array<{ topOneCount: number }>, index: number): number {
  if (index === 0) return 1;
  let rank = 1;
  for (let i = 1; i <= index; i += 1) {
    if (rows[i].topOneCount < rows[i - 1].topOneCount) {
      rank = i + 1;
    }
  }
  return rank;
}

// Top 10% finishes break ties on Top 1% finishes, so two rows only share a
// rank when both counts match - otherwise the higher Top 10% count ranks first.
export function rankFromTopOneAndTopTenCount(rows: Array<{ topOneCount: number; topTenCount: number }>, index: number): number {
  if (index === 0) return 1;
  let rank = 1;
  for (let i = 1; i <= index; i += 1) {
    const prev = rows[i - 1];
    const curr = rows[i];
    if (curr.topOneCount < prev.topOneCount || (curr.topOneCount === prev.topOneCount && curr.topTenCount < prev.topTenCount)) {
      rank = i + 1;
    }
  }
  return rank;
}

export function rankForUserByPoints(rows: Array<{ userId: string; totalPoints: number }>, rowUserId: string): number | null {
  const index = rows.findIndex((row) => row.userId.trim().toLowerCase() === rowUserId.trim().toLowerCase());
  if (index < 0) return null;
  return rankFromPoints(rows, index);
}

export function percentileFromRank(totalEntries: number, rank: number): number {
  if (totalEntries <= 1) return 100;
  const percentile = ((totalEntries - rank) / (totalEntries - 1)) * 100;
  return Math.max(0, Math.min(100, percentile));
}

export function topOneCutoffPoints(rows: Array<{ totalPoints: number }>): number {
  if (rows.length === 0) return Number.POSITIVE_INFINITY;
  const topCount = Math.max(1, Math.ceil(rows.length * 0.01));
  return rows[Math.min(rows.length - 1, topCount - 1)].totalPoints;
}

export function isTopOnePercentEntry(rows: Array<{ totalPoints: number }>, row: { totalPoints: number }): boolean {
  const cutoff = topOneCutoffPoints(rows);
  return row.totalPoints >= cutoff;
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
  if (rows.length === 0) return Number.POSITIVE_INFINITY;
  const topCount = Math.max(1, Math.ceil(rows.length * 0.01));
  const sorted = rows.map(getValue).sort((a, b) => b - a);
  return sorted[Math.min(rows.length - 1, topCount - 1)];
}

export function isTopOnePercentByMetric<T>(rows: T[], row: T, getValue: (row: T) => number): boolean {
  return getValue(row) >= topOneCutoffByMetric(rows, getValue);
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
