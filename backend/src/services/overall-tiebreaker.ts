import { isNflPlayoffContest } from './contest-status.js';

// An NFL playoffs contest asks one tiebreaker question for the whole contest:
// the combined points of every playoff game. It's stored in
// scoring_config.tiebreaker.prompt, with answers saved under week 0, locks at
// the contest's first kickoff, and orders players level on points in the final
// standings. Keep in sync with hasOverallTiebreaker in
// frontend/src/lib/format.ts.
export function hasOverallTiebreaker(contest: { type: string; scoringConfig: Record<string, unknown> | null }): boolean {
  const tiebreaker = contest.scoringConfig?.tiebreaker as { prompt?: unknown } | undefined;
  return isNflPlayoffContest({ type: contest.type, scoring_config: contest.scoringConfig }) && Boolean(tiebreaker?.prompt);
}

// The combined points of every finished game in the contest `contestId` names.
export function combinedPointsSql(contestId: string): string {
  return `(select coalesce(sum(coalesce(tg.home_score, 0) + coalesce(tg.away_score, 0)), 0)::int
             from games tg
            where tg.contest_id = ${contestId}
              and (tg.winner is not null or tg.status ~* 'final|complete'))`;
}

// How far an entry's points are nudged down for ranking: always less than one
// point, so it only separates players who are level. The closer the guess, the
// smaller the nudge; no guess ranks behind every guess. Zero until the contest
// is finished, and for every contest without an overall tiebreaker.
// `entry` and `contest` are the tables' aliases in the surrounding query.
export function tiebreakerNudgeSql(entry: string, contest: string): string {
  return `(case
    when ${contest}.type = 'PICKEM_NFL' and ${contest}.status = 'COMPLETE'
     and ${contest}.scoring_config->'nfl'->>'phase' = 'POSTSEASON'
     and coalesce(${contest}.scoring_config->'tiebreaker'->>'prompt', '') <> ''
    then coalesce(
      (select least(abs(tb.numeric_guess - ${combinedPointsSql(`${contest}.id`)}), 999999)
         from entry_tiebreakers tb
        where tb.entry_id = ${entry}.id and tb.week = 0 and tb.numeric_guess is not null),
      1000000) / 10000000.0
    else 0 end)::float8`;
}
