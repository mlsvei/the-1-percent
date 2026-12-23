import { randomUUID } from 'node:crypto';
import { pool, query } from '../db.js';
import { ensureStreakSchema, generateAutoPropsForContest } from './streak.js';
import {
  fetchCbbGamesByDate,
  fetchCfbGamesByDate,
  fetchMlbGamesByDate,
  fetchNbaGamesByDate,
  fetchNflCurrentWeekFromEspn,
  fetchNflSchedules,
  fetchNflWeekFromEspn,
  fetchNhlGamesByDate,
  fetchSoccerGamesByDate,
  fetchWnbaGamesByDate,
  normalizeCbbGame,
  normalizeCfbGame,
  normalizeMlbGame,
  normalizeNbaGame,
  normalizeNflSchedule,
  normalizeNhlGame,
  normalizeSoccerGame,
  normalizeWnbaGame,
  type NormalizedGame
} from '../integrations/sportsdataio.js';

type ContestRow = {
  id: string;
  name: string;
  type: 'PICKEM_NFL' | 'PICKEM_NBA' | 'PICKEM_NHL' | 'BRACKET_NCAAM' | 'STREAK';
  season: number;
  starts_at: string;
  status: 'OPEN' | 'LOCKED' | 'DRAFT' | 'COMPLETE';
  scoring_config: Record<string, unknown> | null;
};

export type SyncContestResult = {
  contestId: string;
  contestName: string;
  syncedGames: number;
  changedGameIds: string[];
};

export class SuspiciousGameGrowthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SuspiciousGameGrowthError';
  }
}

// If a sync would grow a contest's game list by more than this many games AND by more
// than 3x its current size in a single pass, something is almost certainly wrong (e.g. a
// date-range filter failing to apply, or a provider feed returning a full season instead
// of the expected slate) - skip it rather than silently bloating the contest.
const SUSPICIOUS_GAME_GROWTH_ABSOLUTE = 20;
const SUSPICIOUS_GAME_GROWTH_MULTIPLE = 3;

let lastIngestWarnings: string[] = [];

export function getLastIngestWarnings(): string[] {
  return lastIngestWarnings;
}

type ConferenceChampionSlot = {
  conference: string;
  slot: string;
  teams: string[];
};

const CONFERENCE_CHAMPION_SLOTS: ConferenceChampionSlot[] = [
  { conference: 'America East', slot: 'CONF_AE', teams: ['Albany', 'Binghamton', 'Bryant', 'Maine', 'NJIT', 'UMass Lowell', 'New Hampshire', 'UMBC', 'Vermont'] },
  { conference: 'American Athletic', slot: 'CONF_AAC', teams: ['Charlotte', 'East Carolina', 'Florida Atlantic', 'Memphis', 'North Texas', 'Rice', 'South Florida', 'Temple', 'Tulane', 'Tulsa', 'UAB', 'UTSA'] },
  { conference: 'Atlantic 10', slot: 'CONF_A10', teams: ['Davidson', 'Dayton', 'Duquesne', 'Fordham', 'George Mason', 'George Washington', 'La Salle', 'Loyola Chicago', 'Massachusetts', "Saint Joseph's", 'Saint Louis', 'St. Bonaventure', 'Rhode Island', 'Richmond', 'VCU'] },
  { conference: 'ACC', slot: 'CONF_ACC', teams: ['Boston College', 'California', 'Clemson', 'Duke', 'Florida State', 'Georgia Tech', 'Louisville', 'Miami (FL)', 'NC State', 'North Carolina', 'Notre Dame', 'Pittsburgh', 'SMU', 'Stanford', 'Syracuse', 'Virginia', 'Virginia Tech', 'Wake Forest'] },
  { conference: 'ASUN', slot: 'CONF_ASUN', teams: ['Austin Peay', 'Bellarmine', 'Central Arkansas', 'Eastern Kentucky', 'Florida Gulf Coast', 'Jacksonville', 'Jacksonville State', 'Kennesaw State', 'Lipscomb', 'North Alabama', 'North Florida', 'Queens', 'Stetson', 'West Georgia'] },
  { conference: 'Big 12', slot: 'CONF_B12', teams: ['Arizona', 'Arizona State', 'Baylor', 'BYU', 'Cincinnati', 'Colorado', 'Houston', 'Iowa State', 'Kansas', 'Kansas State', 'Oklahoma State', 'TCU', 'Texas Tech', 'UCF', 'Utah', 'West Virginia'] },
  { conference: 'Big East', slot: 'CONF_BE', teams: ['Butler', 'Creighton', 'DePaul', 'Georgetown', 'Marquette', 'Providence', "St. John's", 'Seton Hall', 'UConn', 'Villanova', 'Xavier'] },
  { conference: 'Big Sky', slot: 'CONF_BSKY', teams: ['Eastern Washington', 'Idaho', 'Idaho State', 'Montana', 'Montana State', 'Northern Arizona', 'Northern Colorado', 'Portland State', 'Sacramento State', 'Weber State'] },
  { conference: 'Big South', slot: 'CONF_BSOUTH', teams: ['Charleston Southern', 'Gardner-Webb', 'High Point', 'Longwood', 'Presbyterian', 'Radford', 'South Carolina Upstate', 'UNC Asheville', 'Winthrop'] },
  { conference: 'Big Ten', slot: 'CONF_B10', teams: ['Illinois', 'Indiana', 'Iowa', 'Maryland', 'Michigan', 'Michigan State', 'Minnesota', 'Nebraska', 'Northwestern', 'Ohio State', 'Oregon', 'Penn State', 'Purdue', 'Rutgers', 'UCLA', 'USC', 'Washington', 'Wisconsin'] },
  { conference: 'Big West', slot: 'CONF_BWEST', teams: ['Cal Poly', 'CSUN', 'Hawaii', 'Long Beach State', 'UC Davis', 'UC Irvine', 'UC Riverside', 'UC San Diego', 'UC Santa Barbara'] },
  { conference: 'CAA', slot: 'CONF_CAA', teams: ['Campbell', 'Charleston', 'Delaware', 'Drexel', 'Elon', 'Hampton', 'Hofstra', 'Monmouth', 'UNC Wilmington', 'Northeastern', 'Stony Brook', 'Towson'] },
  { conference: 'Conference USA', slot: 'CONF_CUSA', teams: ['FIU', 'Jacksonville State', 'Kennesaw State', 'Liberty', 'Louisiana Tech', 'Middle Tennessee', 'New Mexico State', 'Sam Houston', 'UTEP', 'Western Kentucky'] },
  { conference: 'Horizon League', slot: 'CONF_HORIZON', teams: ['Cleveland State', 'Detroit Mercy', 'Green Bay', 'IU Indianapolis', 'Milwaukee', 'Northern Kentucky', 'Oakland', 'Purdue Fort Wayne', 'Robert Morris', 'Wright State', 'Youngstown State'] },
  { conference: 'Ivy League', slot: 'CONF_IVY', teams: ['Brown', 'Columbia', 'Cornell', 'Dartmouth', 'Harvard', 'Penn', 'Princeton', 'Yale'] },
  { conference: 'MAAC', slot: 'CONF_MAAC', teams: ['Canisius', 'Fairfield', 'Iona', 'Manhattan', 'Marist', 'Merrimack', "Mount St. Mary's", 'Niagara', 'Quinnipiac', "Saint Peter's", 'Siena'] },
  { conference: 'MAC', slot: 'CONF_MAC', teams: ['Akron', 'Ball State', 'Bowling Green', 'Buffalo', 'Central Michigan', 'Eastern Michigan', 'Kent State', 'Miami (OH)', 'Northern Illinois', 'Ohio', 'Toledo', 'Western Michigan'] },
  { conference: 'MEAC', slot: 'CONF_MEAC', teams: ['Coppin State', 'Delaware State', 'Howard', 'Maryland Eastern Shore', 'Morgan State', 'Norfolk State', 'North Carolina Central', 'South Carolina State'] },
  { conference: 'Missouri Valley', slot: 'CONF_MVC', teams: ['Belmont', 'Bradley', 'Drake', 'Evansville', 'Illinois State', 'Indiana State', 'Murray State', 'Northern Iowa', 'Southern Illinois', 'UIC', 'Valparaiso'] },
  { conference: 'Mountain West', slot: 'CONF_MW', teams: ['Air Force', 'Boise State', 'Colorado State', 'Fresno State', 'Nevada', 'New Mexico', 'San Diego State', 'San Jose State', 'UNLV', 'Utah State', 'Wyoming'] },
  { conference: 'NEC', slot: 'CONF_NEC', teams: ['Central Connecticut', 'Chicago State', 'Fairleigh Dickinson', 'Le Moyne', 'LIU', 'Mercyhurst', 'Sacred Heart', 'Saint Francis', 'Stonehill', 'Wagner'] },
  { conference: 'OVC', slot: 'CONF_OVC', teams: ['Eastern Illinois', 'Little Rock', 'Lindenwood', 'Morehead State', 'SIUE', 'Southeast Missouri State', 'Southern Indiana', 'Tennessee State', 'Tennessee Tech', 'UT Martin', 'Western Illinois'] },
  { conference: 'Patriot League', slot: 'CONF_PAT', teams: ['American', 'Army', 'Boston University', 'Bucknell', 'Colgate', 'Holy Cross', 'Lafayette', 'Lehigh', 'Loyola Maryland', 'Navy'] },
  { conference: 'SEC', slot: 'CONF_SEC', teams: ['Alabama', 'Arkansas', 'Auburn', 'Florida', 'Georgia', 'Kentucky', 'LSU', 'Mississippi State', 'Missouri', 'Oklahoma', 'Ole Miss', 'South Carolina', 'Tennessee', 'Texas', 'Texas A&M', 'Vanderbilt'] },
  { conference: 'SoCon', slot: 'CONF_SOCON', teams: ['Chattanooga', 'The Citadel', 'ETSU', 'Furman', 'Mercer', 'Samford', 'UNC Greensboro', 'VMI', 'Western Carolina', 'Wofford'] },
  { conference: 'Southland', slot: 'CONF_SLAND', teams: ['Houston Christian', 'Incarnate Word', 'Lamar', 'McNeese', 'New Orleans', 'Nicholls', 'Northwestern State', 'Southeastern Louisiana', 'Stephen F. Austin', 'Texas A&M-Corpus Christi', 'UT Rio Grande Valley'] },
  { conference: 'SWAC', slot: 'CONF_SWAC', teams: ['Alabama A&M', 'Alabama State', 'Alcorn State', 'Arkansas-Pine Bluff', 'Bethune-Cookman', 'Florida A&M', 'Grambling', 'Jackson State', 'Mississippi Valley State', 'Prairie View A&M', 'Southern', 'Texas Southern'] },
  { conference: 'Summit League', slot: 'CONF_SUMMIT', teams: ['Denver', 'Kansas City', 'North Dakota', 'North Dakota State', 'Omaha', 'Oral Roberts', 'South Dakota', 'South Dakota State', 'St. Thomas'] },
  { conference: 'Sun Belt', slot: 'CONF_SUN', teams: ['App State', 'Arkansas State', 'Coastal Carolina', 'Georgia Southern', 'Georgia State', 'James Madison', 'Louisiana', 'Louisiana-Monroe', 'Marshall', 'Old Dominion', 'South Alabama', 'Southern Miss', 'Texas State', 'Troy'] },
  { conference: 'WCC', slot: 'CONF_WCC', teams: ['Gonzaga', 'Loyola Marymount', 'Pacific', 'Pepperdine', 'Portland', "Saint Mary's", 'San Diego', 'San Francisco', 'Santa Clara', 'Washington State', 'Oregon State'] },
  { conference: 'WAC', slot: 'CONF_WAC', teams: ['Abilene Christian', 'California Baptist', 'Grand Canyon', 'Seattle U', 'Southern Utah', 'Tarleton State', 'UT Arlington', 'Utah Tech'] }
];

