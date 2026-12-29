// Every sport's schedule, scores and results come from ESPN's public scoreboard
// (free, no API key). Asking it by calendar date returns whatever is played
// that day - regular season, play-in, playoffs, bowls, tournaments alike.
type AnyRecord = Record<string, unknown>;

type NbaGameItem = {
  GameID?: number;
  HomeTeam?: string;
  AwayTeam?: string;
  DateTime?: string;
  Status?: string;
  HomeTeamScore?: number;
  AwayTeamScore?: number;
  HomeMoneyline?: number;
  AwayMoneyline?: number;
  PointSpread?: number;
  IsFeatured?: boolean;
} & AnyRecord;

type WnbaGameItem = {
  GameID?: number;
  HomeTeam?: string;
  AwayTeam?: string;
  DateTime?: string;
  Status?: string;
  HomeTeamScore?: number;
  AwayTeamScore?: number;
  HomeMoneyline?: number;
  AwayMoneyline?: number;
  PointSpread?: number;
  IsFeatured?: boolean;
} & AnyRecord;

type MlbGameItem = {
  GameID?: number;
  HomeTeam?: string;
  AwayTeam?: string;
  DateTime?: string;
  Status?: string;
  HomeTeamScore?: number;
  AwayTeamScore?: number;
  HomeMoneyline?: number;
  AwayMoneyline?: number;
  PointSpread?: number;
  IsFeatured?: boolean;
} & AnyRecord;

type CbbGameItem = {
  GameID?: number;
  HomeTeam?: string;
  AwayTeam?: string;
  DateTime?: string;
  Status?: string;
  HomeTeamScore?: number;
  AwayTeamScore?: number;
  HomeMoneyline?: number;
  AwayMoneyline?: number;
  PointSpread?: number;
  IsFeatured?: boolean;
} & AnyRecord;

type CfbGameItem = {
  GameID?: number;
  HomeTeam?: string;
  AwayTeam?: string;
  DateTime?: string;
  Status?: string;
  HomeTeamScore?: number;
  AwayTeamScore?: number;
  HomeMoneyline?: number;
  AwayMoneyline?: number;
  PointSpread?: number;
  IsFeatured?: boolean;
} & AnyRecord;

type NhlGameItem = {
  GameID?: number | string;
  HomeTeam?: string;
  AwayTeam?: string;
  DateTime?: string;
  DateTimeUTC?: string;
  Status?: string;
  HomeTeamScore?: number;
  AwayTeamScore?: number;
  WinningTeam?: string;
} & AnyRecord;

type SoccerGameItem = {
  GameID?: number;
  HomeTeam?: string;
  AwayTeam?: string;
  HomeTeamName?: string;
  AwayTeamName?: string;
  DateTime?: string;
  DateTimeUTC?: string;
  Status?: string;
  HomeTeamScore?: number;
  AwayTeamScore?: number;
  WinningTeam?: string;
  FavoriteTeam?: string;
  HomeMoneyline?: number;
  AwayMoneyline?: number;
  IsFeatured?: boolean;
} & AnyRecord;

type EspnSoccerGameItem = SoccerGameItem;

function asRecord(value: unknown): AnyRecord {
  return typeof value === 'object' && value !== null ? (value as AnyRecord) : {};
}

function pickString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value;
  }
  return undefined;
}

function pickNumber(...values: unknown[]): number | undefined {
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return undefined;
}

function teamNameFrom(value: unknown): string | undefined {
  const rec = asRecord(value);
  return pickString(rec.name, rec.Name, rec.code, rec.Code, rec.abbreviation, rec.Abbreviation);
}

function extractTeams(item: AnyRecord): { homeTeam?: string; awayTeam?: string } {
  const teams = asRecord(item.teams);
  const homeObj = asRecord(teams.home);
  const visitorsObj = asRecord(teams.visitors);
  const awayObj = asRecord(teams.away);

  const homeTeam = pickString(item.HomeTeam, teamNameFrom(homeObj), teamNameFrom(asRecord(item.homeTeam)));
  const awayTeam = pickString(item.AwayTeam, teamNameFrom(visitorsObj), teamNameFrom(awayObj), teamNameFrom(asRecord(item.awayTeam)));

  return { homeTeam, awayTeam };
}

function scoreFromNode(scoreNode: unknown): number | undefined {
  const rec = asRecord(scoreNode);
  return pickNumber(rec.points, rec.total, rec.score, rec.Points, rec.Total, rec.Score);
}

function extractScores(item: AnyRecord): { homeScore: number | null; awayScore: number | null } {
  const scores = asRecord(item.scores);
  const homeScore = pickNumber(
    item.HomeScore,
    item.HomeTeamScore,
    scoreFromNode(scores.home),
    scoreFromNode(scores.visitors),
    scoreFromNode(scores.away)
  );
  const awayScore = pickNumber(
    item.AwayScore,
    item.AwayTeamScore,
    scoreFromNode(scores.away),
    scoreFromNode(scores.visitors)
  );

  return {
    homeScore: homeScore ?? null,
    awayScore: awayScore ?? null
  };
}

function toIsoString(raw: string, assumeUtc: boolean): string {
  const hasOffset = /(?:Z|[+\-]\d{2}:?\d{2})$/i.test(raw);
  const value = assumeUtc && !hasOffset ? `${raw}Z` : raw;
  return new Date(value).toISOString();
}

