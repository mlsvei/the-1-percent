import { config } from '../config.js';

type AnyRecord = Record<string, unknown>;

type NflScheduleItem = {
  GameID?: number;
  HomeTeam?: string;
  AwayTeam?: string;
  DateTime?: string;
  Status?: string;
  HomeScore?: number;
  AwayScore?: number;
  WinningTeam?: string;
  Week?: number;
} & AnyRecord;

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

function withTemplate(template: string, values: Record<string, string>): string {
  let result = template;
  for (const [key, value] of Object.entries(values)) {
    result = result.replaceAll(`{${key}}`, value);
  }
  return result;
}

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

function isLikelyFinalStatus(status: string): boolean {
  const normalized = status.trim().toLowerCase();
  return (
    normalized.includes('final') ||
    normalized === 'off' ||
    normalized.startsWith('f/') ||
    normalized.startsWith('f ') ||
    normalized.includes('complete')
  );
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

function unwrapArrayPayload<T>(json: unknown): T[] {
  if (Array.isArray(json)) return json as T[];

  const body = asRecord(json);
  if (Array.isArray(body.response)) return body.response as T[];
  if (Array.isArray(body.data)) return body.data as T[];
  if (Array.isArray(body.games)) return body.games as T[];

  return [];
}

async function getJsonArray<T>(url: string): Promise<T[]> {
  if (!config.sportsDataIo.apiKey) {
    throw new Error('SPORTSDATAAPI_KEY (or SPORTSDATAIO_API_KEY) is required for ingest');
  }

  const response = await fetch(url, {
    headers: {
      // SportsDataAPI
      'x-apisports-key': config.sportsDataIo.apiKey,
      // SportsDataIO (backward compatible)
      'Ocp-Apim-Subscription-Key': config.sportsDataIo.apiKey
    }
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Sports feed request failed: ${response.status} ${response.statusText} - ${text}`);
  }

  const body = (await response.json()) as unknown;
  return unwrapArrayPayload<T>(body);
}

export async function fetchNflSchedules(season: number): Promise<NflScheduleItem[]> {
  const url = withTemplate(config.sportsDataIo.nflSchedulesUrlTemplate, { season: String(season) });
  return getJsonArray<NflScheduleItem>(url);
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

// Free, unofficial, no API key required - used as the primary NFL score source so
// grading doesn't depend on SportsDataIO's call quota. Falls back to SportsDataIO
// (see syncNflContest) if ESPN's endpoint is unreachable or changes shape.
export async function fetchNflWeekFromEspn(season: number, week: number): Promise<NormalizedGame[]> {
  const url = `https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?year=${season}&seasontype=2&week=${week}`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`ESPN scoreboard request failed: ${response.status} ${response.statusText}`);
  }

  const body = (await response.json()) as { events?: EspnEvent[] };
  const events = body.events ?? [];

  return events
    .map((event) => normalizeEspnNflEvent(event, week))
    .filter((game): game is NormalizedGame => game !== null);
}

// Same scoreboard endpoint with no `week` param - ESPN defaults to the current week,
// which it also reports back in the response body. Used by the Streak for the Peak
// daily multi-sport ingest, which needs "whatever week it is right now" without
// already having games seeded to infer it from (unlike fetchNflGamesFromEspn).
export async function fetchNflCurrentWeekFromEspn(season: number): Promise<NormalizedGame[]> {
  const url = `https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?year=${season}&seasontype=2`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`ESPN scoreboard request failed: ${response.status} ${response.statusText}`);
  }

  const body = (await response.json()) as { events?: EspnEvent[]; week?: { number?: number } };
  const events = body.events ?? [];
  const week = body.week?.number ?? 0;

  return events
    .map((event) => normalizeEspnNflEvent(event, week))
    .filter((game): game is NormalizedGame => game !== null);
}

async function fetchEspnNbaGamesByDate(date: string): Promise<NbaGameItem[]> {
  const yyyymmdd = date.replaceAll('-', '');
  const url = `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${yyyymmdd}`;

  const response = await fetch(url);
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`ESPN NBA request failed: ${response.status} ${response.statusText} - ${text}`);
  }

  const body = asRecord((await response.json()) as unknown);
  const events = Array.isArray(body.events) ? (body.events as AnyRecord[]) : [];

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
  const url = `https://site.api.espn.com/apis/site/v2/sports/basketball/wnba/scoreboard?dates=${yyyymmdd}`;

  const response = await fetch(url);
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`ESPN WNBA request failed: ${response.status} ${response.statusText} - ${text}`);
  }

  const body = asRecord((await response.json()) as unknown);
  const events = Array.isArray(body.events) ? (body.events as AnyRecord[]) : [];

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
  const url = `https://site.api.espn.com/apis/site/v2/sports/baseball/mlb/scoreboard?dates=${yyyymmdd}`;

  const response = await fetch(url);
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`ESPN MLB request failed: ${response.status} ${response.statusText} - ${text}`);
  }

  const body = asRecord((await response.json()) as unknown);
  const events = Array.isArray(body.events) ? (body.events as AnyRecord[]) : [];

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
  const url = `https://site.api.espn.com/apis/site/v2/sports/basketball/mens-college-basketball/scoreboard?dates=${yyyymmdd}&groups=50&limit=400`;

  const response = await fetch(url);
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`ESPN CBB request failed: ${response.status} ${response.statusText} - ${text}`);
  }

  const body = asRecord((await response.json()) as unknown);
  const events = Array.isArray(body.events) ? (body.events as AnyRecord[]) : [];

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
  const url = `https://site.api.espn.com/apis/site/v2/sports/football/college-football/scoreboard?dates=${yyyymmdd}&groups=80&limit=400`;

  const response = await fetch(url);
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`ESPN CFB request failed: ${response.status} ${response.statusText} - ${text}`);
  }

  const body = asRecord((await response.json()) as unknown);
  const events = Array.isArray(body.events) ? (body.events as AnyRecord[]) : [];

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
    const espn = await fetchEspnNbaGamesByDate(date);
    if (espn.length > 0) return espn;
  } catch (error) {
    console.warn('[espn] NBA feed failed, trying SportsData fallback:', error);
  }

  if (config.sportsDataIo.apiKey) {
    try {
      const url = withTemplate(config.sportsDataIo.nbaGamesByDateUrlTemplate, { date });
      return await getJsonArray<NbaGameItem>(url);
    } catch (error) {
      console.warn('[sportsdataio] NBA feed failed:', error);
    }
  }

  return [];
}