const CBB_TEAM_ALIASES: Record<string, string[]> = {
  "Saint Joseph's": ['Saint Josephs', 'St Josephs', "St. Joseph's", "St Joseph's"],
  'Saint Louis': ['St Louis', 'St. Louis'],
  'St. Bonaventure': ['St Bonaventure', 'Saint Bonaventure'],
  "St. John's": ['St Johns', 'Saint Johns', 'St. Johns'],
  'UConn': ['Connecticut'],
  'UIC': ['Illinois Chicago'],
  'SIUE': ['SIU Edwardsville', 'Southern Illinois Edwardsville', 'Southern Illinois-Edwardsville'],
  'UT Martin': ['Tennessee Martin', 'Tennessee-Martin'],
  'Florida Gulf Coast': ['FGCU'],
  'South Carolina Upstate': ['USC Upstate'],
  'IU Indianapolis': ['IUPUI', 'IU Indy'],
  "Mount St. Mary's": ["Mount Saint Mary's", 'Mt St Marys', 'Mount St Marys'],
  "Saint Peter's": ['Saint Peters', 'St Peters', "St. Peter's"],
  'App State': ['Appalachian State'],
  'Louisiana-Monroe': ['ULM'],
  'Southern Miss': ['Southern Mississippi'],
  "Saint Mary's": ["Saint Mary's (CA)", 'Saint Marys', 'Saint Marys CA', "St. Mary's", 'St Marys'],
  'Little Rock': ['Arkansas Little Rock', 'Arkansas-Little Rock', 'UALR'],
  'UT Rio Grande Valley': ['UTRGV'],
  'Texas A&M-Corpus Christi': ['Texas A&M Corpus Christi', 'TAMU CC', 'TAMU-CC'],
  'Kansas City': ['UMKC'],
  'Omaha': ['Nebraska Omaha', 'Nebraska-Omaha'],
  'Miami (FL)': ['Miami'],
  'Miami (OH)': ['Miami Ohio', 'Miami (Ohio)']
};