function extractDateTime(item: AnyRecord): string {
  const dateNode = item.date;
  const dateRec = asRecord(dateNode);

  const rawUtc = pickString(
    item.DateTimeUTC,
    item.dateTimeUTC as string,
    item.DateUtc as string,
    item.dateUtc as string,
    dateRec.utc,
    dateRec.UTC,
    dateRec.startUTC,
    dateRec.StartUTC
  );

  const raw = pickString(
    item.DateTime,
    item.date as string,
    dateRec.start,
    dateRec.Start,
    item.startTime as string,
    item.StartTime as string
  );

  if (rawUtc) {
    return toIsoString(rawUtc, true);
  }

  return raw ? toIsoString(raw, false) : new Date(0).toISOString();
}

function extractStatus(item: AnyRecord): string {
  const statusRec = asRecord(item.status);
  return pickString(item.Status, statusRec.long, statusRec.short, statusRec.Long, statusRec.Short) ?? 'Scheduled';
}

function inferWinnerFromScores(homeTeam: string | undefined, awayTeam: string | undefined, homeScore: number | null, awayScore: number | null): string | null {
  if (!homeTeam || !awayTeam) return null;
  if (typeof homeScore !== 'number' || typeof awayScore !== 'number') return null;
  if (homeScore === awayScore) return null;
  return homeScore > awayScore ? homeTeam : awayTeam;
}

const NBA_TEAM_ALIASES: Record<string, string> = {
  'LA Clippers': 'Los Angeles Clippers',
  'LA Lakers': 'Los Angeles Lakers',
  'NY Knicks': 'New York Knicks',
  'GS Warriors': 'Golden State Warriors',
  'NO Pelicans': 'New Orleans Pelicans',
  'SA Spurs': 'San Antonio Spurs'
};

function canonicalizeNbaTeamName(name: string): string {
  return NBA_TEAM_ALIASES[name] ?? name;
}

const NFL_TEAM_CODE_TO_NAME: Record<string, string> = {
  ARI: 'Arizona Cardinals',
  ATL: 'Atlanta Falcons',
  BAL: 'Baltimore Ravens',
  BUF: 'Buffalo Bills',
  CAR: 'Carolina Panthers',
  CHI: 'Chicago Bears',
  CIN: 'Cincinnati Bengals',
  CLE: 'Cleveland Browns',
  DAL: 'Dallas Cowboys',
  DEN: 'Denver Broncos',
  DET: 'Detroit Lions',
  GB: 'Green Bay Packers',
  HOU: 'Houston Texans',
  IND: 'Indianapolis Colts',
  JAX: 'Jacksonville Jaguars',
  KC: 'Kansas City Chiefs',
  LAC: 'Los Angeles Chargers',
  LAR: 'Los Angeles Rams',
  LV: 'Las Vegas Raiders',
  MIA: 'Miami Dolphins',
  MIN: 'Minnesota Vikings',
  NE: 'New England Patriots',
  NO: 'New Orleans Saints',
  NYG: 'New York Giants',
  NYJ: 'New York Jets',
  PHI: 'Philadelphia Eagles',
  PIT: 'Pittsburgh Steelers',
  SEA: 'Seattle Seahawks',
  SF: 'San Francisco 49ers',
  TB: 'Tampa Bay Buccaneers',
  TEN: 'Tennessee Titans',
  WAS: 'Washington Commanders',
  WSH: 'Washington Commanders'
};

export function canonicalizeNflTeamName(name: string): string {
  return NFL_TEAM_CODE_TO_NAME[name.trim().toUpperCase()] ?? name;
}

const NHL_TEAM_CODE_ALIASES: Record<string, string> = {
  NJD: 'NJ',
  WSH: 'WAS',
  TBL: 'TB',
  VGK: 'VEG',
  SJS: 'SJ',
  LAK: 'LA',
  MTL: 'MON',
  MON: 'MON',
  UHC: 'UTA',
  UTAH: 'UTA',
  NSH: 'NAS'
};

function canonicalizeNhlTeamCode(code: string): string {
  const upper = code.trim().toUpperCase();
  return NHL_TEAM_CODE_ALIASES[upper] ?? upper;
}

const SOCCER_TEAM_ALIASES: Record<string, string> = {
  'Atlético Madrid': 'Atletico Madrid',
  'Bodø/Glimt': 'Bodo/Glimt',
  'FC Barcelona': 'Barcelona',
  PSG: 'Paris Saint-Germain'
};

function canonicalizeSoccerTeamName(name: string): string {
  return SOCCER_TEAM_ALIASES[name] ?? name;
}

const ESPN_API_BASE = 'https://site.api.espn.com/apis/site/v2/sports';

let espnFailureCount = 0;

// Several fetchers below turn a failed request into "no games". A caller that
// would act on games being absent (the Streak slate pruning) compares this
// before and after to tell an outage from a genuinely empty day.
export function getEspnFailureCount(): number {
  return espnFailureCount;
}

export type FailingFeed = { feed: string; since: number; lastFailedAt: number; error: string };

const failingFeeds = new Map<string, FailingFeed>();

// Feeds that have done nothing but fail since `since`; any success clears one.
export function getFailingEspnFeeds(): FailingFeed[] {
  return [...failingFeeds.values()];
}

export function recordEspnSuccess(feed: string): void {
  failingFeeds.delete(feed);
}

export function recordEspnFailure(feed: string, error: unknown): void {
  const now = Date.now();
  failingFeeds.set(feed, {
    feed,
    since: failingFeeds.get(feed)?.since ?? now,
    lastFailedAt: now,
    error: error instanceof Error ? error.message : String(error)
  });
}

// Without a limit, a feed that accepts requests but never answers would stall
// score updates for every sport.
export const ESPN_TIMEOUT_MS = 20_000;