export async function fetchCbbGamesByDate(date: string): Promise<CbbGameItem[]> {
  // ESPN is more reliable for public CBB scoreboard data in this environment.
  try {
    const espn = await fetchEspnCbbGamesByDate(date);
    if (espn.length > 0) return espn;
  } catch (error) {
    console.warn('[espn] CBB feed failed, trying SportsData fallback:', error);
  }

  if (config.sportsDataIo.apiKey) {
    try {
      const url = withTemplate(config.sportsDataIo.cbbGamesByDateUrlTemplate, { date });
      return await getJsonArray<CbbGameItem>(url);
    } catch (error) {
      console.warn('[sportsdataio] CBB feed failed:', error);
    }
  }

  return [];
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
  const url = `https://site.api.espn.com/apis/site/v2/sports/soccer/${leaguePath}/scoreboard?dates=${yyyymmdd}`;

  const response = await fetch(url);
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`ESPN soccer request failed: ${response.status} ${response.statusText} - ${text}`);
  }

  const body = asRecord((await response.json()) as unknown);
  const events = Array.isArray(body.events) ? (body.events as AnyRecord[]) : [];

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
  if (espnGames.length > 0) return espnGames;

  if (config.sportsDataIo.apiKey) {
    try {
      // Use CompetitionDetails/UCL because this key has access to that endpoint.
      const url = 'https://api.sportsdata.io/v4/soccer/scores/json/CompetitionDetails/UCL';
      const response = await fetch(url, {
        headers: {
          'x-apisports-key': config.sportsDataIo.apiKey,
          'Ocp-Apim-Subscription-Key': config.sportsDataIo.apiKey
        }
      });

      if (!response.ok) {
        const text = await response.text();
        throw new Error('Sports feed request failed: ' + response.status + ' ' + response.statusText + ' - ' + text);
      }

      const body = asRecord((await response.json()) as unknown);
      const games = Array.isArray(body.Games) ? (body.Games as SoccerGameItem[]) : [];
      const filtered = games.filter((game) => {
        const rec = asRecord(game);
        const dt = pickString(rec.DateTime, rec.DateTimeUTC);
        if (!dt) return false;
        return new Date(dt).toISOString().slice(0, 10) === date;
      });

      if (filtered.length > 0) return filtered;
    } catch (error) {
      console.warn('[sportsdataio] soccer feed failed:', error);
    }
  }

  return [];
}

