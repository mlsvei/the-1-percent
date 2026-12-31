import { randomUUID } from 'node:crypto';
import { pool, query } from '../db.js';
import { gradeOpenStreakProps, isPermanentlyVoidGameStatus } from './streak.js';

type ContestRow = {
  id: string;
  type: 'PICKEM_NFL' | 'PICKEM_NBA' | 'PICKEM_NHL' | 'BRACKET_NCAAM' | 'STREAK';
  scoring_config: Record<string, unknown>;
};

type PickRow = {
  id: string;
  entry_id: string;
  game_id: string;
  picked_winner: string;
  confidence_points: number | null;
  points_awarded: number;
  winner: string | null;
};

type BracketPickRow = {
  id: string;
  entry_id: string;
  game_slot: string;
  picked_team: string;
  round: number;
  points_awarded: number;
  winner: string | null;
};

type EntryRow = {
  id: string;
  user_id: string;
  total_points: number;
  submitted_at: string | null;
};

function readPickemBasePoints(scoringConfig: Record<string, unknown>): number {
  const raw = (scoringConfig.pickem as { basePoints?: number } | undefined)?.basePoints;
  return typeof raw === 'number' && raw > 0 ? Math.floor(raw) : 1;
}

function readPickemUseConfidence(scoringConfig: Record<string, unknown>): boolean {
  const raw = (scoringConfig.pickem as { useConfidence?: boolean } | undefined)?.useConfidence;
  return raw === true;
}

function readBracketRoundPoints(scoringConfig: Record<string, unknown>): Record<number, number> {
  const defaults: Record<number, number> = { 1: 1, 2: 2, 3: 4, 4: 8, 5: 16, 6: 32 };
  const raw = (scoringConfig.bracket as { roundPoints?: Record<string, number> } | undefined)?.roundPoints;
  if (!raw || typeof raw !== 'object') {
    return defaults;
  }

  const parsed: Record<number, number> = { ...defaults };
  for (const [k, v] of Object.entries(raw)) {
    const round = Number(k);
    if (Number.isInteger(round) && typeof v === 'number' && v > 0) {
      parsed[round] = Math.floor(v);
    }
  }
  return parsed;
}

async function getContestsForGrading(contestId?: string): Promise<ContestRow[]> {
  if (contestId) {
    const result = await query<ContestRow>(
      `select id, type, scoring_config
       from contests
       where id = $1`,
      [contestId]
    );
    return result.rows;
  }

  const result = await query<ContestRow>(
    `select id, type, scoring_config
     from contests
     where status in ('OPEN', 'LOCKED', 'COMPLETE')`
  );
  return result.rows;
}

async function recalcPickemForContest(contest: ContestRow): Promise<Map<string, number>> {
  const picksResult = await query<PickRow>(
    `select p.id, p.entry_id, p.game_id, p.picked_winner, p.confidence_points, p.points_awarded, g.winner
     from picks p
     join entries e on e.id = p.entry_id
     join games g on g.id = p.game_id
     where e.contest_id = $1`,
    [contest.id]
  );

  const basePoints = readPickemBasePoints(contest.scoring_config);
  const useConfidence = readPickemUseConfidence(contest.scoring_config);
  const entryPointTotals = new Map<string, number>();

  const client = await pool.connect();
  try {
    await client.query('begin');

    for (const pick of picksResult.rows) {
      let isCorrect: boolean | null = null;
      let nextPoints = 0;

      if (pick.winner) {
        isCorrect = pick.picked_winner === pick.winner;
        if (isCorrect) {
          nextPoints = useConfidence ? (pick.confidence_points ?? basePoints) : basePoints;
        }
      }

      await client.query(
        `update picks
         set is_correct = $1,
             points_awarded = $2
         where id = $3`,
        [isCorrect, nextPoints, pick.id]
      );

      entryPointTotals.set(pick.entry_id, (entryPointTotals.get(pick.entry_id) ?? 0) + nextPoints);
    }

    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }

  return entryPointTotals;
}