async function fetchEspnEvents(pathAndQuery: string): Promise<AnyRecord[]> {
  const feed = pathAndQuery.split('/scoreboard')[0];
  try {
    const response = await fetch(`${ESPN_API_BASE}/${pathAndQuery}`, { signal: AbortSignal.timeout(ESPN_TIMEOUT_MS) });
    if (!response.ok) {
      const text = await response.text();
      throw new Error(`ESPN request failed (${pathAndQuery}): ${response.status} ${response.statusText} - ${text.slice(0, 300)}`);
    }
    const body = asRecord((await response.json()) as unknown);
    // A real scoreboard always has an events list, even on a day with no games.
    if (!Array.isArray(body.events)) throw new Error(`ESPN response had no events list (${pathAndQuery})`);
    recordEspnSuccess(feed);
    return body.events as AnyRecord[];
  } catch (error) {
    espnFailureCount += 1;
    recordEspnFailure(feed, error);
    throw error;
  }
}

type EspnCompetitor = {
  homeAway: 'home' | 'away';
  score?: string;
  winner?: boolean;
  team?: { displayName?: string; abbreviation?: string };
};

type EspnEvent = {
  id: string;
  date: string;
  season?: { type?: number };
  week?: { number?: number };
  status?: { type?: { completed?: boolean; description?: string } };
  competitions?: Array<{ competitors?: EspnCompetitor[]; odds?: unknown[] }>;
};

function normalizeEspnNflEvent(event: EspnEvent, week: number): NormalizedGame | null {
  const competitors = event.competitions?.[0]?.competitors ?? [];
  const home = competitors.find((c) => c.homeAway === 'home');
  const away = competitors.find((c) => c.homeAway === 'away');
  if (!home || !away) return null;

  const homeTeam = canonicalizeNflTeamName(home.team?.abbreviation ?? home.team?.displayName ?? 'Unknown Home');
  const awayTeam = canonicalizeNflTeamName(away.team?.abbreviation ?? away.team?.displayName ?? 'Unknown Away');
  const homeScore = home.score != null && home.score !== '' ? Number(home.score) : null;
  const awayScore = away.score != null && away.score !== '' ? Number(away.score) : null;
  const completed = event.status?.type?.completed === true;
  const status = event.status?.type?.description ?? 'Scheduled';
  const winner = completed ? (home.winner ? homeTeam : away.winner ? awayTeam : null) : null;
  const competition = asRecord(event.competitions?.[0]);
  const moneylinePrices = extractMoneylinePrices(competition);

  return {
    providerGameId: `ESPN-${event.id}`,
    sport: 'NFL',
    homeTeam,
    awayTeam,
    startTime: event.date,
    status,
    homeScore,
    awayScore,
    homeMoneyline: moneylinePrices?.home ?? null,
    awayMoneyline: moneylinePrices?.away ?? null,
    pointSpread: extractPointSpread(competition) ?? null,
    isFeatured: extractIsFeatured(competition),
    winner,
    week
  };
}

// ESPN numbers playoff weeks from 1 again. They're stored here continuing on
// from the 18-week regular season (19 Wild Card, 20 Divisional, 21 Conference
// Championships, 22 Super Bowl) so they never collide with a regular-season
// week. Keep in sync with nflWeekLabel in frontend/src/lib/format.ts.
export const NFL_REGULAR_SEASON_WEEKS = 18;
export const NFL_SUPER_BOWL_WEEK = 22;
const ESPN_REGULAR_SEASON = 2;
const ESPN_POSTSEASON = 3;
const NFL_TEAM_NAMES = new Set(Object.values(NFL_TEAM_CODE_TO_NAME));

// Playoff matchups are "TBD" until the teams are decided, and the Pro Bowl
// isn't played between real teams - neither is a game to pick.
function isRealNflMatchup(game: NormalizedGame | null): game is NormalizedGame {
  return game !== null && NFL_TEAM_NAMES.has(game.homeTeam) && NFL_TEAM_NAMES.has(game.awayTeam);
}

// ESPN's Super Bowl is postseason week 4 or 5, depending on whether that
// season gives the Pro Bowl a week of its own.
function storedNflWeek(seasonType: number | undefined, espnWeek: number): number {
  return seasonType === ESPN_POSTSEASON ? Math.min(NFL_REGULAR_SEASON_WEEKS + espnWeek, NFL_SUPER_BOWL_WEEK) : espnWeek;
}

export async function fetchNflWeekFromEspn(season: number, week: number): Promise<NormalizedGame[]> {
  const isPostseason = week > NFL_REGULAR_SEASON_WEEKS;
  const seasonType = isPostseason ? ESPN_POSTSEASON : ESPN_REGULAR_SEASON;
  const espnWeeks = week === NFL_SUPER_BOWL_WEEK ? [4, 5] : [isPostseason ? week - NFL_REGULAR_SEASON_WEEKS : week];

  const games: NormalizedGame[] = [];
  for (const espnWeek of espnWeeks) {
    // The season goes in `dates` - ESPN silently ignores a `year` parameter and
    // answers with the current season instead.
    const events = (await fetchEspnEvents(
      `football/nfl/scoreboard?dates=${season}&seasontype=${seasonType}&week=${espnWeek}`
    )) as unknown as EspnEvent[];
    games.push(...events.map((event) => normalizeEspnNflEvent(event, week)).filter(isRealNflMatchup));
  }
  return games;
}

