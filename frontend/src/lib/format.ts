import type { Contest, Game, LeaderboardRow, TierKey } from '../api';

export type ContestSportFilter = 'ALL' | 'Basketball' | 'Olympics' | 'Football' | 'Hockey' | 'Baseball' | 'Soccer';

export const TIER_INFO: Record<TierKey, { emoji: string; label: string; className: string }> = {
  THE_ONE_PERCENT: { emoji: '\u{1F451}', label: 'The 1%', className: 'tier-one-percent' },
  DIAMOND: { emoji: '\u{1F48E}', label: 'Diamond', className: 'tier-diamond' },
  GOLD: { emoji: '\u{1F947}', label: 'Gold', className: 'tier-gold' },
  SILVER: { emoji: '\u{1F948}', label: 'Silver', className: 'tier-silver' },
  BRONZE: { emoji: '\u{1F949}', label: 'Bronze', className: 'tier-bronze' },
  CHALLENGER: { emoji: '', label: 'Challenger', className: 'tier-challenger' }
};

export function fmtDate(iso: string): string {
  return new Date(iso).toLocaleString();
}

export function fmtMonthYear(iso: string): string {
  return new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' }).format(new Date(iso));
}

// "Going live January 11" for a planned YYYY-MM-DD, or "Coming soon" once that
// day has passed without the contest being published.
export function goLiveLabel(goLiveOn: string, nowMs: number): string {
  if (goLiveOn < easternDateKey(new Date(nowMs).toISOString())) return 'Coming soon';
  const date = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'long', day: 'numeric' }).format(new Date(`${goLiveOn}T00:00:00Z`));
  return `Going live ${date}`;
}

export function fmtDateEastern(iso: string): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  }).format(new Date(iso));
}

// ESPN lists an NFL game at midnight Eastern until its real time is set. No NFL
// game kicks off then, so that time always means "not announced yet".
function isNflTimeTbd(iso: string): boolean {
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
  return time === '00:00' || time === '24:00';
}

export function gameTimeLabel(game: Pick<Game, 'sport' | 'startTime'>): string {
  return game.sport === 'NFL' && isNflTimeTbd(game.startTime) ? 'Kickoff TBD' : `${fmtDateEastern(game.startTime)} ET`;
}

export function isContestTimeTbd(contest: Pick<Contest, 'type'>, iso: string | null | undefined): boolean {
  return contest.type === 'PICKEM_NFL' && Boolean(iso) && isNflTimeTbd(iso!);
}

export function contestTimeLabel(contest: Pick<Contest, 'type'>, iso: string): string {
  if (!isContestTimeTbd(contest, iso)) return `${fmtDateEastern(iso)} ET`;
  const day = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric' }).format(new Date(iso));
  return `${day}, time TBD`;
}

export function easternDateKey(iso: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(iso));
}

export function easternDateTabLabel(iso: string): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    weekday: 'short',
    month: 'short',
    day: 'numeric'
  }).format(new Date(iso));
}

function easternUtcOffsetMinutes(dateKey: string): number {
  const probe = new Date(`${dateKey}T12:00:00Z`);
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'shortOffset' }).formatToParts(probe);
  const offsetPart = parts.find((p) => p.type === 'timeZoneName')?.value ?? 'GMT-5';
  const match = offsetPart.match(/GMT([+-]\d+)/);
  const hours = match ? Number(match[1]) : -5;
  return hours * 60;
}

// Mirrors the backend's streakSlateCutoff (game-ingest.ts) - the slate for
// `dateKey` finalizes at 10pm Eastern the night before.
export function streakSlateCutoffIso(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const prevDayKey = new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
  const offsetMinutes = easternUtcOffsetMinutes(prevDayKey);
  const utcMillis = Date.parse(`${prevDayKey}T22:00:00Z`) - offsetMinutes * 60000;
  return new Date(utcMillis).toISOString();
}

// A Streak contest scoped to a calendar-day window (scoring_config.
// streakWindowEnd) actually ends at 10pm Eastern on that day - the same
// finalize-cutoff moment as "the day after" per streakSlateCutoffIso.
export function streakContestEndIso(windowEnd: string): string {
  const [y, m, d] = windowEnd.split('-').map(Number);
  const nextDayKey = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
  return streakSlateCutoffIso(nextDayKey);
}

// A game whose status still reads as pre-game/delayed/postponed/canceled
// hasn't actually kicked off yet, regardless of how long past its scheduled
// start time it is - mirrors the backend's swap-eligibility check so a
// delayed game doesn't lock a user into an active pick they can't get out of
// without a streak-resetting forfeit.
export function hasGameActuallyStarted(status: string, startTime: string, nowMs: number): boolean {
  if (new Date(startTime).getTime() > nowMs) return false;
  const normalized = status.trim().toLowerCase();
  if (normalized === 'scheduled' || normalized.includes('delay') || normalized.includes('postpon') || normalized.includes('cancel')) {
    return false;
  }
  return true;
}