function normalizeTeamKey(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[.'’]/g, '')
    .replace(/[()/-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function buildConferenceTeamMatcher(teams: string[]): Map<string, string> {
  const matcher = new Map<string, string>();

  for (const team of teams) {
    const variants = new Set<string>([team]);
    for (const alias of CBB_TEAM_ALIASES[team] ?? []) variants.add(alias);

    const stripped = team.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
    if (stripped && stripped !== team) variants.add(stripped);

    for (const variant of variants) {
      const key = normalizeTeamKey(variant);
      if (!matcher.has(key)) matcher.set(key, team);
    }
  }

  return matcher;
}

export async function getContestsForIngest(contestId?: string): Promise<ContestRow[]> {
  if (contestId) {
    const result = await query<ContestRow>(
      `select id, name, type, season, starts_at, status, scoring_config
       from contests
       where id = $1`,
      [contestId]
    );
    return result.rows;
  }

  const result = await query<ContestRow>(
    `select id, name, type, season, starts_at, status, scoring_config
     from contests
     where status in ('OPEN', 'LOCKED')`
  );
  return result.rows;
}

function eachDateIso(startDate: string, endDate: string): string[] {
  const dates: string[] = [];
  const start = new Date(`${startDate}T00:00:00.000Z`);
  const end = new Date(`${endDate}T00:00:00.000Z`);

  for (let d = start; d <= end; d = new Date(d.getTime() + 24 * 60 * 60 * 1000)) {
    dates.push(d.toISOString().slice(0, 10));
  }

  return dates;
}

function inferWinner(status: string, game: NormalizedGame): string | null {
  const normalized = status.trim().toLowerCase();
  const isFinal =
    normalized.includes('final') ||
    normalized === 'off' ||
    normalized.startsWith('f/') ||
    normalized.startsWith('f ') ||
    normalized.includes('complete') ||
    normalized.startsWith('ft'); // soccer's "Full Time" status, including extra-time/penalties variants like "FT-Pens"

  if (!isFinal) {
    return null;
  }

  return game.winner;
}
function matchConferenceTeam(matcher: Map<string, string>, rawTeam: string): string | null {
  return matcher.get(normalizeTeamKey(rawTeam)) ?? null;
}

async function syncConferenceChampionsContest(contest: ContestRow): Promise<{ syncedGames: number; changedGameIds: string[] }> {
  const existing = await query<{
    id: string;
    provider_game_id: string;
    home_team: string;
    away_team: string;
    start_time: string;
    status: string;
    winner: string | null;
  }>(
    `select id, provider_game_id, home_team, away_team, start_time, status, winner
     from games
     where contest_id = $1
     order by provider_game_id`,
    [contest.id]
  );

  if (existing.rows.length === 0) return { syncedGames: 0, changedGameIds: [] };

  const bySlot = new Map(existing.rows.map((row) => [row.provider_game_id, row]));
  const changedGameIds = new Set<string>();
  const startDate = new Date(contest.starts_at);
  const endDate = new Date(startDate.getTime() + 16 * 24 * 60 * 60 * 1000);
  const today = new Date();
  const toDate = endDate < today ? endDate : today;
  const dates = eachDateIso(startDate.toISOString().slice(0, 10), toDate.toISOString().slice(0, 10));

  const sourceGames: NormalizedGame[] = [];
  for (const date of dates) {
    try {
      const daily = await fetchCbbGamesByDate(date);
      for (const game of daily) {
        sourceGames.push(normalizeCbbGame(game));
      }
    } catch (error) {
      console.warn('[game-ingest] conference feed unavailable for', date, error);
    }
  }

  let updated = 0;

  for (const conference of CONFERENCE_CHAMPION_SLOTS) {
    const slot = bySlot.get(conference.slot);
    if (!slot) continue;

    const matcher = buildConferenceTeamMatcher(conference.teams);
    const conferenceGames = sourceGames
      .map((game) => {
        const awayTeam = matchConferenceTeam(matcher, game.awayTeam);
        const homeTeam = matchConferenceTeam(matcher, game.homeTeam);
        if (!awayTeam || !homeTeam) return null;
        return {
          ...game,
          awayTeam,
          homeTeam,
          winner: game.winner ? matchConferenceTeam(matcher, game.winner) ?? game.winner : null
        };
      })
      .filter((game): game is NormalizedGame => game !== null)
      .sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime());

    if (conferenceGames.length === 0) continue;

    const finalGames = conferenceGames.filter((game) => inferWinner(game.status, game));
    if (finalGames.length === 0) continue;

    const latestFinal = finalGames[finalGames.length - 1];
    const latestFinalTime = new Date(latestFinal.startTime).getTime();
    const hasLaterPendingGame = conferenceGames.some(
      (game) => new Date(game.startTime).getTime() > latestFinalTime && inferWinner(game.status, game) === null
    );
    if (hasLaterPendingGame) continue;

    const winner = inferWinner(latestFinal.status, latestFinal);
    if (!winner) continue;

    const nextStatus = 'Final';
    const nextStartTime = latestFinal.startTime;
    if (slot.winner === winner && slot.status === nextStatus && slot.start_time === nextStartTime) {
      continue;
    }

    await query(
      `update games
       set away_team = $2,
           home_team = $3,
           start_time = $4,
           status = $5,
           home_score = $6,
           away_score = $7,
           winner = $8
       where id = $1 and not result_overridden`,
      [
        slot.id,
        latestFinal.awayTeam,
        latestFinal.homeTeam,
        latestFinal.startTime,
        nextStatus,
        latestFinal.homeScore,
        latestFinal.awayScore,
        winner
      ]
    );

    updated += 1;
    changedGameIds.add(slot.provider_game_id);
  }

  return { syncedGames: updated, changedGameIds: [...changedGameIds] };
}

function canonicalizeSoccerTeam(name: string): string {
  const normalized = name.trim();
  if (normalized === 'Atlético Madrid') return 'Atletico Madrid';
  if (normalized === 'Bodø/Glimt') return 'Bodo/Glimt';
  if (normalized === 'FC Barcelona') return 'Barcelona';
  if (normalized === 'PSG') return 'Paris Saint-Germain';
  return normalized;
}

function isPlaceholderTeam(name: string): boolean {
  const n = name.trim().toLowerCase();
  return n.startsWith('winner ') || n.startsWith('loser ');
}

function isUnknownTeamName(name: string): boolean {
  const n = name.trim().toLowerCase();
  return n === 'tbd' || n === 'unknown home' || n === 'unknown away';
}

const STREAK_EARLIEST_MINUTE = 9 * 60; // 9:00 AM ET
const STREAK_LATEST_MINUTE = 22 * 60 + 30; // 10:30 PM ET

// Keeps the Streak slate within a sensible pick window (9am-10:30pm ET) -
// an overnight or pre-dawn game wouldn't realistically be pickable by most
// users anyway.
function isWithinStreakTimeWindow(iso: string): boolean {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hour: 'numeric',
    minute: 'numeric',
    hour12: false
  }).formatToParts(new Date(iso));
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0') % 24;
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  const totalMinutes = hour * 60 + minute;
  return totalMinutes >= STREAK_EARLIEST_MINUTE && totalMinutes <= STREAK_LATEST_MINUTE;
}

// Keeps the slate to games expected to actually be competitive - a
// prohibitive favorite or a total longshot isn't an interesting pick.
// Excludes a game once either side's moneyline reaches +500 (a longshot
// that long) or -500 (a favorite that heavy). Applies in any sport whose
// odds come from ESPN's scoreboard (NFL/NBA/NCAAM/NCAAF/soccer here - NHL is
// sourced elsewhere and carries no odds in this pipeline, so it's exempt
// from this whole check rather than having every game excluded).
const STREAK_MONEYLINE_LONGSHOT = 500;
const STREAK_MONEYLINE_HEAVY_FAVORITE = -500;

// Backup signal alongside moneyline: a blowout's moneyline sometimes gets
// pulled entirely ("OFF") while its point spread stays posted. Only
// NFL/NBA/NCAAM/NCAAF carry a flat numeric spread in this feed (soccer's
// handicap is a different shape and isn't checked here).
const STREAK_MAX_POINT_SPREAD = 10;

const STREAK_ODDS_COVERED_SPORTS = new Set<NormalizedGame['sport']>(['NFL', 'NBA', 'WNBA', 'MLB', 'NCAAM', 'NCAAF', 'SOCCER']);

// A "buy game" (a mismatched opponent scheduled purely for a payout) is a
// college-sports phenomenon - the pro/national leagues here always get full
// sportsbook coverage eventually. Narrowing the no-odds-means-buy-game
// exclusion to just these two matters because ESPN's odds for a day's slate
// aren't always posted yet at the previous evening's streakSlateCutoff (when
// that day's candidates get locked in for good, see below) - for a sport
// that doesn't have real buy games, a plain timing gap in when odds show up
// would otherwise read as "every game excluded", zeroing out an entire
// night's real, competitive slate with no chance to recover once the cutoff
// passes.
const STREAK_BUY_GAME_PRONE_SPORTS = new Set<NormalizedGame['sport']>(['NCAAM', 'NCAAF']);

function isCompetitiveEnoughForStreak(game: NormalizedGame): boolean {
  if (!STREAK_ODDS_COVERED_SPORTS.has(game.sport)) return true;

  // A "buy game" (a mismatched opponent scheduled purely for a payout, common
  // in early-season college basketball) is often so lopsided that books don't
  // bother listing a line at all - no moneyline and no spread. Rather than
  // letting that silence through as "unknown", treat having no odds data
  // whatsoever as itself a sign the game isn't a real, competitive matchup.
  if (
    STREAK_BUY_GAME_PRONE_SPORTS.has(game.sport) &&
    game.homeMoneyline == null &&
    game.awayMoneyline == null &&
    game.pointSpread == null
  ) {
    return false;
  }

  for (const price of [game.homeMoneyline, game.awayMoneyline]) {
    if (price == null) continue;
    if (price >= STREAK_MONEYLINE_LONGSHOT || price <= STREAK_MONEYLINE_HEAVY_FAVORITE) return false;
  }
  if (game.pointSpread != null && game.pointSpread >= STREAK_MAX_POINT_SPREAD) return false;
  return true;
}

// One deliberate exception to the competitiveness filter above: each day may
// include a single "easy pick" - a heavy favorite, but still bounded rather
// than an arbitrary blowout. Qualifies on moneyline (-600 to -2000 on the
// favorite's side) or point spread (11 to 25), either of which already fails
// isCompetitiveEnoughForStreak, so this and that filter are mutually
// exclusive by construction.
const STREAK_HEAVY_FAVORITE_MONEYLINE_MAX = -600;
const STREAK_HEAVY_FAVORITE_MONEYLINE_MIN = -2000;
const STREAK_HEAVY_FAVORITE_SPREAD_MIN = 11;
const STREAK_HEAVY_FAVORITE_SPREAD_MAX = 25;

function isHeavyFavoriteBonusCandidate(game: NormalizedGame): boolean {
  if (!STREAK_ODDS_COVERED_SPORTS.has(game.sport)) return false;

  const moneylineQualifies = [game.homeMoneyline, game.awayMoneyline].some(
    (price) => price != null && price <= STREAK_HEAVY_FAVORITE_MONEYLINE_MAX && price >= STREAK_HEAVY_FAVORITE_MONEYLINE_MIN
  );
  const spreadQualifies =
    game.pointSpread != null && game.pointSpread >= STREAK_HEAVY_FAVORITE_SPREAD_MIN && game.pointSpread <= STREAK_HEAVY_FAVORITE_SPREAD_MAX;

  return moneylineQualifies || spreadQualifies;
}

// Deterministic per-day pick among the day's heavy-favorite candidates, so a
// re-sync doesn't swap which "easy pick" is showing every 30 seconds.
function stableHash(input: string): number {
  let hash = 0;
  for (let i = 0; i < input.length; i += 1) {
    hash = (hash * 31 + input.charCodeAt(i)) >>> 0;
  }
  return hash;
}

// Picks at most one heavy-favorite "easy pick" per calendar day from the
// given candidates (already date/time-window filtered, pre-competitiveness).
function selectHeavyFavoriteBonusGames(candidates: NormalizedGame[], dates: string[], contestId: string): NormalizedGame[] {
  const picks: NormalizedGame[] = [];
  for (const date of dates) {
    const eligible = candidates
      .filter((game) => easternDateFromIso(game.startTime) === date && isHeavyFavoriteBonusCandidate(game))
      .sort((a, b) => a.providerGameId.localeCompare(b.providerGameId));
    if (eligible.length === 0) continue;
    const index = stableHash(`${contestId}|${date}`) % eligible.length;
    picks.push(eligible[index]);
  }
  return picks;
}

async function upsertContestGames(contestId: string, games: NormalizedGame[]): Promise<{ syncedGames: number; changedGameIds: string[] }> {
  const existingCountResult = await query<{ count: string }>('select count(*)::text as count from games where contest_id = $1', [
    contestId
  ]);
  const existingCount = Number(existingCountResult.rows[0]?.count ?? '0');

  if (
    existingCount > 0 &&
    games.length - existingCount > SUSPICIOUS_GAME_GROWTH_ABSOLUTE &&
    games.length > existingCount * SUSPICIOUS_GAME_GROWTH_MULTIPLE
  ) {
    throw new SuspiciousGameGrowthError(
      `Refusing to sync contest ${contestId}: incoming batch has ${games.length} games vs ${existingCount} existing ` +
        `(would grow by ${games.length - existingCount}, more than ${SUSPICIOUS_GAME_GROWTH_MULTIPLE}x). ` +
        'This usually means a date filter did not apply or the provider returned an unexpectedly large feed. Sync skipped.'
    );
  }

  const client = await pool.connect();
  const changedGameIds: string[] = [];

  try {
    await client.query('begin');

    for (const game of games) {
      const winner = inferWinner(game.status, game);

      const existingByMatchup = await client.query<{ id: string }>(
        `select id
         from games
         where contest_id = $1
           and home_team = $2
           and away_team = $3
           and date(start_time at time zone 'UTC') = date($4::timestamptz at time zone 'UTC')
         order by start_time asc
         limit 1`,
        [contestId, game.homeTeam, game.awayTeam, game.startTime]
      );

      if (existingByMatchup.rows[0]) {
        await client.query(
          `update games
           set sport = $2,
               home_team = $3,
               away_team = $4,
               start_time = $5,
               status = $6,
               home_score = $7,
               away_score = $8,
               winner = $9,
               week = coalesce($10, week),
               favorite_team = coalesce($11, favorite_team)
           where id = $1 and not result_overridden`,
          [
            existingByMatchup.rows[0].id,
            game.sport,
            game.homeTeam,
            game.awayTeam,
            game.startTime,
            game.status,
            game.homeScore,
            game.awayScore,
            winner,
            game.week,
            game.favoriteTeam
          ]
        );
        changedGameIds.push(game.providerGameId);
        continue;
      }

      await client.query(
        `insert into games (id, contest_id, provider_game_id, sport, home_team, away_team, start_time, status, home_score, away_score, winner, week, favorite_team)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         on conflict (contest_id, provider_game_id)
         do update set
           sport = excluded.sport,
           home_team = excluded.home_team,
           away_team = excluded.away_team,
           start_time = excluded.start_time,
           status = excluded.status,
           home_score = excluded.home_score,
           away_score = excluded.away_score,
           winner = excluded.winner,
           week = coalesce(excluded.week, games.week),
           favorite_team = coalesce(excluded.favorite_team, games.favorite_team)
         where not games.result_overridden`,
        [
          randomUUID(),
          contestId,
          game.providerGameId,
          game.sport,
          game.homeTeam,
          game.awayTeam,
          game.startTime,
          game.status,
          game.homeScore,
          game.awayScore,
          winner,
          game.week,
          game.favoriteTeam
        ]
      );
      changedGameIds.push(game.providerGameId);
    }

    await client.query('commit');
    return { syncedGames: games.length, changedGameIds: [...new Set(changedGameIds)] };
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

function readNflDateRange(scoringConfig: Record<string, unknown> | null): { fromDate: string; toDate: string } | null {
  const raw = (scoringConfig?.nfl as { fromDate?: unknown; toDate?: unknown } | undefined) ?? undefined;
  if (!raw || typeof raw.fromDate !== 'string' || typeof raw.toDate !== 'string') {
    return null;
  }
  return { fromDate: raw.fromDate, toDate: raw.toDate };
}

async function fetchNflGamesFromEspn(contestId: string, season: number): Promise<NormalizedGame[] | null> {
  const weeksResult = await query<{ week: number }>(
    'select distinct week from games where contest_id = $1 and week is not null order by week',
    [contestId]
  );
  const weeks = weeksResult.rows.map((row) => row.week);
  if (weeks.length === 0) return null;

  const games: NormalizedGame[] = [];
  for (const week of weeks) {
    const weekGames = await fetchNflWeekFromEspn(season, week);
    games.push(...weekGames);
  }
  return games;
}

async function syncNflContest(contest: ContestRow): Promise<{ syncedGames: number; changedGameIds: string[] }> {
  let normalized: NormalizedGame[] | null = null;

  try {
    normalized = await fetchNflGamesFromEspn(contest.id, contest.season);
  } catch (error) {
    console.warn('[game-ingest] ESPN NFL scoreboard fetch failed, falling back to SportsDataIO:', error);
  }

  if (!normalized || normalized.length === 0) {
    const schedule = await fetchNflSchedules(contest.season);
    normalized = schedule.map(normalizeNflSchedule);

    const range = readNflDateRange(contest.scoring_config);
    if (range) {
      const fromMs = new Date(`${range.fromDate}T00:00:00.000Z`).getTime();
      const toMs = new Date(`${range.toDate}T23:59:59.999Z`).getTime();
      normalized = normalized.filter((game) => {
        const startMs = new Date(game.startTime).getTime();
        return startMs >= fromMs && startMs <= toMs;
      });
    }
  }

  return upsertContestGames(contest.id, normalized);
}

async function syncNbaContest(contest: ContestRow): Promise<{ syncedGames: number; changedGameIds: string[] }> {
  const existingDatesResult = await query<{ gameDate: string }>(
    `select distinct to_char(start_time at time zone 'America/New_York', 'YYYY-MM-DD') as "gameDate"
     from games
     where contest_id = $1
     order by 1 asc`,
    [contest.id]
  );

  const dates = existingDatesResult.rows.length > 0
    ? existingDatesResult.rows.map((row) => row.gameDate)
    : [new Date(contest.starts_at).toISOString().slice(0, 10)];

  const all: NormalizedGame[] = [];
  for (const date of dates) {
    const games = await fetchNbaGamesByDate(date);
    for (const game of games) {
      all.push(normalizeNbaGame(game));
    }
  }

  return upsertContestGames(contest.id, all);
}

async function syncNhlContest(contest: ContestRow): Promise<{ syncedGames: number; changedGameIds: string[] }> {
  const existingDatesResult = await query<{ gameDate: string }>(
    `select distinct to_char(start_time at time zone 'America/New_York', 'YYYY-MM-DD') as "gameDate"
     from games
     where contest_id = $1
     order by 1 asc`,
    [contest.id]
  );

  const dates = existingDatesResult.rows.length > 0
    ? existingDatesResult.rows.map((row) => row.gameDate)
    : [new Date(contest.starts_at).toISOString().slice(0, 10)];

  const all: NormalizedGame[] = [];
  for (const date of dates) {
    const games = await fetchNhlGamesByDate(date);
    for (const game of games) {
      all.push(normalizeNhlGame(game));
    }
  }

  return upsertContestGames(contest.id, all);
}

function easternDateString(offsetDays: number): string {
  const formatter = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' });
  const date = new Date(Date.now() + offsetDays * 24 * 60 * 60 * 1000);
  return formatter.format(date); // en-CA formats as YYYY-MM-DD
}

const STREAK_MAX_PER_SPORT_PER_DAY = 10;
const STREAK_MIN_GAMES_PER_DAY = 20;
const STREAK_MAX_GAMES_PER_DAY = 30;

// Picks an evenly spaced subset (by position in the already-time-sorted
// input) rather than just the first N, so a capped sport's games stay spread
// across the day instead of bunching up around its earliest tipoffs.
function downsampleEvenly<T>(items: T[], max: number): T[] {
  if (max <= 0) return [];
  if (items.length <= max) return items;
  if (max === 1) return [items[Math.floor((items.length - 1) / 2)]];
  const step = (items.length - 1) / (max - 1);
  const picked = new Set<T>();
  for (let i = 0; i < max; i += 1) {
    picked.add(items[Math.round(i * step)]);
  }
  return Array.from(picked);
}

// Gets the America/New_York UTC offset, in minutes, for a given Eastern
// calendar date (handles the EST/EDT transition correctly since it reads the
// real offset for that specific date rather than assuming a fixed one).
function easternUtcOffsetMinutes(dateKey: string): number {
  const probe = new Date(`${dateKey}T12:00:00Z`);
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'shortOffset' }).formatToParts(probe);
  const offsetPart = parts.find((p) => p.type === 'timeZoneName')?.value ?? 'GMT-5';
  const match = offsetPart.match(/GMT([+-]\d+)/);
  const hours = match ? Number(match[1]) : -5;
  return hours * 60;
}

// The slate for `dateKey` finalizes at 10pm Eastern the night before - the
// cutoff after which no new games (or the props generated from them) get
// added for that day, so users don't see the board shift a few hours before
// game time.
function streakSlateCutoff(dateKey: string): Date {
  const [y, m, d] = dateKey.split('-').map(Number);
  const prevDayKey = new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
  const offsetMinutes = easternUtcOffsetMinutes(prevDayKey);
  const utcMillis = Date.parse(`${prevDayKey}T22:00:00Z`) - offsetMinutes * 60000;
  return new Date(utcMillis);
}

// A game still in progress right at midnight Eastern (when its calendar day
// stops being "today"/"tomorrow" and drops out of the normal sync window)
// would otherwise freeze forever mid-game - never reaching Final, which also
// blocks every prop attached to it from ever resolving. Finds any day, up to
// 30 days back, that still has an ungraded game so its live status keeps
// getting refreshed until it actually finishes.
//
// 30 days (not the original 3) because NHL specifically can take longer than
// that to self-correct: SportsDataIO's by-date feed starts 403ing a game's
// date once it's old enough (seen around a week out), and until that
// happens, fetchNhlGamesByDate's merge path keeps trusting SportsDataIO's
// own score over the free official feed's - even when SportsDataIO's score
// is a stale mid-game snapshot (e.g. tied at the end of regulation, caught
// right as the game went to overtime/shootout) and the official feed
// already has the real final. A game whose winner comes out null from that
// stale tie needs to keep being retried well past 3 days, until SportsDataIO
// drops the date entirely and the sync falls all the way back to the
// official-only path, which has the correct score. This query is already
// scoped to contest_id + winner is null, so widening the window doesn't
// make it unbounded - it still stops growing the moment each date resolves.
async function getRecentUngradedStreakDates(contestId: string, todayKey: string): Promise<string[]> {
  const result = await query<{ day: string }>(
    `select distinct to_char(start_time at time zone 'America/New_York', 'YYYY-MM-DD') as day
       from games where contest_id = $1 and winner is null and not result_overridden`,
    [contestId]
  );
  const cutoff = new Date(`${todayKey}T00:00:00Z`);
  cutoff.setUTCDate(cutoff.getUTCDate() - 30);
  const cutoffKey = cutoff.toISOString().slice(0, 10);
  return result.rows.map((row) => row.day).filter((day) => day >= cutoffKey && day < todayKey);
}

// Keyed by provider_game_id rather than team names + day - a game's home/away
// orientation isn't always stable across fetches (ESPN, or our own parsing
// of it, can report either team as home/away from one call to the next), but
// its external id never changes, so matching on that avoids spuriously
// treating an already-known game as new just because the two sides swapped.
// A provider id isn't fully stable either, though: a game first ingested
// while SportsDataIO was reachable keeps SportsDataIO's numeric id in the
// row, but if SportsDataIO later becomes unavailable for that date (hits its
// quota, or the date ages past what it'll serve) every later refresh falls
// back to the free official NHL feed, which mints its own team-date id
// instead - permanently failing the id check below and silently dropping
// the game from every future refresh even though it's clearly the same
// matchup. A team-pair+day key (order-independent, so a home/away swap
// doesn't matter either) survives both failure modes and is checked
// alongside the id, not instead of it.
async function getExistingStreakGameIds(contestId: string): Promise<{ ids: Set<string>; matchupKeys: Set<string> }> {
  const existing = await query<{ providerGameId: string; homeTeam: string; awayTeam: string; startTime: string }>(
    `select provider_game_id as "providerGameId", home_team as "homeTeam", away_team as "awayTeam", start_time as "startTime"
       from games where contest_id = $1`,
    [contestId]
  );
  return {
    ids: new Set(existing.rows.map((row) => row.providerGameId)),
    matchupKeys: new Set(existing.rows.map((row) => streakMatchupKey(row.homeTeam, row.awayTeam, easternDateFromIso(row.startTime))))
  };
}

function streakMatchupKey(homeTeam: string, awayTeam: string, day: string): string {
  return `${[homeTeam, awayTeam].sort().join('|')}|${day}`;
}

// Caps each day's slate at STREAK_MAX_PER_SPORT_PER_DAY per sport and
// STREAK_MAX_GAMES_PER_DAY overall, splitting the daily budget evenly across
// whichever sports actually have games that day.
// Prioritizes marquee games (a ranked team, or national-network coverage -
// see extractIsFeatured) when a sport has more games on a day than the cap
// allows: every featured game makes the cut first, and only the remaining
// slots get filled by evenly spaced non-featured games. Falls back to plain
// even downsampling once there are too many featured games to all fit.
function selectStreakGamesForSport(sportGames: NormalizedGame[], max: number): NormalizedGame[] {
  if (sportGames.length <= max) return sportGames;

  const featured = sportGames.filter((game) => game.isFeatured);
  const rest = sportGames.filter((game) => !game.isFeatured);

  if (featured.length >= max) {
    return downsampleEvenly(featured, max);
  }

  const filler = downsampleEvenly(rest, max - featured.length);
  return [...featured, ...filler].sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime());
}