async function recalcBracketForContest(contest: ContestRow): Promise<Map<string, number>> {
  const bracketResult = await query<BracketPickRow>(
    `select bp.id, bp.entry_id, bp.game_slot, bp.picked_team, bp.round, bp.points_awarded, g.winner
     from bracket_picks bp
     join entries e on e.id = bp.entry_id
     left join games g on g.contest_id = e.contest_id and g.provider_game_id = bp.game_slot
     where e.contest_id = $1`,
    [contest.id]
  );

  const roundPoints = readBracketRoundPoints(contest.scoring_config);
  const entryPointTotals = new Map<string, number>();

  const client = await pool.connect();
  try {
    await client.query('begin');

    for (const pick of bracketResult.rows) {
      let isCorrect: boolean | null = null;
      let nextPoints = 0;

      if (pick.winner) {
        isCorrect = pick.picked_team === pick.winner;
        if (isCorrect) {
          nextPoints = roundPoints[pick.round] ?? 0;
        }
      }

      await client.query(
        `update bracket_picks
         set is_correct = $1,
             points_awarded = $2
         where id = $3`,
        [isCorrect, nextPoints, pick.id]
      );

      entryPointTotals.set(pick.entry_id, (entryPointTotals.get(pick.entry_id) ?? 0) + nextPoints);
    }

    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }

  return entryPointTotals;
}

async function refreshLeaderboardSnapshots(contestId: string): Promise<void> {
  const globalRows = await query<{ userId: string; displayName: string; totalPoints: number; submittedAt: string | null }>(
    `select e.user_id as "userId", u.display_name as "displayName", e.total_points as "totalPoints", e.submitted_at as "submittedAt"
     from entries e
     join users u on u.id = e.user_id
     where e.contest_id = $1
     order by e.total_points desc, e.submitted_at asc nulls last`,
    [contestId]
  );

  await query('delete from leaderboard_snapshots where contest_id = $1 and group_id is null', [contestId]);
  await query(
    `insert into leaderboard_snapshots (id, contest_id, group_id, payload)
     values ($1, $2, null, $3::jsonb)`,
    [
      randomUUID(),
      contestId,
      JSON.stringify({ type: 'CONTEST', contestId, generatedAt: new Date().toISOString(), rows: globalRows.rows })
    ]
  );

  const groups = await query<{ group_id: string }>('select group_id from group_contests where contest_id = $1', [contestId]);

  for (const group of groups.rows) {
    const groupRows = await query<{
      userId: string;
      displayName: string;
      totalPoints: number;
      submittedAt: string | null;
    }>(
      `select e.user_id as "userId", u.display_name as "displayName", e.total_points as "totalPoints", e.submitted_at as "submittedAt"
       from entries e
       join users u on u.id = e.user_id
       join group_members gm on gm.user_id = e.user_id
       where e.contest_id = $1 and gm.group_id = $2
       order by e.total_points desc, e.submitted_at asc nulls last`,
      [contestId, group.group_id]
    );

    await query('delete from leaderboard_snapshots where contest_id = $1 and group_id = $2', [contestId, group.group_id]);
    await query(
      `insert into leaderboard_snapshots (id, contest_id, group_id, payload)
       values ($1, $2, $3, $4::jsonb)`,
      [
        randomUUID(),
        contestId,
        group.group_id,
        JSON.stringify({
          type: 'GROUP',
          contestId,
          groupId: group.group_id,
          generatedAt: new Date().toISOString(),
          rows: groupRows.rows
        })
      ]
    );
  }
}