// Regular season and playoffs only - skips preseason.
export async function fetchNflGamesByDate(date: string): Promise<NormalizedGame[]> {
  const events = (await fetchEspnEvents(
    `football/nfl/scoreboard?dates=${date.replaceAll('-', '')}`
  )) as unknown as EspnEvent[];

  return events
    .filter((event) => event.season?.type === ESPN_REGULAR_SEASON || event.season?.type === ESPN_POSTSEASON)
    .map((event) => normalizeEspnNflEvent(event, storedNflWeek(event.season?.type, event.week?.number ?? 0)))
    .filter(isRealNflMatchup);
}

async function fetchEspnNbaGamesByDate(date: string): Promise<NbaGameItem[]> {
  const yyyymmdd = date.replaceAll('-', '');
  const events = await fetchEspnEvents(`basketball/nba/scoreboard?dates=${yyyymmdd}`);

  return events.map((event) => {
    const competition = Array.isArray(event.competitions) ? asRecord(event.competitions[0]) : {};
    const competitors = Array.isArray(competition.competitors) ? (competition.competitors as AnyRecord[]) : [];

    const home = competitors.find((team) => String(team.homeAway ?? '').toLowerCase() === 'home') ?? {};
    const away = competitors.find((team) => String(team.homeAway ?? '').toLowerCase() === 'away') ?? {};

    // NBA games are stored internally by abbreviation (e.g. "CHA"), not full team name,
    // so this must match that convention or upserts will fail to find the existing row.
    const homeName = pickString(asRecord(home.team).abbreviation, asRecord(home.team).displayName, home.displayName) ?? 'Unknown Home';
    const awayName = pickString(asRecord(away.team).abbreviation, asRecord(away.team).displayName, away.displayName) ?? 'Unknown Away';

    const homeScore = Number.isFinite(Number(home.score)) ? Number(home.score) : undefined;
    const awayScore = Number.isFinite(Number(away.score)) ? Number(away.score) : undefined;

    const statusObj = asRecord(competition.status);
    const statusType = asRecord(statusObj.type);
    const status = pickString(statusObj.type as string, statusType.detail, statusType.description, statusType.state) ?? 'Scheduled';

    const moneylinePrices = extractMoneylinePrices(competition);

    return {
      id: pickString(event.id, competition.id) ?? `${awayName}-${homeName}-${date}`,
      HomeTeam: homeName,
      AwayTeam: awayName,
      DateTime: pickString(competition.date, event.date) ?? new Date(0).toISOString(),
      Status: status,
      HomeTeamScore: homeScore,
      AwayTeamScore: awayScore,
      HomeMoneyline: moneylinePrices?.home,
      AwayMoneyline: moneylinePrices?.away,
      PointSpread: extractPointSpread(competition),
      IsFeatured: extractIsFeatured(competition)
    } as NbaGameItem;
  });
}

async function fetchEspnWnbaGamesByDate(date: string): Promise<WnbaGameItem[]> {
  const yyyymmdd = date.replaceAll('-', '');
  const events = await fetchEspnEvents(`basketball/wnba/scoreboard?dates=${yyyymmdd}`);

  return events.map((event) => {
    const competition = Array.isArray(event.competitions) ? asRecord(event.competitions[0]) : {};
    const competitors = Array.isArray(competition.competitors) ? (competition.competitors as AnyRecord[]) : [];

    const home = competitors.find((team) => String(team.homeAway ?? '').toLowerCase() === 'home') ?? {};
    const away = competitors.find((team) => String(team.homeAway ?? '').toLowerCase() === 'away') ?? {};

    // Stored internally by abbreviation (e.g. "CHI"), not full team name, so
    // this must match that convention or upserts will fail to find the
    // existing row.
    const homeName = pickString(asRecord(home.team).abbreviation, asRecord(home.team).displayName, home.displayName) ?? 'Unknown Home';
    const awayName = pickString(asRecord(away.team).abbreviation, asRecord(away.team).displayName, away.displayName) ?? 'Unknown Away';

    const homeScore = Number.isFinite(Number(home.score)) ? Number(home.score) : undefined;
    const awayScore = Number.isFinite(Number(away.score)) ? Number(away.score) : undefined;

    const statusObj = asRecord(competition.status);
    const statusType = asRecord(statusObj.type);
    const status = pickString(statusObj.type as string, statusType.detail, statusType.description, statusType.state) ?? 'Scheduled';

    const moneylinePrices = extractMoneylinePrices(competition);

    return {
      id: pickString(event.id, competition.id) ?? `${awayName}-${homeName}-${date}`,
      HomeTeam: homeName,
      AwayTeam: awayName,
      DateTime: pickString(competition.date, event.date) ?? new Date(0).toISOString(),
      Status: status,
      HomeTeamScore: homeScore,
      AwayTeamScore: awayScore,
      HomeMoneyline: moneylinePrices?.home,
      AwayMoneyline: moneylinePrices?.away,
      PointSpread: extractPointSpread(competition),
      IsFeatured: extractIsFeatured(competition)
    } as WnbaGameItem;
  });
}

export async function fetchWnbaGamesByDate(date: string): Promise<WnbaGameItem[]> {
  try {
    return await fetchEspnWnbaGamesByDate(date);
  } catch (error) {
    console.warn('[espn] WNBA feed failed:', error);
    return [];
  }
}