// Queues a sport's leftover (not initially selected) games for the top-up
// pass below, marquee games first so they're the first reached for.
function toFeaturedFirstQueue(sportGames: NormalizedGame[]): NormalizedGame[] {
  const featured = sportGames.filter((game) => game.isFeatured);
  const rest = sportGames.filter((game) => !game.isFeatured);
  return [...featured, ...rest];
}

function selectStreakSlate(games: NormalizedGame[], dates: string[]): NormalizedGame[] {
  const selected: NormalizedGame[] = [];
  for (const date of dates) {
    const bySport = new Map<string, NormalizedGame[]>();
    for (const game of games) {
      if (easternDateFromIso(game.startTime) !== date) continue;
      const list = bySport.get(game.sport) ?? [];
      list.push(game);
      bySport.set(game.sport, list);
    }
    if (bySport.size === 0) continue;

    const perSportCap = Math.min(STREAK_MAX_PER_SPORT_PER_DAY, Math.floor(STREAK_MAX_GAMES_PER_DAY / bySport.size));
    const daySelected: NormalizedGame[] = [];
    const leftoverBySport = new Map<string, NormalizedGame[]>();
    for (const [sport, sportGamesRaw] of bySport) {
      const sportGames = [...sportGamesRaw].sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime());
      const chosen = selectStreakGamesForSport(sportGames, perSportCap);
      daySelected.push(...chosen);
      const chosenIds = new Set(chosen.map((game) => game.providerGameId));
      leftoverBySport.set(sport, toFeaturedFirstQueue(sportGames.filter((game) => !chosenIds.has(game.providerGameId))));
    }

    // The per-sport cap keeps variety on a busy, many-sport day, but
    // shouldn't starve the slate on a quiet one - top up toward the
    // STREAK_MIN_GAMES_PER_DAY floor (never past the overall ceiling) by
    // pulling more games from whichever sports still have supply beyond
    // their cap, round-robin so no single sport dominates the top-up, and
    // marquee games within each sport first.
    let sportsCycle = Array.from(leftoverBySport.keys()).filter((sport) => leftoverBySport.get(sport)!.length > 0);
    let cursor = 0;
    while (daySelected.length < STREAK_MIN_GAMES_PER_DAY && daySelected.length < STREAK_MAX_GAMES_PER_DAY && sportsCycle.length > 0) {
      const sport = sportsCycle[cursor % sportsCycle.length];
      const queue = leftoverBySport.get(sport)!;
      const next = queue.shift();
      if (!next) {
        sportsCycle = sportsCycle.filter((s) => s !== sport);
        continue;
      }
      daySelected.push(next);
      cursor += 1;
      if (queue.length === 0) sportsCycle = sportsCycle.filter((s) => s !== sport);
    }

    selected.push(...daySelected);
  }
  return selected;
}

