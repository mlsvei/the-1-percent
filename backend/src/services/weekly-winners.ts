import { query } from '../db.js';
import { isCanceledGameStatus } from './streak.js';

type WeekGame = {
  id: string;
  week: number | null;
  homeTeam: string;
  awayTeam: string;
  startTime: string;
  status: string;
  winner: string | null;
  homeScore: number | null;
  awayScore: number | null;
};

export type WeekEntry = {
  userId: string;
  displayName: string;
  points: number;
  tiebreakerGuess: number | null;
};

export type WeeklyWinners = {
  week: number;
  tiebreakerTotal: number | null;
  decidedByTiebreaker: boolean;
  winners: WeekEntry[];
};

// The game a tiebreaker question is about: the one whose two teams it names
// ("...game between the Texans and Packers"), else the last game listed. Keep
// in sync with tiebreakerGameFor in frontend/src/lib/format.ts.
export function tiebreakerGameFor<T extends { homeTeam: string; awayTeam: string; startTime: string }>(
  prompt: string | null | undefined,
  games: T[]
): T | null {
  if (games.length === 0) return null;
  const text = (prompt ?? '').toLowerCase();
  const nickname = (team: string) => team.trim().split(/\s+/).pop()!.toLowerCase();
  const named = games.filter((game) => text.includes(nickname(game.homeTeam)) && text.includes(nickname(game.awayTeam)));
  if (named.length === 1) return named[0];
  return [...games].sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime))[games.length - 1];
}

// Most points wins the week. If that's a tie, the closest tiebreaker answer
// wins it; people still level after that share the win.
export function pickWeeklyWinners(entries: WeekEntry[], tiebreakerTotal: number | null): { winners: WeekEntry[]; decidedByTiebreaker: boolean } {
  if (entries.length === 0) return { winners: [], decidedByTiebreaker: false };
  const topPoints = Math.max(...entries.map((entry) => entry.points));
  if (topPoints <= 0) return { winners: [], decidedByTiebreaker: false };
  const tied = entries.filter((entry) => entry.points === topPoints);
  if (tied.length === 1 || tiebreakerTotal == null) return { winners: tied, decidedByTiebreaker: false };

  const distance = (entry: WeekEntry) =>
    entry.tiebreakerGuess == null ? Number.POSITIVE_INFINITY : Math.abs(entry.tiebreakerGuess - tiebreakerTotal);
  const closest = Math.min(...tied.map(distance));
  const winners = tied.filter((entry) => distance(entry) === closest);
  return { winners, decidedByTiebreaker: winners.length < tied.length };
}

const FINAL_STATUS = /final|complete/i;

function isGameDecided(game: WeekGame): boolean {
  return game.winner != null || FINAL_STATUS.test(game.status) || isCanceledGameStatus(game.status);
}

// Every finished week of an NFL contest, latest first.
export async function getWeeklyWinners(contestId: string, tiebreakerPrompts: Record<string, unknown>): Promise<WeeklyWinners[]> {
  const [gamesResult, entriesResult] = await Promise.all([
    query<WeekGame>(
      `select id, week, home_team as "homeTeam", away_team as "awayTeam", start_time as "startTime", status, winner,
              home_score as "homeScore", away_score as "awayScore"
         from games where contest_id = $1 and week is not null`,
      [contestId]
    ),
    query<WeekEntry & { week: number }>(
      `select g.week, e.user_id as "userId", u.display_name as "displayName",
              sum(p.points_awarded)::int as points, max(tb.numeric_guess)::int as "tiebreakerGuess"
         from picks p
         join games g on g.id = p.game_id
         join entries e on e.id = p.entry_id
         join users u on u.id = e.user_id
         left join entry_tiebreakers tb on tb.entry_id = e.id and tb.week = g.week
        where e.contest_id = $1 and g.week is not null
        group by g.week, e.user_id, u.display_name
        order by u.display_name`,
      [contestId]
    )
  ]);

  const weeks = [...new Set(gamesResult.rows.map((game) => game.week as number))].sort((a, b) => b - a);
  const results: WeeklyWinners[] = [];

  for (const week of weeks) {
    const games = gamesResult.rows.filter((game) => game.week === week);
    if (!games.every(isGameDecided)) continue;

    const prompt = tiebreakerPrompts[String(week)];
    const game = typeof prompt === 'string' ? tiebreakerGameFor(prompt, games) : null;
    const tiebreakerTotal =
      game && FINAL_STATUS.test(game.status) && game.homeScore != null && game.awayScore != null ? game.homeScore + game.awayScore : null;

    const entries = entriesResult.rows
      .filter((row) => row.week === week)
      .map(({ userId, displayName, points, tiebreakerGuess }) => ({ userId, displayName, points, tiebreakerGuess }));
    const { winners, decidedByTiebreaker } = pickWeeklyWinners(entries, tiebreakerTotal);
    if (winners.length > 0) results.push({ week, tiebreakerTotal, decidedByTiebreaker, winners });
  }

  return results;
}