type NhlOfficialNormalized = {
  awayTeam: string;
  homeTeam: string;
  awayScore: number | null;
  homeScore: number | null;
  status: string;
  winner: string | null;
  startTimeUtc: string | null;
};

async function fetchNhlOfficialByDate(date: string): Promise<NhlOfficialNormalized[]> {
  const url =     'https://api-web.nhle.com/v1/score/' + encodeURIComponent(date);

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`NHL official request failed: ${response.status} ${response.statusText}`);
  }

  const body = asRecord((await response.json()) as unknown);
  const games = Array.isArray(body.games) ? (body.games as AnyRecord[]) : [];

  return games.map((game) => {
    const away = asRecord(game.awayTeam);
    const home = asRecord(game.homeTeam);
    const awayTeam = canonicalizeNhlTeamCode(String(pickString(away.abbrev, away.abbreviation) ?? ''));
    const homeTeam = canonicalizeNhlTeamCode(String(pickString(home.abbrev, home.abbreviation) ?? ''));

    const awayScoreRaw = pickNumber(away.score);
    const homeScoreRaw = pickNumber(home.score);
    const awayScore = awayScoreRaw ?? null;
    const homeScore = homeScoreRaw ?? null;

    const gameState = String(pickString(game.gameState, game.gameScheduleState) ?? 'Scheduled');
    const status = isLikelyFinalStatus(gameState) ? 'Final' : gameState;

    const winner =
      typeof awayScore === 'number' && typeof homeScore === 'number'
        ? awayScore === homeScore
          ? null
          : awayScore > homeScore
            ? awayTeam
            : homeTeam
        : null;

    return {
      awayTeam,
      homeTeam,
      awayScore,
      homeScore,
      status,
      winner,
      startTimeUtc: pickString(game.startTimeUTC, game.startTimeUtc) ?? null
    };
  });
}