// Streak for the Peak pools together whatever games are happening today and
// tomorrow across every sport the app ingests, so there's always a ~30-game
// slate to pick from. Unlike the single-sport syncers above, this can't key
// off dates already seeded in the games table - the whole point is to keep
// discovering new days' games as the month progresses.
async function syncStreakContest(contest: ContestRow): Promise<{ syncedGames: number; changedGameIds: string[] }> {
  const rawDates = [easternDateString(0), easternDateString(1)];
  // A Streak contest can be scoped to a calendar-day window (e.g. a
  // month-long contest that hands off to a successor contest) via
  // scoring_config.streakWindowStart/streakWindowEnd ('YYYY-MM-DD',
  // inclusive, either end optional). Outside that window no new days are
  // ever added - the rolling today/tomorrow fetch just comes back empty -
  // but the stale-day grading refresh below still runs on `rawDates[0]` so
  // a game still live right at the window's edge still reaches Final.
  const windowStart = contest.scoring_config?.streakWindowStart as string | undefined;
  const windowEnd = contest.scoring_config?.streakWindowEnd as string | undefined;
  const dates = rawDates.filter((date) => (!windowStart || date >= windowStart) && (!windowEnd || date <= windowEnd));
  const staleDates = await getRecentUngradedStreakDates(contest.id, rawDates[0]);
  const fetchDates = Array.from(new Set([...dates, ...staleDates]));
  const all: NormalizedGame[] = [];

  for (const date of fetchDates) {
    try {
      const games = await fetchNbaGamesByDate(date);
      for (const game of games) all.push(normalizeNbaGame(game));
    } catch (error) {
      console.warn(`[game-ingest] Streak NBA fetch failed for ${date}:`, error);
    }

    try {
      const games = await fetchNhlGamesByDate(date);
      for (const game of games) all.push(normalizeNhlGame(game));
    } catch (error) {
      console.warn(`[game-ingest] Streak NHL fetch failed for ${date}:`, error);
    }

    try {
      const games = await fetchCbbGamesByDate(date);
      for (const game of games) all.push(normalizeCbbGame(game));
    } catch (error) {
      console.warn(`[game-ingest] Streak CBB fetch failed for ${date}:`, error);
    }

    try {
      const games = await fetchCfbGamesByDate(date);
      for (const game of games) all.push(normalizeCfbGame(game));
    } catch (error) {
      console.warn(`[game-ingest] Streak CFB fetch failed for ${date}:`, error);
    }

    try {
      const games = await fetchWnbaGamesByDate(date);
      for (const game of games) all.push(normalizeWnbaGame(game));
    } catch (error) {
      console.warn(`[game-ingest] Streak WNBA fetch failed for ${date}:`, error);
    }

    try {
      const games = await fetchMlbGamesByDate(date);
      for (const game of games) all.push(normalizeMlbGame(game));
    } catch (error) {
      console.warn(`[game-ingest] Streak MLB fetch failed for ${date}:`, error);
    }

    try {
      const games = await fetchSoccerGamesByDate(date);
      for (const game of games) all.push(normalizeSoccerGame(game));
    } catch (error) {
      console.warn(`[game-ingest] Streak soccer fetch failed for ${date}:`, error);
    }
  }

  try {
    const nflGames = await fetchNflCurrentWeekFromEspn(contest.season);
    for (const game of nflGames) {
      if (fetchDates.includes(easternDateFromIso(game.startTime))) {
        all.push(game);
      }
    }
  } catch (error) {
    console.warn('[game-ingest] Streak NFL fetch failed:', error);
  }

  // Early-season multi-team events (holiday tournaments, etc.) show their later
  // rounds as "TBD @ TBD" on ESPN's scoreboard until an earlier round decides
  // the participants. Excluded here rather than shown and picked, since a user
  // picking a TBD game before it's filled in would be confusing.
  const knownTeams = all.filter((game) => !isUnknownTeamName(game.homeTeam) && !isUnknownTeamName(game.awayTeam));
  // The 9am-10:30pm ET pick window only gates which NEW games get selected -
  // it must not also gate the stale-day refresh below, or an already-selected
  // game whose reported start time shifts slightly after the fact (ESPN
  // revising it post-game, e.g. for a playoff match) would silently stop
  // being refreshed and never reach Final.
  const dateScopedCandidates = knownTeams.filter(
    (game) => dates.includes(easternDateFromIso(game.startTime)) && isWithinStreakTimeWindow(game.startTime)
  );
  const competitivePool = dateScopedCandidates.filter(isCompetitiveEnoughForStreak);
  const heavyFavoriteBonusPicks = selectHeavyFavoriteBonusGames(dateScopedCandidates, dates, contest.id);
  const pool = [...competitivePool, ...heavyFavoriteBonusPicks];
  // Covers today/tomorrow too, not just stale past days - a game that's
  // already on the board but finishes (or simply goes live) naturally loses
  // its odds data, which would otherwise make it fail isCompetitiveEnoughForStreak
  // on every later cycle and silently drop out of refresh before ever
  // reaching Final. Only ever updates an already-existing row (filtered to
  // known ids below), never adds a new game.
  const existingGameRefreshDates = [...dates, ...staleDates];
  const staleRefresh = knownTeams.filter((game) => existingGameRefreshDates.includes(easternDateFromIso(game.startTime)));

  const { ids: existingIds, matchupKeys: existingMatchupKeys } = await getExistingStreakGameIds(contest.id);
  const isAlreadySelected = (game: NormalizedGame) =>
    existingIds.has(game.providerGameId) ||
    existingMatchupKeys.has(streakMatchupKey(game.homeTeam, game.awayTeam, easternDateFromIso(game.startTime)));

  const now = Date.now();
  const finalizedDates = new Set(dates.filter((date) => now >= streakSlateCutoff(date).getTime()));
  let candidatePool = pool;
  if (finalizedDates.size > 0) {
    candidatePool = pool.filter((game) => {
      const day = easternDateFromIso(game.startTime);
      if (!finalizedDates.has(day)) return true;
      // Finalized day: only let already-selected games through (so their
      // score/status keep refreshing for grading) - never a new matchup.
      return isAlreadySelected(game);
    });
  }

  const limited = selectStreakSlate(candidatePool, dates);
  // The per-sport/day cap's even downsampling could otherwise drop the day's
  // one heavy-favorite "easy pick" by chance - force it back in (as long as
  // it wasn't itself excluded by the finalized-day check above) rather than
  // leaving it to luck, since the whole point is that it's actually there.
  const limitedIds = new Set(limited.map((game) => game.providerGameId));
  for (const bonus of heavyFavoriteBonusPicks) {
    if (candidatePool.includes(bonus) && !limitedIds.has(bonus.providerGameId)) {
      limited.push(bonus);
      limitedIds.add(bonus.providerGameId);
    }
  }
  const result = await upsertContestGames(contest.id, limited);

  // A day that's already rolled past "today"/"tomorrow" is done being
  // selected from, but a game that was still live right at midnight would
  // otherwise freeze forever mid-game - never reaching Final, which also
  // blocks any prop on it from ever resolving. This only ever updates an
  // already-existing row (filtered to known ids below), never adds a new
  // game to an old day.
  const staleUpdates = staleRefresh.filter(isAlreadySelected);
  if (staleUpdates.length > 0) {
    try {
      const staleResult = await upsertContestGames(contest.id, staleUpdates);
      result.syncedGames += staleResult.syncedGames;
      result.changedGameIds.push(...staleResult.changedGameIds);
    } catch (error) {
      console.warn(`[game-ingest] Streak stale-day refresh failed for contest ${contest.id}:`, error);
    }
  }

  const nonFinalizedDates = new Set(dates.filter((date) => !finalizedDates.has(date)));
  try {
    const selectedKeys = new Set(limited.map((game) => `${game.homeTeam}|${game.awayTeam}|${easternDateFromIso(game.startTime)}`));
    await pruneUnselectedStreakGames(contest.id, selectedKeys, nonFinalizedDates);
  } catch (error) {
    console.warn(`[game-ingest] Streak slate pruning failed for contest ${contest.id}:`, error);
  }

  try {
    await generateAutoPropsForContest(contest.id);
  } catch (error) {
    console.warn(`[game-ingest] Streak auto-prop generation failed for contest ${contest.id}:`, error);
  }
  return result;
}