async function applyEntryTotalsAndEmitEvents(args: {
  contestId: string;
  entryTotals: Map<string, number>;
  source: string;
}): Promise<number> {
  const entries = await query<EntryRow>('select id, user_id, total_points, submitted_at from entries where contest_id = $1', [
    args.contestId
  ]);

  const client = await pool.connect();
  let changeCount = 0;

  try {
    await client.query('begin');

    for (const entry of entries.rows) {
      const nextTotal = args.entryTotals.get(entry.id) ?? 0;
      const delta = nextTotal - entry.total_points;

      if (delta !== 0) {
        changeCount += 1;

        await client.query(
          `insert into score_events (id, contest_id, entry_id, source, event_type, delta, metadata)
           values ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
          [
            randomUUID(),
            args.contestId,
            entry.id,
            args.source,
            'RECALC',
            delta,
            JSON.stringify({ previousTotal: entry.total_points, nextTotal })
          ]
        );
      }

      await client.query('update entries set total_points = $1 where id = $2', [nextTotal, entry.id]);
    }

    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }

  return changeCount;
}

async function gradeStreakContest(contest: ContestRow): Promise<{ contestId: string; changedEntries: number }> {
  await gradeOpenStreakProps(contest.id);

  const resolvable = await query<{
    pickId: string;
    entryId: string;
    pickedWinner: string;
    propId: string | null;
    winner: string | null;
    gameStatus: string;
    sport: string;
    favoriteTeam: string | null;
    propStatus: string | null;
    propResultKey: string | null;
    currentStreak: number;
    bestStreak: number;
  }>(
    `select sp.id as "pickId", sp.entry_id as "entryId", sp.picked_winner as "pickedWinner", sp.prop_id as "propId",
            g.winner, g.status as "gameStatus", g.sport, g.favorite_team as "favoriteTeam", p.status as "propStatus", p.result_key as "propResultKey",
            e.current_streak as "currentStreak", e.best_streak as "bestStreak"
       from streak_picks sp
       join games g on g.id = sp.game_id
       join entries e on e.id = sp.entry_id
       left join streak_props p on p.id = sp.prop_id
      where sp.status = 'ACTIVE'
        and e.contest_id = $1
        and (
          (sp.prop_id is null and g.winner is not null)
          or (
            sp.prop_id is null and g.winner is null
            and (g.status ilike '%final%' or g.status ilike 'FT%' or g.status ilike '%postpon%' or g.status ilike '%cancel%' or g.status ilike '%abandon%')
          )
          or (sp.prop_id is not null and p.status in ('GRADED','VOID'))
        )`,
    [contest.id]
  );

  let changedEntries = 0;
  for (const row of resolvable.rows) {
    if (row.propStatus === 'VOID') {
      // Not the user's fault a prop never resolved - void the pick without
      // touching their streak so they simply get a fresh active-pick slot.
      // Distinct from a user-initiated FORFEITED pick, which always counts
      // as a loss regardless of how the game actually turns out.
      await query("update streak_picks set status = 'VOIDED', resolved_at = now() where id = $1", [row.pickId]);
      changedEntries += 1;
      continue;
    }

    const isSoccerDraw = row.sport === 'SOCCER' && Boolean(row.favoriteTeam) && !isPermanentlyVoidGameStatus(row.gameStatus);
    if (!row.propId && row.winner == null && !isSoccerDraw) {
      // A true push - the game finished with no winner (a tie, or a soccer
      // draw with no known favorite to apply the win/loss rule to), or it
      // was postponed/canceled and will never finish. Not the user's fault
      // either way, so void without touching the streak rather than leaving
      // the pick stuck ACTIVE forever.
      await query("update streak_picks set status = 'VOIDED', resolved_at = now() where id = $1", [row.pickId]);
      changedEntries += 1;
      continue;
    }

    let won: boolean;
    if (row.propId) {
      won = row.pickedWinner === row.propResultKey;
    } else if (row.winner == null && isSoccerDraw) {
      // Soccer draw: the favorite needed an outright win (so this is a loss
      // for a favorite pick), while the underdog survives a tie (a win).
      won = row.pickedWinner !== row.favoriteTeam;
    } else {
      won = row.pickedWinner === row.winner;
    }
    const nextCurrent = won ? row.currentStreak + 1 : 0;
    const nextBest = Math.max(row.bestStreak, nextCurrent);

    await query('update streak_picks set status = $1, resolved_at = now() where id = $2', [won ? 'WON' : 'LOST', row.pickId]);
    await query('update entries set current_streak = $1, best_streak = $2 where id = $3', [nextCurrent, nextBest, row.entryId]);
    changedEntries += 1;
  }

  return { contestId: contest.id, changedEntries };
}

// Normal grading only touches ACTIVE picks, so an admin correction has to
// re-score already-resolved picks and replay each affected entry's streak.
// Forfeits stay losses regardless of the corrected result.
export async function regradeStreakPicks(
  target: { propId: string } | { gameId: string },
  resultKey: string | null
): Promise<void> {
  const [condition, targetId] =
    'propId' in target ? ['prop_id = $1', target.propId] : ['prop_id is null and game_id = $1', target.gameId];

  const client = await pool.connect();
  try {
    await client.query('begin');

    const affected = await client.query<{ entryId: string }>(
      `update streak_picks
          set status = case when $2::text is null then 'VOIDED' when picked_winner = $2::text then 'WON' else 'LOST' end,
              resolved_at = coalesce(resolved_at, now())
        where ${condition} and status <> 'FORFEITED'
        returning entry_id as "entryId"`,
      [targetId, resultKey]
    );

    for (const entryId of new Set(affected.rows.map((row) => row.entryId))) {
      const picks = await client.query<{ id: string; status: string }>(
        'select id, status from streak_picks where entry_id = $1 order by created_at, id',
        [entryId]
      );

      let current = 0;
      let best = 0;
      for (const pick of picks.rows) {
        await client.query('update streak_picks set streak_before = $1 where id = $2', [current, pick.id]);
        if (pick.status === 'WON') {
          current += 1;
          best = Math.max(best, current);
        } else if (pick.status === 'LOST' || pick.status === 'FORFEITED') {
          current = 0;
        }
      }

      await client.query('update entries set current_streak = $1, best_streak = $2 where id = $3', [current, best, entryId]);
    }

    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

export async function gradeContest(contestId: string, source = 'INGEST'): Promise<{ contestId: string; changedEntries: number }> {
  const contests = await getContestsForGrading(contestId);
  const contest = contests[0];
  if (!contest) {
    throw new Error(`Contest not found: ${contestId}`);
  }

  if (contest.type === 'STREAK') {
    return gradeStreakContest(contest);
  }

  const pickemTotals = await recalcPickemForContest(contest);
  const bracketTotals = await recalcBracketForContest(contest);
  const mergedTotals = new Map<string, number>();

  for (const [entryId, points] of pickemTotals.entries()) {
    mergedTotals.set(entryId, (mergedTotals.get(entryId) ?? 0) + points);
  }
  for (const [entryId, points] of bracketTotals.entries()) {
    mergedTotals.set(entryId, (mergedTotals.get(entryId) ?? 0) + points);
  }

  const changedEntries = await applyEntryTotalsAndEmitEvents({ contestId: contest.id, entryTotals: mergedTotals, source });
  await refreshLeaderboardSnapshots(contest.id);

  return { contestId: contest.id, changedEntries };
}

export async function gradeContests(args: {
  contestIds?: string[];
  source?: string;
}): Promise<Array<{ contestId: string; changedEntries: number }>> {
  const source = args.source ?? 'INGEST';
  const contests = args.contestIds?.length
    ? await Promise.all(args.contestIds.map((contestId) => getContestsForGrading(contestId))).then((rows) => rows.flat())
    : await getContestsForGrading();

  const uniqueIds = [...new Set(contests.map((contest) => contest.id))];
  const results: Array<{ contestId: string; changedEntries: number }> = [];

  for (const contestId of uniqueIds) {
    results.push(await gradeContest(contestId, source));
  }

  return results;
}