async function fetchEspnMlbGamesByDate(date: string): Promise<MlbGameItem[]> {
  const yyyymmdd = date.replaceAll('-', '');
  const events = await fetchEspnEvents(`baseball/mlb/scoreboard?dates=${yyyymmdd}`);

  return events.map((event) => {
    const competition = Array.isArray(event.competitions) ? asRecord(event.competitions[0]) : {};
    const competitors = Array.isArray(competition.competitors) ? (competition.competitors as AnyRecord[]) : [];

    const home = competitors.find((team) => String(team.homeAway ?? '').toLowerCase() === 'home') ?? {};
    const away = competitors.find((team) => String(team.homeAway ?? '').toLowerCase() === 'away') ?? {};

    // Stored internally by abbreviation (e.g. "NYY"), not full team name, so
    // this must match that convention or upserts will fail to find the
    // existing row.
    const homeName = pickString(asRecord(home.team).abbreviation, asRecord(home.team).displayName, home.displayName) ?? 'Unknown Home';
    const awayName = pickString(asRecord(away.team).abbreviation, asRecord(away.team).displayName, away.displayName) ?? 'Unknown Away';

    const homeScore = Number.isFinite(Number(home.score)) ? Number(home.score) : undefined;
    const awayScore = Number.isFinite(Number(away.score)) ? Number(away.score) : undefined;

    const statusObj = asRecord(competition.status);
    const statusType = asRecord(statusObj.type);
    const status = pickString(statusObj.type as string, statusType.detail, statusType.description, statusType.state) ?? 'Scheduled';

    const moneylinePrices = extractMoneylinePrices(competition);

    return {
      id: pickString(event.id, competition.id) ?? `${awayName}-${homeName}-${date}`,
      HomeTeam: homeName,
      AwayTeam: awayName,
      DateTime: pickString(competition.date, event.date) ?? new Date(0).toISOString(),
      Status: status,
      HomeTeamScore: homeScore,
      AwayTeamScore: awayScore,
      HomeMoneyline: moneylinePrices?.home,
      AwayMoneyline: moneylinePrices?.away,
      PointSpread: extractPointSpread(competition),
      IsFeatured: extractIsFeatured(competition)
    } as MlbGameItem;
  });
}

export async function fetchMlbGamesByDate(date: string): Promise<MlbGameItem[]> {
  try {
    return await fetchEspnMlbGamesByDate(date);
  } catch (error) {
    console.warn('[espn] MLB feed failed:', error);
    return [];
  }
}

async function fetchEspnCbbGamesByDate(date: string): Promise<CbbGameItem[]> {
  const yyyymmdd = date.replaceAll('-', '');
  // groups=50 asks ESPN for all Division I games, not just the small "featured" slate
  // its scoreboard shows by default - needed since conference tournaments span far
  // more schools than the handful ESPN highlights.
  const events = await fetchEspnEvents(`basketball/mens-college-basketball/scoreboard?dates=${yyyymmdd}&groups=50&limit=400`);

  return events.map((event) => {
    const competition = Array.isArray(event.competitions) ? asRecord(event.competitions[0]) : {};
    const competitors = Array.isArray(competition.competitors) ? (competition.competitors as AnyRecord[]) : [];

    const home = competitors.find((team) => String(team.homeAway ?? '').toLowerCase() === 'home') ?? {};
    const away = competitors.find((team) => String(team.homeAway ?? '').toLowerCase() === 'away') ?? {};

    // College team names are matched against bare school names (e.g. "Butler"), so prefer
    // ESPN's shortDisplayName/location over displayName, which includes the mascot
    // ("Butler Bulldogs") and would fail that match.
    const homeName = pickString(asRecord(home.team).shortDisplayName, asRecord(home.team).location, asRecord(home.team).displayName) ?? 'Unknown Home';
    const awayName = pickString(asRecord(away.team).shortDisplayName, asRecord(away.team).location, asRecord(away.team).displayName) ?? 'Unknown Away';

    const homeScore = Number.isFinite(Number(home.score)) ? Number(home.score) : undefined;
    const awayScore = Number.isFinite(Number(away.score)) ? Number(away.score) : undefined;

    const statusObj = asRecord(competition.status);
    const statusType = asRecord(statusObj.type);
    const status = pickString(statusObj.type as string, statusType.detail, statusType.description, statusType.state) ?? 'Scheduled';

    const moneylinePrices = extractMoneylinePrices(competition);

    return {
      GameID: Number(pickString(event.id, competition.id) ?? String(Date.now())),
      HomeTeam: homeName,
      AwayTeam: awayName,
      DateTime: pickString(competition.date, event.date) ?? new Date(0).toISOString(),
      Status: status,
      HomeTeamScore: homeScore,
      AwayTeamScore: awayScore,
      HomeMoneyline: moneylinePrices?.home,
      AwayMoneyline: moneylinePrices?.away,
      PointSpread: extractPointSpread(competition),
      IsFeatured: extractIsFeatured(competition)
    } as CbbGameItem;
  });
}