// Keeps a not-yet-finalized day's slate matching its latest selection (so the
// per-sport/day caps stay real across cycles as the pool shifts, e.g. a new
// league added or a TBD game resolving) instead of silently growing forever,
// since upsertContestGames only ever inserts/updates. Never touches a
// finalized day, and never removes a game a real user has already picked
// (checked via streak_picks only - an auto-generated prop with no pick on it
// isn't real user engagement, so it doesn't block pruning; any such orphaned
// prop is deleted along with its game).
async function pruneUnselectedStreakGames(contestId: string, selectedKeys: Set<string>, nonFinalizedDates: Set<string>): Promise<void> {
  if (nonFinalizedDates.size === 0) return;

  const existing = await query<{ id: string; homeTeam: string; awayTeam: string; startTime: string }>(
    `select id, home_team as "homeTeam", away_team as "awayTeam", start_time as "startTime" from games where contest_id = $1`,
    [contestId]
  );

  for (const row of existing.rows) {
    const day = easternDateFromIso(row.startTime);
    if (!nonFinalizedDates.has(day)) continue;
    if (selectedKeys.has(`${row.homeTeam}|${row.awayTeam}|${day}`)) continue;

    const referenced = await query<{ exists: boolean }>(
      `select exists(select 1 from streak_picks where game_id = $1) as "exists"`,
      [row.id]
    );
    if (referenced.rows[0]?.exists) continue;

    await query('delete from streak_props where game_id = $1', [row.id]);
    await query('delete from games where id = $1', [row.id]);
  }
}