// The game a tiebreaker question is about: the one whose two teams it names,
// else the last game listed. Its kickoff locks the answer. Mirrors the
// backend's tiebreakerGameFor (weekly-winners.ts).
export function tiebreakerGameFor(prompt: string | null, games: Game[]): Game | null {
  if (!prompt || games.length === 0) return null;
  const text = prompt.toLowerCase();
  const nickname = (team: string) => (team.trim().split(/\s+/).pop() ?? '').toLowerCase();
  const named = games.filter((game) => text.includes(nickname(game.homeTeam)) && text.includes(nickname(game.awayTeam)));
  if (named.length === 1) return named[0];
  return [...games].sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime))[games.length - 1];
}

export function streakPickStatusText(row: Pick<LeaderboardRow, 'pickStatus' | 'activePick'>): string {
  if (row.pickStatus === 'PICK_MADE') return 'Pick Selected';
  if (row.pickStatus !== 'REVEALED' || !row.activePick) return 'No Pick Selected';
  const pick = row.activePick;
  if (pick.propLabel) return `${pick.selectedOptionLabel} - ${pick.propLabel}`;
  const winOrTie =
    pick.sport === 'SOCCER' && pick.favoriteTeam && pick.pickedWinner !== pick.favoriteTeam ? 'win or tie' : 'win';
  return `${pick.pickedWinner} to ${winOrTie} (${pick.awayTeam} @ ${pick.homeTeam})`;
}

export function toLocalDateTimeValue(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return String(d.getFullYear()) + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}

export function countdownWithin24h(iso: string | undefined, nowMs: number): string | null {
  if (!iso) return null;

  const targetMs = new Date(iso).getTime();
  if (!Number.isFinite(targetMs)) return null;

  const deltaMs = targetMs - nowMs;
  if (deltaMs <= 0 || deltaMs > 24 * 60 * 60 * 1000) return null;

  const totalMinutes = Math.floor(deltaMs / (60 * 1000));
  if (totalMinutes <= 0) return 'in <1m';

  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours <= 0) return 'in ' + minutes + 'm';
  return 'in ' + hours + 'h ' + minutes + 'm';
}

export function contestTypeLabel(contest: Pick<Contest, 'type' | 'name'>): string {
  if (contest.type === 'PICKEM_NFL') return "NFL Pick'em";
  if (contest.type === 'PICKEM_NBA') return "NBA Pick'em";
  if (contest.type === 'PICKEM_NHL') return "NHL Pick'em";
  if (contest.type === 'STREAK') return 'Streak';
  if (contest.name.toLowerCase().includes('uefa') || contest.name.toLowerCase().includes('champions league')) return 'UEFA Champions League Bracket';
  if (contest.name.toLowerCase().includes('olympic hockey')) return 'Olympic Hockey Bracket';
  if (contest.name.toLowerCase().includes('conference tournament champions')) return "Conference Champions Pick'em";
  return 'Bracket';
}

export function contestMatchesSportFilter(contest: Pick<Contest, 'type' | 'name'>, filter: ContestSportFilter): boolean {
  if (filter === 'ALL') return true;

  const name = contest.name.toLowerCase();
  const isBasketball = contest.type === 'PICKEM_NBA' || name.includes('nba') || name.includes('basketball') || name.includes('ncaam') || name.includes('march madness');
  const isOlympics = name.includes('olympic');
  const isFootball = contest.type === 'PICKEM_NFL' || name.includes('nfl') || name.includes('football');
  const isHockey = contest.type === 'PICKEM_NHL' || name.includes('hockey') || name.includes('nhl');
  const isBaseball = name.includes('baseball') || name.includes('mlb');
  const isSoccer = name.includes('soccer') || name.includes('fifa') || name.includes('epl') || name.includes('premier league') || name.includes('uefa') || name.includes('champions league');

  if (filter === 'Basketball') return isBasketball;
  if (filter === 'Olympics') return isOlympics;
  if (filter === 'Football') return isFootball;
  if (filter === 'Hockey') return isHockey;
  if (filter === 'Baseball') return isBaseball;
  if (filter === 'Soccer') return isSoccer;

  return true;
}

// Playoff rounds are stored as weeks 19-22 (see backend/src/integrations/espn.ts).
const NFL_PLAYOFF_ROUND_LABELS: Record<number, string> = {
  19: 'Wild Card',
  20: 'Divisional',
  21: 'Conference Championships',
  22: 'Super Bowl'
};

export const NFL_PLAYOFF_ROUNDS = Object.keys(NFL_PLAYOFF_ROUND_LABELS).map(Number);

export function nflWeekLabel(week: number): string {
  return NFL_PLAYOFF_ROUND_LABELS[week] ?? `Week ${week}`;
}

export function isNflPlayoffContest(contest: Contest): boolean {
  return contest.type === 'PICKEM_NFL' && contest.scoringConfig?.nfl?.phase === 'POSTSEASON';
}

export const NFL_PLAYOFF_TIEBREAKER_PROMPT = 'How many total points will be scored in all of the playoff games combined, from Wild Card through the Super Bowl?';

// One tiebreaker question for the whole contest, which orders players level on
// points in the final standings. Mirrors the backend's overall-tiebreaker.ts.
export function hasOverallTiebreaker(contest: Contest): boolean {
  return isNflPlayoffContest(contest) && Boolean(contest.scoringConfig?.tiebreaker?.prompt);
}