export async function fetchNhlGamesByDate(date: string): Promise<NhlGameItem[]> {
  let official: NhlOfficialNormalized[] = [];
  try {
    official = await fetchNhlOfficialByDate(date);
  } catch (error) {
    console.warn('[nhl] official feed unavailable:', error);
  }

  let primary: NhlGameItem[] = [];
  if (config.sportsDataIo.apiKey) {
    try {
      const url = withTemplate(config.sportsDataIo.nhlGamesByDateUrlTemplate, { date });
      primary = await getJsonArray<NhlGameItem>(url);
    } catch (error) {
      console.warn('[sportsdataio] NHL feed unavailable:', error);
    }
  }

  if (primary.length === 0) {
    // SportsDataIO unavailable (no key, quota, or empty feed) - build entirely from the
    // free official NHL feed instead of failing the sync.
    return official.map((game) => ({
      GameID: `${game.awayTeam}-${game.homeTeam}-${date}`,
      HomeTeam: game.homeTeam,
      AwayTeam: game.awayTeam,
      DateTimeUTC: game.startTimeUtc ?? undefined,
      Status: game.status,
      HomeTeamScore: game.homeScore ?? undefined,
      AwayTeamScore: game.awayScore ?? undefined,
      WinningTeam: game.winner ?? undefined
    })) as unknown as NhlGameItem[];
  }

  const officialByMatch = new Map(official.map((game) => [`${game.awayTeam}@${game.homeTeam}`, game]));

  return primary.map((item) => {
    const awayTeam = canonicalizeNhlTeamCode(String(item.AwayTeam ?? ''));
    const homeTeam = canonicalizeNhlTeamCode(String(item.HomeTeam ?? ''));
    const key = `${awayTeam}@${homeTeam}`;
    const official = officialByMatch.get(key);
    // Always key NHL games by team+date rather than SportsDataIO's own
    // native GameID. SportsDataIO's by-date feed can stop returning a game
    // entirely once it's old enough (seen for completed games some hours
    // later), at which point this function falls all the way back to the
    // official-feed-only branch above, which has always used this same
    // team+date id. If this merge branch kept SportsDataIO's native id
    // instead, that fallback would mint a different id for the same real
    // game, the existing row would never be matched again, and - since a
    // finalized day's candidate pool only accepts already-known ids - the
    // correct final score would be computed but silently discarded instead
    // of ever reaching the stuck row.
    const canonicalGameId = `${awayTeam || item.AwayTeam}-${homeTeam || item.HomeTeam}-${date}`;

    if (!official) {
      return {
        ...item,
        GameID: canonicalGameId,
        AwayTeam: awayTeam || item.AwayTeam,
        HomeTeam: homeTeam || item.HomeTeam
      };
    }

    const next: NhlGameItem = {
      ...item,
      GameID: canonicalGameId,
      AwayTeam: awayTeam || item.AwayTeam,
      HomeTeam: homeTeam || item.HomeTeam
    };

    // The official feed is authoritative once IT says a game is over: trust
    // its score/winner/status outright rather than only filling gaps, even
    // when SportsDataIO's own fields look "meaningful" (non-zero). Seen in
    // practice for OT/shootout games - SportsDataIO can keep reporting a
    // stale mid-game snapshot (e.g. tied at the end of regulation, caught
    // right as the game went to overtime) well after the official feed has
    // the real final score, and a tied score computes a null winner, which
    // leaves the pick ungradeable until this is corrected.
    const officialIsFinal = official.status === 'Final';
    const primaryIsFinal = isLikelyFinalStatus(String(item.Status ?? ''));

    if (officialIsFinal && !primaryIsFinal) {
      next.AwayTeamScore = official.awayScore ?? next.AwayTeamScore;
      next.HomeTeamScore = official.homeScore ?? next.HomeTeamScore;
      next.WinningTeam = official.winner ?? next.WinningTeam;
      next.Status = official.status;
    } else {
      const primaryHasMeaningfulScore =
        typeof item.AwayTeamScore === 'number' &&
        typeof item.HomeTeamScore === 'number' &&
        (item.AwayTeamScore !== 0 || item.HomeTeamScore !== 0);

      if (!primaryHasMeaningfulScore && (official.awayScore !== null || official.homeScore !== null)) {
        next.AwayTeamScore = official.awayScore ?? next.AwayTeamScore;
        next.HomeTeamScore = official.homeScore ?? next.HomeTeamScore;
      }

      if (!next.WinningTeam && official.winner) {
        next.WinningTeam = official.winner;
      }

      if ((String(next.Status ?? '').trim().toLowerCase() === 'scheduled' || !next.Status) && official.status) {
        next.Status = official.status;
      }
    }

    if (!next.DateTimeUTC && official.startTimeUtc) {
      next.DateTimeUTC = official.startTimeUtc;
    }

    return next;
  });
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

export function normalizeNflSchedule(item: NflScheduleItem): NormalizedGame {
  const normalized = normalizeCommonGame(asRecord(item));
  const homeTeam = canonicalizeNflTeamName(normalized.homeTeam);
  const awayTeam = canonicalizeNflTeamName(normalized.awayTeam);
  let winner = normalized.winner;
  if (winner) {
    winner = canonicalizeNflTeamName(winner);
  }
  const rawWeek = (item as NflScheduleItem).Week;
  const week = typeof rawWeek === 'number' ? rawWeek : typeof rawWeek === 'string' ? Number(rawWeek) || null : null;
  return { ...normalized, sport: 'NFL', homeTeam, awayTeam, winner, week };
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