function easternDateFromIso(iso: string): string {
  const formatter = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' });
  return formatter.format(new Date(iso));
}

async function syncBracketContest(contest: ContestRow, fromDate: string, toDate: string): Promise<{ syncedGames: number; changedGameIds: string[] }> {
  const dates = eachDateIso(fromDate, toDate);
  const all: NormalizedGame[] = [];

  for (const date of dates) {
    const daily = await fetchCbbGamesByDate(date);
    for (const game of daily) {
      all.push(normalizeCbbGame(game));
    }
  }

  return upsertContestGames(contest.id, all);
}

async function syncUefaBracketContest(contest: ContestRow): Promise<{ syncedGames: number; changedGameIds: string[] }> {
  const existing = await query<{
    id: string;
    provider_game_id: string;
    home_team: string;
    away_team: string;
    start_time: string;
    winner: string | null;
  }>(
    `select id, provider_game_id, home_team, away_team, start_time, winner
     from games
     where contest_id = $1
     order by provider_game_id`,
    [contest.id]
  );

  if (existing.rows.length === 0) return { syncedGames: 0, changedGameIds: [] };

  const bySlot = new Map(existing.rows.map((row) => [row.provider_game_id, row]));
  const changedGameIds = new Set<string>();
  const uefaSlotSources: Record<string, [string, string]> = {
    QF1: ['R16-1', 'R16-2'],
    QF2: ['R16-3', 'R16-4'],
    QF3: ['R16-5', 'R16-6'],
    QF4: ['R16-7', 'R16-8'],
    SF1: ['QF1', 'QF2'],
    SF2: ['QF3', 'QF4'],
    FINAL: ['SF1', 'SF2']
  };

  for (const [slot, [fromA, fromB]] of Object.entries(uefaSlotSources)) {
    const row = bySlot.get(slot);
    const srcA = bySlot.get(fromA);
    const srcB = bySlot.get(fromB);
    if (!row || !srcA || !srcB) continue;
    if (!srcA.winner || !srcB.winner) continue;

    const nextAway = canonicalizeSoccerTeam(srcA.winner);
    const nextHome = canonicalizeSoccerTeam(srcB.winner);

    if (row.away_team === nextAway && row.home_team === nextHome) continue;

    await query(
      `update games set away_team = $2, home_team = $3 where id = $1`,
      [row.id, nextAway, nextHome]
    );
    changedGameIds.add(row.provider_game_id);

    row.away_team = nextAway;
    row.home_team = nextHome;
  }

  const dates = Array.from(
    new Set(existing.rows.map((row) => new Date(row.start_time).toISOString().slice(0, 10)))
  );

  const sourceGames: NormalizedGame[] = [];
  for (const date of dates) {
    try {
      const daily = await fetchSoccerGamesByDate(date);
      for (const game of daily) {
        sourceGames.push(normalizeSoccerGame(game));
      }
    } catch (error) {
      console.warn('[game-ingest] soccer feed unavailable for', date, error);
    }
  }

  const byTeamsAndDay = new Map<string, NormalizedGame>();
  for (const game of sourceGames) {
    const home = canonicalizeSoccerTeam(game.homeTeam);
    const away = canonicalizeSoccerTeam(game.awayTeam);
    const day = new Date(game.startTime).toISOString().slice(0, 10);
    byTeamsAndDay.set(`${away}@@${home}@@${day}`, game);
    byTeamsAndDay.set(`${home}@@${away}@@${day}`, game);
  }

  let updated = 0;
  for (const slot of existing.rows) {
    if (isPlaceholderTeam(slot.home_team) || isPlaceholderTeam(slot.away_team)) {
      continue;
    }

    const home = canonicalizeSoccerTeam(slot.home_team);
    const away = canonicalizeSoccerTeam(slot.away_team);
    const day = new Date(slot.start_time).toISOString().slice(0, 10);
    const matched = byTeamsAndDay.get(`${away}@@${home}@@${day}`) ?? byTeamsAndDay.get(`${home}@@${away}@@${day}`);

    if (!matched) continue;

    const winner = inferWinner(matched.status, matched);

    await query(
      `update games
       set sport = $2,
           home_team = $3,
           away_team = $4,
           start_time = $5,
           status = $6,
           home_score = $7,
           away_score = $8,
           winner = $9
       where id = $1 and not result_overridden`,
      [
        slot.id,
        'SOCCER',
        canonicalizeSoccerTeam(matched.homeTeam),
        canonicalizeSoccerTeam(matched.awayTeam),
        matched.startTime,
        matched.status,
        matched.homeScore,
        matched.awayScore,
        winner
      ]
    );

    updated += 1;
    changedGameIds.add(slot.provider_game_id);
  }

  return { syncedGames: updated, changedGameIds: [...changedGameIds] };
}