async function fetchEspnCfbGamesByDate(date: string): Promise<CfbGameItem[]> {
  const yyyymmdd = date.replaceAll('-', '');
  // groups=80 asks ESPN for all FBS games, not just the small "featured" slate
  // its scoreboard shows by default.
  const events = await fetchEspnEvents(`football/college-football/scoreboard?dates=${yyyymmdd}&groups=80&limit=400`);

  return events.map((event) => {
    const competition = Array.isArray(event.competitions) ? asRecord(event.competitions[0]) : {};
    const competitors = Array.isArray(competition.competitors) ? (competition.competitors as AnyRecord[]) : [];

    const home = competitors.find((team) => String(team.homeAway ?? '').toLowerCase() === 'home') ?? {};
    const away = competitors.find((team) => String(team.homeAway ?? '').toLowerCase() === 'away') ?? {};

    // College team names are matched against bare school names (e.g. "Georgia"), so prefer
    // ESPN's shortDisplayName/location over displayName, which includes the mascot
    // ("Georgia Bulldogs") and would fail that match.
    const homeName = pickString(asRecord(home.team).shortDisplayName, asRecord(home.team).location, asRecord(home.team).displayName) ?? 'Unknown Home';
    const awayName = pickString(asRecord(away.team).shortDisplayName, asRecord(away.team).location, asRecord(away.team).displayName) ?? 'Unknown Away';

    const homeScore = Number.isFinite(Number(home.score)) ? Number(home.score) : undefined;
    const awayScore = Number.isFinite(Number(away.score)) ? Number(away.score) : undefined;

    const statusObj = asRecord(competition.status);
    const statusType = asRecord(statusObj.type);
    const status = pickString(statusObj.type as string, statusType.detail, statusType.description, statusType.state) ?? 'Scheduled';

    const moneylinePrices = extractMoneylinePrices(competition);

    return {
      GameID: Number(pickString(event.id, competition.id) ?? String(Date.now())),
      HomeTeam: homeName,
      AwayTeam: awayName,
      DateTime: pickString(competition.date, event.date) ?? new Date(0).toISOString(),
      Status: status,
      HomeTeamScore: homeScore,
      AwayTeamScore: awayScore,
      HomeMoneyline: moneylinePrices?.home,
      AwayMoneyline: moneylinePrices?.away,
      PointSpread: extractPointSpread(competition),
      IsFeatured: extractIsFeatured(competition)
    } as CfbGameItem;
  });
}

export async function fetchCfbGamesByDate(date: string): Promise<CfbGameItem[]> {
  try {
    return await fetchEspnCfbGamesByDate(date);
  } catch (error) {
    console.warn('[espn] CFB feed failed:', error);
    return [];
  }
}

export async function fetchNbaGamesByDate(date: string): Promise<NbaGameItem[]> {
  try {
    return await fetchEspnNbaGamesByDate(date);
  } catch (error) {
    console.warn('[espn] NBA feed failed:', error);
    return [];
  }
}

export async function fetchCbbGamesByDate(date: string): Promise<CbbGameItem[]> {
  try {
    return await fetchEspnCbbGamesByDate(date);
  } catch (error) {
    console.warn('[espn] CBB feed failed:', error);
    return [];
  }
}

// Leagues pulled into the shared soccer pool. All follow the same ESPN
// site-api path pattern (soccer/<league-code>), so adding another league is
// just another entry here.
const SOCCER_LEAGUE_PATHS = ['uefa.champions', 'eng.1', 'esp.1', 'ger.1', 'usa.1'];

// DraftKings point spread (via ESPN's scoreboard, already fetched - no extra
// call) - the absolute margin the favorite is expected to win by. A backup
// signal alongside moneyline for keeping the Streak slate competitive (a
// blowout sometimes has its moneyline pulled entirely while the spread stays
// posted). Only basketball/football carry a flat numeric spread like this -
// soccer's handicap is a different (goal-based) shape, so this only applies
// to NFL/NBA/NCAAM. Returns undefined once no longer posted.
function extractPointSpread(competition: AnyRecord): number | undefined {
  const odds = Array.isArray(competition.odds) ? (competition.odds as AnyRecord[]) : [];
  const spread = Number(odds[0]?.spread);
  return Number.isFinite(spread) ? Math.abs(spread) : undefined;
}

// Major national TV/streaming networks - as opposed to ESPN+ (ESPN's
// long-tail streaming-only tier for lower-profile games) or a conference's
// own in-house network (ACCN, SECN, Big Ten Network, MEAC Network, Summit
// League Network, Patriot League TV, etc.), which don't indicate a marquee
// game.
const STREAK_MAJOR_BROADCAST_NETWORKS = new Set([
  'espn', 'espn2', 'abc', 'fox', 'fs1', 'fs2', 'cbs', 'cbssn', 'nbc', 'tnt', 'trutv',
  'peacock', 'paramount+', 'prime video', 'amazon prime video'
]);

// A "marquee" matchup, used to prioritize the Streak slate when a sport has
// far more games on a given day than the per-sport cap: either side is a
// ranked team (ESPN's AP-poll-style curatedRank, college sports only - pro
// leagues report 99/"unranked" for every team, so this never fires there),
// or the game is carried on a major national network rather than ESPN+ or a
// conference's own channel.
function extractIsFeatured(competition: AnyRecord): boolean {
  const competitors = Array.isArray(competition.competitors) ? (competition.competitors as AnyRecord[]) : [];
  const hasRankedTeam = competitors.some((c) => {
    const rank = Number(asRecord(c.curatedRank).current);
    return Number.isFinite(rank) && rank >= 1 && rank <= 25;
  });
  if (hasRankedTeam) return true;

  const broadcasts = Array.isArray(competition.broadcasts) ? (competition.broadcasts as AnyRecord[]) : [];
  return broadcasts.some((b) => {
    const names = Array.isArray(b.names) ? (b.names as unknown[]) : [];
    return names.some((name) => STREAK_MAJOR_BROADCAST_NETWORKS.has(String(name).trim().toLowerCase()));
  });
}