export async function ensureGamesWeekColumn() {
  await query('alter table games add column if not exists week smallint');
}

export async function ensureGamesFavoriteColumn() {
  await query('alter table games add column if not exists favorite_team text');
}

// Marks a result an admin set by hand, so the score feed leaves it alone.
export async function ensureGamesResultOverriddenColumn() {
  await query('alter table games add column if not exists result_overridden boolean not null default false');
}

export async function syncContestGames(args: {
  contestId?: string;
  bracketFromDate?: string;
  bracketToDate?: string;
  includeBracketContests?: boolean;
}): Promise<SyncContestResult[]> {
  await ensureGamesWeekColumn();
  await ensureGamesFavoriteColumn();
  await ensureGamesResultOverriddenColumn();
  await ensureStreakSchema();
  const includeBracketContests = args.includeBracketContests ?? true;
  const contests = await getContestsForIngest(args.contestId);
  const results: SyncContestResult[] = [];
  lastIngestWarnings = [];

  for (const contest of contests) {
    try {
      const ingestDisabled = (contest.scoring_config as { ingestDisabled?: unknown } | null)?.ingestDisabled === true;
      if (ingestDisabled) {
        continue;
      }
      if (contest.type === 'PICKEM_NFL') {
        const synced = await syncNflContest(contest);
        results.push({ contestId: contest.id, contestName: contest.name, syncedGames: synced.syncedGames, changedGameIds: synced.changedGameIds });
        continue;
      }

      if (contest.type === 'PICKEM_NBA') {
        const synced = await syncNbaContest(contest);
        results.push({ contestId: contest.id, contestName: contest.name, syncedGames: synced.syncedGames, changedGameIds: synced.changedGameIds });
        continue;
      }

      if (contest.type === 'PICKEM_NHL') {
        const synced = await syncNhlContest(contest);
        results.push({ contestId: contest.id, contestName: contest.name, syncedGames: synced.syncedGames, changedGameIds: synced.changedGameIds });
        continue;
      }

      if (contest.type === 'STREAK') {
        const synced = await syncStreakContest(contest);
        results.push({ contestId: contest.id, contestName: contest.name, syncedGames: synced.syncedGames, changedGameIds: synced.changedGameIds });
        continue;
      }

      const lowerName = contest.name.trim().toLowerCase();
      if (lowerName.includes('conference tournament champions')) {
        const synced = await syncConferenceChampionsContest(contest);
        results.push({ contestId: contest.id, contestName: contest.name, syncedGames: synced.syncedGames, changedGameIds: synced.changedGameIds });
        continue;
      }

      if (!includeBracketContests) {
        continue;
      }
      if (lowerName.includes('uefa') || lowerName.includes('champions league')) {
        const synced = await syncUefaBracketContest(contest);
        results.push({ contestId: contest.id, contestName: contest.name, syncedGames: synced.syncedGames, changedGameIds: synced.changedGameIds });
        continue;
      }

      if (lowerName.includes('olympic') && lowerName.includes('hockey')) {
        continue;
      }


      const year = new Date(contest.starts_at).getUTCFullYear();
      const bracketFromDate = args.bracketFromDate ?? `${year}-03-01`;
      const bracketToDate = args.bracketToDate ?? `${year}-04-15`;
      const synced = await syncBracketContest(contest, bracketFromDate, bracketToDate);
      results.push({ contestId: contest.id, contestName: contest.name, syncedGames: synced.syncedGames, changedGameIds: synced.changedGameIds });
    } catch (error) {
      console.error(`[game-ingest] Failed syncing contest ${contest.id}:`, error);
      if (error instanceof SuspiciousGameGrowthError) {
        lastIngestWarnings.push(`${contest.name} [${contest.id}]: ${error.message}`);
      }
    }
  }

  return results;
}