// DraftKings moneyline odds (via ESPN's scoreboard, already fetched - no
// extra call). Returns undefined for either side once odds are no longer
// posted (the game has started or finished) or the book has them "OFF".
function extractMoneylinePrices(competition: AnyRecord): { home: number; away: number } | undefined {
  const odds = Array.isArray(competition.odds) ? (competition.odds as AnyRecord[]) : [];
  const moneyline = asRecord(odds[0]?.moneyline);
  if (!moneyline.home || !moneyline.away) return undefined;

  const homePrice = Number(asRecord(asRecord(moneyline.home).close ?? asRecord(moneyline.home).open).odds);
  const awayPrice = Number(asRecord(asRecord(moneyline.away).close ?? asRecord(moneyline.away).open).odds);
  if (!Number.isFinite(homePrice) || !Number.isFinite(awayPrice)) return undefined;

  return { home: homePrice, away: awayPrice };
}

// Whichever side has the negative (shorter) price is the favorite. Returns
// undefined when no odds are posted, or it's a pick'em (equal prices).
function extractSoccerFavorite(competition: AnyRecord, homeName: string, awayName: string): string | undefined {
  const prices = extractMoneylinePrices(competition);
  if (!prices || prices.home === prices.away) return undefined;
  return prices.home < prices.away ? homeName : awayName;
}

async function fetchEspnSoccerGamesByDate(date: string, leaguePath: string): Promise<EspnSoccerGameItem[]> {
  const yyyymmdd = date.replaceAll('-', '');
  const events = await fetchEspnEvents(`soccer/${leaguePath}/scoreboard?dates=${yyyymmdd}`);

  return events.map((event) => {
    const competition = Array.isArray(event.competitions) ? asRecord(event.competitions[0]) : {};
    const competitors = Array.isArray(competition.competitors) ? (competition.competitors as AnyRecord[]) : [];

    const home = competitors.find((team) => String(team.homeAway ?? '').toLowerCase() === 'home') ?? {};
    const away = competitors.find((team) => String(team.homeAway ?? '').toLowerCase() === 'away') ?? {};

    const homeName = pickString(asRecord(home.team).displayName, asRecord(home.team).name, home.displayName, home.name) ?? 'Unknown Home';
    const awayName = pickString(asRecord(away.team).displayName, asRecord(away.team).name, away.displayName, away.name) ?? 'Unknown Away';

    const homeScore = Number.isFinite(Number(home.score)) ? Number(home.score) : undefined;
    const awayScore = Number.isFinite(Number(away.score)) ? Number(away.score) : undefined;

    const statusObj = asRecord(competition.status);
    const statusType = asRecord(statusObj.type);
    const status = pickString(statusObj.type as string, statusType.detail, statusType.description, statusType.state) ?? 'Scheduled';

    const winner =
      String(asRecord(home).winner ?? '').toLowerCase() === 'true'
        ? homeName
        : String(asRecord(away).winner ?? '').toLowerCase() === 'true'
          ? awayName
          : undefined;

    const moneylinePrices = extractMoneylinePrices(competition);

    return {
      GameID: Number(pickString(event.id, competition.id) ?? String(Date.now())),
      HomeTeam: homeName,
      AwayTeam: awayName,
      DateTime: pickString(competition.date, event.date) ?? new Date(0).toISOString(),
      Status: status,
      HomeTeamScore: homeScore,
      AwayTeamScore: awayScore,
      WinningTeam: winner,
      FavoriteTeam: extractSoccerFavorite(competition, homeName, awayName),
      HomeMoneyline: moneylinePrices?.home,
      AwayMoneyline: moneylinePrices?.away,
      IsFeatured: extractIsFeatured(competition)
    } as EspnSoccerGameItem;
  });
}

export async function fetchSoccerGamesByDate(date: string): Promise<SoccerGameItem[]> {
  const espnGames: EspnSoccerGameItem[] = [];
  for (const leaguePath of SOCCER_LEAGUE_PATHS) {
    try {
      const games = await fetchEspnSoccerGamesByDate(date, leaguePath);
      espnGames.push(...games);
    } catch (error) {
      console.warn(`[espn] soccer feed failed for ${leaguePath}:`, error);
    }
  }
  return espnGames;
}

async function fetchEspnNhlGamesByDate(date: string): Promise<NhlGameItem[]> {
  const events = await fetchEspnEvents(`hockey/nhl/scoreboard?dates=${date.replaceAll('-', '')}`);

  return events.map((event) => {
    const competition = Array.isArray(event.competitions) ? asRecord(event.competitions[0]) : {};
    const competitors = Array.isArray(competition.competitors) ? (competition.competitors as AnyRecord[]) : [];
    const home = asRecord(competitors.find((team) => team.homeAway === 'home'));
    const away = asRecord(competitors.find((team) => team.homeAway === 'away'));

    // Stored by this app's own team codes (e.g. "VEG", not ESPN's "VGK"), so
    // existing rows, saved picks and logos keep matching.
    const homeTeam = canonicalizeNhlTeamCode(pickString(asRecord(home.team).abbreviation) ?? 'Unknown Home');
    const awayTeam = canonicalizeNhlTeamCode(pickString(asRecord(away.team).abbreviation) ?? 'Unknown Away');

    const statusType = asRecord(asRecord(competition.status).type);
    const hasStarted = statusType.state !== 'pre';
    const score = (side: AnyRecord) =>
      hasStarted && pickString(side.score) && Number.isFinite(Number(side.score)) ? Number(side.score) : undefined;
    const winner =
      statusType.completed === true ? (home.winner === true ? homeTeam : away.winner === true ? awayTeam : undefined) : undefined;

    return {
      // Keyed by team+date rather than ESPN's event id because that's how every
      // NHL game already in the database is keyed.
      GameID: `${awayTeam}-${homeTeam}-${date}`,
      HomeTeam: homeTeam,
      AwayTeam: awayTeam,
      DateTimeUTC: pickString(competition.date, event.date),
      Status: pickString(statusType.detail, statusType.description, statusType.state) ?? 'Scheduled',
      HomeTeamScore: score(home),
      AwayTeamScore: score(away),
      WinningTeam: winner
    } as NhlGameItem;
  });
}

export async function fetchNhlGamesByDate(date: string): Promise<NhlGameItem[]> {
  try {
    return await fetchEspnNhlGamesByDate(date);
  } catch (error) {
    console.warn('[espn] NHL feed failed:', error);
    return [];
  }
}

export type NormalizedGame = {
  providerGameId: string;
  sport: 'NFL' | 'NBA' | 'WNBA' | 'MLB' | 'NCAAM' | 'NCAAF' | 'NHL' | 'SOCCER';
  homeTeam: string;
  awayTeam: string;
  startTime: string;
  status: string;
  homeScore: number | null;
  awayScore: number | null;
  winner: string | null;
  week: number | null;
  favoriteTeam?: string | null;
  homeMoneyline?: number | null;
  awayMoneyline?: number | null;
  pointSpread?: number | null;
  isFeatured?: boolean;
};

function normalizeCommonGame(item: AnyRecord): {
  providerGameId: string;
  homeTeam: string;
  awayTeam: string;
  startTime: string;
  status: string;
  homeScore: number | null;
  awayScore: number | null;
  winner: string | null;
  week: number | null;
  homeMoneyline: number | null;
  awayMoneyline: number | null;
  pointSpread: number | null;
  isFeatured: boolean;
} {
  const { homeTeam, awayTeam } = extractTeams(item);
  const { homeScore, awayScore } = extractScores(item);

  const providerGameId = String(
    pickString(item.GameID as string, item.id as string, asRecord(item.game).id as string, item.fixture_id as string) ??
      pickNumber(item.GameID, item.id, asRecord(item.game).id, item.fixture_id) ??
      `${homeTeam ?? 'HOME'}-${awayTeam ?? 'AWAY'}-${extractDateTime(item)}`
  );

  const winner =
    pickString(item.WinningTeam, item.winner as string, teamNameFrom(asRecord(item.winnerTeam)), teamNameFrom(asRecord(asRecord(item.teams).winner))) ??
    inferWinnerFromScores(homeTeam, awayTeam, homeScore, awayScore);

  const homeMoneyline = pickNumber(item.HomeMoneyline) ?? null;
  const awayMoneyline = pickNumber(item.AwayMoneyline) ?? null;
  const pointSpread = pickNumber(item.PointSpread) ?? null;
  const isFeatured = item.IsFeatured === true;

  return {
    providerGameId,
    homeTeam: homeTeam ?? 'Unknown Home',
    awayTeam: awayTeam ?? 'Unknown Away',
    startTime: extractDateTime(item),
    status: extractStatus(item),
    homeScore,
    awayScore,
    winner,
    week: null,
    homeMoneyline,
    awayMoneyline,
    pointSpread,
    isFeatured
  };
}

export function normalizeNbaGame(item: NbaGameItem): NormalizedGame {
  const normalized = normalizeCommonGame(asRecord(item));
  const homeTeam = canonicalizeNbaTeamName(normalized.homeTeam);
  const awayTeam = canonicalizeNbaTeamName(normalized.awayTeam);
  let winner = normalized.winner;
  if (winner) {
    winner = canonicalizeNbaTeamName(winner);
  }
  return { ...normalized, sport: 'NBA', homeTeam, awayTeam, winner };
}

export function normalizeWnbaGame(item: WnbaGameItem): NormalizedGame {
  const normalized = normalizeCommonGame(asRecord(item));
  return { ...normalized, sport: 'WNBA' };
}

export function normalizeMlbGame(item: MlbGameItem): NormalizedGame {
  const normalized = normalizeCommonGame(asRecord(item));
  return { ...normalized, sport: 'MLB' };
}

export function normalizeCbbGame(item: CbbGameItem): NormalizedGame {
  const normalized = normalizeCommonGame(asRecord(item));
  return { ...normalized, sport: 'NCAAM' };
}

export function normalizeCfbGame(item: CfbGameItem): NormalizedGame {
  const normalized = normalizeCommonGame(asRecord(item));
  return { ...normalized, sport: 'NCAAF' };
}

export function normalizeNhlGame(item: NhlGameItem): NormalizedGame {
  const normalized = normalizeCommonGame(asRecord(item));
  return { ...normalized, sport: 'NHL' };
}

export function normalizeSoccerGame(item: SoccerGameItem): NormalizedGame {
  const record = asRecord(item);
  const merged: AnyRecord = {
    ...record,
    HomeTeam: pickString(record.HomeTeam, record.HomeTeamName),
    AwayTeam: pickString(record.AwayTeam, record.AwayTeamName),
    DateTimeUTC: pickString(record.DateTimeUTC, record.DateTime)
  };

  const normalized = normalizeCommonGame(merged);
  const homeTeam = canonicalizeSoccerTeamName(normalized.homeTeam);
  const awayTeam = canonicalizeSoccerTeamName(normalized.awayTeam);
  const winner = normalized.winner ? canonicalizeSoccerTeamName(normalized.winner) : null;
  const favoriteTeam = record.FavoriteTeam ? canonicalizeSoccerTeamName(String(record.FavoriteTeam)) : null;
  return { ...normalized, sport: 'SOCCER', homeTeam, awayTeam, winner, favoriteTeam };
}
