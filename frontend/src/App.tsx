import { FormEvent, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  api,
  ApiRequestError, savedSince,
  Contest,
  UpcomingContest,
  Entry,
  Game,
  Group,
  GroupMember,
  RemovedGroupMember,
  GroupPicksGrid,
  WeeklyWinnersRow,
  GroupStreakPicksGrid,
  PublicGroupRow,
  GroupSearchRow,
  LeaderboardRow,
  TopOneAggregateRow,
  ParticipantContestEntry,
  ParticipantEntryBracketPick,
  ParticipantEntryPickemPick,
  ParticipantEntryStreakPick,
  StreakPick,
  UserStatsProfile,
  PlayerCard,
  AccountDeletionPreview
} from './api';
import {
  OlympicBracketTeam,
  OlympicBracketGame,
  OLYMPIC_TEAM_FLAGS,
  OLYMPIC_TEAM_SEEDS,
  OLYMPIC_STAGE_COLUMNS,
  OLYMPIC_ROUND_BY_SLOT,
  OLYMPIC_BASE_GAMES,
  UEFA_ROUND_BY_SLOT,
  UEFA_BASE_GAMES,
  UEFA_TEAM_LOGOS,
  teamDisplayName,
  resolveOlympicBracketGames,
  resolveUefaBracketGames,
  uefaTeamLogoUrl,
  isOfficialUefaKickoff
} from './lib/brackets';
import { renderBracketTeamIcon, renderUefaTeamIcon } from './lib/bracketIcons';
import { MarchRegionView, MARCH_MADNESS_SEEDS, NCAAB_CONFERENCE_TEAMS } from './lib/marchMadness';
import { nbaLogoUrl, nhlLogoUrl, nflLogoUrl } from './lib/teamAssets';
import { contestRules } from './lib/contestRules';
import { ContestSportFilter, fmtDate, fmtDateEastern,
  gameTimeLabel,
  contestTimeLabel,
  isContestTimeTbd, fmtMonthYear, easternDateKey, easternDateTabLabel, streakSlateCutoffIso, streakContestEndIso, hasGameActuallyStarted, toLocalDateTimeValue, countdownWithin24h, contestTypeLabel, contestMatchesSportFilter, streakPickStatusText, TIER_INFO, goLiveLabel, nflWeekLabel, isNflPlayoffContest, NFL_PLAYOFF_ROUNDS, NFL_PLAYOFF_TIEBREAKER_PROMPT, hasOverallTiebreaker, tiebreakerGameFor } from './lib/format';
import {
  leaderboardDisplayName,
  rankFromPoints,
  rankForUserByPoints,
  percentileFromRank,
  MIN_ENTRIES_FOR_TOP_FINISH,
  isTopOnePercentEntry,
  isTopOnePercentStreakEntry,
  isTopOnePercentWinsEntry,
  streakPercentile,
  winsPercentile
} from './lib/ranking';

type PickDraft = Record<string, { pickedWinner: string; confidencePoints: string }>;

type BracketDraftRow = {
  gameSlot: string;
  pickedTeam: string;
  round: string;
};

type AppPage = 'home' | 'entries' | 'contest' | 'leaderboards' | 'groups' | 'group-detail' | 'user-stats' | 'profile' | 'how-to-play' | 'rules' | 'terms' | 'privacy' | 'contact';
type StatsReturnPage = Exclude<AppPage, 'user-stats'>;

// A shared contest link looks like /nfl - a single bare path segment with
// no dot (so static assets like /logo-the-1-percent.png are never mistaken
// for one) and no slashes. Resolving it to a real contest needs an async
// lookup (see the sharedSlug effect), so this only recognizes the shape.
function readSharedSlugFromPath(): string {
  const path = window.location.pathname.replace(/^\/+|\/+$/g, '');
  if (!path || path.includes('/') || path.includes('.')) return '';
  return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(path) ? path : '';
}

// A group invite link looks like /invite/<payload> where <payload> is a
// base64url-encoded JSON blob of { contestId, name, password } - everything
// needed to join is in the path (not the query string) so the matching
// Vercel route (see vercel.json) can forward it to the OG-preview edge
// function as a single capture group, the same way shared contest/player
// links already do.
function encodeInvitePayload(payload: { contestId: string; name: string; password: string }): string {
  const json = JSON.stringify(payload);
  const base64 = btoa(unescape(encodeURIComponent(json)));
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeInvitePayload(encoded: string): { contestId: string; name: string; password: string } | null {
  try {
    const padded = encoded.replace(/-/g, '+').replace(/_/g, '/');
    const base64 = padded + '='.repeat((4 - (padded.length % 4)) % 4);
    const json = decodeURIComponent(escape(atob(base64)));
    const data = JSON.parse(json) as { contestId?: unknown; name?: unknown; password?: unknown };
    if (typeof data.contestId !== 'string' || typeof data.name !== 'string' || typeof data.password !== 'string') return null;
    return { contestId: data.contestId, name: data.name, password: data.password };
  } catch {
    return null;
  }
}

function readGroupInviteFromPath(): { contestId: string; name: string; password: string } | null {
  const path = window.location.pathname.replace(/^\/+|\/+$/g, '');
  const match = /^invite\/([^/]+)$/.exec(path);
  return match ? decodeInvitePayload(match[1]) : null;
}

// Read once at module load so the very first render already reflects the
// refreshed URL - no page flashes to Home before correcting itself.
function parseInitialPageState() {
  const params = new URLSearchParams(window.location.search);
  const contestId = params.get('contestId') ?? '';
  const page = params.get('page') ?? '';
  const groupId = params.get('groupId') ?? '';
  const statsUserId = params.get('statsUserId') ?? '';
  const groupInvite = readGroupInviteFromPath();
  const sharedSlug = readSharedSlugFromPath();

  let initialPage: AppPage = 'home';
  if (page === 'group-detail' && groupId && contestId) initialPage = 'group-detail';
  else if (page === 'user-stats' && statsUserId) initialPage = 'user-stats';
  else if (page === 'leaderboards') initialPage = 'leaderboards';
  else if (page === 'groups') initialPage = 'groups';
  else if (page === 'entries' || page === 'profile') initialPage = page;
  else if (page === 'how-to-play' || page === 'rules' || page === 'terms' || page === 'privacy' || page === 'contact') initialPage = page;
  else if (contestId) initialPage = 'contest';
  // Optimistic: assume the slug resolves so there's no homepage flash
  // before snapping to the contest. The sharedSlug effect corrects course
  // (back to Home) if it turns out not to be a real contest.
  else if (sharedSlug) initialPage = 'contest';

  return { initialPage, contestId, groupId, statsUserId, groupInvite, sharedSlug };
}

const INITIAL_URL_STATE = parseInitialPageState();

// What a signed-out visitor picked before they had an account to attach it
// to, keyed by contestId. A contest can carry more than one of these at
// once (e.g. NFL pick'em picks plus a tiebreaker guess), so this is a bag
// of optional fields rather than a single tagged variant. Each field
// mirrors the exact payload shape its contest type's authenticated submit
// call already builds, so replaying it after registration is a straight
// pass-through to the same API functions.
// `seen` is set on a signed-in player's pick: what the account was known to
// have for that game until now. Anything else was picked on another device.
type DraftPick = { gameId: string; pickedWinner: string; confidencePoints?: number; seen?: string[] };

type GuestDraft = {
  picks?: DraftPick[];
  bracket?: Array<{ gameSlot: string; pickedTeam: string; round: number }>;
  streak?: { gameId: string; pickedWinner: string };
  streakProp?: { gameId: string; propId: string; optionKey: string };
  // One answer per week, keyed by week (0 covers the whole contest).
  tiebreakers?: Record<string, GuestTiebreaker>;
};

type SaveJob = { mustRun: boolean; run: (isLatest: () => boolean) => Promise<void> };

type GuestTiebreaker = { week: number; prompt: string; answer: string; numericGuess: number };

const GUEST_DRAFTS_KEY = 'sports_contest_guest_drafts';

function hasGuestDraftContent(draft: GuestDraft | undefined): boolean {
  return Boolean(draft && (draft.picks || draft.bracket || draft.streak || draft.streakProp || Object.keys(draft.tiebreakers ?? {}).length > 0));
}

// The guest picks that can still be submitted - their game is still in the
// contest and hasn't started.
function openGuestPicks(picks: NonNullable<GuestDraft['picks']>, contestGames: Game[]): NonNullable<GuestDraft['picks']> {
  const openIds = new Set(contestGames.filter((game) => new Date(game.startTime).getTime() > Date.now()).map((game) => game.id));
  return picks.filter((pick) => openIds.has(pick.gameId));
}

// Whether trying the same save again could work, as opposed to the server
// having turned it down for good (a locked game, for example).
function isRetryableSaveError(err: unknown): boolean {
  return !(err instanceof ApiRequestError) || err.status >= 500 || err.status === 408 || err.status === 429;
}

// Saves the picks whose games are still open and returns the ids of the ones
// refused because their game already started.
async function submitOpenPicks(token: string, contestId: string, allPicks: DraftPick[]): Promise<string[]> {
  let picks = allPicks.map(({ seen: _seen, ...pick }) => pick);
  const refused: string[] = [];
  while (picks.length > 0) {
    try {
      await api.submitPicks(token, contestId, picks);
      break;
    } catch (err) {
      const rejected = err instanceof ApiRequestError ? err.rejectedGameIds : [];
      const remaining = picks.filter((pick) => !rejected.includes(pick.gameId));
      if (remaining.length === picks.length) throw err;
      refused.push(...picks.filter((pick) => rejected.includes(pick.gameId)).map((pick) => pick.gameId));
      picks = remaining;
    }
  }
  return refused;
}

type Drafts = Record<string, GuestDraft>;

// Unsaved picks are stored under whoever made them, so that on a shared device
// one person's are never sent from someone else's account.
const DRAFTS_BY_OWNER_KEY = 'sports_contest_drafts_by_owner';
const GUEST_OWNER = 'guest';
// Stands in when the browser doesn't allow storage.
let draftsInMemory: Record<string, Drafts> = {};

function draftOwner(token: string): string {
  if (!token) return GUEST_OWNER;
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))) as { sub?: unknown };
    if (typeof payload.sub === 'string' && payload.sub) return payload.sub;
  } catch {
    // Not a token we can read.
  }
  return 'unknown';
}

// Picks stored before they were kept per owner.
function takeOldStoredDrafts(): Drafts {
  const raw = localStorage.getItem(GUEST_DRAFTS_KEY);
  if (!raw) return {};
  localStorage.removeItem(GUEST_DRAFTS_KEY);
  const drafts = JSON.parse(raw) as Record<string, GuestDraft & { tiebreaker?: GuestTiebreaker }>;
  for (const draft of Object.values(drafts)) {
    // Even older ones held a single tiebreaker answer.
    if (draft.tiebreaker) draft.tiebreakers = { [draft.tiebreaker.week]: draft.tiebreaker, ...draft.tiebreakers };
    delete draft.tiebreaker;
  }
  return drafts;
}

function readDrafts(owner: string): Drafts {
  try {
    const raw = localStorage.getItem(DRAFTS_BY_OWNER_KEY);
    if (raw) return (JSON.parse(raw) as Record<string, Drafts>)[owner] ?? {};
    const old = takeOldStoredDrafts();
    const oldOwner = draftOwner(localStorage.getItem(AUTH_TOKEN_KEY) ?? '');
    if (Object.keys(old).length > 0) writeDrafts(oldOwner, old);
    return owner === oldOwner ? old : {};
  } catch {
    return draftsInMemory[owner] ?? {};
  }
}

function writeDrafts(owner: string, drafts: Drafts) {
  const kept = Object.fromEntries(Object.entries(drafts).filter(([, draft]) => hasGuestDraftContent(draft)));
  draftsInMemory = { ...draftsInMemory, [owner]: kept };
  try {
    const raw = localStorage.getItem(DRAFTS_BY_OWNER_KEY);
    const all = { ...(raw ? (JSON.parse(raw) as Record<string, Drafts>) : {}), [owner]: kept };
    if (Object.keys(kept).length === 0) delete all[owner];
    if (Object.keys(all).length > 0) localStorage.setItem(DRAFTS_BY_OWNER_KEY, JSON.stringify(all));
    else localStorage.removeItem(DRAFTS_BY_OWNER_KEY);
  } catch {
    // Kept in memory above.
  }
}

// Adds what someone picked just before signing in to what they left unsaved
// earlier. The picks just made win.
function mergeDrafts(earlier: Drafts, recent: Drafts): Drafts {
  const merged = { ...earlier };
  for (const [contestId, draft] of Object.entries(recent)) {
    const before = earlier[contestId];
    if (!before) {
      merged[contestId] = draft;
      continue;
    }
    const recentPicks = draft.picks ?? [];
    const picks = [...(before.picks ?? []).filter((pick) => !recentPicks.some((p) => p.gameId === pick.gameId)), ...recentPicks];
    const streakFrom = draft.streak || draft.streakProp ? draft : before;
    merged[contestId] = {
      picks: picks.length > 0 ? picks : undefined,
      bracket: draft.bracket ?? before.bracket,
      streak: streakFrom.streak,
      streakProp: streakFrom.streakProp,
      tiebreakers: { ...before.tiebreakers, ...draft.tiebreakers }
    };
  }
  return merged;
}

function teamLogoUrlForContestType(contestType: string, teamName: string): string | null {
  if (contestType === 'PICKEM_NFL') return nflLogoUrl(teamName);
  if (contestType === 'PICKEM_NBA') return nbaLogoUrl(teamName);
  if (contestType === 'PICKEM_NHL') return nhlLogoUrl(teamName);
  return null;
}

// Streak for the Peak pools games from multiple sports into one contest, so
// logo lookup has to go by each game's own sport rather than the contest's
// type. CBB ("NCAAM") and soccer have no logo source yet - see the known
// limitation called out when this feature was planned.
function teamLogoUrlForSport(sport: string, teamName: string): string | null {
  if (sport === 'NFL') return nflLogoUrl(teamName);
  if (sport === 'NBA') return nbaLogoUrl(teamName);
  if (sport === 'NHL') return nhlLogoUrl(teamName);
  return null;
}

const SUPPORT_EMAIL = 'support@the1percentpicks.com';

function groupSummaryText(group: Group): string {
  const visibility = group.visibility === 'PUBLIC' ? 'Public' : 'Private';
  return group.memberCount == null ? visibility : `${visibility} · Group Size: ${group.memberCount}`;
}

const ICON_SETTINGS =
  'M19.14 12.94c.04-.3.06-.61.06-.94s-.02-.64-.07-.94l2.03-1.58a.49.49 0 0 0 .12-.61l-1.92-3.32a.49.49 0 0 0-.59-.22l-2.39.96a7.03 7.03 0 0 0-1.62-.94l-.36-2.54a.48.48 0 0 0-.48-.41h-3.84a.48.48 0 0 0-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96a.48.48 0 0 0-.59.22L2.74 8.87a.48.48 0 0 0 .12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58a.49.49 0 0 0-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54a6.9 6.9 0 0 0 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32a.48.48 0 0 0-.12-.61l-2.01-1.58zM12 15.6a3.6 3.6 0 1 1 0-7.2 3.6 3.6 0 0 1 0 7.2z';

function NavIcon({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 24 24" className="navIcon" aria-hidden="true">
      <path d={d} fill="currentColor" />
    </svg>
  );
}

function formatCountdownParts(deltaMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(deltaMs / 1000));
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (days > 0) {
    return `${days}d ${String(hours).padStart(2, '0')}h ${String(minutes).padStart(2, '0')}m ${String(seconds).padStart(2, '0')}s`;
  }
  if (hours > 0) {
    return `${hours}h ${String(minutes).padStart(2, '0')}m ${String(seconds).padStart(2, '0')}s`;
  }
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
}

// A sideways-scrolling row of tabs that keeps the selected one in view.
function ScrollingTabRow({ activeTab, children }: { activeTab: string | number | null; children: ReactNode }) {
  const rowRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const row = rowRef.current;
    const tab = row?.querySelector<HTMLElement>('.active');
    if (!row || !tab) return;
    // Moves only the row: scrollIntoView could move the whole page too.
    const offset = tab.getBoundingClientRect().left - row.getBoundingClientRect().left;
    row.scrollLeft += offset - (row.clientWidth - tab.offsetWidth) / 2;
  }, [activeTab]);

  return <div className="weekTabRow" ref={rowRef}>{children}</div>;
}

const LIVE_REFRESH_MS = 60 * 1000;

// Returns the old value when nothing changed, so the page isn't redrawn.
function keepIfSame<T>(prev: T, next: T): T {
  return JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
}

function entryCountLabel(contest: Contest): string {
  const count = contest.entryCount ?? 0;
  if (count === 0 && contest.status === 'OPEN') return 'Be the first to enter';
  return `${count} ${count === 1 ? 'Entry' : 'Entries'}`;
}

// A Streak entry is never finished, it just needs another pick.
function unfinishedEntryLabel(contest?: Contest): string {
  return contest?.type === 'STREAK' ? 'Make Your Next Pick' : 'Finish Your Picks';
}

function LiveCountdown({ targetIso }: { targetIso: string }) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const targetMs = new Date(targetIso).getTime();
  if (!Number.isFinite(targetMs)) return null;

  const deltaMs = targetMs - nowMs;
  if (deltaMs <= 0) return null;

  return <span className="liveCountdown">{formatCountdownParts(deltaMs)}</span>;
}

const ICON_CONTESTS = 'M12 2 14.5 8.5 21 9.3 16.2 13.7 17.6 20.1 12 16.9 6.4 20.1 7.8 13.7 3 9.3 9.5 8.5 Z';
const ICON_ENTRIES = 'M4 4h16v2H4zM4 11h16v2H4zM4 18h10v2H4z';
const ICON_LEADERBOARD = 'M4 20V10h3v10zm6.5 0V4h3v16zm6.5 0v-7h3v7z';
const ICON_GROUPS = 'M8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm8 0a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm-8 2c-2.7 0-6 1.3-6 3.5V19h8v-2.5c0-1 .4-1.9 1.1-2.6A9.6 9.6 0 0 0 8 13Zm8 0c-.6 0-1.3.1-2 .3.7.9 1 1.9 1 2.7V19h7v-2.5c0-2.2-3.3-3.5-6-3.5Z';
const ICON_PROFILE = 'M12 12a5 5 0 1 0 0-10 5 5 0 0 0 0 10Zm0 2c-4.4 0-9 2.2-9 6v2h18v-2c0-3.8-4.6-6-9-6Z';
const ICON_REFRESH = 'M17.7 6.3A8 8 0 1 0 20 12h-2a6 6 0 1 1-1.8-4.3L14 10h6V4Z';

const AUTH_TOKEN_KEY = 'sports_contest_auth_token';
const LEGACY_USER_KEY = 'sports_contest_user_id';
const LEADERBOARD_TOP_ONE_OPTION = '__TOP_ONE_ALL__';


type SpotModelRow = {
  row_id: number;
  game_date: string;
  away_team: string;
  home_team: string;
  market_spread: number;
  away_revenge: number;
  home_lookahead: number;
  home_letdown: number;
  away_dog_value: number;
  home_fatigue: number;
  away_sharp_money: number;
  away_rlm: number;
  away_public_faded: number;
  away_slow_pace: number;
  home_travel_fatigue: number;
};

const SPOT_MODEL_WEIGHTS: Record<
  keyof Omit<SpotModelRow, 'row_id' | 'game_date' | 'away_team' | 'home_team' | 'market_spread'>,
  number
> = {
  away_revenge: 2.3046,
  home_lookahead: 2.4578,
  home_letdown: 1.4895,
  away_dog_value: 0.7955,
  home_fatigue: 1.0238,
  away_sharp_money: 1.1216,
  away_rlm: 1.6674,
  away_public_faded: 0.2132,
  away_slow_pace: 0.0571,
  home_travel_fatigue: 2.4945
};

const SPOT_MODEL_THRESHOLD = 5.2049;

const SPOT_REQUIRED_COLUMNS = [
  'away_revenge',
  'home_lookahead',
  'home_letdown',
  'away_dog_value',
  'home_fatigue',
  'away_sharp_money',
  'away_rlm',
  'away_public_faded',
  'away_slow_pace',
  'home_travel_fatigue'
] as const;

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (ch === ',' && !inQuotes) {
      out.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out;
}

function parseSpotCsv(text: string): SpotModelRow[] {
  const lines = text.replace(/\r/g, '').split('\n').map((line) => line.trim()).filter(Boolean);
  if (lines.length < 2) return [];

  const headers = splitCsvLine(lines[0]).map((h) => h.trim());
  const idx = Object.fromEntries(headers.map((h, i) => [h, i]));

  for (const col of SPOT_REQUIRED_COLUMNS) {
    if (!(col in idx)) {
      throw new Error(`Missing required factor column: ${col}`);
    }
  }

  return lines.slice(1).map((line, i) => {
    const cols = splitCsvLine(line);
    const num = (k: string) => {
      const v = Number(cols[idx[k]] ?? 0);
      return Number.isFinite(v) ? v : 0;
    };
    const txt = (k: string, fallback = '') => (idx[k] !== undefined ? (cols[idx[k]] ?? '').trim() : fallback);

    return {
      row_id: idx.row_id !== undefined ? num('row_id') : i + 1,
      game_date: txt('game_date', txt('date', '')),
      away_team: txt('away_team', txt('team', `Away ${i + 1}`)),
      home_team: txt('home_team', txt('opponent', `Home ${i + 1}`)),
      market_spread: num('market_spread'),
      away_revenge: num('away_revenge'),
      home_lookahead: num('home_lookahead'),
      home_letdown: num('home_letdown'),
      away_dog_value: num('away_dog_value'),
      home_fatigue: num('home_fatigue'),
      away_sharp_money: num('away_sharp_money'),
      away_rlm: num('away_rlm'),
      away_public_faded: num('away_public_faded'),
      away_slow_pace: num('away_slow_pace'),
      home_travel_fatigue: num('home_travel_fatigue')
    };
  });
}

function spotScore(row: SpotModelRow): number {
  let total = 0;
  for (const key of SPOT_REQUIRED_COLUMNS) {
    total += row[key] * SPOT_MODEL_WEIGHTS[key];
  }
  return total;
}

function toCsvValue(value: string | number): string {
  const str = String(value);
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export default function App() {
  const [authToken, setAuthToken] = useState<string>(localStorage.getItem(AUTH_TOKEN_KEY) ?? '');
  const [userId, setUserId] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [isEditingDisplayName, setIsEditingDisplayName] = useState(false);
  const [displayNameDraft, setDisplayNameDraft] = useState('');
  const [isSavingDisplayName, setIsSavingDisplayName] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [authMode, setAuthMode] = useState<'login' | 'register' | 'forgot' | 'reset'>('login');
  const [resetToken, setResetToken] = useState('');
  const [forgotEmailSent, setForgotEmailSent] = useState(false);
  const [currentUserEmail, setCurrentUserEmail] = useState('');
  const [isContestCreator, setIsContestCreator] = useState(false);
  const [emailVerified, setEmailVerified] = useState(true);
  const [isResendingEmail, setIsResendingEmail] = useState(false);
  // From the link in a confirmation email. Needs a press rather than working
  // by itself, because mail scanners open links too.
  const [confirmEmail, setConfirmEmail] = useState<{ token: string; state: 'ready' | 'sending' | 'done'; error: string } | null>(() => {
    const token = new URLSearchParams(window.location.search).get('verifyToken');
    return token ? { token, state: 'ready', error: '' } : null;
  });
  const [scrollToPicksContestId, setScrollToPicksContestId] = useState('');
  const [upcomingContests, setUpcomingContests] = useState<UpcomingContest[]>([]);
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [authModalContext, setAuthModalContext] = useState<'nav' | 'guest-submit' | 'group-invite'>('nav');
  // Empty string = hidden; a contest id = showing the post-submit
  // challenge/share prompt for that contest.
  const [picksSubmittedContestId, setPicksSubmittedContestId] = useState('');
  // A group invite link carries the private group's name/password - set from
  // the URL on load, consumed (join attempted) once signed in, then cleared.
  const [pendingGroupInvite, setPendingGroupInvite] = useState<{ contestId: string; name: string; password: string } | null>(
    () => INITIAL_URL_STATE.groupInvite
  );
  const [guestDrafts, setGuestDrafts] = useState<Drafts>(() => readDrafts(draftOwner(authToken)));
  // Despite the name, this also holds a signed-in player's picks from the
  // moment they're made until the server confirms them, so a failed save or a
  // reload never loses one. The ref is always current, even mid-save.
  const guestDraftsRef = useRef(guestDrafts);
  // Whose picks those are: an account's id, or a guest.
  const draftOwnerRef = useRef(draftOwner(authToken));
  // The login in use now, for requests that finish after it changed.
  const currentTokenRef = useRef(authToken);

  function replaceGuestDrafts(next: Drafts) {
    guestDraftsRef.current = next;
    setGuestDrafts(next);
    writeDrafts(draftOwnerRef.current, next);
  }

  // Signing in brings along what was picked as a guest. Signing out leaves the
  // account's unsaved picks stored for when that same account returns.
  function switchDraftOwner(token: string): Drafts {
    const owner = draftOwner(token);
    const guestPicks = draftOwnerRef.current === GUEST_OWNER ? guestDraftsRef.current : {};
    if (owner !== GUEST_OWNER) writeDrafts(GUEST_OWNER, {});
    currentTokenRef.current = token;
    draftOwnerRef.current = owner;
    replaceGuestDrafts(owner === GUEST_OWNER ? readDrafts(GUEST_OWNER) : mergeDrafts(readDrafts(owner), guestPicks));
    return guestDraftsRef.current;
  }

  function updateGuestDraft(contestId: string, patch: GuestDraft) {
    const drafts = guestDraftsRef.current;
    replaceGuestDrafts({ ...drafts, [contestId]: { ...drafts[contestId], ...patch } });
  }

  function setGuestTiebreaker(contestId: string, week: number, tiebreaker: GuestTiebreaker | undefined) {
    const tiebreakers = { ...guestDraftsRef.current[contestId]?.tiebreakers };
    if (tiebreaker) tiebreakers[week] = tiebreaker;
    else delete tiebreakers[week];
    updateGuestDraft(contestId, { tiebreakers });
  }

  // Drops the unsaved picks the server now has. One changed again since stays.
  function dropSavedPicks(contestId: string, saved: Array<{ gameId: string; pickedWinner: string }>) {
    const unsaved = guestDraftsRef.current[contestId]?.picks;
    if (!unsaved) return;
    const left = unsaved.filter((pick) => !saved.some((s) => s.gameId === pick.gameId && s.pickedWinner === pick.pickedWinner));
    if (left.length !== unsaved.length) updateGuestDraft(contestId, { picks: left.length > 0 ? left : undefined });
  }

  const [isSavingPicks, setIsSavingPicks] = useState(false);
  const [savedReloadKey, setSavedReloadKey] = useState(0);
  const pickSaveVersionRef = useRef(0);
  const saveQueuesRef = useRef(new Map<string, SaveJob[]>());

  // Runs saves with the same key one at a time, so an earlier one can't land
  // after a later one. Of the ordinary saves waiting only the newest is kept,
  // since each sends everything still unsaved. Jobs handle their own errors.
  // One queued before the account changed is dropped: its picks stay stored.
  async function queueSave(key: string, run: (isLatest: () => boolean) => Promise<void>, mustRun = false) {
    const owner = draftOwnerRef.current;
    const job: SaveJob = {
      mustRun,
      run: async (isLatest) => {
        if (mustRun || draftOwnerRef.current === owner) await run(isLatest);
      }
    };
    const waiting = saveQueuesRef.current.get(key);
    if (waiting) {
      if (!mustRun && waiting.length > 0 && !waiting[waiting.length - 1].mustRun) waiting.pop();
      waiting.push(job);
      return;
    }
    const queue = [job];
    saveQueuesRef.current.set(key, queue);
    setIsSavingPicks(true);
    while (queue.length > 0) {
      const next = queue.shift()!;
      try {
        await next.run(() => queue.length === 0);
      } catch (err) {
        console.error(err);
      }
    }
    saveQueuesRef.current.delete(key);
    if (saveQueuesRef.current.size === 0) setIsSavingPicks(false);
  }

  // Takes its turn in the same line, for work whose result is needed.
  function runInTurn<T>(key: string, work: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      void queueSave(key, () => work().then(resolve, reject), true);
    });
  }

  async function queuePickSave(contestId: string, job: (isLatest: () => boolean) => Promise<void>) {
    pickSaveVersionRef.current += 1;
    await queueSave(`picks|${contestId}`, job);
    pickSaveVersionRef.current += 1;
  }

  async function runPickSaveInTurn<T>(contestId: string, work: () => Promise<T>): Promise<T> {
    pickSaveVersionRef.current += 1;
    try {
      return await runInTurn(`picks|${contestId}`, work);
    } finally {
      pickSaveVersionRef.current += 1;
    }
  }

  const [status, setStatusValue] = useState('');
  const [statusToken, setStatusToken] = useState(0);
  const setStatus = (value: string) => {
    setStatusValue(value);
    setStatusToken((t) => t + 1);
  };
  const [error, setErrorValue] = useState('');
  const [errorToken, setErrorToken] = useState(0);
  const setError = (value: string) => {
    setErrorValue(value);
    setErrorToken((t) => t + 1);
  };
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const [contests, setContests] = useState<Contest[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [entries, setEntries] = useState<Entry[]>([]);

  // Which contest's rules the rules page shows; empty for the general rules.
  const [rulesContestId, setRulesContestId] = useState(INITIAL_URL_STATE.initialPage === 'rules' ? INITIAL_URL_STATE.contestId : '');
  const [selectedContestId, setSelectedContestId] = useState(INITIAL_URL_STATE.initialPage === 'contest' ? INITIAL_URL_STATE.contestId : '');
  const [contestPageId, setContestPageId] = useState(INITIAL_URL_STATE.initialPage === 'contest' ? INITIAL_URL_STATE.contestId : '');
  // Set when the visitor arrived via a shared pretty link (/nfl) rather
  // than by clicking around inside the app - shows the teaser landing
  // page below instead of jumping straight into the workspace.
  const [arrivedViaSharedLink, setArrivedViaSharedLink] = useState(Boolean(INITIAL_URL_STATE.sharedSlug));
  const [landingDismissed, setLandingDismissed] = useState(false);
  // Set when a shared pretty link (/<slug>) resolves to a player's public
  // card rather than a contest - renders the read-only player teaser below
  // instead of ever touching contestPageId/selectedContestId.
  const [sharedPlayerCard, setSharedPlayerCard] = useState<PlayerCard | null>(null);
  const [showMyGroupsPanel, setShowMyGroupsPanel] = useState(false);
  const [activeTopPage, setActiveTopPage] = useState<AppPage>(INITIAL_URL_STATE.initialPage);
  const [marchBracketZoom, setMarchBracketZoom] = useState(100);
  const [marchRegionView, setMarchRegionView] = useState<MarchRegionView>('WEST');
  const [games, setGames] = useState<Game[]>([]);
  const [isGamesLoading, setIsGamesLoading] = useState(false);
  const [streakState, setStreakState] = useState<import('./api').StreakPickState | null>(null);
  const [isStreakLoading, setIsStreakLoading] = useState(false);
  const [selectedStreakDate, setSelectedStreakDate] = useState<string | null>(null);
  const [streakLeaderboardSort, setStreakLeaderboardSort] = useState<{ key: 'current' | 'best' | 'wins'; dir: 'asc' | 'desc' }>({
    key: 'best',
    dir: 'desc'
  });
  const [topOneLeaderboardSort, setTopOneLeaderboardSort] = useState<{ key: 'topOne' | 'topTen' | 'contestsEntered'; dir: 'asc' | 'desc' }>({
    key: 'topOne',
    dir: 'desc'
  });
  const [streakProps, setStreakProps] = useState<import('./api').StreakProp[]>([]);
  const [newPropGameId, setNewPropGameId] = useState('');
  const [newPropType, setNewPropType] = useState<'FIRST_TD' | 'PLAYER_STAT_OU'>('FIRST_TD');
  const [newPropLabel, setNewPropLabel] = useState('');
  const [newPropPlayerName, setNewPropPlayerName] = useState('');
  const [newPropStatKey, setNewPropStatKey] = useState('');
  const [newPropStatLine, setNewPropStatLine] = useState('');
  const [pickDraft, setPickDraft] = useState<PickDraft>({});
  const [bracketDraft, setBracketDraft] = useState<BracketDraftRow[]>([{ gameSlot: '', pickedTeam: '', round: '1' }]);
  const [savedPicks, setSavedPicks] = useState<
    Array<{ gameId: string; pickedWinner: string; pointsAwarded: number; isCorrect: boolean | null }>
  >([]);
  const [savedBracket, setSavedBracket] = useState<
    Array<{ gameSlot: string; pickedTeam: string; pointsAwarded: number; isCorrect: boolean | null }>
  >([]);
  const [isSavedLoading, setIsSavedLoading] = useState(false);
  const [pickPercentagesByKey, setPickPercentagesByKey] = useState<Record<string, Record<string, number>>>({});

  const [groupName, setGroupName] = useState('');
  const [groupVisibility, setGroupVisibility] = useState<'PUBLIC' | 'PRIVATE'>('PUBLIC');
  const [groupPassword, setGroupPassword] = useState('');
  const [popularPublicGroups, setPopularPublicGroups] = useState<PublicGroupRow[]>([]);
  const [isPopularGroupsLoading, setIsPopularGroupsLoading] = useState(false);
  const [groupSearchQuery, setGroupSearchQuery] = useState('');
  const [groupSearchResults, setGroupSearchResults] = useState<GroupSearchRow[]>([]);
  const [isGroupSearchLoading, setIsGroupSearchLoading] = useState(false);
  const [joiningPrivateGroupId, setJoiningPrivateGroupId] = useState('');
  const [privateJoinPasswordDraft, setPrivateJoinPasswordDraft] = useState('');

  const [overrideProviderGameId, setOverrideProviderGameId] = useState('');
  const [overrideStatus, setOverrideStatus] = useState('');
  const [overrideHomeScore, setOverrideHomeScore] = useState('');
  const [overrideAwayScore, setOverrideAwayScore] = useState('');
  const [overrideWinner, setOverrideWinner] = useState('');
  const [cloneName, setCloneName] = useState('');
  const [cloneSeason, setCloneSeason] = useState('');
  const [cloneStartsAt, setCloneStartsAt] = useState('');
  const [cloneIncludeGames, setCloneIncludeGames] = useState(true);
  const [goLiveDraft, setGoLiveDraft] = useState('');
  const [newContestGoLive, setNewContestGoLive] = useState('');
  const [shareSlugDraft, setShareSlugDraft] = useState('');
  const [shareDescriptionDraft, setShareDescriptionDraft] = useState('');
  const [isSavingShare, setIsSavingShare] = useState(false);
  const [newContestName, setNewContestName] = useState('');
  const [newContestType, setNewContestType] = useState<'PICKEM_NFL' | 'PICKEM_NBA' | 'PICKEM_NHL' | 'BRACKET_NCAAM' | 'STREAK'>('STREAK');
  const [newContestNflPhase, setNewContestNflPhase] = useState<'REGULAR' | 'POSTSEASON'>('REGULAR');
  const [newContestSeason, setNewContestSeason] = useState('');
  const [newContestStartsAt, setNewContestStartsAt] = useState('');
  const [tiebreakerGuess, setTiebreakerGuess] = useState('');
  const tiebreakerSavedRef = useRef('');
  const tiebreakerTimersRef = useRef(new Map<string, number>());
  const [backendHealth, setBackendHealth] = useState<{ ok: boolean; service: string } | null>(null);
  const [databaseHealth, setDatabaseHealth] = useState<import('./api').SystemDbHealth | null>(null);
  const [workerHealth, setWorkerHealth] = useState<import('./api').SystemWorkerHealth | null>(null);

  // The owner's Manage Members panel. Carries its group id so it can never
  // show one group's members while another group is open; null = closed.
  const [managedMembers, setManagedMembers] = useState<{
    groupId: string;
    members: GroupMember[];
    removed: RemovedGroupMember[];
  } | null>(null);
  // Draft for the owner's group settings form; null = closed. Its error is
  // shown in the form because the status bar's message fades away.
  const [deleteAccountForm, setDeleteAccountForm] = useState<{
    preview: AccountDeletionPreview;
    password: string;
    confirmText: string;
    error: string;
    isDeleting: boolean;
  } | null>(null);
  const [groupSettings, setGroupSettings] = useState<{
    groupId: string;
    name: string;
    visibility: 'PUBLIC' | 'PRIVATE';
    password: string;
    error: string;
  } | null>(null);
  const [isSavingGroupSettings, setIsSavingGroupSettings] = useState(false);
  const [removingMemberId, setRemovingMemberId] = useState('');
  // Which contest `groups` was last fetched for, so an empty list can be
  // told apart from one that hasn't loaded yet.
  const [groupsLoadedContestId, setGroupsLoadedContestId] = useState('');
  const [selectedGroupId, setSelectedGroupId] = useState(INITIAL_URL_STATE.initialPage === 'group-detail' ? INITIAL_URL_STATE.groupId : '');
  const [selectedGroupContestId, setSelectedGroupContestId] = useState(
    INITIAL_URL_STATE.initialPage === 'group-detail' || INITIAL_URL_STATE.initialPage === 'groups' ? INITIAL_URL_STATE.contestId : ''
  );
  const [leaderboardRows, setLeaderboardRows] = useState<LeaderboardRow[]>([]);
  const [isGroupLeaderboardLoading, setIsGroupLeaderboardLoading] = useState(false);
  const [groupViewMode, setGroupViewMode] = useState<'results' | 'picks'>('results');
  const [groupPicksGrid, setGroupPicksGrid] = useState<GroupPicksGrid | null>(null);
  const [groupPicksWeek, setGroupPicksWeek] = useState<number | null>(null);
  const [groupStreakPicksGrid, setGroupStreakPicksGrid] = useState<GroupStreakPicksGrid | null>(null);
  const [isGroupPicksLoading, setIsGroupPicksLoading] = useState(false);
  const [contestLeaderboards, setContestLeaderboards] = useState<Record<string, LeaderboardRow[]>>({});
  const [weeklyWinners, setWeeklyWinners] = useState<Record<string, WeeklyWinnersRow[]>>({});
  const [isContestLeaderboardsLoading, setIsContestLeaderboardsLoading] = useState(false);
  const [selectedWeek, setSelectedWeek] = useState<number | null>(null);
  const [topOneAggregateRows, setTopOneAggregateRows] = useState<TopOneAggregateRow[]>([]);
  const [isTopOneAggregateLoading, setIsTopOneAggregateLoading] = useState(false);
  const [contestSportFilter, setContestSportFilter] = useState<ContestSportFilter>('ALL');
  const [priorContestSportFilter, setPriorContestSportFilter] = useState<ContestSportFilter>('ALL');
  const [leaderboardSportFilter, setLeaderboardSportFilter] = useState<ContestSportFilter>('ALL');
  const [leaderboardYearFilter, setLeaderboardYearFilter] = useState('ALL');
  const [selectedLeaderboardContestId, setSelectedLeaderboardContestId] = useState(
    INITIAL_URL_STATE.initialPage === 'leaderboards' ? INITIAL_URL_STATE.contestId : ''
  );
  const [leaderboardTopOneOnly, setLeaderboardTopOneOnly] = useState(false);
  const [selectedLeaderboardEntry, setSelectedLeaderboardEntry] = useState<ParticipantContestEntry | null>(null);
  const [leaderboardEntryContestId, setLeaderboardEntryContestId] = useState('');
  const [isLeaderboardEntryLoading, setIsLeaderboardEntryLoading] = useState(false);
  const [selectedUserStats, setSelectedUserStats] = useState<UserStatsProfile | null>(null);
  const [isUserStatsLoading, setIsUserStatsLoading] = useState(false);
  const [statsUserId, setStatsUserId] = useState(INITIAL_URL_STATE.initialPage === 'user-stats' ? INITIAL_URL_STATE.statsUserId : '');
  const marchBracketScrollerRef = useRef<HTMLDivElement | null>(null);
  const [statsReturnPage, setStatsReturnPage] = useState<StatsReturnPage>('leaderboards');
  const [contestViewEntry, setContestViewEntry] = useState<ParticipantContestEntry | null>(null);

  const selectedContest = useMemo(
    () => contests.find((contest) => contest.id === selectedContestId),
    [contests, selectedContestId]
  );
  // Shown instead of the full workspace the first time someone follows a
  // shared contest link, for both guests and already-registered users.
  const showContestTeaser =
    arrivedViaSharedLink && activeTopPage === 'contest' && Boolean(contestPageId) && Boolean(selectedContest) && !landingDismissed;
  const selectedGroupContest = useMemo(
    () => contests.find((contest) => contest.id === selectedGroupContestId),
    [contests, selectedGroupContestId]
  );
  const groupPicksSupported = Boolean(selectedGroupContest && selectedGroupContest.type !== 'BRACKET_NCAAM');

  const selectedEntry = useMemo(
    () => entries.find((entry) => entry.contestId === selectedContestId),
    [entries, selectedContestId]
  );
  const visibleEntries = useMemo(
    () => (contestPageId ? entries.filter((entry) => entry.contestId === contestPageId) : entries),
    [entries, contestPageId]
  );
  const selectedContestLeaderboardRows = useMemo(
    () => (selectedContestId ? (contestLeaderboards[selectedContestId] ?? []) : []),
    [contestLeaderboards, selectedContestId]
  );
  const displayedEntryUserId = contestViewEntry?.entry.userId ?? selectedEntry?.userId ?? '';
  const displayedEntryName = contestViewEntry?.entry.displayName ?? (selectedEntry ? displayName : null);
  const displayedEntryPoints = contestViewEntry?.entry.totalPoints ?? selectedEntry?.totalPoints ?? 0;
  const displayedEntryRank = displayedEntryUserId
    ? rankForUserByPoints(selectedContestLeaderboardRows, displayedEntryUserId)
    : null;
  const displayedEntryPercentile = displayedEntryRank
    ? percentileFromRank(selectedContestLeaderboardRows.length, displayedEntryRank)
    : null;
  const activeEntries = useMemo(() => {
    const contestById = new Map(contests.map((contest) => [contest.id, contest]));
    return entries.filter((entry) => {
      const contest = contestById.get(entry.contestId);
      if (!contest) return true;
      const normalized = contest.status.toUpperCase();
      return normalized !== 'COMPLETE' && normalized !== 'COMPLETED';
    });
  }, [entries, contests]);
  const priorEntries = useMemo(() => {
    const contestById = new Map(contests.map((contest) => [contest.id, contest]));
    return entries.filter((entry) => {
      const contest = contestById.get(entry.contestId);
      if (!contest) return false;
      const normalized = contest.status.toUpperCase();
      return normalized === 'COMPLETE' || normalized === 'COMPLETED';
    });
  }, [entries, contests]);
  const filteredContests = useMemo(
    () => contests.filter((contest) => contestMatchesSportFilter(contest, contestSportFilter)),
    [contests, contestSportFilter]
  );
  const rulesContest = contests.find((contest) => contest.id === rulesContestId) ?? null;
  const isFinished = (contest: Contest) => ['COMPLETE', 'COMPLETED'].includes(contest.status.toUpperCase());
  const activeRulesContests = contests.filter((contest) => contest.status.toUpperCase() !== 'DRAFT' && !isFinished(contest));
  const finishedRulesContests = contests.filter(isFinished);
  const upcomingDraftContests = useMemo(() => {
    return filteredContests.filter((contest) => contest.status.toUpperCase() === 'DRAFT');
  }, [filteredContests]);
  const visibleUpcomingContests = useMemo(
    () => upcomingContests.filter((contest) => contestMatchesSportFilter(contest, contestSportFilter)),
    [upcomingContests, contestSportFilter]
  );
  const activeContests = useMemo(() => {
    return filteredContests.filter((contest) => {
      const normalized = contest.status.toUpperCase();
      return normalized !== 'DRAFT' && normalized !== 'COMPLETE' && normalized !== 'COMPLETED';
    });
  }, [filteredContests]);
  const openForPicksContests = useMemo(
    () => activeContests.filter((contest) => contest.status.toUpperCase() === 'OPEN'),
    [activeContests]
  );
  const lockedContests = useMemo(
    () => activeContests.filter((contest) => contest.status.toUpperCase() !== 'OPEN'),
    [activeContests]
  );
  const filteredPriorEntries = useMemo(() => {
    const contestById = new Map(contests.map((contest) => [contest.id, contest]));
    return priorEntries.filter((entry) => {
      const contest = contestById.get(entry.contestId);
      if (!contest) return false;
      return contestMatchesSportFilter(contest, priorContestSportFilter);
    });
  }, [priorEntries, contests, priorContestSportFilter]);
  const entryByContestId = useMemo(() => {
    const map = new Map<string, Entry>();
    for (const entry of entries) {
      if (!map.has(entry.contestId)) {
        map.set(entry.contestId, entry);
      }
    }
    return map;
  }, [entries]);
  const leaderboardYearOptions = useMemo(() => {
    const years = new Set(contests.map((contest) => contest.season));
    return Array.from(years).sort((a, b) => b - a);
  }, [contests]);
  const filteredLeaderboardContests = useMemo(
    () =>
      contests.filter(
        (contest) =>
          contestMatchesSportFilter(contest, leaderboardSportFilter) &&
          (leaderboardYearFilter === 'ALL' || contest.season === Number(leaderboardYearFilter))
      ),
    [contests, leaderboardSportFilter, leaderboardYearFilter]
  );
  const leaderboardContestsToRender = useMemo(() => {
    if (!selectedLeaderboardContestId || selectedLeaderboardContestId === LEADERBOARD_TOP_ONE_OPTION) return [];
    return filteredLeaderboardContests.filter((contest) => contest.id === selectedLeaderboardContestId);
  }, [filteredLeaderboardContests, selectedLeaderboardContestId]);

  const isPickemContest = selectedContest?.type === 'PICKEM_NFL' || selectedContest?.type === 'PICKEM_NBA' || selectedContest?.type === 'PICKEM_NHL';
  const isStreakContest = selectedContest?.type === 'STREAK';
  const isNflPickemContest = selectedContest?.type === 'PICKEM_NFL';
  const isPlayoffContest = selectedContest ? isNflPlayoffContest(selectedContest) : false;
  const isOverallTiebreaker = selectedContest ? hasOverallTiebreaker(selectedContest) : false;
  const contestWeeks = useMemo(() => {
    if (!isNflPickemContest) return [];
    // Every round gets a tab from the start, before its matchups are known.
    if (isPlayoffContest) return NFL_PLAYOFF_ROUNDS;
    const weeks = new Set<number>();
    for (const game of games) {
      if (game.week != null) weeks.add(game.week);
    }
    return Array.from(weeks).sort((a, b) => a - b);
  }, [isNflPickemContest, isPlayoffContest, games]);
  const effectiveWeek = useMemo(() => {
    if (contestWeeks.length === 0) return null;
    // The first week with a game still to come or being played. A game that
    // started long ago but never got a result doesn't hold the page back.
    const stillGoingSince = nowMs - 12 * 60 * 60 * 1000;
    const currentWeeks = games
      .filter((g) => g.week != null && g.winner == null && !/final|complete/i.test(g.status) && new Date(g.startTime).getTime() > stillGoingSince)
      .map((g) => g.week as number);
    if (currentWeeks.length > 0) return Math.min(...currentWeeks);
    if (isPlayoffContest) {
      // Between rounds: the latest round that has matchups.
      return Math.max(contestWeeks[0], ...games.map((g) => g.week ?? 0));
    }
    return Math.max(...contestWeeks);
  }, [contestWeeks, isPlayoffContest, games, nowMs]);
  const activeWeek = selectedWeek ?? effectiveWeek;
  const weekGames = useMemo(() => {
    if (!isNflPickemContest || activeWeek == null) return games;
    return games.filter((g) => g.week == null || g.week === activeWeek);
  }, [isNflPickemContest, games, activeWeek]);
  const streakAllGames = useMemo(() => {
    if (!isStreakContest) return [];
    return [...games].sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime());
  }, [isStreakContest, games]);
  const streakDates = useMemo(() => {
    const dates = new Set<string>();
    for (const game of streakAllGames) dates.add(easternDateKey(game.startTime));
    return Array.from(dates).sort();
  }, [streakAllGames]);
  // Defaults to the earliest day that still has an upcoming game (today, or
  // tomorrow if today's slate is done) rather than the oldest day, so past
  // days stay reachable via their tab without taking over the default view.
  const streakEffectiveDate = useMemo(() => {
    if (streakDates.length === 0) return null;
    const datesWithUpcoming = new Set(
      streakAllGames.filter((g) => new Date(g.startTime).getTime() > nowMs).map((g) => easternDateKey(g.startTime))
    );
    const earliestUpcoming = streakDates.find((date) => datesWithUpcoming.has(date));
    return earliestUpcoming ?? streakDates[streakDates.length - 1];
  }, [streakDates, streakAllGames, nowMs]);
  const activeStreakDate = selectedStreakDate && streakDates.includes(selectedStreakDate) ? selectedStreakDate : streakEffectiveDate;
  const streakSlateGames = useMemo(() => {
    if (activeStreakDate == null) return [];
    return streakAllGames.filter((g) => easternDateKey(g.startTime) === activeStreakDate);
  }, [streakAllGames, activeStreakDate]);
  // A guest has no server-side streak pick, so this stands in for
  // streakState.activePick wherever that's rendered - derived straight from
  // guestDrafts so it survives navigation without needing its own state.
  const guestActiveStreakPick = useMemo<StreakPick | null>(() => {
    if (authToken || !selectedContestId) return null;
    const draft = guestDrafts[selectedContestId];
    if (!draft || (!draft.streak && !draft.streakProp)) return null;
    const gameId = draft.streakProp ? draft.streakProp.gameId : draft.streak!.gameId;
    const game = games.find((g) => g.id === gameId);
    if (!game) return null;
    const base = {
      id: 'guest-preview',
      gameId: game.id,
      status: 'ACTIVE' as const,
      createdAt: new Date().toISOString(),
      homeTeam: game.homeTeam,
      awayTeam: game.awayTeam,
      startTime: game.startTime,
      gameStatus: game.status,
      sport: game.sport,
      favoriteTeam: game.favoriteTeam
    };
    if (draft.streakProp) {
      const prop = streakProps.find((p) => p.id === draft.streakProp!.propId);
      if (!prop) return null;
      const optionKey = draft.streakProp.optionKey;
      const optionLabel = optionKey === prop.optionAKey ? prop.optionALabel : prop.optionBLabel;
      return { ...base, pickedWinner: optionKey, propId: prop.id, propLabel: prop.label, selectedOptionLabel: optionLabel };
    }
    return { ...base, pickedWinner: draft.streak!.pickedWinner };
  }, [authToken, selectedContestId, guestDrafts, games, streakProps]);
  const isStraightPickemContest = isPickemContest && selectedContest?.scoringConfig?.pickem?.useConfidence !== true;
  // The week a tiebreaker answer is saved under; 0 covers the whole contest.
  const tiebreakerWeek = isNflPickemContest && !isOverallTiebreaker ? (activeWeek ?? 0) : 0;
  // What's on screen now, for saves that finish after the visitor moved on.
  const selectedContestIdRef = useRef(selectedContestId);
  selectedContestIdRef.current = selectedContestId;
  const tiebreakerKeyRef = useRef('');
  tiebreakerKeyRef.current = `${selectedContestId}|${tiebreakerWeek}`;
  const hasUnsavedPicks = Boolean(authToken) && !isSavingPicks && Object.values(guestDrafts).some(hasGuestDraftContent);
  // Waits a moment, so it doesn't flash up before a save has had its chance.
  const [showUnsavedBanner, setShowUnsavedBanner] = useState(false);
  useEffect(() => {
    if (!hasUnsavedPicks) {
      setShowUnsavedBanner(false);
      return;
    }
    const timer = window.setTimeout(() => setShowUnsavedBanner(true), 2000);
    return () => window.clearTimeout(timer);
  }, [hasUnsavedPicks, guestDrafts]);
  const tiebreakerPrompt = isNflPickemContest && !isOverallTiebreaker
    ? (selectedContest?.scoringConfig?.tiebreakers?.[String(activeWeek ?? 0)] ?? null)
    : (selectedContest?.scoringConfig?.tiebreaker?.prompt ?? null);
  const tiebreakerGame = tiebreakerGameFor(tiebreakerPrompt, isNflPickemContest ? weekGames : games);
  // A bracket's answer locks with the whole bracket, at its first game - and
  // so does an overall tiebreaker.
  const isTiebreakerLocked =
    selectedContest?.type === 'BRACKET_NCAAM' || isOverallTiebreaker
      ? games.some((game) => new Date(game.startTime).getTime() <= nowMs)
      : tiebreakerGame !== null && new Date(tiebreakerGame.startTime).getTime() <= nowMs;
  const isOlympicBracketContest =
    selectedContest?.type === 'BRACKET_NCAAM' &&
    ((selectedContest.name.toLowerCase().includes('olympic') && selectedContest.name.toLowerCase().includes('hockey')) ||
      selectedContest.name.toLowerCase().includes("men's hockey"));
  const isUefaBracketContest =
    selectedContest?.type === 'BRACKET_NCAAM' &&
    (selectedContest.name.toLowerCase().includes('uefa') || selectedContest.name.toLowerCase().includes('champions league'));
  const isConferenceChampionsContest =
    selectedContest?.type === 'BRACKET_NCAAM' &&
    selectedContest.name.toLowerCase().includes('conference tournament champions');
  const isMarchMadnessStandardContest =
    selectedContest?.type === 'BRACKET_NCAAM' &&
    selectedContest.name.toLowerCase().includes('march madness') &&
    selectedContest.name.toLowerCase().includes('standard');
  const savedPickRowByGame = useMemo(() => new Map(savedPicks.map((pick) => [pick.gameId, pick])), [savedPicks]);
  const currentWeekPicksMade = useMemo(() => {
    if (!isNflPickemContest) return { made: 0, total: 0 };
    const weekGameIds = new Set(weekGames.map((g) => g.id));
    const made = savedPicks.filter((p) => weekGameIds.has(p.gameId)).length;
    return { made, total: weekGames.length };
  }, [isNflPickemContest, savedPicks, weekGames]);
  const currentWeekRecord = useMemo(() => {
    if (!isNflPickemContest) return { wins: 0, losses: 0 };
    const weekGameIds = new Set(weekGames.map((g) => g.id));
    let wins = 0;
    let losses = 0;
    for (const pick of savedPicks) {
      if (!weekGameIds.has(pick.gameId)) continue;
      if (pick.isCorrect === true) wins += 1;
      else if (pick.isCorrect === false) losses += 1;
    }
    return { wins, losses };
  }, [isNflPickemContest, savedPicks, weekGames]);
  const seasonRecord = useMemo(() => {
    if (!isNflPickemContest) return { wins: 0, losses: 0 };
    let wins = 0;
    let losses = 0;
    for (const pick of savedPicks) {
      if (pick.isCorrect === true) wins += 1;
      else if (pick.isCorrect === false) losses += 1;
    }
    return { wins, losses };
  }, [isNflPickemContest, savedPicks]);
  const savedBracketBySlot = useMemo(() => new Map(savedBracket.map((pick) => [pick.gameSlot, pick.pickedTeam])), [savedBracket]);
  const savedBracketRowBySlot = useMemo(() => new Map(savedBracket.map((pick) => [pick.gameSlot, pick])), [savedBracket]);
  const olympicGames = useMemo(() => resolveOlympicBracketGames(savedBracketBySlot), [savedBracketBySlot]);
  const uefaGames = useMemo(() => resolveUefaBracketGames(savedBracketBySlot), [savedBracketBySlot]);
  const contestGameByProviderId = useMemo(() => new Map(games.map((game) => [game.providerGameId, game])), [games]);
  const selectedOverrideGame = useMemo(
    () => games.find((game) => game.providerGameId === overrideProviderGameId),
    [games, overrideProviderGameId]
  );
  const marchMadnessGamesByRound = useMemo(() => {
    function slotNum(providerGameId: string): number {
      const parts = providerGameId.split('-');
      return Number(parts[1] ?? 0);
    }
    const byPrefix = (prefix: string) => games
      .filter((game) => game.providerGameId.startsWith(prefix))
      .sort((a, b) => slotNum(a.providerGameId) - slotNum(b.providerGameId));

    return {
      r64: byPrefix('R64-'),
      r32: byPrefix('R32-'),
      s16: byPrefix('S16-'),
      e8: byPrefix('E8-'),
      f4: byPrefix('F4-'),
      champ: byPrefix('CHAMP-')
    };
  }, [games]);
  const marchRoundsForView = useMemo(() => {
    if (marchRegionView === 'FINAL_FOUR') {
      return [
        { key: 'f4', label: 'Final Four', rows: marchMadnessGamesByRound.f4 },
        { key: 'champ', label: 'Championship', rows: marchMadnessGamesByRound.champ }
      ];
    }

    const regionIdx = marchRegionIndex(marchRegionView);
    const takeSlice = (rows: Game[], perRegion: number) => rows.slice(regionIdx * perRegion, (regionIdx + 1) * perRegion);

    return [
      { key: 'r64', label: 'Round of 64', rows: takeSlice(marchMadnessGamesByRound.r64, 8) },
      { key: 'r32', label: 'Round of 32', rows: takeSlice(marchMadnessGamesByRound.r32, 4) },
      { key: 's16', label: 'Sweet 16', rows: takeSlice(marchMadnessGamesByRound.s16, 2) },
      { key: 'e8', label: 'Elite 8', rows: takeSlice(marchMadnessGamesByRound.e8, 1) }
    ];
  }, [marchMadnessGamesByRound, marchRegionView]);

  const marchJumpRounds = useMemo(
    () => marchRoundsForView.map((round) => ({ key: round.key, label: round.key.toUpperCase().replace('CHAMP', 'FINAL') })),
    [marchRoundsForView]
  );

  const isViewingContestParticipantEntry = useMemo(
    () => !!contestViewEntry && contestViewEntry.contestId === selectedContestId,
    [contestViewEntry, selectedContestId]
  );

  const viewedStreakPicksByGame = useMemo(() => {
    if (!isViewingContestParticipantEntry || !isStreakContest) return new Map<string, ParticipantEntryStreakPick>();
    const picks = (contestViewEntry?.picks as ParticipantEntryStreakPick[] | undefined) ?? [];
    return new Map(picks.map((pick) => [pick.gameId, pick]));
  }, [isViewingContestParticipantEntry, isStreakContest, contestViewEntry]);

  function formatStatusTimestamp(value: string | null | undefined): string {
    if (!value) return 'Never';
    return new Date(value).toLocaleString();
  }

  function formatPickPercent(value: number | undefined): string {
    if (value === undefined) return '0% picked';
    const rounded = Math.abs(value - Math.round(value)) < 0.05 ? Math.round(value) : Math.round(value * 10) / 10;
    return `${rounded}% picked`;
  }

  function pickPercentFor(gameKey: string, team: string): string {
    return formatPickPercent(pickPercentagesByKey[gameKey]?.[team]);
  }

  function formatPickResult(isCorrect: boolean | null): string {
    if (isCorrect === true) return 'Correct';
    if (isCorrect === false) return 'Wrong';
    return 'Pending';
  }

  function bracketAutoClearStatus(baseMessage: string, clearedCount: number): string {
    if (clearedCount <= 0) return baseMessage;
    return `${baseMessage} Auto-cleared ${clearedCount} downstream ${clearedCount === 1 ? 'pick' : 'picks'}.`;
  }

  function performLogout(statusMessage: string, options: { preserveNavigation?: boolean } = {}) {
    localStorage.removeItem(AUTH_TOKEN_KEY);
    localStorage.removeItem(LEGACY_USER_KEY);
    // Signing out on purpose drops what's unsaved. After an expired login it
    // stays stored for that account.
    if (!options.preserveNavigation) replaceGuestDrafts({});
    const hasKeptPicks = draftOwnerRef.current !== GUEST_OWNER && Object.values(guestDraftsRef.current).some(hasGuestDraftContent);
    if (draftOwnerRef.current !== GUEST_OWNER) switchDraftOwner('');
    currentTokenRef.current = '';
    // What's still on screen must not turn into a guest's picks.
    setPickDraft({});
    setTiebreakerGuess('');
    tiebreakerSavedRef.current = '';
    setEmailVerified(true);
    setAuthToken('');
    setUserId('');
    setDisplayName('');
    setEmail('');
    setPassword('');
    setCurrentUserEmail('');
    setIsContestCreator(false);
    setGroups([]);
    setEntries([]);
    setSavedPicks([]);
    setSavedBracket([]);
    setTopOneAggregateRows([]);
    setContestLeaderboards({});
    setSelectedLeaderboardEntry(null);
    setLeaderboardEntryContestId('');
    setContestViewEntry(null);
    // An explicit "Log Out" click resets navigation back to Home, which is
    // the expected behavior there. But a stale/expired token found while
    // viewing a guest-accessible page (e.g. a shared contest link) should
    // just fall back to viewing it as a guest, not kick them off the page
    // they came for.
    if (!options.preserveNavigation) {
      setContests([]);
      setGames([]);
      setSelectedContestId('');
      setContestPageId('');
      setSelectedGroupId('');
      setSelectedGroupContestId('');
      setActiveTopPage('home');
    }
    setError('');
    setStatus(hasKeptPicks ? `${statusMessage} Your unsaved picks are kept until you do.` : statusMessage);
  }

  function handleAppError(err: unknown) {
    if (err instanceof ApiRequestError && err.status === 401) {
      // From a login that's no longer the one in use.
      if (authToken !== currentTokenRef.current) return;
      performLogout('Session expired. Please log in again.', { preserveNavigation: true });
      return;
    }
    setError(err instanceof Error ? err.message : 'Unexpected error.');
  }

  async function ensureContestEntry(contestId: string): Promise<{ entry: Entry; created: boolean }> {
    const existingEntry = entries.find((entry) => entry.contestId === contestId);
    if (existingEntry) {
      return { entry: existingEntry, created: false };
    }

    let created = false;
    try {
      await api.createEntry(authToken, contestId);
      created = true;
    } catch (err) {
      if (!(err instanceof Error) || !err.message.includes('Entry already exists')) {
        throw err;
      }
    }

    const entryData = await api.entriesMe(authToken);
    setEntries(entryData.entries);
    const entry = entryData.entries.find((candidate) => candidate.contestId === contestId);
    if (!entry) {
      throw new Error('Unable to load your contest entry. Try refreshing and then saving again.');
    }

    return { entry, created };
  }

  // Same as ensureContestEntry, but takes the token explicitly instead of
  // closing over authToken - needed right after registration, when a fresh
  // token exists but the authToken state hasn't re-rendered yet.
  async function ensureContestEntryWithToken(token: string, contestId: string): Promise<Entry> {
    const existingEntry = entries.find((entry) => entry.contestId === contestId);
    if (existingEntry) return existingEntry;

    try {
      await api.createEntry(token, contestId);
    } catch (err) {
      if (!(err instanceof Error) || !err.message.includes('Entry already exists')) {
        throw err;
      }
    }

    const entryData = await api.entriesMe(token);
    setEntries(entryData.entries);
    const entry = entryData.entries.find((candidate) => candidate.contestId === contestId);
    if (!entry) {
      throw new Error('Unable to load your contest entry. Try refreshing and then saving again.');
    }
    return entry;
  }

  // Replays every pick a guest made before registering, now that they have
  // a real token - same underlying API calls each handler's authenticated
  // path already uses. One part failing doesn't stop the rest. Returns what
  // to tell the user, so they're never told picks were saved when they weren't.
  async function replayGuestDrafts(token: string): Promise<{ ok: boolean; message: string }> {
    let saved = 0;
    const startedIds: string[] = [];
    const failures: string[] = [];
    let keptAny = false;

    // Returns whether the work is settled: saved, or refused for good. What
    // could still be saved later stays in the drafts.
    const attempt = async (work: () => Promise<unknown>): Promise<boolean> => {
      try {
        await work();
        saved += 1;
        return true;
      } catch (err) {
        failures.push(err instanceof Error ? err.message : 'Unexpected error.');
        if (!isRetryableSaveError(err)) return true;
        keptAny = true;
        return false;
      }
    };

    // Everything goes through the same lines as picks made meanwhile, and reads
    // what's unsaved only when its turn comes, so a newer pick always wins.
    const owner = draftOwnerRef.current;
    const unsaved = (contestId: string): GuestDraft => (draftOwnerRef.current === owner ? guestDraftsRef.current[contestId] ?? {} : {});
    for (const contestId of Object.keys(guestDraftsRef.current)) {
      let picksSettled = true;
      await runPickSaveInTurn(contestId, async () => {
        const { picks, bracket } = unsaved(contestId);
        if (picks) {
          try {
            // Checked before creating an entry, so picks that all came too late
            // don't leave an empty entry behind.
            const { games: contestGames } = await api.contestGames(contestId);
            let open = openGuestPicks(picks, contestGames);
            startedIds.push(...picks.filter((pick) => !open.includes(pick)).map((pick) => pick.gameId));
            if (open.length > 0) {
              const entry = await ensureContestEntryWithToken(token, contestId);
              if (open.some((pick) => pick.seen)) {
                // Picked differently on another device since: that one is newer.
                const { picks: current } = await api.getPicks(token, contestId, entry.id);
                open = open.filter((pick) => {
                  const now = current.find((p) => p.gameId === pick.gameId)?.pickedWinner;
                  return !pick.seen || !now || now === pick.pickedWinner || pick.seen.includes(now);
                });
              }
              const refused = open.length > 0 ? await submitOpenPicks(token, contestId, open) : [];
              startedIds.push(...refused);
              if (refused.length < open.length) saved += 1;
            }
          } catch (err) {
            failures.push(err instanceof Error ? err.message : 'Unexpected error.');
            picksSettled = !isRetryableSaveError(err);
            if (!picksSettled) keptAny = true;
          }
          if (picksSettled && draftOwnerRef.current === owner) dropSavedPicks(contestId, picks);
        }
        if (bracket) {
          const settled = await attempt(async () => {
            await ensureContestEntryWithToken(token, contestId);
            await api.submitBracket(token, contestId, bracket);
          });
          if (settled && unsaved(contestId).bracket === bracket) updateGuestDraft(contestId, { bracket: undefined });
        }
      });
      await runInTurn(`streak|${contestId}`, async () => {
        const { streak, streakProp } = unsaved(contestId);
        if (streak) {
          const settled = await attempt(() => api.createStreakPick(token, contestId, streak.gameId, streak.pickedWinner));
          if (settled && unsaved(contestId).streak === streak) updateGuestDraft(contestId, { streak: undefined });
        }
        if (streakProp) {
          const { gameId, propId, optionKey } = streakProp;
          const settled = await attempt(() => api.createStreakPropPick(token, contestId, gameId, propId, optionKey));
          if (settled && unsaved(contestId).streakProp === streakProp) updateGuestDraft(contestId, { streakProp: undefined });
        }
      });
      if (!picksSettled) continue;
      for (const week of Object.keys(unsaved(contestId).tiebreakers ?? {})) {
        await runInTurn(`tiebreaker|${contestId}|${week}`, async () => {
          const tiebreaker = unsaved(contestId).tiebreakers?.[week];
          if (!tiebreaker) return;
          const settled = await attempt(async () => {
            const entry = await ensureContestEntryWithToken(token, contestId);
            await api.saveEntryTiebreaker(token, contestId, entry.id, tiebreaker);
          });
          if (settled && unsaved(contestId).tiebreakers?.[week] === tiebreaker) setGuestTiebreaker(contestId, tiebreaker.week, undefined);
        });
      }
    }

    // A pick that came too late was never accepted, so it stops looking picked.
    if (startedIds.length > 0) {
      setPickDraft((prev) => {
        const next: PickDraft = { ...prev };
        for (const id of startedIds) if (next[id]) next[id] = { ...next[id], pickedWinner: '' };
        return next;
      });
    }
    setSavedReloadKey((key) => key + 1);
    try {
      await refreshAll(token, selectedContestId || null);
      if (activeTopPage === 'contest' && selectedContestId) {
        await refreshContestDetail(selectedContestId);
      }
    } catch (err) {
      handleAppError(err);
    }

    const started = startedIds.length;
    if (failures.length > 0) {
      return {
        ok: false,
        message: `You're signed in, but ${saved > 0 ? 'some of your picks' : 'your picks'} ${keptAny ? "aren't saved yet" : "couldn't be saved"}: ${failures[0]}`
      };
    }
    if (started > 0 && saved === 0) {
      return { ok: false, message: "Those games have already started, so those picks couldn't be submitted." };
    }
    if (started > 0) {
      return {
        ok: true,
        message: `Picks submitted, except ${started} for ${started === 1 ? 'a game' : 'games'} that already started.`
      };
    }
    return { ok: true, message: 'Picks submitted. Good luck!' };
  }

  function getOlympicGame(slot: string): OlympicBracketGame | undefined {
    return olympicGames.find((game) => game.slot === slot) ?? OLYMPIC_BASE_GAMES.find((game) => game.slot === slot);
  }


  function renderOlympicClassicGame(game: OlympicBracketGame, index: number) {
    const [teamA, teamB] = game.teams;
    const savedWinner = savedBracketBySlot.get(game.slot);
    const savedBracketRow = savedBracketRowBySlot.get(game.slot);
    const teamAResultIcon =
      savedBracketRow?.pickedTeam === teamA.name && savedBracketRow.isCorrect !== null
        ? savedBracketRow.isCorrect
          ? <span className="saveCheck" aria-label="Correct">✓</span>
          : <span className="saveMiss" aria-label="Wrong">✕</span>
        : null;
    const teamBResultIcon =
      savedBracketRow?.pickedTeam === teamB.name && savedBracketRow.isCorrect !== null
        ? savedBracketRow.isCorrect
          ? <span className="saveCheck" aria-label="Correct">✓</span>
          : <span className="saveMiss" aria-label="Wrong">✕</span>
        : null;

    const gameStart = contestGameByProviderId.get(game.slot)?.startTime;
    const kickoffLabel = gameStart ? fmtDateEastern(gameStart) + ' ET' : game.dateLabel;

    return (
      <article key={game.slot} className="pickRow olympicGameCard" data-game-index={index}>
        <div className="muted olympicMeta">{kickoffLabel}</div>
        <div className="olympicTeamButtons">
          <button
            type="button"
            className={'teamPickBtn ' + (savedWinner === teamA.name ? 'selected' : '')}
            onClick={() => onSelectOlympicBracketTeam(game.slot, game.round, teamA.name)}
            disabled={isSavedLoading || isViewingContestParticipantEntry}
          >
            {renderBracketTeamIcon(teamA, null)}
            <span>{teamDisplayName(teamA)}</span>
            <span className="pickPct">{pickPercentFor(game.slot, teamA.name)}</span>
            {teamAResultIcon}
          </button>

          <button
            type="button"
            className={'teamPickBtn ' + (savedWinner === teamB.name ? 'selected' : '')}
            onClick={() => onSelectOlympicBracketTeam(game.slot, game.round, teamB.name)}
            disabled={isSavedLoading || isViewingContestParticipantEntry}
          >
            {renderBracketTeamIcon(teamB, null)}
            <span>{teamDisplayName(teamB)}</span>
            <span className="pickPct">{pickPercentFor(game.slot, teamB.name)}</span>
            {teamBResultIcon}
          </button>
        </div>
      </article>
    );
  }

  function getUefaGame(slot: string): OlympicBracketGame | undefined {
    return uefaGames.find((game) => game.slot === slot) ?? UEFA_BASE_GAMES.find((game) => game.slot === slot);
  }

  function renderUefaClassicGame(game: OlympicBracketGame, round: 'r16' | 'qf' | 'sf' | 'final', index: number) {
    const [teamA, teamB] = game.teams;
    const savedWinner = savedBracketBySlot.get(game.slot);
    const savedBracketRow = savedBracketRowBySlot.get(game.slot);
    const teamAResultIcon =
      savedBracketRow?.pickedTeam === teamA.name && savedBracketRow.isCorrect !== null
        ? savedBracketRow.isCorrect
          ? <span className="saveCheck" aria-label="Correct">✓</span>
          : <span className="saveMiss" aria-label="Wrong">✕</span>
        : null;
    const teamBResultIcon =
      savedBracketRow?.pickedTeam === teamB.name && savedBracketRow.isCorrect !== null
        ? savedBracketRow.isCorrect
          ? <span className="saveCheck" aria-label="Correct">✓</span>
          : <span className="saveMiss" aria-label="Wrong">✕</span>
        : null;

    const gameStart = contestGameByProviderId.get(game.slot)?.startTime;
    const kickoffLabel = isOfficialUefaKickoff(game.slot) && gameStart ? `${fmtDateEastern(gameStart)} ET` : `${game.dateLabel} · TBD`;
    const teamALogo = uefaTeamLogoUrl(teamA.name);
    const teamBLogo = uefaTeamLogoUrl(teamB.name);

    const gridRow = round === 'r16' ? 2 + index * 2 : round === 'qf' ? 3 + index * 4 : round === 'sf' ? 5 + index * 8 : 9;
    const roundClass = round === 'r16' ? 'uefaRound-r16' : round === 'qf' ? 'uefaRound-qf' : round === 'sf' ? 'uefaRound-sf' : 'uefaRound-final';
    const hasRightStub = round !== 'final';
    const hasLeftStub = round !== 'r16';
    const joinClass = round === 'final' ? '' : index % 2 === 0 ? 'uefaJoinTop' : 'uefaJoinBottom';

    return (
      <article
        key={game.slot}
        className={`pickRow olympicGameCard uefaIsoGame ${roundClass} ${hasLeftStub ? 'uefaHasLeftStub' : ''} ${hasRightStub ? 'uefaHasRightStub' : ''}`}
        data-round={round}
        data-game-index={index}
        style={{ gridRow: String(gridRow) }}
      >
        <div className="muted olympicMeta">{kickoffLabel} · {game.slot}</div>
        <div className="olympicTeamButtons">
          <button
            type="button"
            className={`teamPickBtn ${savedWinner === teamA.name ? 'selected' : ''}`}
            onClick={() => onSelectOlympicBracketTeam(game.slot, game.round, teamA.name)}
            disabled={isSavedLoading || isViewingContestParticipantEntry}
          >
            {renderUefaTeamIcon(teamA, teamALogo)}
            <span className="uefaTeamName">{teamDisplayName(teamA)}</span>
            <span className="pickPct">{pickPercentFor(game.slot, teamA.name)}</span>
            {teamAResultIcon}
          </button>

          <button
            type="button"
            className={`teamPickBtn ${savedWinner === teamB.name ? 'selected' : ''}`}
            onClick={() => onSelectOlympicBracketTeam(game.slot, game.round, teamB.name)}
            disabled={isSavedLoading || isViewingContestParticipantEntry}
          >
            {renderUefaTeamIcon(teamB, teamBLogo)}
            <span className="uefaTeamName">{teamDisplayName(teamB)}</span>
            <span className="pickPct">{pickPercentFor(game.slot, teamB.name)}</span>
            {teamBResultIcon}
          </button>
        </div>
        {joinClass ? <span className={`uefaJoin ${joinClass}`} aria-hidden="true" /> : null}
      </article>
    );
  }


  function marchResolveTeamName(teamName: string, picks = savedBracketBySlot, seenSlots = new Set<string>()): string {
    const match = /^Winner\s+([A-Z0-9-]+)$/i.exec(teamName.trim());
    if (!match) return teamName;

    const sourceSlot = match[1].toUpperCase();
    if (seenSlots.has(sourceSlot)) return teamName;

    const pickedTeam = picks.get(sourceSlot);
    if (!pickedTeam) return teamName;

    const nextSeenSlots = new Set(seenSlots);
    nextSeenSlots.add(sourceSlot);
    return marchResolveTeamName(pickedTeam, picks, nextSeenSlots);
  }

  function resolvedMarchGameTeams(game: Game, picks = savedBracketBySlot): { awayTeam: string; homeTeam: string } {
    return {
      awayTeam: marchResolveTeamName(game.awayTeam, picks),
      homeTeam: marchResolveTeamName(game.homeTeam, picks)
    };
  }

  function pruneInvalidMarchPicks(picks: Map<string, string>, gameBySlot: Map<string, Game>): Map<string, string> {
    const pruned = new Map(picks);
    let changed = true;

    while (changed) {
      changed = false;

      for (const [slot, team] of Array.from(pruned.entries())) {
        const game = gameBySlot.get(slot);
        if (!game) {
          pruned.delete(slot);
          changed = true;
          continue;
        }

        const resolvedTeams = resolvedMarchGameTeams(game, pruned);
        const isValid =
          team === game.homeTeam ||
          team === game.awayTeam ||
          team === resolvedTeams.homeTeam ||
          team === resolvedTeams.awayTeam;

        if (!isValid) {
          pruned.delete(slot);
          changed = true;
        }
      }
    }

    return pruned;
  }

  function formatMarchTeamLabel(teamName: string): string {
    const resolved = marchResolveTeamName(teamName);
    const seed = MARCH_MADNESS_SEEDS[resolved];
    return seed ? `${seed} ${resolved}` : resolved;
  }

  function marchRegionIndex(region: MarchRegionView): number {
    if (region === 'WEST') return 0;
    if (region === 'EAST') return 1;
    if (region === 'MIDWEST') return 2;
    if (region === 'SOUTH') return 3;
    return 0;
  }

  function marchRoundStage(roundKey: string): number {
    if (roundKey === 'r64') return 0;
    if (roundKey === 'r32') return 1;
    if (roundKey === 's16') return 2;
    if (roundKey === 'e8') return 3;
    if (roundKey === 'f4') return 4;
    return 5;
  }

  function marchGridRow(roundKey: string, index: number): number {
    const stage = marchRoundStage(roundKey);
    return (2 ** stage) + (index * (2 ** (stage + 1))) + 1;
  }

  function marchGridRowForView(roundKey: string, index: number, view: MarchRegionView): number {
    if (view === 'FINAL_FOUR') {
      const localStage = roundKey === 'f4' ? 0 : 1;
      return (2 ** localStage) + (index * (2 ** (localStage + 1))) + 1;
    }

    return marchGridRow(roundKey, index);
  }

  function jumpToMarchRound(roundKey: string) {
    const scroller = marchBracketScrollerRef.current;
    const roundNode = document.getElementById('march-round-' + roundKey);
    if (!scroller || !roundNode) return;

    const targetLeft = roundNode.offsetLeft - scroller.offsetLeft - 12;
    scroller.scrollTo({ left: Math.max(0, targetLeft), behavior: 'smooth' });
  }

  function isCurrentUser(rowUserId: string): boolean {
    return rowUserId.trim().toLowerCase() === userId.trim().toLowerCase();
  }

  async function openParticipantContestEntry(contestId: string, participantUserId: string) {
    if (!authToken) return;

    setError('');
    setLeaderboardEntryContestId(contestId);
    setIsLeaderboardEntryLoading(true);

    try {
      const data = await api.contestantEntry(authToken, contestId, participantUserId);
      setContestViewEntry(data);
      setSelectedContestId(contestId);
      setContestPageId(contestId);
      setActiveTopPage('contest');
      setSelectedGroupId('');
      setLeaderboardRows([]);

      setStatus('Participant entry loaded.');
      setTimeout(() => scrollToSection('contest-detail'), 0);
    } catch (err) {
      setContestViewEntry(null);
      handleAppError(err);
    } finally {
      setIsLeaderboardEntryLoading(false);
    }
  }

  function onLeaderboardNameClick(contestId: string, rowUserId: string) {
    if (isCurrentUser(rowUserId)) {
      setSelectedLeaderboardEntry(null);
      setLeaderboardEntryContestId('');
      openContestPage(contestId);
      return;
    }
    void openParticipantContestEntry(contestId, rowUserId);
  }

  async function refreshPickPercentages(contestId: string) {
    const data = await api.contestPickPercentages(contestId);
    const next: Record<string, Record<string, number>> = {};

    for (const row of data.rows) {
      if (!next[row.gameKey]) next[row.gameKey] = {};
      next[row.gameKey][row.team] = row.percent;
    }

    setPickPercentagesByKey(next);

    // A pick save can flip an entry's isComplete flag; re-fetch so the
    // "Entered"/"Incomplete" badges reflect it without a manual refresh.
    const entryData = await api.entriesMe(authToken);
    setEntries(entryData.entries);
  }

  async function refreshPopularGroups(contestId: string) {
    if (!contestId) {
      setPopularPublicGroups([]);
      return;
    }

    setIsPopularGroupsLoading(true);
    try {
      const publicData = await api.publicGroups(authToken, contestId);
      setPopularPublicGroups(publicData.groups);
    } catch (err) {
      handleAppError(err);
    } finally {
      setIsPopularGroupsLoading(false);
    }
  }

  async function refreshAll(activeAuthToken = authToken, contestId: string | null = selectedContestId || null) {
    if (!activeAuthToken) return;

    const me = await api.me(activeAuthToken);
    let contestData: { contests: Contest[]; upcoming?: UpcomingContest[] };
    let isCreator = false;

    try {
      contestData = await api.adminContests(activeAuthToken);
      isCreator = true;
    } catch (err) {
      if (!(err instanceof ApiRequestError) || err.status !== 403) {
        throw err;
      }
      contestData = await api.contests();
    }

    const [groupData, entryData] = await Promise.all([
      api.groups(activeAuthToken, contestId ?? undefined),
      api.entriesMe(activeAuthToken)
    ]);

    setUserId(me.id);
    setDisplayName(me.displayName);
    setContests(contestData.contests);
    setUpcomingContests(contestData.upcoming ?? []);
    setGroups(groupData.groups);
    setEntries(entryData.entries);
    setCurrentUserEmail(me.email);
    setEmailVerified(me.emailVerified !== false);
    setIsContestCreator(isCreator);
  }

  // A password-reset email link lands here with ?resetToken=... - open
  // straight into the reset-password step of the auth modal.
  useEffect(() => {
    const token = new URLSearchParams(window.location.search).get('resetToken');
    if (!token) return;
    setResetToken(token);
    setAuthMode('reset');
    setAuthModalContext('nav');
    setShowAuthModal(true);
  }, []);

  // A shared contest link (/nfl) needs an async lookup to resolve to a
  // real contestId - everything else about how it's treated afterward
  // (guest-safe rendering, URL sync, etc.) is identical to the existing
  // ?contestId= entry point.
  useEffect(() => {
    const slug = INITIAL_URL_STATE.sharedSlug;
    if (!slug || INITIAL_URL_STATE.contestId) return;
    api
      .contestBySlug(slug)
      .then((data) => {
        setSelectedContestId(data.contest.id);
        setContestPageId(data.contest.id);
      })
      .catch(() => {
        // Not a contest slug - it may be a player's shared card instead.
        api
          .userCardBySlug(slug)
          .then((card) => setSharedPlayerCard(card))
          .catch(() => {
            // Not a real slug at all - fall back to the normal homepage.
            setArrivedViaSharedLink(false);
            setActiveTopPage('home');
          });
      });
  }, []);

  useEffect(() => {
    if (!authToken) return;
    refreshAll().catch((err: Error) => handleAppError(err));
  }, [authToken]);

  // Guests get the public, auth-free subset of what refreshAll loads for a
  // signed-in user - just the contest list, so Contests/Leaderboards have
  // something to show before anyone creates an account.
  useEffect(() => {
    if (authToken) return;
    api.contests().then((data) => {
      setContests(data.contests);
      setUpcomingContests(data.upcoming ?? []);
    }).catch((err: Error) => handleAppError(err));
  }, [authToken]);

  // A guest landing on a page that only makes sense with an account
  // (shared link, restored from a stale URL) - send them Home instead.
  useEffect(() => {
    if (authToken) return;
    const guestOnlyPages: AppPage[] = ['entries', 'groups', 'group-detail', 'profile', 'user-stats'];
    if (guestOnlyPages.includes(activeTopPage)) {
      setActiveTopPage('home');
    }
  }, [authToken, activeTopPage]);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);

  // activeTopPage (and the ids below) already start hydrated from the URL
  // via INITIAL_URL_STATE/useState initializers above, so a refresh never
  // flashes to Home first. This effect only needs to kick off the data
  // fetch for the two sub-pages that require one, and to recover the page
  // on a browser back/forward navigation.
  useEffect(() => {
    if (INITIAL_URL_STATE.initialPage === 'group-detail') {
      void goToGroupDetail(INITIAL_URL_STATE.groupId, INITIAL_URL_STATE.contestId);
    } else if (INITIAL_URL_STATE.initialPage === 'user-stats') {
      void onOpenUserStats(INITIAL_URL_STATE.statsUserId);
    }

    if (pendingGroupInvite && !authToken) {
      setAuthMode('register');
      setAuthModalContext('group-invite');
      setShowAuthModal(true);
    }

    const onPopState = () => window.location.reload();
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Runs the actual join once authToken reflects a real signed-in session -
  // deferred to its own effect (rather than called straight from sign-in)
  // so every nested call in onAcceptGroupInvite closes over the committed
  // authToken instead of the stale pre-sign-in value from that render.
  useEffect(() => {
    if (!authToken || !pendingGroupInvite) return;
    void onAcceptGroupInvite(authToken, pendingGroupInvite);
  }, [authToken, pendingGroupInvite]);

  // Keep the URL in sync with whichever top-level page (and its selected
  // contest/group/user, where relevant) is currently showing, so a refresh
  // lands back on the same page instead of resetting to Home.
  useEffect(() => {
    const params = new URLSearchParams();
    if (activeTopPage === 'contest' && contestPageId) {
      params.set('contestId', contestPageId);
    } else if (activeTopPage === 'group-detail' && selectedGroupId) {
      params.set('page', 'group-detail');
      params.set('groupId', selectedGroupId);
      if (selectedGroupContestId) params.set('contestId', selectedGroupContestId);
    } else if (activeTopPage === 'user-stats' && statsUserId) {
      params.set('page', 'user-stats');
      params.set('statsUserId', statsUserId);
    } else if (activeTopPage === 'leaderboards') {
      params.set('page', 'leaderboards');
      if (selectedLeaderboardContestId) params.set('contestId', selectedLeaderboardContestId);
    } else if (activeTopPage === 'groups') {
      params.set('page', 'groups');
      if (selectedGroupContestId) params.set('contestId', selectedGroupContestId);
    } else if (
      activeTopPage === 'entries' ||
      activeTopPage === 'profile' ||
      activeTopPage === 'how-to-play' ||
      activeTopPage === 'rules' ||
      activeTopPage === 'terms' ||
      activeTopPage === 'privacy' ||
      activeTopPage === 'contact'
    ) {
      params.set('page', activeTopPage);
      if (activeTopPage === 'rules' && rulesContestId) params.set('contestId', rulesContestId);
    }

    const query = params.toString();
    const next = query ? `${window.location.pathname}?${query}` : window.location.pathname;
    const current = window.location.pathname + window.location.search;
    if (next !== current) {
      window.history.replaceState({}, '', next);
    }
  }, [activeTopPage, contestPageId, selectedGroupId, selectedGroupContestId, statsUserId, selectedLeaderboardContestId, rulesContestId]);

  useEffect(() => {
    let active = true;

    if (
      activeTopPage !== 'leaderboards' ||
      !selectedLeaderboardContestId ||
      selectedLeaderboardContestId === LEADERBOARD_TOP_ONE_OPTION
    ) {
      setIsContestLeaderboardsLoading(false);
      return () => {
        active = false;
      };
    }

    setIsContestLeaderboardsLoading(true);

    api
      .weeklyWinners(selectedLeaderboardContestId)
      .then((data) => {
        if (active) setWeeklyWinners((prev) => ({ ...prev, [selectedLeaderboardContestId]: data.weeks }));
      })
      // The leaderboard below still works without them.
      .catch(() => {});

    api
      .contestLeaderboard(authToken, selectedLeaderboardContestId)
      .then((data) => {
        if (!active) return;
        setContestLeaderboards((prev) => ({
          ...prev,
          [selectedLeaderboardContestId]: data.leaderboard
        }));
      })
      .catch((err: Error) => {
        if (!active) return;
        handleAppError(err);
      })
      .finally(() => {
        if (!active) return;
        setIsContestLeaderboardsLoading(false);
      });

    return () => {
      active = false;
    };
  }, [userId, activeTopPage, selectedLeaderboardContestId]);


  useEffect(() => {
    const contestIdForPublicGroups = activeTopPage === 'groups' ? selectedGroupContestId : activeTopPage === 'contest' ? selectedContestId : '';

    if (!authToken || !contestIdForPublicGroups) {
      setPopularPublicGroups([]);
      setIsPopularGroupsLoading(false);
      return;
    }

    void refreshPopularGroups(contestIdForPublicGroups);
  }, [userId, activeTopPage, selectedGroupContestId, selectedContestId]);

  useEffect(() => {
    const contestId = activeTopPage === 'groups' ? selectedGroupContestId : '';
    const q = groupSearchQuery.trim();

    if (!authToken || !contestId || !q) {
      setGroupSearchResults([]);
      setIsGroupSearchLoading(false);
      return;
    }

    let active = true;
    setIsGroupSearchLoading(true);
    const timer = window.setTimeout(() => {
      api.searchGroups(authToken, contestId, q)
        .then((data) => {
          if (active) setGroupSearchResults(data.groups);
        })
        .catch((err) => {
          if (active) handleAppError(err);
        })
        .finally(() => {
          if (active) setIsGroupSearchLoading(false);
        });
    }, 300);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [authToken, activeTopPage, selectedGroupContestId, groupSearchQuery]);

  useEffect(() => {
    let active = true;

    if (!authToken || activeTopPage !== 'contest' || !selectedContestId) {
      return () => {
        active = false;
      };
    }

    api
      .contestLeaderboard(authToken, selectedContestId)
      .then((data) => {
        if (!active) return;
        setContestLeaderboards((prev) => ({ ...prev, [selectedContestId]: data.leaderboard }));
      })
      .catch((err: Error) => {
        if (!active) return;
        handleAppError(err);
      });

    return () => {
      active = false;
    };
  }, [userId, activeTopPage, selectedContestId]);

  useEffect(() => {
    setSelectedWeek(null);
    setSelectedStreakDate(null);
  }, [selectedContestId]);

  useEffect(() => {
    let active = true;

    if (activeTopPage !== 'leaderboards') {
      setIsTopOneAggregateLoading(false);
      return () => {
        active = false;
      };
    }

    setIsTopOneAggregateLoading(true);
    // Never leave one year's rows showing under another year's heading.
    setTopOneAggregateRows([]);

    api
      .topOneLeaderboard(authToken, leaderboardYearFilter === 'ALL' ? undefined : leaderboardYearFilter)
      .then((data) => {
        if (!active) return;
        setTopOneAggregateRows(data.leaderboard);
      })
      .catch((err: Error) => {
        if (!active) return;
        handleAppError(err);
      })
      .finally(() => {
        if (!active) return;
        setIsTopOneAggregateLoading(false);
      });

    return () => {
      active = false;
    };
  }, [userId, activeTopPage, leaderboardYearFilter]);

  useEffect(() => {
    if (activeTopPage !== 'leaderboards') {
      setSelectedLeaderboardEntry(null);
      setLeaderboardEntryContestId('');
      setIsLeaderboardEntryLoading(false);
    }
  }, [activeTopPage]);

  useEffect(() => {
    if (!selectedContest) return;

    const nextYear = selectedContest.season + 1;
    const defaultName = selectedContest.name.includes(String(selectedContest.season))
      ? selectedContest.name.replace(String(selectedContest.season), String(nextYear))
      : selectedContest.name + ' ' + String(nextYear);

    const nextStart = new Date(selectedContest.startsAt);
    nextStart.setFullYear(nextStart.getFullYear() + 1);

    setCloneName(defaultName);
    setCloneSeason(String(nextYear));
    setCloneStartsAt(toLocalDateTimeValue(nextStart.toISOString()));
    setCloneIncludeGames(true);
  }, [selectedContest?.id]);

  useEffect(() => {
    if (!selectedContest) return;
    setShareSlugDraft(selectedContest.slug ?? '');
    setShareDescriptionDraft(selectedContest.description ?? '');
    setGoLiveDraft(selectedContest.goLiveOn ?? '');
  }, [selectedContest?.id, selectedContest?.slug, selectedContest?.description, selectedContest?.goLiveOn]);

  useEffect(() => {
    if (!selectedLeaderboardContestId) return;
    if (selectedLeaderboardContestId === LEADERBOARD_TOP_ONE_OPTION) return;
    const stillVisible = filteredLeaderboardContests.some((contest) => contest.id === selectedLeaderboardContestId);
    if (!stillVisible) {
      setSelectedLeaderboardContestId('');
      setSelectedLeaderboardEntry(null);
      setLeaderboardEntryContestId('');
    }
  }, [filteredLeaderboardContests, selectedLeaderboardContestId]);

  // Opens the busiest contest still being played, or the latest finished one,
  // so the page shows rankings right away.
  useEffect(() => {
    if (activeTopPage !== 'leaderboards' || selectedLeaderboardContestId) return;
    const listed = filteredLeaderboardContests.filter((contest) => contest.status !== 'DRAFT');
    const current = listed.filter((contest) => contest.status !== 'COMPLETE');
    const best = current.length > 0
      ? [...current].sort((a, b) => (b.entryCount ?? 0) - (a.entryCount ?? 0))[0]
      : [...listed].sort((a, b) => Date.parse(b.startsAt) - Date.parse(a.startsAt))[0];
    if (best) setSelectedLeaderboardContestId(best.id);
  }, [activeTopPage, filteredLeaderboardContests, selectedLeaderboardContestId]);

  useEffect(() => {
    let active = true;

    if (!authToken) return () => {
      active = false;
    };

    const groupsContestId = activeTopPage === 'groups' || activeTopPage === 'group-detail' ? selectedGroupContestId : selectedContestId;
    if (!groupsContestId) {
      setGroups([]);
      setSelectedGroupId('');
      return () => {
        active = false;
      };
    }

    api
      .groups(authToken, groupsContestId)
      .then((data) => {
        if (!active) return;
        const scopedGroups = data.groups.filter((group) => group.contestId === groupsContestId);
        setGroups(scopedGroups);
        setGroupsLoadedContestId(groupsContestId);
        if (scopedGroups.every((group) => group.id !== selectedGroupId)) {
          setSelectedGroupId('');
        }
      })
      .catch((err: Error) => {
        if (!active) return;
        handleAppError(err);
      });

    return () => {
      active = false;
    };
  }, [userId, selectedContestId, selectedGroupContestId, activeTopPage, selectedGroupId]);

  useEffect(() => {
    if (!authToken || activeTopPage !== 'contest' || !contestPageId || !selectedContest || !isContestCreator) {
      setBackendHealth(null);
      setDatabaseHealth(null);
      setWorkerHealth(null);
      return;
    }

    let cancelled = false;
    Promise.allSettled([api.backendHealth(), api.dbHealth(), api.workerHealth()]).then((results) => {
      if (cancelled) return;
      setBackendHealth(results[0].status === 'fulfilled' ? results[0].value : { ok: false, service: 'unreachable' });
      setDatabaseHealth(
        results[1].status === 'fulfilled'
          ? results[1].value
          : { ok: false, host: 'unreachable', latencyMs: 0, mode: 'postgres', error: results[1].reason instanceof Error ? results[1].reason.message : 'Unavailable' }
      );
      setWorkerHealth(
        results[2].status === 'fulfilled'
          ? results[2].value
          : {
              enabled: false,
              intervalSeconds: 0,
              running: false,
              lastStartedAt: null,
              lastCompletedAt: null,
              lastSucceededAt: null,
              lastFailedAt: null,
              lastError: results[2].reason instanceof Error ? results[2].reason.message : 'Unavailable',
              lastSyncedContests: 0,
              lastGradedContests: 0,
              lastChangedEntries: 0,
              lastWarnings: []
            }
      );
    });

    return () => {
      cancelled = true;
    };
  }, [userId, activeTopPage, contestPageId, selectedContest, isContestCreator, status]);

  useEffect(() => {
    let active = true;

    setGames([]);
    setPickDraft({});
    setPickPercentagesByKey({});

    if (!selectedContestId) {
      setIsGamesLoading(false);
      return () => {
        active = false;
      };
    }

    setIsGamesLoading(true);

    Promise.all([api.contestGames(selectedContestId), api.contestPickPercentages(selectedContestId)])
      .then(([gamesData, percentagesData]) => {
        if (!active) return;

        setGames(gamesData.games);
        const draft: PickDraft = {};
        gamesData.games.forEach((game) => {
          draft[game.id] = { pickedWinner: '', confidencePoints: '' };
        });
        setPickDraft(draft);

        const guestPicks = authToken ? undefined : guestDrafts[selectedContestId]?.picks;
        if (guestPicks && gamesData.games.length > 0) {
          const open = openGuestPicks(guestPicks, gamesData.games);
          const dropped = guestPicks.length - open.length;
          if (dropped > 0) {
            const openIds = new Set(open.map((pick) => pick.gameId));
            updateGuestDraft(selectedContestId, { picks: open.length > 0 ? open : undefined });
            setSavedPicks((prev) => prev.filter((pick) => openIds.has(pick.gameId)));
            setStatus(`${dropped} of your unsubmitted picks ${dropped === 1 ? 'was' : 'were'} removed because the game already started.`);
          }
        }

        const next: Record<string, Record<string, number>> = {};
        percentagesData.rows.forEach((row) => {
          if (!next[row.gameKey]) next[row.gameKey] = {};
          next[row.gameKey][row.team] = row.percent;
        });
        setPickPercentagesByKey(next);
      })
      .catch((err: Error) => {
        if (!active) return;
        setGames([]);
        setPickDraft({});
        setPickPercentagesByKey({});
        handleAppError(err);
      })
      .finally(() => {
        if (!active) return;
        setIsGamesLoading(false);
      });

    return () => {
      active = false;
    };
  }, [selectedContestId]);

  useEffect(() => {
    setStreakState(null);
    setStreakProps([]);
    if (!selectedContestId || !isStreakContest) return;
    void loadStreakProps(selectedContestId);
    if (!authToken) return;
    void loadStreakState(selectedContestId);
  }, [selectedContestId, isStreakContest, authToken]);

  useEffect(() => {
    let active = true;

    setSavedPicks([]);
    setSavedBracket([]);
    setTiebreakerGuess('');
    tiebreakerSavedRef.current = '';

    if (!selectedContestId || !selectedContest) {
      setIsSavedLoading(false);
      return () => {
        active = false;
      };
    }

    if (contestViewEntry && contestViewEntry.contestId === selectedContestId) {
      const matchingTiebreaker =
        contestViewEntry.tiebreakers?.find((tb) => (tb.week ?? 0) === tiebreakerWeek) ?? contestViewEntry.tiebreaker;
      if (selectedContest.type === 'BRACKET_NCAAM') {
        const rows = (contestViewEntry.picks as ParticipantEntryBracketPick[]).map((pick) => ({
          gameSlot: pick.gameSlot,
          pickedTeam: pick.pickedTeam,
          pointsAwarded: pick.pointsAwarded,
          isCorrect: pick.isCorrect
        }));
        setSavedBracket(rows);
        setTiebreakerGuess(matchingTiebreaker?.answer ?? '');
        tiebreakerSavedRef.current = matchingTiebreaker?.answer ?? '';
      } else {
        const rows = (contestViewEntry.picks as ParticipantEntryPickemPick[]).map((pick) => ({
          gameId: pick.gameId,
          pickedWinner: pick.pickedWinner,
          pointsAwarded: pick.pointsAwarded,
          isCorrect: pick.isCorrect
        }));
        setSavedPicks(rows);
        setTiebreakerGuess(matchingTiebreaker?.answer ?? '');
        tiebreakerSavedRef.current = matchingTiebreaker?.answer ?? '';
      }
      setIsSavedLoading(false);
      return () => {
        active = false;
      };
    }

    if (!selectedEntry) {
      // A guest's picks only exist in this browser - show them again after a
      // refresh, just like a signed-in user's saved ones.
      const draft = authToken ? undefined : guestDrafts[selectedContestId];
      if (draft?.picks) setSavedPicks(draft.picks.map((p) => ({ ...p, pointsAwarded: 0, isCorrect: null })));
      if (draft?.bracket) setSavedBracket(draft.bracket.map((p) => ({ ...p, pointsAwarded: 0, isCorrect: null })));
      const draftTiebreaker = draft?.tiebreakers?.[tiebreakerWeek];
      if (draftTiebreaker) {
        setTiebreakerGuess(draftTiebreaker.answer);
        tiebreakerSavedRef.current = draftTiebreaker.answer;
      }
      setIsSavedLoading(false);
      return () => {
        active = false;
      };
    }

    setIsSavedLoading(true);
    const saveVersion = pickSaveVersionRef.current;
    // An answer that's still unsaved shows in the box and is sent again.
    const showTiebreaker = (savedAnswer: string) => {
      const unsaved = guestDraftsRef.current[selectedContestId]?.tiebreakers?.[tiebreakerWeek];
      setTiebreakerGuess(unsaved?.answer ?? savedAnswer);
      tiebreakerSavedRef.current = savedAnswer;
      if (unsaved) scheduleTiebreakerSave(selectedContestId, tiebreakerWeek);
    };

    const load = async () => {
      try {
        if (selectedContest.type === 'BRACKET_NCAAM') {
          const [data, tiebreakerData] = await Promise.all([
            api.getBracket(authToken, selectedContestId, selectedEntry.id),
            api.getEntryTiebreaker(authToken, selectedContestId, selectedEntry.id, tiebreakerWeek).catch(() => ({ tiebreaker: null }))
          ]);
          if (!active) return;
          const unsavedBracket = guestDraftsRef.current[selectedContestId]?.bracket;
          if (unsavedBracket) setSavedBracket(unsavedBracket.map((p) => ({ ...p, pointsAwarded: 0, isCorrect: null })));
          else if (saveVersion === pickSaveVersionRef.current) setSavedBracket(data.picks);
          showTiebreaker(tiebreakerData.tiebreaker?.answer ?? '');
          return;
        }

        const [data, tiebreakerData] = await Promise.all([
          api.getPicks(authToken, selectedContestId, selectedEntry.id),
          api.getEntryTiebreaker(authToken, selectedContestId, selectedEntry.id, tiebreakerWeek).catch(() => ({ tiebreaker: null }))
        ]);
        if (!active) return;
        // Skipped when a pick was saved meanwhile: this answer may be older.
        if (saveVersion === pickSaveVersionRef.current) {
          dropSavedPicks(selectedContestId, data.picks);
          setSavedPicks(data.picks);
        }
        showTiebreaker(tiebreakerData.tiebreaker?.answer ?? '');
      } catch (err) {
        if (!active) return;
        handleAppError(err);
      } finally {
        if (!active) return;
        setIsSavedLoading(false);
      }
    };

    load();

    return () => {
      active = false;
    };
  }, [userId, selectedContestId, selectedContest?.type, selectedEntry?.id, contestViewEntry, tiebreakerWeek, savedReloadKey]);

  // The answer is stored on this device with every key pressed, so leaving the
  // page right away doesn't lose it. Only sending it waits for a pause.
  function onTiebreakerInput(value: string) {
    const answer = value.replace(/[^0-9]/g, '');
    setTiebreakerGuess(answer);
    if (!tiebreakerPrompt || !selectedContestId || isViewingContestParticipantEntry || isTiebreakerLocked) return;
    setGuestTiebreaker(
      selectedContestId,
      tiebreakerWeek,
      answer ? { week: tiebreakerWeek, prompt: tiebreakerPrompt, answer, numericGuess: Number(answer) } : undefined
    );
    scheduleTiebreakerSave(selectedContestId, tiebreakerWeek);
  }

  function scheduleTiebreakerSave(contestId: string, week: number) {
    const key = `tiebreaker|${contestId}|${week}`;
    const owner = draftOwnerRef.current;
    window.clearTimeout(tiebreakerTimersRef.current.get(key));
    const timer = window.setTimeout(() => {
      if (draftOwnerRef.current !== owner) return;
      const isOnScreen = () => tiebreakerKeyRef.current === `${contestId}|${week}`;
      const unsaved = () => (draftOwnerRef.current === owner ? guestDraftsRef.current[contestId]?.tiebreakers?.[week] : undefined);
      if (!authToken) {
        if (unsaved()) setStatus('Tiebreaker saved - create an account to submit it.');
        return;
      }
      void queueSave(key, async () => {
        const answer = unsaved();
        try {
          if (!answer) {
            // The box was emptied.
            if (!isOnScreen() || !tiebreakerSavedRef.current) return;
            const { entry } = await ensureContestEntry(contestId);
            await api.deleteEntryTiebreaker(authToken, contestId, entry.id, week);
            if (isOnScreen()) tiebreakerSavedRef.current = '';
            setEntries((await api.entriesMe(authToken)).entries);
            setStatus('Tiebreaker cleared.');
            return;
          }

          const { entry } = await ensureContestEntry(contestId);
          await api.saveEntryTiebreaker(authToken, contestId, entry.id, answer);
          if (unsaved() === answer) setGuestTiebreaker(contestId, week, undefined);
          if (isOnScreen()) tiebreakerSavedRef.current = answer.answer;

          // For a straight pick'em (no "Submit Picks" button), the
          // tiebreaker can be the last thing completing an entry - so
          // check for the same not-complete -> complete transition as
          // every individual pick does.
          const wasComplete = entryByContestId.get(contestId)?.isComplete === true;
          const entryData = await api.entriesMe(authToken);
          setEntries(entryData.entries);
          const nowComplete = entryData.entries.find((e) => e.contestId === contestId)?.isComplete === true;
          if (!wasComplete && nowComplete) {
            setPicksSubmittedContestId(contestId);
          }
          setStatus('Tiebreaker saved.');
        } catch (err) {
          // Turned down for good, so there's nothing left to send.
          const isExpired = err instanceof ApiRequestError && err.status === 401;
          if (!isExpired && !isRetryableSaveError(err) && answer && unsaved() === answer) setGuestTiebreaker(contestId, week, undefined);
          handleAppError(err);
        }
      });
    }, 700);
    tiebreakerTimersRef.current.set(key, timer);
  }

  useEffect(() => {
    if (!isStraightPickemContest) return;
    // A signed-in player's unsaved picks are newer than the saved ones.
    const unsaved = authToken && !isViewingContestParticipantEntry ? guestDraftsRef.current[selectedContestId]?.picks ?? [] : [];
    if (savedPicks.length + unsaved.length === 0) return;
    setPickDraft((prev) => {
      const next: PickDraft = { ...prev };
      for (const pick of [...savedPicks, ...unsaved]) {
        next[pick.gameId] = {
          ...(next[pick.gameId] ?? { confidencePoints: '' }),
          pickedWinner: pick.pickedWinner
        };
      }
      return next;
    });
  }, [isStraightPickemContest, savedPicks, games]);

  function closeAuthModal() {
    setShowAuthModal(false);
    setError('');
    setForgotEmailSent(false);
    if (authMode === 'forgot' || authMode === 'reset') setAuthMode('login');
  }

  // Escape closes whichever pop-up is on top (the last one drawn).
  useEffect(() => {
    if (!showAuthModal && !picksSubmittedContestId && !deleteAccountForm && !confirmEmail) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      if (confirmEmail) {
        closeConfirmEmail();
      } else if (deleteAccountForm) {
        if (!deleteAccountForm.isDeleting) setDeleteAccountForm(null);
      } else if (picksSubmittedContestId) {
        setPicksSubmittedContestId('');
      } else {
        closeAuthModal();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showAuthModal, authMode, picksSubmittedContestId, deleteAccountForm, confirmEmail]);

  // While a pop-up is open, keyboard focus starts in it and Tab stays in it.
  // Closing it puts focus back where it was.
  const openModal = confirmEmail ? 'confirm-email' : deleteAccountForm ? 'delete' : picksSubmittedContestId ? 'submitted' : showAuthModal ? 'auth' : '';
  useEffect(() => {
    if (!openModal) return;
    const cards = document.querySelectorAll<HTMLElement>('.modalOverlay .modalCard');
    const card = cards[cards.length - 1];
    if (!card) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    card.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const items = [...card.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href]')].filter(
        (item) => !item.hasAttribute('disabled') && item.offsetParent !== null
      );
      if (items.length === 0) return;
      const index = items.indexOf(document.activeElement as HTMLElement);
      const isLeaving = event.shiftKey ? index <= 0 : index === -1 || index === items.length - 1;
      if (!isLeaving) return;
      event.preventDefault();
      items[event.shiftKey ? items.length - 1 : 0].focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (previous?.isConnected) previous.focus();
    };
  }, [openModal]);

  // Keeps scores, results and standings current while a page is open, without
  // the visitor refreshing. Runs quietly: no loading text, and a failed try is
  // simply repeated a minute later.
  const refreshContext = [
    userId, activeTopPage, selectedContestId, selectedLeaderboardContestId, selectedGroupId, selectedGroupContestId,
    groupViewMode, groupPicksWeek, groupStreakPicksGrid?.date, isGamesLoading, isSavedLoading, isStreakLoading
  ].join('|');
  const refreshContextRef = useRef(refreshContext);
  refreshContextRef.current = refreshContext;
  const lastLiveGameAtRef = useRef(0);

  async function loadLiveUpdate(isReturning: boolean): Promise<(() => void) | null> {
    if (activeTopPage === 'contest' && selectedContestId) {
      if (isGamesLoading || isSavedLoading) return null;
      const now = Date.now();
      const hasLiveGame = games.some((game) => {
        const startMs = new Date(game.startTime).getTime();
        return !game.winner && !/final|complete|cancel|postpone/i.test(game.status) && startMs <= now && now - startMs < 12 * 60 * 60 * 1000;
      });
      if (hasLiveGame) lastLiveGameAtRef.current = now;
      // Continues a little past the last final score: points are added just after.
      if (!isReturning && now - lastLiveGameAtRef.current > 5 * 60 * 1000) return null;

      const contestId = selectedContestId;
      const ownEntryId = authToken && !contestViewEntry ? selectedEntry?.id : undefined;
      const isBracket = selectedContest?.type === 'BRACKET_NCAAM';
      const [gamesData, leaderboardData, entryData, picksData, bracketData, propsData, streakData] = await Promise.all([
        api.contestGames(contestId),
        authToken ? api.contestLeaderboard(authToken, contestId) : null,
        authToken ? api.entriesMe(authToken) : null,
        ownEntryId && !isBracket && !isStreakContest ? api.getPicks(authToken, contestId, ownEntryId) : null,
        ownEntryId && isBracket ? api.getBracket(authToken, contestId, ownEntryId) : null,
        isStreakContest ? api.streakProps(contestId) : null,
        isStreakContest && authToken ? api.getMyStreakPick(authToken, contestId) : null
      ]);

      return () => {
        // Stay on the week being watched when its last game ends.
        if (isNflPickemContest && effectiveWeek != null) setSelectedWeek((prev) => prev ?? effectiveWeek);
        setGames((prev) => keepIfSame(prev, gamesData.games));
        if (leaderboardData) setContestLeaderboards((prev) => keepIfSame(prev, { ...prev, [contestId]: leaderboardData.leaderboard }));
        if (entryData) setEntries((prev) => keepIfSame(prev, entryData.entries));
        // Only the results: the picks themselves stay as they are on screen.
        if (picksData) {
          setSavedPicks((prev) =>
            keepIfSame(prev, prev.map((pick) => ({
              ...pick,
              ...picksData.picks.find((fresh) => fresh.gameId === pick.gameId && fresh.pickedWinner === pick.pickedWinner)
            })))
          );
        }
        if (bracketData) {
          setSavedBracket((prev) =>
            keepIfSame(prev, prev.map((pick) => ({
              ...pick,
              ...bracketData.picks.find((fresh) => fresh.gameSlot === pick.gameSlot && fresh.pickedTeam === pick.pickedTeam)
            })))
          );
        }
        if (propsData) setStreakProps((prev) => keepIfSame(prev, propsData.props));
        if (streakData) setStreakState((prev) => keepIfSame(prev, streakData));
      };
    }

    const isStillPlaying = (contestId: string) => contests.some((contest) => contest.id === contestId && contest.status !== 'COMPLETE');

    if (activeTopPage === 'leaderboards' && isStillPlaying(selectedLeaderboardContestId)) {
      const contestId = selectedLeaderboardContestId;
      const [leaderboardData, winnersData] = await Promise.all([api.contestLeaderboard(authToken, contestId), api.weeklyWinners(contestId)]);
      return () => {
        setContestLeaderboards((prev) => keepIfSame(prev, { ...prev, [contestId]: leaderboardData.leaderboard }));
        setWeeklyWinners((prev) => keepIfSame(prev, { ...prev, [contestId]: winnersData.weeks }));
      };
    }

    if (activeTopPage === 'group-detail' && authToken && selectedGroupId && isStillPlaying(selectedGroupContestId)) {
      const [leaderboardData, picksGrid, streakGrid] = await Promise.all([
        api.groupLeaderboard(authToken, selectedGroupId, selectedGroupContestId),
        groupViewMode === 'picks' && groupPicksGrid
          ? api.groupPicksGrid(authToken, selectedGroupId, selectedGroupContestId, groupPicksWeek)
          : null,
        groupViewMode === 'picks' && groupStreakPicksGrid
          ? api.groupStreakPicksGrid(authToken, selectedGroupId, selectedGroupContestId, groupStreakPicksGrid.date)
          : null
      ]);
      return () => {
        setLeaderboardRows((prev) => keepIfSame(prev, leaderboardData.leaderboard));
        if (picksGrid) setGroupPicksGrid((prev) => keepIfSame(prev, picksGrid));
        if (streakGrid) setGroupStreakPicksGrid((prev) => keepIfSame(prev, streakGrid));
      };
    }

    if (activeTopPage === 'entries' && authToken) {
      const entryData = await api.entriesMe(authToken);
      return () => setEntries((prev) => keepIfSame(prev, entryData.entries));
    }

    return null;
  }

  const loadLiveUpdateRef = useRef(loadLiveUpdate);
  loadLiveUpdateRef.current = loadLiveUpdate;

  useEffect(() => {
    let isRunning = false;
    let hiddenAt = document.hidden ? Date.now() : 0;

    const refresh = async (isReturning: boolean) => {
      // Never compete with a pick being saved, or one saved moments ago.
      if (isRunning || document.hidden || savedSince(Date.now() - 5000)) return;
      isRunning = true;
      const startedAt = Date.now();
      const context = refreshContextRef.current;
      try {
        const apply = await loadLiveUpdateRef.current(isReturning);
        // Dropped if the visitor moved on or saved something meanwhile.
        if (apply && context === refreshContextRef.current && !savedSince(startedAt)) apply();
      } catch {
        // Tried again on the next round.
      } finally {
        isRunning = false;
      }
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        hiddenAt = Date.now();
        return;
      }
      const awayMs = hiddenAt ? Date.now() - hiddenAt : 0;
      hiddenAt = 0;
      // Back after hours away: show the current week, not the one left open.
      if (awayMs > 6 * 60 * 60 * 1000) setSelectedWeek(null);
      if (awayMs > 30 * 1000) void refresh(true);
    };

    const timer = window.setInterval(() => void refresh(false), LIVE_REFRESH_MS);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  function completeSignIn(auth: { token: string; user: { id: string; displayName: string; email: string; emailVerified?: boolean } }, successMessage: string) {
    localStorage.setItem(AUTH_TOKEN_KEY, auth.token);
    localStorage.removeItem(LEGACY_USER_KEY);
    const drafts = switchDraftOwner(auth.token);
    setEmailVerified(auth.user.emailVerified !== false);
    setAuthToken(auth.token);
    setUserId(auth.user.id);
    setDisplayName(auth.user.displayName);
    setCurrentUserEmail(auth.user.email);
    setPassword('');
    setShowAuthModal(false);

    const hadGuestDrafts = Object.values(drafts).some(hasGuestDraftContent);
    if (pendingGroupInvite) {
      // The actual join runs from the authToken-watching effect once this
      // state update commits - see the comment there for why.
      if (hadGuestDrafts) {
        void replayGuestDrafts(auth.token).then((result) => {
          if (!result.ok) setError(result.message);
        });
      }
    } else if (hadGuestDrafts) {
      void replayGuestDrafts(auth.token).then((result) => (result.ok ? setStatus(result.message) : setError(result.message)));
    } else {
      setStatus(successMessage);
    }
  }

  function closeConfirmEmail() {
    setConfirmEmail(null);
    const next = new URL(window.location.href);
    next.searchParams.delete('verifyToken');
    window.history.replaceState({}, '', next.toString());
  }

  async function onConfirmEmail() {
    if (!confirmEmail || confirmEmail.state === 'sending') return;
    const { token } = confirmEmail;
    setConfirmEmail({ token, state: 'sending', error: '' });
    try {
      await api.verifyEmail(token);
      setConfirmEmail({ token, state: 'done', error: '' });
      if (authToken) void refreshAll().catch((err: Error) => handleAppError(err));
    } catch (err) {
      setConfirmEmail({ token, state: 'ready', error: err instanceof Error ? err.message : 'Unexpected error.' });
    }
  }

  async function onResendConfirmation() {
    setError('');
    setIsResendingEmail(true);
    try {
      const result = await api.resendVerification(authToken);
      setEmailVerified(result.emailVerified);
      setStatus(result.emailVerified ? 'Your email is already confirmed.' : 'Email sent. Check your inbox and spam folder.');
    } catch (err) {
      handleAppError(err);
    } finally {
      setIsResendingEmail(false);
    }
  }

  async function onLogin(e: FormEvent) {
    e.preventDefault();
    setError('');

    if (authMode === 'forgot') {
      const normalizedEmail = email.trim().toLowerCase();
      if (!normalizedEmail) {
        setError('Enter your email.');
        return;
      }
      try {
        await api.forgotPassword(normalizedEmail);
        setForgotEmailSent(true);
      } catch (err) {
        handleAppError(err);
      }
      return;
    }

    if (authMode === 'reset') {
      if (password.length < 8) {
        setError('Password must be at least 8 characters.');
        return;
      }
      try {
        const auth = await api.resetPassword(resetToken, password);
        setResetToken('');
        const next = new URL(window.location.href);
        next.searchParams.delete('resetToken');
        window.history.replaceState({}, '', next.toString());
        completeSignIn(auth, "Password reset - you're signed in.");
      } catch (err) {
        handleAppError(err);
      }
      return;
    }

    try {
      const normalizedEmail = email.trim().toLowerCase();
      if (!normalizedEmail) {
        setError('Enter your email.');
        return;
      }
      if (!password) {
        setError('Enter your password.');
        return;
      }

      let auth;
      if (authMode === 'register') {
        if (!displayName.trim()) {
          setError('Enter a display name.');
          return;
        }
        if (password.length < 8) {
          setError('Password must be at least 8 characters.');
          return;
        }
        auth = await api.register(normalizedEmail, password, displayName.trim());
        completeSignIn(auth, 'Account created. Check your email to confirm your address.');
      } else {
        auth = await api.login(normalizedEmail, password);
        completeSignIn(auth, 'Logged in.');
      }
    } catch (err) {
      // A 401 here is a wrong password, not an expired session.
      if (err instanceof ApiRequestError && err.status === 401) {
        setError(err.message);
        return;
      }
      handleAppError(err);
    }
  }

  async function onCreateGroup(e: FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const contestId = activeContestIdForGroupActions();
      if (!contestId) {
        setError('Select a contest first to create a group.');
        return;
      }
      if (groupVisibility === 'PRIVATE' && groupPassword.trim().length < 4) {
        setError('Private groups require a password with at least 4 characters.');
        return;
      }
      const created = await api.createGroup(authToken, contestId, groupName, groupVisibility, groupVisibility === 'PRIVATE' ? groupPassword.trim() : undefined);
      setGroupName('');
      setGroupPassword('');
      await refreshAll(authToken, contestId || null);
      await refreshPopularGroups(contestId);
      await goToGroupDetail(created.id, contestId, groupVisibility === 'PRIVATE' ? 'Private group created.' : 'Public group created.');
    } catch (err) {
      handleAppError(err);
    }
  }

  async function onJoinSearchedGroup(group: GroupSearchRow) {
    setError('');
    try {
      const contestId = activeContestIdForGroupActions();
      if (!contestId) {
        setError('Select a contest first to join a group.');
        return;
      }
      await api.joinGroup(authToken, contestId, group.id);
      setGroupSearchQuery('');
      setGroupSearchResults([]);
      await refreshAll(authToken, contestId);
      await refreshPopularGroups(contestId);
      setStatus('Joined public group.');
    } catch (err) {
      handleAppError(err);
    }
  }

  async function onConfirmPrivateJoin(group: GroupSearchRow) {
    setError('');
    try {
      const contestId = activeContestIdForGroupActions();
      if (!contestId) {
        setError('Select a contest first to join a group.');
        return;
      }
      if (!privateJoinPasswordDraft.trim()) {
        setError('Enter the group password.');
        return;
      }
      await api.joinPrivateGroup(authToken, contestId, group.name, privateJoinPasswordDraft.trim());
      setJoiningPrivateGroupId('');
      setPrivateJoinPasswordDraft('');
      setGroupSearchQuery('');
      setGroupSearchResults([]);
      await refreshAll(authToken, contestId);
      await refreshPopularGroups(contestId);
      setStatus('Joined private group.');
    } catch (err) {
      handleAppError(err);
    }
  }

  async function onSaveUefaTiebreaker() {
    if (!selectedContestId || isViewingContestParticipantEntry) return;
    const trimmed = tiebreakerGuess.trim();
    if (!trimmed) {
      setError('Enter a tiebreaker guess.');
      return;
    }
    const numericGuess = Number(trimmed);
    if (!Number.isInteger(numericGuess) || numericGuess < 0) {
      setError('Enter a whole number for the tiebreaker guess.');
      return;
    }

    setError('');

    const prompt = 'How many combined total goals will be scored in the knockout stage? (15 games)';

    if (!authToken) {
      setGuestTiebreaker(selectedContestId, 0, { week: 0, prompt, answer: trimmed, numericGuess });
      setStatus('Tiebreaker saved - create an account to submit it.');
      return;
    }

    try {
      const { entry } = await ensureContestEntry(selectedContestId);
      await api.saveEntryTiebreaker(authToken, selectedContestId, entry.id, { prompt, answer: trimmed, numericGuess });
      const entryData = await api.entriesMe(authToken);
      setEntries(entryData.entries);
      setStatus('Tiebreaker saved.');
    } catch (err) {
      handleAppError(err);
    }
  }

  async function onJoinPopularGroup(contestId: string, groupId: string) {
    setError('');
    try {
      await api.joinGroup(authToken, contestId, groupId);
      await refreshAll(authToken, contestId);
      await refreshPopularGroups(contestId);
      setStatus('Joined group.');
    } catch (err) {
      handleAppError(err);
    }
  }

  function activeContestIdForGroupActions(): string {
    return activeTopPage === 'groups' ? selectedGroupContestId : selectedContestId;
  }

  async function onCreateEntry() {
    if (!selectedContestId) return;
    setError('');
    try {
      const { created } = await ensureContestEntry(selectedContestId);
      setStatus(created ? 'Entry created.' : 'Entry ready.');
    } catch (err) {
      handleAppError(err);
    }
  }

  function onDraftPickemTeam(gameId: string, pickedWinner: string) {
    if (isViewingContestParticipantEntry) return;
    setPickDraft((prev) => ({
      ...prev,
      [gameId]: { ...(prev[gameId] ?? { confidencePoints: '' }), pickedWinner }
    }));
  }

  function onDraftConfidence(gameId: string, value: string) {
    setPickDraft((prev) => ({
      ...prev,
      [gameId]: { ...(prev[gameId] ?? { pickedWinner: '' }), confidencePoints: value.replace(/[^0-9]/g, '') }
    }));
  }

  async function onSelectStraightPickemTeam(game: Game, pickedWinner: string) {
    if (!selectedContestId || !isStraightPickemContest || isViewingContestParticipantEntry) return;
    if (new Date(game.startTime).getTime() <= Date.now()) {
      setStatus('That game has already locked.');
      return;
    }
    setError('');

    const nextDraft: PickDraft = {
      ...pickDraft,
      [game.id]: {
        ...(pickDraft[game.id] ?? { confidencePoints: '' }),
        pickedWinner
      }
    };

    setPickDraft(nextDraft);

    const now = Date.now();
    const payload = games
      .filter((g) => nextDraft[g.id]?.pickedWinner && new Date(g.startTime).getTime() > now)
      .map((g) => ({ gameId: g.id, pickedWinner: nextDraft[g.id].pickedWinner }));

    if (payload.length === 0) {
      setStatus('That game has already locked.');
      return;
    }

    if (!authToken) {
      const isFirstGuestPick = !hasGuestDraftContent(guestDrafts[selectedContestId]);
      updateGuestDraft(selectedContestId, { picks: payload });
      setSavedPicks(payload.map((p) => ({ ...p, pointsAwarded: 0, isCorrect: null })));
      if (isFirstGuestPick) {
        setAuthMode('register');
        setAuthModalContext('guest-submit');
        setShowAuthModal(true);
      } else {
        setStatus('Pick saved - create an account to submit it.');
      }
      return;
    }

    const contestId = selectedContestId;
    const unsaved = guestDraftsRef.current[contestId]?.picks ?? [];
    const replaced = unsaved.find((pick) => pick.gameId === game.id);
    const seen = [
      ...(replaced?.seen ?? [savedPicks.find((pick) => pick.gameId === game.id)?.pickedWinner]),
      replaced?.pickedWinner,
      pickDraft[game.id]?.pickedWinner
    ].filter((team): team is string => Boolean(team));
    const pick: DraftPick = { gameId: game.id, pickedWinner, seen: [...new Set(seen)] };
    updateGuestDraft(contestId, { picks: [...unsaved.filter((p) => p !== replaced), pick] });
    setStatus('Saving your pick...');
    const owner = draftOwnerRef.current;
    await queuePickSave(contestId, async (isLatest) => {
      const sending = guestDraftsRef.current[contestId]?.picks ?? [];
      if (sending.length === 0) return;
      try {
        const { entry } = await ensureContestEntry(contestId);
        const refused = await submitOpenPicks(authToken, contestId, sending);
        if (draftOwnerRef.current !== owner) return;
        dropSavedPicks(contestId, sending);
        const saved = await api.getPicks(authToken, contestId, entry.id);
        if (refused.length > 0) {
          setError("That game already started, so that pick wasn't saved.");
          if (selectedContestIdRef.current === contestId) {
            setPickDraft((prev) => {
              const next: PickDraft = { ...prev };
              for (const id of refused) {
                next[id] = {
                  ...(next[id] ?? { confidencePoints: '' }),
                  pickedWinner: saved.picks.find((pick) => pick.gameId === id)?.pickedWinner ?? ''
                };
              }
              return next;
            });
          }
        }
        if (!isLatest()) return;
        if (selectedContestIdRef.current === contestId) {
          setSavedPicks(saved.picks);
          await refreshPickPercentages(contestId);
        }
        setStatus(refused.length < sending.length ? 'Pick saved automatically.' : '');

        // Straight pick'em has no single "Submit" button - every pick
        // auto-saves - so the closest equivalent to "just submitted their
        // picks" is finishing the last pick needed for the current week.
        // Compare before/after isComplete rather than firing on every pick.
        const wasComplete = entryByContestId.get(contestId)?.isComplete === true;
        const entryData = await api.entriesMe(authToken);
        setEntries(entryData.entries);
        const nowComplete = entryData.entries.find((e) => e.contestId === contestId)?.isComplete === true;
        if (!wasComplete && nowComplete) {
          setPicksSubmittedContestId(contestId);
        }
      } catch (err) {
        if (draftOwnerRef.current !== owner) return;
        if (!isRetryableSaveError(err) && !(err instanceof ApiRequestError && err.status === 401)) {
          // Turned down for good, so show what the server has instead.
          dropSavedPicks(contestId, sending);
          setPickDraft((prev) => {
            const next: PickDraft = { ...prev };
            for (const pick of sending) if (next[pick.gameId]) next[pick.gameId] = { ...next[pick.gameId], pickedWinner: '' };
            return next;
          });
          setSavedReloadKey((key) => key + 1);
        }
        if (isLatest()) handleAppError(err);
      }
    });
  }

  // Saves a whole bracket after one pick in it changed. The pick shows at once,
  // so a second quick tap builds on it instead of undoing it.
  async function saveBracketPicks(payload: NonNullable<GuestDraft['bracket']>, guestMessage: string, savedMessage: string) {
    const contestId = selectedContestId;
    updateGuestDraft(contestId, { bracket: payload });
    setSavedBracket(payload.map((p) => ({ ...p, pointsAwarded: 0, isCorrect: null })));
    if (!authToken) {
      setStatus(guestMessage);
      return;
    }

    setStatus('Saving your pick...');
    const owner = draftOwnerRef.current;
    await queuePickSave(contestId, async (isLatest) => {
      const sending = guestDraftsRef.current[contestId]?.bracket;
      if (!sending) return;
      try {
        const { entry } = await ensureContestEntry(contestId);
        await api.submitBracket(authToken, contestId, sending);
        if (draftOwnerRef.current !== owner) return;
        if (guestDraftsRef.current[contestId]?.bracket === sending) updateGuestDraft(contestId, { bracket: undefined });
        const saved = await api.getBracket(authToken, contestId, entry.id);
        if (!isLatest()) return;
        if (selectedContestIdRef.current === contestId) {
          setSavedBracket(saved.picks);
          await refreshPickPercentages(contestId);
        }
        setStatus(savedMessage);
      } catch (err) {
        if (draftOwnerRef.current !== owner) return;
        if (!isRetryableSaveError(err) && !(err instanceof ApiRequestError && err.status === 401)) {
          updateGuestDraft(contestId, { bracket: undefined });
          setSavedReloadKey((key) => key + 1);
        }
        if (isLatest()) handleAppError(err);
      }
    });
  }

  async function loadStreakState(contestId: string) {
    if (!authToken) return;
    setIsStreakLoading(true);
    try {
      const data = await api.getMyStreakPick(authToken, contestId);
      setStreakState(data);
    } catch (err) {
      handleAppError(err);
    } finally {
      setIsStreakLoading(false);
    }
  }

  // A new pick replaces one that's still waiting to be saved.
  function dropUnsavedStreakPick(contestId: string) {
    const draft = guestDraftsRef.current[contestId];
    if (draft?.streak || draft?.streakProp) updateGuestDraft(contestId, { streak: undefined, streakProp: undefined });
  }

  async function onCreateStreakPick(game: Game, pickedWinner: string) {
    if (!selectedContestId || !isStreakContest) return;
    setError('');
    if (!authToken) {
      const isFirstGuestPick = !hasGuestDraftContent(guestDrafts[selectedContestId]);
      updateGuestDraft(selectedContestId, { streak: { gameId: game.id, pickedWinner }, streakProp: undefined });
      if (isFirstGuestPick) {
        setAuthMode('register');
        setAuthModalContext('guest-submit');
        setShowAuthModal(true);
      } else {
        setStatus('Pick saved - create an account to lock it in.');
      }
      return;
    }
    try {
      dropUnsavedStreakPick(selectedContestId);
      await runInTurn(`streak|${selectedContestId}`, () => api.createStreakPick(authToken, selectedContestId, game.id, pickedWinner));
      setStatus('Pick locked in.');
      await loadStreakState(selectedContestId);
      await refreshPickPercentages(selectedContestId);
    } catch (err) {
      handleAppError(err);
    }
  }

  async function loadStreakProps(contestId: string) {
    try {
      const data = await api.streakProps(contestId);
      setStreakProps(data.props);
    } catch (err) {
      handleAppError(err);
    }
  }

  // The header refresh button only refetched the global contests/entries
  // list, so scores/status/active-pick state on whatever contest detail page
  // was open never actually updated - this fills that gap.
  async function refreshContestDetail(contestId: string) {
    try {
      setIsGamesLoading(true);
      const [gamesData, percentagesData] = await Promise.all([api.contestGames(contestId), api.contestPickPercentages(contestId)]);
      setGames(gamesData.games);
      const next: Record<string, Record<string, number>> = {};
      percentagesData.rows.forEach((row) => {
        if (!next[row.gameKey]) next[row.gameKey] = {};
        next[row.gameKey][row.team] = row.percent;
      });
      setPickPercentagesByKey(next);
    } catch (err) {
      handleAppError(err as Error);
    } finally {
      setIsGamesLoading(false);
    }

    if (isStreakContest) {
      await loadStreakProps(contestId);
      await loadStreakState(contestId);
    }
  }

  async function onHeaderRefresh() {
    await refreshAll();
    if (activeTopPage === 'contest' && selectedContestId) {
      await refreshContestDetail(selectedContestId);
    }
  }

  async function onCreateStreakPropPick(game: Game, prop: import('./api').StreakProp, optionKey: string) {
    if (!selectedContestId || !isStreakContest) return;
    setError('');
    if (!authToken) {
      const isFirstGuestPick = !hasGuestDraftContent(guestDrafts[selectedContestId]);
      updateGuestDraft(selectedContestId, { streakProp: { gameId: game.id, propId: prop.id, optionKey }, streak: undefined });
      if (isFirstGuestPick) {
        setAuthMode('register');
        setAuthModalContext('guest-submit');
        setShowAuthModal(true);
      } else {
        setStatus('Pick saved - create an account to lock it in.');
      }
      return;
    }
    try {
      dropUnsavedStreakPick(selectedContestId);
      await runInTurn(`streak|${selectedContestId}`, () =>
        api.createStreakPropPick(authToken, selectedContestId, game.id, prop.id, optionKey)
      );
      setStatus('Pick locked in.');
      await loadStreakState(selectedContestId);
      await refreshPickPercentages(selectedContestId);
    } catch (err) {
      handleAppError(err);
    }
  }

  async function onCreateStreakProp(e: FormEvent) {
    e.preventDefault();
    if (!selectedContestId) return;
    setError('');
    try {
      const statLine = newPropStatLine.trim() ? Number(newPropStatLine) : undefined;
      await api.createStreakProp(authToken, selectedContestId, {
        gameId: newPropGameId,
        propType: newPropType,
        label: newPropLabel.trim(),
        statLine,
        playerName: newPropType === 'PLAYER_STAT_OU' ? newPropPlayerName.trim() : undefined,
        statKey: newPropType === 'PLAYER_STAT_OU' ? newPropStatKey.trim() : undefined
      });
      setStatus('Prop created.');
      setNewPropGameId('');
      setNewPropLabel('');
      setNewPropPlayerName('');
      setNewPropStatKey('');
      setNewPropStatLine('');
      await loadStreakProps(selectedContestId);
    } catch (err) {
      handleAppError(err);
    }
  }

  async function onOverrideStreakPropResult(propId: string, result: 'OPTION_A' | 'OPTION_B' | 'VOID') {
    if (!selectedContestId) return;
    if (!window.confirm('Override this prop\'s result? This immediately regrades every pick on it.')) return;
    setError('');
    try {
      await api.overrideStreakPropResult(authToken, selectedContestId, propId, result);
      await loadStreakProps(selectedContestId);
      await loadStreakState(selectedContestId);
      setStatus('Prop result overridden.');
    } catch (err) {
      handleAppError(err);
    }
  }

  async function onForfeitStreakPick(pickId: string) {
    if (!selectedContestId) return;
    if (!window.confirm('Forfeit this pick? This resets your current streak to 0 right away.')) return;
    setError('');
    try {
      await api.forfeitStreakPick(authToken, selectedContestId, pickId);
      setStatus('Pick forfeited. Streak reset to 0.');
      await loadStreakState(selectedContestId);
    } catch (err) {
      handleAppError(err);
    }
  }

  function toggleStreakLeaderboardSort(key: 'current' | 'best' | 'wins') {
    setStreakLeaderboardSort((prev) => (prev.key === key ? { key, dir: prev.dir === 'desc' ? 'asc' : 'desc' } : { key, dir: 'desc' }));
  }

  function toggleTopOneLeaderboardSort(key: 'topOne' | 'topTen' | 'contestsEntered') {
    setTopOneLeaderboardSort((prev) => (prev.key === key ? { key, dir: prev.dir === 'desc' ? 'asc' : 'desc' } : { key, dir: 'desc' }));
  }

  async function onSelectOlympicBracketTeam(gameSlot: string, round: number, pickedTeam: string) {
    if (!selectedContestId || isViewingContestParticipantEntry) return;
    setError('');

    const next = new Map(savedBracketBySlot);
    next.set(gameSlot, pickedTeam);

    const validGames = isUefaBracketContest ? resolveUefaBracketGames(next) : resolveOlympicBracketGames(next);
    const roundBySlot = isUefaBracketContest ? UEFA_ROUND_BY_SLOT : OLYMPIC_ROUND_BY_SLOT;
    const validPickSetBySlot = new Map(
      validGames.map((game) => [game.slot, new Set(game.teams.map((team) => team.name))])
    );

    const payload = Array.from(next.entries())
      .filter(([slot, team]) => validPickSetBySlot.get(slot)?.has(team))
      .map(([slot, team]) => ({
        gameSlot: slot,
        pickedTeam: team,
        round: roundBySlot[slot] ?? round
      }));
    const clearedCount = next.size - payload.length;

    await saveBracketPicks(
      payload,
      bracketAutoClearStatus('Bracket selection saved - create an account to submit it.', clearedCount),
      bracketAutoClearStatus('Bracket selection saved automatically.', clearedCount)
    );
  }


  async function onSelectConferenceChampion(slot: string, pickedTeam: string) {
    if (!selectedContestId || !isConferenceChampionsContest || isViewingContestParticipantEntry) return;
    setError('');

    const next = new Map(savedBracketBySlot);
    next.set(slot, pickedTeam);

    const payload = NCAAB_CONFERENCE_TEAMS
      .map((conference) => ({ gameSlot: conference.slot, pickedTeam: next.get(conference.slot) ?? '' }))
      .filter((pick) => pick.pickedTeam)
      .map((pick) => ({ ...pick, round: 1 }));

    if (payload.length === 0) return;

    await saveBracketPicks(
      payload,
      'Conference champion pick saved - create an account to submit it.',
      'Conference champion pick saved.'
    );
  }
  function marchMadnessRoundForSlot(gameSlot: string): number {
    if (gameSlot.startsWith('R64-')) return 1;
    if (gameSlot.startsWith('R32-')) return 2;
    if (gameSlot.startsWith('S16-')) return 3;
    if (gameSlot.startsWith('E8-')) return 4;
    if (gameSlot.startsWith('F4-')) return 5;
    if (gameSlot.startsWith('CHAMP-')) return 6;
    return 1;
  }

  async function onSelectMarchMadnessTeam(gameSlot: string, pickedTeam: string) {
    if (!selectedContestId || !isMarchMadnessStandardContest || isViewingContestParticipantEntry) return;
    setError('');

    const next = new Map(savedBracketBySlot);
    next.set(gameSlot, pickedTeam);

    const gameBySlot = new Map(games.map((game) => [game.providerGameId, game]));
    const validPicks = pruneInvalidMarchPicks(next, gameBySlot);

    const payload = Array.from(validPicks.entries())
      .map(([slot, team]) => ({
        gameSlot: slot,
        pickedTeam: team,
        round: marchMadnessRoundForSlot(slot)
      }));
    const clearedCount = next.size - validPicks.size;

    await saveBracketPicks(
      payload,
      bracketAutoClearStatus('March Madness pick saved - create an account to submit it.', clearedCount),
      bracketAutoClearStatus('March Madness pick saved automatically.', clearedCount)
    );
  }

  async function onSubmitPicks(e: FormEvent) {
    e.preventDefault();
    if (!selectedContestId || isViewingContestParticipantEntry) return;
    setError('');

    const payload = games
      .filter((game) => pickDraft[game.id]?.pickedWinner)
      .map((game) => ({
        gameId: game.id,
        pickedWinner: pickDraft[game.id].pickedWinner,
        confidencePoints:
          selectedContest?.type === 'PICKEM_NFL' && pickDraft[game.id].confidencePoints
            ? Number(pickDraft[game.id].confidencePoints)
            : undefined
      }));

    if (!authToken) {
      if (payload.length === 0) {
        setStatus('Make at least one pick first.');
        return;
      }
      updateGuestDraft(selectedContestId, { picks: payload });
      setSavedPicks(payload.map((p) => ({ ...p, pointsAwarded: 0, isCorrect: null })));
      setAuthMode('register');
      setAuthModalContext('guest-submit');
      setShowAuthModal(true);
      return;
    }

    try {
      const saved = await runPickSaveInTurn(selectedContestId, async () => {
        const { entry } = await ensureContestEntry(selectedContestId);
        await api.submitPicks(authToken, selectedContestId, payload);
        updateGuestDraft(selectedContestId, { picks: undefined });
        return api.getPicks(authToken, selectedContestId, entry.id);
      });
      setSavedPicks(saved.picks);
      await refreshPickPercentages(selectedContestId);
      setStatus('Picks submitted.');
      setPicksSubmittedContestId(selectedContestId);
    } catch (err) {
      handleAppError(err);
    }
  }

  async function onSubmitBracket(e: FormEvent) {
    e.preventDefault();
    if (!selectedContestId || isViewingContestParticipantEntry) return;
    setError('');

    const payload = bracketDraft
      .filter((row) => row.gameSlot && row.pickedTeam && row.round)
      .map((row) => ({ gameSlot: row.gameSlot, pickedTeam: row.pickedTeam, round: Number(row.round) }));

    if (!authToken) {
      if (payload.length === 0) {
        setStatus('Make at least one pick first.');
        return;
      }
      updateGuestDraft(selectedContestId, { bracket: payload });
      setSavedBracket(payload.map((p) => ({ ...p, pointsAwarded: 0, isCorrect: null })));
      setAuthMode('register');
      setAuthModalContext('guest-submit');
      setShowAuthModal(true);
      return;
    }

    try {
      const saved = await runPickSaveInTurn(selectedContestId, async () => {
        const { entry } = await ensureContestEntry(selectedContestId);
        await api.submitBracket(authToken, selectedContestId, payload);
        updateGuestDraft(selectedContestId, { bracket: undefined });
        return api.getBracket(authToken, selectedContestId, entry.id);
      });
      setSavedBracket(saved.picks);
      await refreshPickPercentages(selectedContestId);
      setStatus('Bracket picks submitted.');
      setPicksSubmittedContestId(selectedContestId);
    } catch (err) {
      handleAppError(err);
    }
  }

  async function onCloneContest(e: FormEvent) {
    e.preventDefault();
    if (!selectedContestId) return;

    const season = Number(cloneSeason);
    if (!cloneName.trim() || !Number.isInteger(season) || season < 2020 || !cloneStartsAt) {
      setError('Enter valid clone name, season, and start date/time.');
      return;
    }

    setError('');
    try {
      const startsAtIso = new Date(cloneStartsAt).toISOString();
      const created = await api.cloneContest(authToken, selectedContestId, {
        name: cloneName.trim(),
        season,
        startsAt: startsAtIso,
        includeGames: cloneIncludeGames
      });

      await refreshAll(authToken, created.id);
      setStatus('Contest cloned.');
      openContestPage(created.id);
    } catch (err) {
      handleAppError(err);
    }
  }

  async function onShareContest() {
    if (!selectedContest?.slug) return;
    const url = `${window.location.origin}/${selectedContest.slug}`;
    try {
      await navigator.clipboard.writeText(url);
      setStatus('Link copied! Send it to a friend.');
    } catch {
      // Clipboard access can be blocked (permissions, in-app browsers) -
      // show the link so it can still be copied by hand.
      window.prompt('Copy this contest link:', url);
    }
  }

  async function onCopySupportEmail() {
    try {
      await navigator.clipboard.writeText(SUPPORT_EMAIL);
      setStatus('Email address copied!');
    } catch {
      window.prompt('Copy our email address:', SUPPORT_EMAIL);
    }
  }

  async function onSaveGoLive(e: FormEvent) {
    e.preventDefault();
    if (!selectedContestId) return;

    setError('');
    try {
      await api.setContestGoLive(authToken, selectedContestId, goLiveDraft || null);
      await refreshAll(authToken, selectedContestId);
      setStatus(goLiveDraft ? 'Go-live date saved. Everyone can see it under Upcoming Contests.' : 'Go-live date removed. Only you can see this draft.');
    } catch (err) {
      handleAppError(err);
    }
  }

  async function onSaveContestShare(e: FormEvent) {
    e.preventDefault();
    if (!selectedContestId) return;

    const slug = shareSlugDraft.trim().toLowerCase();
    if (!slug) {
      setError('Enter a URL slug.');
      return;
    }

    setError('');
    setIsSavingShare(true);
    try {
      await api.updateContestShare(authToken, selectedContestId, {
        slug,
        description: shareDescriptionDraft.trim() || null
      });
      await refreshAll(authToken, selectedContestId);
      setStatus('Sharing details saved.');
    } catch (err) {
      handleAppError(err);
    } finally {
      setIsSavingShare(false);
    }
  }

  async function onOpenDeleteAccount() {
    setError('');
    try {
      const preview = await api.accountDeletionPreview(authToken);
      setDeleteAccountForm({ preview, password: '', confirmText: '', error: '', isDeleting: false });
    } catch (err) {
      handleAppError(err);
    }
  }

  // A password manager can fill the password on its own, so typing the word is
  // what shows the person means it.
  const canDeleteAccount =
    deleteAccountForm != null &&
    !deleteAccountForm.isDeleting &&
    deleteAccountForm.password !== '' &&
    deleteAccountForm.confirmText.trim().toUpperCase() === 'DELETE';

  async function onDeleteAccount(e: FormEvent) {
    e.preventDefault();
    if (!deleteAccountForm || !canDeleteAccount) return;

    setDeleteAccountForm({ ...deleteAccountForm, error: '', isDeleting: true });
    try {
      await api.deleteAccount(authToken, deleteAccountForm.password);
      setDeleteAccountForm(null);
      performLogout('Your account has been deleted.');
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 401) {
        setDeleteAccountForm(null);
        handleAppError(err);
        return;
      }
      const message = err instanceof Error ? err.message : 'Something went wrong. Please try again.';
      setDeleteAccountForm((form) => (form ? { ...form, error: message, isDeleting: false } : form));
    }
  }

  async function onSaveDisplayName(e: FormEvent) {
    e.preventDefault();

    const trimmed = displayNameDraft.trim();
    if (!trimmed) {
      setError('Enter a display name.');
      return;
    }

    setError('');
    setIsSavingDisplayName(true);
    try {
      const updated = await api.updateDisplayName(authToken, trimmed);
      setDisplayName(updated.displayName);
      setIsEditingDisplayName(false);
      setStatus('Display name updated.');
    } catch (err) {
      handleAppError(err);
    } finally {
      setIsSavingDisplayName(false);
    }
  }

  async function onCreateContest(e: FormEvent) {
    e.preventDefault();

    const season = Number(newContestSeason);
    if (!newContestName.trim() || !Number.isInteger(season) || season < 2020 || !newContestStartsAt) {
      setError('Enter a valid contest name, year, and start date/time.');
      return;
    }

    setError('');
    try {
      const startsAtIso = new Date(newContestStartsAt).toISOString();
      const created = await api.createContest(authToken, {
        name: newContestName.trim(),
        type: newContestType,
        season,
        startsAt: startsAtIso,
        lockMode: 'PER_GAME',
        scoringConfig:
          newContestType !== 'PICKEM_NFL'
            ? {}
            : newContestNflPhase === 'POSTSEASON'
              ? { nfl: { phase: newContestNflPhase }, tiebreaker: { prompt: NFL_PLAYOFF_TIEBREAKER_PROMPT } }
              : { nfl: { phase: newContestNflPhase } },
        goLiveOn: newContestGoLive || null,
        groupIds: [],
        status: 'DRAFT'
      });

      setNewContestName('');
      setNewContestSeason('');
      setNewContestStartsAt('');
      setNewContestGoLive('');
      await refreshAll(authToken, created.id);
      setStatus(
        newContestType !== 'PICKEM_NFL'
          ? 'Contest created as a draft.'
          : created.gamesLoaded
            ? `Contest created as a draft with ${created.gamesLoaded} games loaded.`
            : newContestNflPhase === 'POSTSEASON'
              ? 'Contest created as a draft. Games will load once the playoff teams are set.'
              : 'Contest created as a draft, but no games were found from that start date on.'
      );
      openContestPage(created.id);
    } catch (err) {
      handleAppError(err);
    }
  }

  async function onSetContestStatus(nextStatus: 'DRAFT' | 'OPEN') {
    if (!selectedContestId) return;

    setError('');
    try {
      await api.setContestStatus(authToken, selectedContestId, nextStatus);
      await refreshAll(authToken, selectedContestId);
      setStatus(nextStatus === 'OPEN' ? 'Contest published.' : 'Contest moved to draft (hidden from users).');
    } catch (err) {
      handleAppError(err);
    }
  }

  async function onRunContestGrading() {
    if (!selectedContestId) return;

    setError('');
    try {
      const result = await api.runContestGrading(authToken, selectedContestId);
      await refreshAll(authToken, selectedContestId);

      if (selectedEntry) {
        if (selectedContest?.type === 'BRACKET_NCAAM') {
          const saved = await api.getBracket(authToken, selectedContestId, selectedEntry.id);
          setSavedBracket(saved.picks);
        } else {
          const saved = await api.getPicks(authToken, selectedContestId, selectedEntry.id);
          setSavedPicks(saved.picks);
        }
      }

      setStatus(`Contest regraded. Changed entries: ${result.changedEntries}.`);
    } catch (err) {
      handleAppError(err);
    }
  }

  async function applyGameResultOverride(
    providerGameId: string,
    payload: Parameters<typeof api.overrideGameResult>[3],
    successMessage: string
  ) {
    if (!selectedContestId) return;

    await api.overrideGameResult(authToken, selectedContestId, providerGameId, payload);

    const [gamesData, percentagesData] = await Promise.all([
      api.contestGames(selectedContestId),
      api.contestPickPercentages(selectedContestId)
    ]);

    setGames(gamesData.games);

    const next: Record<string, Record<string, number>> = {};
    for (const row of percentagesData.rows) {
      if (!next[row.gameKey]) next[row.gameKey] = {};
      next[row.gameKey][row.team] = row.percent;
    }
    setPickPercentagesByKey(next);

    await refreshAll(authToken, selectedContestId);

    if (selectedEntry) {
      if (selectedContest?.type === 'BRACKET_NCAAM') {
        const saved = await api.getBracket(authToken, selectedContestId, selectedEntry.id);
        setSavedBracket(saved.picks);
      } else {
        const saved = await api.getPicks(authToken, selectedContestId, selectedEntry.id);
        setSavedPicks(saved.picks);
      }
    }

    if (selectedContest?.type === 'STREAK') await loadStreakState(selectedContestId);

    setStatus(successMessage);
  }

  async function onOverrideGameResult(e: FormEvent) {
    e.preventDefault();
    if (!selectedContestId || !overrideProviderGameId) return;

    const payload: { status?: string; homeScore?: number | null; awayScore?: number | null; winner?: string | null } = {};

    if (overrideStatus.trim()) payload.status = overrideStatus.trim();
    if (overrideHomeScore.trim() !== '') payload.homeScore = Number(overrideHomeScore);
    if (overrideAwayScore.trim() !== '') payload.awayScore = Number(overrideAwayScore);
    if (overrideWinner.trim()) payload.winner = overrideWinner.trim();

    if (Object.keys(payload).length === 0) {
      setError('Enter at least one override field (status, score, or winner).');
      return;
    }

    setError('');

    try {
      await applyGameResultOverride(overrideProviderGameId, payload, 'Game result override saved and contest regraded.');
    } catch (err) {
      handleAppError(err);
    }
  }

  async function onQuickOverrideGameWinner(providerGameId: string, winner: string | null) {
    const confirmMessage =
      winner == null
        ? 'Void this game? It ends with no winner, and every pick on it is regraded.'
        : `Set the winner to ${winner}? This immediately regrades every pick on it.`;
    if (!window.confirm(confirmMessage)) return;
    setError('');
    try {
      await applyGameResultOverride(
        providerGameId,
        { winner, status: 'FINAL' },
        winner == null ? 'Game voided and contest regraded.' : 'Game result set and contest regraded.'
      );
    } catch (err) {
      handleAppError(err);
    }
  }

  async function onUnlockGameResult(providerGameId: string) {
    if (!window.confirm('Unlock this game? The live score feed can change its result again.')) return;
    setError('');
    try {
      await applyGameResultOverride(providerGameId, { unlock: true }, 'Game unlocked.');
    } catch (err) {
      handleAppError(err);
    }
  }

  async function loadLeaderboard(groupId: string = selectedGroupId, contestId: string = selectedGroupContestId || selectedContestId) {
    if (!contestId || !groupId) return;
    setError('');
    setIsGroupLeaderboardLoading(true);
    try {
      const [groupData, contestData] = await Promise.all([
        api.groupLeaderboard(authToken, groupId, contestId),
        api.contestLeaderboard(authToken, contestId)
      ]);
      setSelectedGroupId(groupId);
      setSelectedGroupContestId(contestId);
      setLeaderboardRows(groupData.leaderboard);
      setContestLeaderboards((prev) => ({ ...prev, [contestId]: contestData.leaderboard }));
      setStatus('Leaderboard loaded.');
    } catch (err) {
      handleAppError(err);
    } finally {
      setIsGroupLeaderboardLoading(false);
    }
  }

  function openGroupPage(groupId: string) {
    if (!selectedContestId) return;
    void goToGroupDetail(groupId, selectedContestId);
  }

  async function goToGroupDetail(groupId: string, contestId: string, statusMessage?: string) {
    setSelectedGroupId(groupId);
    setSelectedGroupContestId(contestId);
    setLeaderboardRows([]);
    setSelectedLeaderboardEntry(null);
    setLeaderboardEntryContestId('');
    setGroupViewMode('results');
    setGroupPicksGrid(null);
    setGroupPicksWeek(null);
    setGroupStreakPicksGrid(null);
    setManagedMembers(null);
    setGroupSettings(null);
    setActiveTopPage('group-detail');
    setTimeout(() => scrollToSection('group-detail-page'), 0);
    await loadLeaderboard(groupId, contestId);
    if (statusMessage) setStatus(statusMessage);
  }

  async function onAcceptGroupInvite(token: string, invite: { contestId: string; name: string; password: string }) {
    try {
      const joined = await api.joinPrivateGroup(token, invite.contestId, invite.name, invite.password);
      setPendingGroupInvite(null);
      await refreshAll(token, invite.contestId);
      await refreshPopularGroups(invite.contestId);
      await goToGroupDetail(joined.groupId, invite.contestId, 'Joined private group.');
    } catch (err) {
      setPendingGroupInvite(null);
      handleAppError(err);
    }
  }

  async function onLeaveGroup(groupId: string, groupName: string) {
    if (!window.confirm(`Leave "${groupName}"? You'll need a new invite to rejoin if it's private.`)) return;
    setError('');
    try {
      await api.leaveGroup(authToken, groupId);
      setActiveTopPage('groups');
      setTimeout(() => scrollToSection('groups-page'), 0);
      await refreshAll(authToken, selectedGroupContestId || null);
      setStatus('Left group.');
    } catch (err) {
      handleAppError(err);
    }
  }

  function onToggleGroupSettings(group: Group) {
    setGroupSettings((prev) =>
      prev?.groupId === group.id
        ? null
        : { groupId: group.id, name: group.name, visibility: group.visibility, password: group.joinCode ?? '', error: '' }
    );
  }

  async function onSaveGroupSettings(e: FormEvent) {
    e.preventDefault();
    if (!groupSettings) return;
    const { groupId, visibility } = groupSettings;
    const name = groupSettings.name.trim();
    const password = groupSettings.password.trim();
    const showError = (error: string) =>
      setGroupSettings((prev) => (prev?.groupId === groupId ? { ...prev, error } : prev));
    if (name.length < 2) {
      showError('Group name must be at least 2 characters.');
      return;
    }
    if (visibility === 'PRIVATE' && password.length < 4) {
      showError('Private groups require a password with at least 4 characters.');
      return;
    }
    setIsSavingGroupSettings(true);
    try {
      const saved = await api.updateGroup(authToken, groupId, {
        name,
        visibility,
        password: visibility === 'PRIVATE' ? password : undefined
      });
      setGroups((prev) =>
        prev.map((g) =>
          g.id === groupId ? { ...g, name: saved.name, visibility: saved.visibility, joinCode: saved.joinCode } : g
        )
      );
      setGroupSettings(null);
      setStatus('Group settings saved.');
      await refreshPopularGroups(selectedGroupContestId);
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 401) handleAppError(err);
      else showError(err instanceof Error ? err.message : 'Unexpected error.');
    } finally {
      setIsSavingGroupSettings(false);
    }
  }

  async function onToggleManageMembers(groupId: string) {
    if (managedMembers?.groupId === groupId) {
      setManagedMembers(null);
      return;
    }
    setError('');
    try {
      const data = await api.groupMembers(authToken, groupId);
      setManagedMembers({ groupId, members: data.members, removed: data.removed ?? [] });
    } catch (err) {
      handleAppError(err);
    }
  }

  async function onRemoveGroupMember(group: Group, member: GroupMember) {
    if (!window.confirm(`Remove ${member.displayName} from "${group.name}"? They won't be able to rejoin unless you allow them back. Their contest entry and picks won't be affected.`)) return;
    setError('');
    setRemovingMemberId(member.userId);
    try {
      await api.removeGroupMember(authToken, group.id, member.userId);
      setManagedMembers((prev) =>
        prev?.groupId === group.id
          ? {
              ...prev,
              members: prev.members.filter((m) => m.userId !== member.userId),
              removed: [
                { userId: member.userId, displayName: member.displayName, removedAt: new Date().toISOString() },
                ...prev.removed
              ]
            }
          : prev
      );
      setGroups((prev) =>
        prev.map((g) => (g.id === group.id && g.memberCount != null ? { ...g, memberCount: g.memberCount - 1 } : g))
      );
      setLeaderboardRows((prev) => prev.filter((row) => row.userId !== member.userId));
      // Drop the cached picks so Group Picks reloads without them.
      setGroupPicksGrid(null);
      setGroupStreakPicksGrid(null);
      if (groupViewMode === 'picks' && selectedGroupContestId) {
        await loadGroupPicksGrid(group.id, selectedGroupContestId);
      }
      setStatus(`${member.displayName} was removed from the group.`);
    } catch (err) {
      handleAppError(err);
    } finally {
      setRemovingMemberId('');
    }
  }

  async function onAllowRemovedMember(groupId: string, member: RemovedGroupMember) {
    setError('');
    setRemovingMemberId(member.userId);
    try {
      await api.allowRemovedGroupMember(authToken, groupId, member.userId);
      setManagedMembers((prev) =>
        prev?.groupId === groupId ? { ...prev, removed: prev.removed.filter((m) => m.userId !== member.userId) } : prev
      );
      setStatus(`${member.displayName} can now rejoin the group.`);
    } catch (err) {
      handleAppError(err);
    } finally {
      setRemovingMemberId('');
    }
  }

  async function loadGroupPicksGrid(groupId: string, contestId: string, weekOrDateOverride?: number | string | null) {
    if (!authToken || !groupId || !contestId) return;
    setError('');
    setIsGroupPicksLoading(true);
    try {
      const contest = contests.find((c) => c.id === contestId);
      if (contest?.type === 'STREAK') {
        const dateOverride = typeof weekOrDateOverride === 'string' ? weekOrDateOverride : null;
        const data = await api.groupStreakPicksGrid(authToken, groupId, contestId, dateOverride);
        setGroupStreakPicksGrid(data);
        setGroupPicksGrid(null);
      } else {
        const weekOverride = typeof weekOrDateOverride === 'number' ? weekOrDateOverride : null;
        const data = await api.groupPicksGrid(authToken, groupId, contestId, weekOverride);
        setGroupPicksGrid(data);
        setGroupPicksWeek(data.week);
        setGroupStreakPicksGrid(null);
      }
    } catch (err) {
      handleAppError(err);
    } finally {
      setIsGroupPicksLoading(false);
    }
  }

  async function onOpenUserStats(targetUserId: string) {
    if (!authToken) return;

    const currentPage = activeTopPage === 'user-stats' ? statsReturnPage : activeTopPage;
    setStatsReturnPage(currentPage as StatsReturnPage);

    setError('');
    setStatsUserId(targetUserId);
    setIsUserStatsLoading(true);
    setActiveTopPage('user-stats');

    try {
      const data = await api.userStats(authToken, targetUserId);
      setSelectedUserStats(data);
      setStatus('User stats loaded.');
      setTimeout(() => scrollToSection('user-stats-page'), 0);
    } catch (err) {
      handleAppError(err);
      setSelectedUserStats(null);
    } finally {
      setIsUserStatsLoading(false);
    }
  }

  async function onViewParticipantEntry(contestId: string, participantUserId: string) {
    if (!authToken) return;

    setError('');
    setLeaderboardEntryContestId(contestId);
    setIsLeaderboardEntryLoading(true);

    try {
      const data = await api.contestantEntry(authToken, contestId, participantUserId);
      setSelectedLeaderboardEntry(data);
      setStatus('Participant entry loaded.');
    } catch (err) {
      setSelectedLeaderboardEntry(null);
      handleAppError(err);
    } finally {
      setIsLeaderboardEntryLoading(false);
    }
  }

  function logout() {
    performLogout('Logged out.');
  }

  function scrollToSection(id: string) {
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function openRulesPage(contestId = '') {
    setRulesContestId(contestId);
    setActiveTopPage('rules');
    setTimeout(() => scrollToSection('rules-page'), 0);
  }

  function openContestPage(contestId: string) {
    setContestViewEntry(null);
    setSelectedContestId(contestId);
    setContestPageId(contestId);
    setActiveTopPage('contest');
    setSelectedGroupId('');
    setLeaderboardRows([]);
    setShowMyGroupsPanel(false);

    setTimeout(() => scrollToSection('contest-detail'), 0);
  }

  // Opens a contest and, once its games are in, goes to the first open one.
  function openContestPicks(contestId: string) {
    if (selectedContestId !== contestId) setGames([]);
    setScrollToPicksContestId(contestId);
    openContestPage(contestId);
  }

  useEffect(() => {
    if (!scrollToPicksContestId || isGamesLoading || isSavedLoading) return;
    if (activeTopPage !== 'contest' || selectedContestId !== scrollToPicksContestId) {
      setScrollToPicksContestId('');
      return;
    }
    if (games.length === 0) return;
    const timer = window.setTimeout(() => {
      // Cleared only now: doing it sooner would cancel this timer.
      setScrollToPicksContestId('');
      const button = document.querySelector('#contest-workspace .nflPickTeamTile:not(:disabled), #contest-workspace button.teamPickBtn:not(:disabled)');
      const target = button?.closest('article') ?? document.getElementById('contest-workspace');
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 50);
    return () => window.clearTimeout(timer);
  }, [scrollToPicksContestId, games, isGamesLoading, isSavedLoading, activeTopPage, selectedContestId]);

  function contestPrimaryAction(contest: Contest): { label: string; tone: 'primary' | 'secondary' } {
    const normalized = contest.status.toUpperCase();
    const entry = entryByContestId.get(contest.id);

    if (normalized === 'DRAFT') {
      return { label: 'Preview', tone: 'secondary' };
    }
    if (normalized === 'OPEN') {
      if (!entry) return { label: 'Make Picks', tone: 'primary' };
      if (!entry.isComplete) return { label: 'Finish Picks', tone: 'primary' };
      return { label: 'Edit Picks', tone: 'primary' };
    }
    if (normalized === 'LOCKED') {
      return { label: entry ? 'View My Picks' : 'View Contest', tone: 'secondary' };
    }
    return { label: entry ? 'View Results' : 'View Leaderboard', tone: 'secondary' };
  }

  function openContestLeaderboard(contestId: string) {
    setSelectedLeaderboardContestId(contestId);
    setSelectedLeaderboardEntry(null);
    setLeaderboardEntryContestId('');
    setActiveTopPage('leaderboards');
    setTimeout(() => scrollToSection('leaderboards-page'), 0);
  }

  function closeUserStats() {
    setSelectedUserStats(null);
    setStatsUserId('');
    setActiveTopPage(statsReturnPage);
  }

  function closeContestPage() {
    setContestViewEntry(null);
    closeUserStats();
    setContestPageId('');
    setActiveTopPage('home');
    setSelectedGroupId('');
    setLeaderboardRows([]);

    setTimeout(() => scrollToSection('contests-page'), 0);
  }

  function goHome() {
    if (contestPageId) {
      closeContestPage();
    } else {
      setActiveTopPage('home');
      setTimeout(() => scrollToSection('home'), 0);
    }
  }

  return (
    <div className="page">
      <header className="appHeader" id="home">
        <button type="button" className="brand" onClick={goHome} aria-label="The 1% home">
          <img src="/logo-the-1-percent.png" alt="" className="brandLogo" />
          <span className="brandText">
            <span className="brandWordmark">The 1%</span>
            <span className="brandTagline">Sports Picks</span>
          </span>
        </button>

        <nav className="primaryNav" aria-label="Primary">
          <button
            type="button"
            className="navItem"
            aria-current={activeTopPage === 'home' && !contestPageId ? 'page' : undefined}
            onClick={goHome}
          >
            <NavIcon d={ICON_CONTESTS} />
            <span>Contests</span>
          </button>
          {authToken ? (
            <button
              type="button"
              className="navItem"
              aria-current={activeTopPage === 'entries' ? 'page' : undefined}
              onClick={() => { setActiveTopPage('entries'); setTimeout(() => scrollToSection('my-entries-page'), 0); }}
            >
              <NavIcon d={ICON_ENTRIES} />
              <span>Entries</span>
            </button>
          ) : null}
          <button
            type="button"
            className="navItem"
            aria-current={activeTopPage === 'leaderboards' ? 'page' : undefined}
            onClick={() => { setSelectedLeaderboardContestId(''); setSelectedLeaderboardEntry(null); setLeaderboardEntryContestId(''); setActiveTopPage('leaderboards'); setTimeout(() => scrollToSection('leaderboards-page'), 0); }}
          >
            <NavIcon d={ICON_LEADERBOARD} />
            <span>Leaderboards</span>
          </button>
          {authToken ? (
            <>
              <button
                type="button"
                className="navItem"
                aria-current={activeTopPage === 'groups' || activeTopPage === 'group-detail' ? 'page' : undefined}
                onClick={() => { setSelectedGroupContestId(selectedContestId || ''); setActiveTopPage('groups'); setTimeout(() => scrollToSection('groups-page'), 0); }}
              >
                <NavIcon d={ICON_GROUPS} />
                <span>Groups</span>
              </button>
              <button
                type="button"
                className="navItem"
                aria-current={activeTopPage === 'profile' ? 'page' : undefined}
                onClick={() => { setActiveTopPage('profile'); setTimeout(() => scrollToSection('profile-page'), 0); }}
              >
                <NavIcon d={ICON_PROFILE} />
                <span>Profile</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              className="navItem"
              onClick={() => { setAuthMode('login'); setAuthModalContext('nav'); setError(''); setShowAuthModal(true); }}
            >
              <NavIcon d={ICON_PROFILE} />
              <span>Sign In</span>
            </button>
          )}
        </nav>
        {authToken ? (
          <button type="button" className="iconBtn headerRefresh" onClick={() => void onHeaderRefresh()} aria-label="Refresh">
            <NavIcon d={ICON_REFRESH} />
          </button>
        ) : null}
      </header>

      {showUnsavedBanner ? (
        <section className="card unsavedPicksBanner" role="alert">
          <p><strong>Some of your picks aren't saved yet.</strong> They're kept on this device until they are.</p>
          <div className="row gap">
            <button
              type="button"
              onClick={() => {
                setError('');
                void replayGuestDrafts(authToken).then((result) => (result.ok ? setStatus(result.message) : setError(result.message)));
              }}
            >
              Try Again
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                if (!window.confirm("Discard the picks that aren't saved? Picks you saved earlier stay.")) return;
                replaceGuestDrafts({});
                window.location.reload();
              }}
            >
              Discard
            </button>
          </div>
        </section>
      ) : null}

      {authToken && !emailVerified && ['home', 'entries', 'profile'].includes(activeTopPage) ? (
        <section className="card unsavedPicksBanner">
          <p><strong>Confirm your email.</strong> We sent a link to {currentUserEmail}. You can keep playing in the meantime.</p>
          <button type="button" className="secondary" disabled={isResendingEmail} onClick={() => void onResendConfirmation()}>
            {isResendingEmail ? 'Sending...' : 'Resend Email'}
          </button>
        </section>
      ) : null}

      {showAuthModal ? (
        <div className="modalOverlay" role="dialog" aria-modal="true" aria-labelledby="auth-modal-title">
          <section className="card lift modalCard" tabIndex={-1}>
            <button
              type="button"
              className="iconBtn modalClose"
              aria-label="Close"
              onClick={closeAuthModal}
            >
              &times;
            </button>

            {authMode === 'reset' ? (
              <h2 id="auth-modal-title">Reset Your Password</h2>
            ) : authMode === 'forgot' ? (
              <h2 id="auth-modal-title">Reset Password</h2>
            ) : authModalContext === 'guest-submit' ? (
              <>
                <h2 id="auth-modal-title">Your picks are ready!</h2>
                <p className="muted">Create your free account to submit your predictions and compete on the leaderboard.</p>
              </>
            ) : authModalContext === 'group-invite' ? (
              <>
                <h2 id="auth-modal-title">You're invited to a group!</h2>
                <p className="muted">Create your free account to join and start competing with your friends.</p>
              </>
            ) : (
              <h2 id="auth-modal-title">{authMode === 'login' ? 'Sign In' : 'Create Account'}</h2>
            )}

            {authMode === 'login' || authMode === 'register' ? (
              <div className="row gap" style={{ marginBottom: '1rem' }}>
                <button type="button" className={authMode === 'login' ? '' : 'secondary'} onClick={() => { setAuthMode('login'); setError(''); }}>
                  Sign In
                </button>
                <button type="button" className={authMode === 'register' ? '' : 'secondary'} onClick={() => { setAuthMode('register'); setError(''); }}>
                  Create Account
                </button>
              </div>
            ) : null}

            {authMode === 'forgot' && forgotEmailSent ? (
              <div className="grid">
                <p className="muted">If an account exists for {email.trim().toLowerCase()}, we've sent a password reset link to it.</p>
                <button type="button" className="contestNameLink" onClick={() => { setAuthMode('login'); setForgotEmailSent(false); setError(''); }}>
                  Back to Sign In
                </button>
              </div>
            ) : (
              <form onSubmit={onLogin} className="grid">
                {authMode === 'register' ? (
                  <label className="fieldLabel">
                    Display name
                    <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="Display name" maxLength={24} required />
                  </label>
                ) : null}

                {authMode !== 'reset' ? (
                  <label className="fieldLabel">
                    Email
                    <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Email" required />
                  </label>
                ) : null}

                {authMode !== 'forgot' ? (
                  <label className="fieldLabel">
                    {authMode === 'reset' ? 'New password' : 'Password'}
                    <div className="passwordFieldWrap">
                      <input
                        type={showPassword ? 'text' : 'password'}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder={authMode === 'reset' ? 'New password' : 'Password'}
                        required
                      />
                      <button type="button" className="passwordToggleBtn" onClick={() => setShowPassword((v) => !v)}>
                        {showPassword ? 'Hide' : 'Show'}
                      </button>
                    </div>
                  </label>
                ) : null}

                {authMode === 'login' ? (
                  <div className="forgotPasswordRow">
                    <button type="button" className="contestNameLink" onClick={() => { setAuthMode('forgot'); setError(''); }}>
                      Forgot password?
                    </button>
                  </div>
                ) : null}

                {error ? <p className="error">{error}</p> : null}

                {authMode === 'register' ? (
                  <p className="muted legalNote">
                    By creating an account, you confirm that you're 18 or older and agree to our{' '}
                    <button
                      type="button"
                      className="contestNameLink"
                      onClick={() => { setShowAuthModal(false); setActiveTopPage('terms'); setTimeout(() => scrollToSection('terms-page'), 0); }}
                    >
                      Terms of Service
                    </button>{' '}
                    and{' '}
                    <button
                      type="button"
                      className="contestNameLink"
                      onClick={() => { setShowAuthModal(false); setActiveTopPage('privacy'); setTimeout(() => scrollToSection('privacy-page'), 0); }}
                    >
                      Privacy Policy
                    </button>.
                  </p>
                ) : null}

                <button type="submit">
                  {authMode === 'login'
                    ? 'Sign In'
                    : authMode === 'register'
                    ? 'Create Account'
                    : authMode === 'forgot'
                    ? 'Send Reset Link'
                    : 'Reset Password'}
                </button>
              </form>
            )}
          </section>
        </div>
      ) : null}

      {picksSubmittedContestId ? (() => {
        const submittedContest = contests.find((c) => c.id === picksSubmittedContestId);
        const shareUrl = submittedContest?.slug ? `${window.location.origin}/${submittedContest.slug}` : '';
        const copyShareLink = (message: string) => {
          if (!shareUrl) return;
          void navigator.clipboard.writeText(shareUrl);
          setStatus(message);
          setPicksSubmittedContestId('');
        };
        return (
          <div className="modalOverlay" role="dialog" aria-modal="true" aria-labelledby="picks-submitted-title">
            <section className="card lift modalCard" tabIndex={-1}>
              <button
                type="button"
                className="iconBtn modalClose"
                aria-label="Close"
                onClick={() => setPicksSubmittedContestId('')}
              >
                &times;
              </button>
              <h2 id="picks-submitted-title">Picks submitted!</h2>
              <p className="muted">Think your friends can beat you?</p>
              <div className="stack picksSubmittedActions">
                <button
                  type="button"
                  className="ctaBtn"
                  disabled={!shareUrl}
                  onClick={() => copyShareLink('Link copied! Challenge a friend to beat your picks.')}
                >
                  Challenge a Friend
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={!shareUrl}
                  onClick={() => copyShareLink('Link copied! Share that your picks are in.')}
                >
                  Share My Picks
                </button>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    setSelectedGroupContestId(picksSubmittedContestId);
                    setPicksSubmittedContestId('');
                    setActiveTopPage('groups');
                    setTimeout(() => scrollToSection('groups-page'), 0);
                  }}
                >
                  Create a Private Group
                </button>
              </div>
            </section>
          </div>
        );
      })() : null}

      {deleteAccountForm ? (
        <div className="modalOverlay" role="dialog" aria-modal="true" aria-labelledby="delete-account-title">
          <section className="card lift modalCard" tabIndex={-1}>
            <h2 id="delete-account-title">Delete your account?</h2>
            <p>This permanently deletes your account, entries, picks and stats. <strong>This can't be undone.</strong></p>
            {deleteAccountForm.preview.groupsToTransfer.length > 0 ? (
              <>
                <p>Groups you own will get a new owner:</p>
                <ul>
                  {deleteAccountForm.preview.groupsToTransfer.map((g, i) => (
                    <li key={i}><strong>{g.name}</strong> goes to {g.newOwnerName}</li>
                  ))}
                </ul>
              </>
            ) : null}
            {deleteAccountForm.preview.groupsToDelete.length > 0 ? (
              <>
                <p>These groups have nobody else in them, so they'll be deleted:</p>
                <ul>
                  {deleteAccountForm.preview.groupsToDelete.map((name, i) => <li key={i}><strong>{name}</strong></li>)}
                </ul>
              </>
            ) : null}
            <form className="stack" onSubmit={onDeleteAccount}>
              <label htmlFor="delete-account-password">Enter your password</label>
              <input
                id="delete-account-password"
                type="password"
                autoComplete="current-password"
                value={deleteAccountForm.password}
                onChange={(e) => setDeleteAccountForm({ ...deleteAccountForm, password: e.target.value, error: '' })}
                disabled={deleteAccountForm.isDeleting}
              />
              <label htmlFor="delete-account-confirm">Type DELETE to confirm</label>
              <input
                id="delete-account-confirm"
                type="text"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="characters"
                spellCheck={false}
                value={deleteAccountForm.confirmText}
                onChange={(e) => setDeleteAccountForm({ ...deleteAccountForm, confirmText: e.target.value })}
                disabled={deleteAccountForm.isDeleting}
              />
              {deleteAccountForm.error ? <p className="deleteAccountError" role="alert">{deleteAccountForm.error}</p> : null}
              <button type="button" className="secondary" onClick={() => setDeleteAccountForm(null)} disabled={deleteAccountForm.isDeleting}>Cancel</button>
              <button type="submit" className="dangerBtn" disabled={!canDeleteAccount}>
                {deleteAccountForm.isDeleting ? 'Deleting...' : 'Delete My Account'}
              </button>
            </form>
          </section>
        </div>
      ) : null}

      {confirmEmail ? (
        <div className="modalOverlay" role="dialog" aria-modal="true" aria-labelledby="confirm-email-title">
          <section className="card lift modalCard" tabIndex={-1}>
            <button type="button" className="iconBtn modalClose" aria-label="Close" onClick={closeConfirmEmail}>
              &times;
            </button>
            {confirmEmail.state === 'done' ? (
              <>
                <h2 id="confirm-email-title">Email confirmed</h2>
                <p className="muted">Thanks! You're all set.</p>
                <button type="button" onClick={closeConfirmEmail}>Continue</button>
              </>
            ) : (
              <>
                <h2 id="confirm-email-title">Confirm your email</h2>
                <p className="muted">Press the button if you created an account on The 1%. If you didn't, close this page.</p>
                {confirmEmail.error ? <p className="errorInline" role="alert">{confirmEmail.error}</p> : null}
                <button type="button" disabled={confirmEmail.state === 'sending'} onClick={() => void onConfirmEmail()}>
                  {confirmEmail.state === 'sending' ? 'Confirming...' : 'Confirm Email'}
                </button>
              </>
            )}
          </section>
        </div>
      ) : null}

      {activeTopPage === 'how-to-play' ? (
        <section className="card lift" id="how-to-play-page">
          <h2>How to Play</h2>
          <p>The 1% runs three kinds of contests - Streak, Pick'em, and Bracket. For exactly how a contest is scored, press Rules on its page, or find it in the <button type="button" className="contestNameLink" onClick={() => openRulesPage()}>Official Contest Rules</button>. Here's the idea behind the whole thing.</p>

          <h3>Why It's Called The 1%</h3>
          <p>Every contest here has the same ultimate goal: finish among the top 1% of everyone who entered. That's called a Top 1% Finish, and it's where the name comes from - The 1% isn't just a brand, it's the target you're chasing every time you make a pick.</p>

          <h3>The Top 1% Finishes Leaderboard</h3>
          <p>Once a contest wraps up, everyone's final score in it (total points, or best streak for Streak contests) is ranked against the rest of that contest's field. The top 1% of entrants earn a Top 1% Finish; the top 10% earn a Top 10% Finish. Both are tracked across every contest you've ever completed, not just one.</p>
          <p><strong>{MIN_ENTRIES_FOR_TOP_FINISH}-entry minimum:</strong> a contest only counts toward Top 1% and Top 10% Finishes if at least {MIN_ENTRIES_FOR_TOP_FINISH} people entered it and made at least one pick. Smaller contests still have their own leaderboard and winner.</p>
          <p><strong>Ties and zero scores:</strong> everyone tied at the cutoff score earns the finish, so a big tie can mean more than 1% of the field gets one. A score of zero never earns one.</p>
          <p><strong>Which year a contest counts toward:</strong> the year it ends in, which is the year at the end of its name. An NFL contest that starts in November and ends in January counts toward the new year.</p>
          <p>The "Top 1% Finishes (All Contests)" leaderboard, under Leaderboards, ranks every player by how many Top 1% Finishes they've racked up - ties are broken by Top 10% Finishes, then by who got there in fewer contests entered. It covers every contest instead of a single one: choose All Time for your whole history on the site, or pick a year to see only the contests that count toward it. Tiers are based on All Time.</p>

          <h3>Badges &amp; Tiers</h3>
          <p>Complete at least one contest with {MIN_ENTRIES_FOR_TOP_FINISH} or more entries and you're ranked among everyone else who has too, based on your Top 1% Finish count. That rank places you into a tier, shown next to your name on your profile and on the Top 1% Finishes leaderboard:</p>
          <ul>
            <li>&#128081; <strong>The 1%</strong> - the top 1% of all ranked players, with at least one Top 1% Finish. Literally one of the 1%.</li>
            <li>&#128142; <strong>Diamond</strong> - the next band, up to the top 5%, with at least one Top 10% Finish.</li>
            <li>&#129351; <strong>Gold</strong> - up to the top 10%, with at least one Top 10% Finish.</li>
            <li>&#129352; <strong>Silver</strong> - up to the top 25%.</li>
            <li>&#129353; <strong>Bronze</strong> - up to the top 50%.</li>
            <li><strong>Challenger</strong> - everyone else who's ranked and is working their way up.</li>
          </ul>
          <p>Tiers recalculate as more contests finish and more players qualify, so your tier can move as the overall field grows.</p>
        </section>
      ) : null}

      {activeTopPage === 'rules' ? (
        <section className="card lift legalPage" id="rules-page">
          {rulesContest ? (
            <>
              <h2>{rulesContest.name} Rules</h2>
              <p className="muted">These rules are for this contest only.{rulesContest.status === 'DRAFT' ? ' Only you can see them until you publish it.' : ''}</p>
              {contestRules(rulesContest).map((section) => (
                <div key={section.title}>
                  <h3>{section.title}</h3>
                  {section.intro ? <p><strong>{section.intro}</strong></p> : null}
                  <ul>
                    {section.items.map((item) => (<li key={item}>{item}</li>))}
                  </ul>
                </div>
              ))}
              <p>The <button type="button" className="contestNameLink" onClick={() => openRulesPage()}>Official Contest Rules</button> cover what's the same in every contest.</p>
              <button type="button" className="secondary" onClick={() => openContestPage(rulesContest.id)}>Go to Contest</button>
            </>
          ) : (
            <>
              <h2>Official Contest Rules</h2>
              <p>These rules apply to every contest. How a contest is scored, when its picks lock and how ties are broken are in that contest's own rules, listed below.</p>

              <h3>Who can play</h3>
              <p>Every contest is free to enter, open to people 18 and older, and played for fun. There are no prizes (yet).</p>

              <h3>Picks and results</h3>
              <ul>
                <li>Picks can't be made or changed once they lock.</li>
                <li>Picks are scored from final results. If a result is corrected later, the standings are corrected too.</li>
              </ul>

              <h3>Top 1% Finishes</h3>
              <ul>
                <li>A finished contest counts toward Top 1% and Top 10% Finishes if at least {MIN_ENTRIES_FOR_TOP_FINISH} people entered it and made a pick. Ties share the finish, and a score of zero never earns one.</li>
                <li>A contest counts toward the year it ends in, which is the year at the end of its name.</li>
              </ul>

              <h3>Rules for each contest</h3>
              {activeRulesContests.length > 0 ? (
                <ul>
                  {activeRulesContests.map((contest) => (
                    <li key={contest.id}><button type="button" className="contestNameLink" onClick={() => openRulesPage(contest.id)}>{contest.name}</button></li>
                  ))}
                </ul>
              ) : <p className="muted">No contests are running right now.</p>}
              {finishedRulesContests.length > 0 ? (
                <details>
                  <summary>Finished contests</summary>
                  <ul>
                    {finishedRulesContests.map((contest) => (
                      <li key={contest.id}><button type="button" className="contestNameLink" onClick={() => openRulesPage(contest.id)}>{contest.name}</button></li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </>
          )}
        </section>
      ) : null}

      {activeTopPage === 'terms' ? (
        <section className="card lift legalPage" id="terms-page">
          <h2>Terms of Service</h2>
          <p className="muted">Last updated December 28, 2026</p>
          <p>These terms are an agreement between you and The 1% ("we" or "us"), and they cover your use of the1percentpicks.com and app.the1percentpicks.com. By creating an account or using the site, you agree to them. If you don't agree, please don't use the site.</p>

          <h3>Who can play</h3>
          <p>You must be at least 18 years old to create an account or enter a contest.</p>

          <h3>Free to play, no prizes</h3>
          <p>The 1% is a free sports prediction game played for fun. There are no entry fees, deposits, purchases or betting. We don't offer prizes. Points, streaks, badges and leaderboard positions have no cash value and can't be sold, transferred or exchanged for anything.</p>

          <h3>Your account</h3>
          <ul>
            <li>Give us an email address that belongs to you, and keep it working so you can reset your password.</li>
            <li>Keep your password private. You're responsible for what happens on your account.</li>
            <li>Tell us right away if you think someone else has used your account.</li>
          </ul>

          <h3>Fair play</h3>
          <p>You agree not to:</p>
          <ul>
            <li>Use more than one account to gain an advantage</li>
            <li>Use bots or other automated tools to enter contests or collect data from the site</li>
            <li>Take advantage of a bug or error instead of reporting it</li>
            <li>Try to access someone else's account, or interfere with how the site works</li>
            <li>Break the law, or harass or impersonate anyone</li>
          </ul>

          <h3>Names and groups</h3>
          <p>You're responsible for the display names, group names and other text you add. Don't use anything hateful, threatening, obscene or misleading, or anything that violates someone else's rights. You give us permission to show this content on the site and in shared links as part of running the game. We may change or remove it if it breaks these terms.</p>
          <p>Group owners decide who can join their groups and can remove members.</p>

          <h3>Picks, scores and results</h3>
          <ul>
            <li>Picks lock when shown on the site. We can't accept late picks, even if a technical problem caused the delay.</li>
            <li>Schedules, scores and player stats come from outside sources and can be late or wrong.</li>
            <li>We may correct scores, results and leaderboards when we find a mistake, including after a contest ends.</li>
            <li>We may change, postpone or cancel a contest. Our decisions on scoring and results are final.</li>
          </ul>
          <p>See the Official Contest Rules, and each contest's own rules, for how contests are scored.</p>

          <h3>Teams and leagues</h3>
          <p>The 1% is independent. We aren't affiliated with, sponsored by or endorsed by any league, team, school or player. Team names and logos belong to their owners and are used only to identify the games.</p>

          <h3>Suspending or closing accounts</h3>
          <p>You can stop using the site at any time, and you can delete your account from your Profile page. If you can't sign in, email us and we'll delete it for you. Deleting an account is permanent. If you own a group, it passes to the member who has been in it the longest, or is deleted if nobody else is in it. We may remove entries, or suspend or close an account, if we reasonably believe these terms have been broken or if we need to protect the site or other players.</p>

          <h3>No guarantees</h3>
          <p>The site is provided "as is" and "as available". To the extent the law allows, we make no warranties of any kind, express or implied, including that the site will always be available, accurate or free of errors, or that saved picks and results will never be lost.</p>

          <h3>Limits on our responsibility</h3>
          <p>To the extent the law allows, The 1% and the person who operates it aren't liable for indirect, incidental, special or consequential damages, or for lost data, profits or opportunities, that come from using the site or being unable to use it. If we are found liable for anything, the total is limited to US $100. Nothing in these terms limits any responsibility or right that the law doesn't allow to be limited.</p>

          <h3>Governing law</h3>
          <p>California law applies to these terms, without regard to its conflict of law rules. Any dispute will be handled in the state or federal courts located in California, unless the law where you live gives you the right to bring it somewhere else. Please email us first so we can try to work it out.</p>

          <h3>Changes to these terms</h3>
          <p>We may update these terms. When we do, we'll post the new version here and change the date at the top. If a change is significant, we'll also post a notice on the site. Using the site after the changes take effect means you accept them.</p>

          <h3>Contact</h3>
          <p>Questions about these terms? Email <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>.</p>
        </section>
      ) : null}

      {activeTopPage === 'privacy' ? (
        <section className="card lift legalPage" id="privacy-page">
          <h2>Privacy Policy</h2>
          <p className="muted">Last updated January 2, 2027</p>
          <p>This policy explains what information The 1% ("we" or "us") collects when you use the1percentpicks.com and app.the1percentpicks.com, how we use it, and the choices you have.</p>

          <h3>Information we collect</h3>
          <ul>
            <li><strong>Account details:</strong> your email address, display name and password. Your password is stored in scrambled (hashed) form, so we can't read it. We also store a default time zone setting.</li>
            <li><strong>Game activity:</strong> your picks, tiebreaker answers, entries, scores, streaks and rankings.</li>
            <li><strong>Groups:</strong> the groups you create, join or are removed from. Group passwords are stored in readable form and shown to everyone in the group, so don't reuse a password from anywhere else.</li>
            <li><strong>Messages:</strong> your email address and anything you send when you contact us.</li>
            <li><strong>Technical information:</strong> the companies that host the site automatically receive details such as your IP address, browser type and the time of your visit.</li>
          </ul>
          <p>We don't ask for payment details, your home address, your phone number or your location.</p>

          <h3>How we use it</h3>
          <ul>
            <li>To run your account, contests, groups and leaderboards</li>
            <li>To send emails that confirm your address or reset your password, and reply to your messages</li>
            <li>To keep the site secure, fix problems and prevent cheating</li>
            <li>To follow the law and enforce our Terms of Service</li>
          </ul>
          <p>We don't sell your personal information, and we don't share it for advertising.</p>

          <h3>What other people can see</h3>
          <ul>
            <li><strong>Anyone:</strong> your display name, scores and rankings on public leaderboards, and on your player card if its link is shared.</li>
            <li><strong>Signed-in players:</strong> your stats, your contest history, and your picks once games start or the contest locks.</li>
            <li><strong>People in your groups:</strong> that you're a member, plus your results and your picks once games start.</li>
          </ul>
          <p>We don't show your email address to other players. You can change your display name at any time from your Profile page, so use a nickname if you don't want to be recognized.</p>

          <h3>Companies that help us run the site</h3>
          <p>These companies handle information for us, or receive it when your browser loads the site:</p>
          <ul>
            <li>Vercel (website hosting)</li>
            <li>Render (server hosting)</li>
            <li>Supabase (database)</li>
            <li>Resend (confirmation and password reset emails)</li>
            <li>Namecheap and Google (receiving and answering support emails)</li>
            <li>Google Fonts and Wikimedia (fonts and team logos, which your browser loads directly from them)</li>
          </ul>
          <p>We may also share information if the law requires it, to protect someone's safety or rights, or if the site is transferred to a new owner, who would have to honor this policy.</p>

          <h3>Cookies and tracking</h3>
          <p>We don't use advertising or analytics cookies. We use your browser's local storage to keep you signed in and to remember picks you make before signing in. Clearing your browser data removes both.</p>
          <p>We don't track you across other websites, so the site works the same way if your browser sends a "Do Not Track" signal. The outside companies listed above may receive technical information under their own policies.</p>

          <h3>How long we keep it</h3>
          <p>We keep your information while your account is open. When you delete your account from your Profile page, your account details, entries, picks and stats are removed from the site right away. If you email us to delete it instead, we'll do it within 30 days. We may keep something longer if we need it for legal or security reasons. Copies in backups may take longer to clear.</p>

          <h3>Your choices</h3>
          <p>You can delete your account at any time from your Profile page. You can also email us to ask for a copy of your information, correct it, or delete your account. Please write from the email address on your account so we can confirm it's you. We offer this to everyone, wherever you live, and we won't treat you differently for asking.</p>

          <h3>Security</h3>
          <p>We use reasonable measures to protect your information, including encrypted connections and hashed passwords. No website is completely secure, so please use a password you don't use anywhere else.</p>

          <h3>Age limit</h3>
          <p>The 1% is for people 18 and older. We don't knowingly collect information from anyone under 18. If you think someone under 18 has signed up, email us and we'll delete the account.</p>

          <h3>Where information is processed</h3>
          <p>We run the site from the United States. If you use it from another country, your information will be processed in the United States.</p>

          <h3>Changes to this policy</h3>
          <p>If we change this policy, we'll post the new version here and update the date at the top. If a change is significant, we'll also post a notice on the site.</p>

          <h3>Contact</h3>
          <p>Questions or requests about your privacy? Email <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>.</p>
        </section>
      ) : null}

      {activeTopPage === 'contact' ? (
        <section className="card lift" id="contact-page">
          <h2>Contact Us</h2>
          <p>Have a question, a problem with your account, or a pick that looks like it was graded wrong? Send us an email.</p>
          <p className="contactEmail"><a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a></p>
          <div className="row gap">
            <button type="button" className="secondary" onClick={() => void onCopySupportEmail()}>Copy Email Address</button>
          </div>
          <h3>What to include</h3>
          <ul>
            <li>Your display name</li>
            <li>The contest, and the game or pick you're asking about</li>
            <li>A screenshot, if something looks wrong</li>
          </ul>
          <p>Please don't send us your password. We'll never ask for it.</p>
          <p className="muted">We usually reply within 2 days.</p>
          <h3>Follow us</h3>
          <ul>
            <li>X: <a href="https://x.com/1PercentPicks" target="_blank" rel="noopener noreferrer">@1PercentPicks</a></li>
            <li>Instagram: <a href="https://www.instagram.com/1percentpicks/" target="_blank" rel="noopener noreferrer">@1percentpicks</a></li>
          </ul>
        </section>
      ) : null}

      <>
        {authToken && activeTopPage === 'profile' ? (
            <section className="card lift" id="profile-page">
              <div className="profileHeader">
                <div className="profileAvatar" aria-hidden="true">{(displayName || currentUserEmail || '?').slice(0, 1).toUpperCase()}</div>
                <div>
                  {isEditingDisplayName ? (
                    <form className="row gap displayNameEditForm" onSubmit={onSaveDisplayName}>
                      <input
                        value={displayNameDraft}
                        onChange={(e) => setDisplayNameDraft(e.target.value)}
                        maxLength={24}
                        autoFocus
                        aria-label="Display name"
                      />
                      <button type="submit" disabled={isSavingDisplayName}>Save</button>
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => setIsEditingDisplayName(false)}
                        disabled={isSavingDisplayName}
                      >
                        Cancel
                      </button>
                    </form>
                  ) : (
                    <div className="row gap displayNameRow">
                      <h2>{displayName || currentUserEmail || userId.slice(0, 8)}</h2>
                      <button
                        type="button"
                        className="iconButton"
                        title="Edit display name"
                        aria-label="Edit display name"
                        onClick={() => {
                          setDisplayNameDraft(displayName);
                          setIsEditingDisplayName(true);
                        }}
                      >
                        ⚙️
                      </button>
                    </div>
                  )}
                  {currentUserEmail ? <p className="muted">{currentUserEmail}</p> : null}
                  {isContestCreator ? <span className="entryBadge entered">Contest Creator</span> : null}
                </div>
              </div>
              <div className="row gap profileActions">
                <button type="button" onClick={() => void onOpenUserStats(userId)}>View My Stats</button>
                <button type="button" className="secondary" onClick={() => refreshAll()}>Refresh Data</button>
                <button type="button" className="secondary" onClick={logout}>Logout</button>
              </div>
              {isContestCreator ? null : (
                <button type="button" className="deleteAccountLink" onClick={() => void onOpenDeleteAccount()}>Delete my account</button>
              )}
            </section>
          ) : null}

          {authToken && activeTopPage === 'entries' ? (
            <section className="card lift" id="my-entries-page">
              <h2>My Active Entries</h2>
              <p className="muted">All of your currently active contest entries.</p>
              {activeEntries.length === 0 ? (
                <p className="muted">No active entries yet.</p>
              ) : (
                <ul className="list">
                  {activeEntries.map((entry) => {
                    const contest = contests.find((c) => c.id === entry.contestId);
                    return (
                      <li key={entry.id} className="contestCard">
                        <div className="contestCardMain">
                          <strong>{contest?.name ?? entry.contestId}</strong>
                          <span className="contestMeta">
                            {contest ? `${contestTypeLabel(contest)} · ${contest.status}` : 'Contest'} ·{' '}
                            {contest?.type === 'STREAK' ? `${entry.currentStreak ?? 0} current streak` : `${entry.totalPoints} pts`}
                          </span>
                          <span className={entry.isComplete ? 'entryBadge entered' : 'entryBadge incomplete'}>
                            {entry.isComplete ? 'Entered' : unfinishedEntryLabel(contest)}
                          </span>
                        </div>
                        <button type="button" className="secondary" onClick={() => openContestPage(entry.contestId)}>Open Contest</button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          ) : authToken && activeTopPage === 'groups' ? (
            <section className="card lift" id="groups-page">
              <h2>Groups</h2>
              <div className="grid two groupsContestSelect">
                <p className="muted">Select contest</p>
                <select
                  value={selectedGroupContestId}
                  onChange={(e) => {
                    setSelectedGroupContestId(e.target.value);
                    setSelectedGroupId('');
                    setLeaderboardRows([]);
                  }}
                >
                  <option value="">Select contest</option>
                  {/* A finished contest takes no new groups or members. It only
                      shows when it's already open, e.g. coming back from a group. */}
                  {contests
                    .filter((contest) => contest.status !== 'COMPLETE' || contest.id === selectedGroupContestId)
                    .map((contest) => (
                      <option key={contest.id} value={contest.id}>{contest.name}</option>
                    ))}
                </select>
              </div>

              {!selectedGroupContestId ? (
                <p className="muted">Choose a contest to view its groups and leaderboard.</p>
              ) : (
                <>
                  <h3>{selectedGroupContest?.name ?? 'Contest'}</h3>
                  <section className="card lift" id="groups-my-groups">
                    <h3>My Groups</h3>
                    {(() => {
                      const myGroups = groups.filter((group) => group.contestId === selectedGroupContestId);
                      if (myGroups.length === 0) {
                        return (
                          <p className="muted">
                            {groupsLoadedContestId === selectedGroupContestId
                              ? "You haven't joined any groups for this contest yet."
                              : 'Loading your groups...'}
                          </p>
                        );
                      }
                      return (
                        <ul className="list myGroupsList">
                          {myGroups.map((group) => (
                            <li key={group.id}>
                              <strong>{group.name}</strong>
                              <span>{groupSummaryText(group)}</span>
                              <button
                                type="button"
                                className="secondary"
                                onClick={() => void goToGroupDetail(group.id, selectedGroupContestId)}
                              >
                                Open Group
                              </button>
                            </li>
                          ))}
                        </ul>
                      );
                    })()}
                  </section>
                  {selectedGroupContest?.status === 'COMPLETE' ? (
                    <p className="muted">This contest has finished, so groups can't be created or joined anymore.</p>
                  ) : (
                    <>
                      <section className="card lift" id="groups-controls">
                        <h3>Group Actions</h3>
                        <div className="grid two">
                          <form className="stack" onSubmit={onCreateGroup}>
                            <h4>Create a Group</h4>
                            <input
                              value={groupName}
                              onChange={(e) => setGroupName(e.target.value)}
                              placeholder="Group name"
                            />
                            <select value={groupVisibility} onChange={(e) => setGroupVisibility(e.target.value as 'PUBLIC' | 'PRIVATE')}>
                              <option value="PUBLIC">Public</option>
                              <option value="PRIVATE">Private</option>
                            </select>
                            {groupVisibility === 'PRIVATE' ? (
                              <input
                                value={groupPassword}
                                onChange={(e) => setGroupPassword(e.target.value)}
                                placeholder="Group password"
                              />
                            ) : null}
                            <button type="submit">Create Group</button>
                          </form>

                          <div className="stack">
                            <h4>Search Groups</h4>
                            <input
                              value={groupSearchQuery}
                              onChange={(e) => {
                                setGroupSearchQuery(e.target.value);
                                setJoiningPrivateGroupId('');
                                setPrivateJoinPasswordDraft('');
                              }}
                              placeholder="Search by group name"
                            />
                            {isGroupSearchLoading ? <p className="muted">Searching...</p> : null}
                            {!isGroupSearchLoading && groupSearchQuery.trim() && groupSearchResults.length === 0 ? (
                              <p className="muted">No groups match "{groupSearchQuery.trim()}".</p>
                            ) : null}
                            {groupSearchResults.length > 0 ? (
                              <ul className="list">
                                {groupSearchResults.map((group) => (
                                  <li key={group.id}>
                                    <strong>{group.name}</strong>
                                    <span>
                                      {group.visibility === 'PUBLIC' ? 'Public' : 'Private'} &middot; Group Size: {group.memberCount}
                                    </span>
                                    {group.isMember ? (
                                      <button type="button" className="secondary" disabled>
                                        Joined
                                      </button>
                                    ) : group.visibility === 'PUBLIC' ? (
                                      <button
                                        type="button"
                                        className="secondary"
                                        onClick={() => void onJoinSearchedGroup(group)}
                                      >
                                        Join
                                      </button>
                                    ) : joiningPrivateGroupId === group.id ? (
                                      <form
                                        className="stack"
                                        onSubmit={(e) => {
                                          e.preventDefault();
                                          void onConfirmPrivateJoin(group);
                                        }}
                                      >
                                        <input
                                          value={privateJoinPasswordDraft}
                                          onChange={(e) => setPrivateJoinPasswordDraft(e.target.value)}
                                          placeholder="Group password"
                                          autoFocus
                                        />
                                        <button type="submit">Confirm Join</button>
                                      </form>
                                    ) : (
                                      <button
                                        type="button"
                                        className="secondary"
                                        onClick={() => {
                                          setJoiningPrivateGroupId(group.id);
                                          setPrivateJoinPasswordDraft('');
                                        }}
                                      >
                                        Join
                                      </button>
                                    )}
                                  </li>
                                ))}
                              </ul>
                            ) : null}
                          </div>
                        </div>
                      </section>
                      {!groupSearchQuery.trim() ? (
                        <>
                          <h3>Popular Public Groups</h3>
                          {isPopularGroupsLoading ? <p className="muted">Loading public groups...</p> : null}
                          {!isPopularGroupsLoading && popularPublicGroups.length === 0 ? (
                            <p className="muted">No public groups available for this contest yet.</p>
                          ) : null}
                          {popularPublicGroups.length > 0 ? (
                            <ul className="list">
                              {popularPublicGroups.map((group) => (
                                <li key={group.id}>
                                  <strong>{group.name}</strong>
                                  <span>Public &middot; Group Size: {group.memberCount}</span>
                                  <button
                                    type="button"
                                    className="secondary"
                                    onClick={() => void onJoinPopularGroup(group.contestId, group.id)}
                                    disabled={group.isMember}
                                  >
                                    {group.isMember ? 'Joined' : 'Join'}
                                  </button>
                                </li>
                              ))}
                            </ul>
                          ) : null}
                        </>
                      ) : null}
                    </>
                  )}
                </>
              )}
            </section>
          ) : authToken && activeTopPage === 'group-detail' ? (
            <section className="card lift" id="group-detail-page">
              <button
                type="button"
                className="secondary backLink"
                onClick={() => { setActiveTopPage('groups'); setTimeout(() => scrollToSection('groups-page'), 0); }}
              >
                ← Groups
              </button>
              {(() => {
                const activeGroup = groups.find((group) => group.id === selectedGroupId);
                if (!activeGroup) return <h2>Group</h2>;
                const settings = groupSettings?.groupId === activeGroup.id ? groupSettings : null;
                return (
                  <>
                    <div className="row gap groupTitleRow">
                      <h2>{activeGroup.name}</h2>
                      {activeGroup.ownerUserId === userId ? (
                        <button
                          type="button"
                          className="iconBtn"
                          aria-label="Group settings"
                          title="Group settings"
                          aria-expanded={Boolean(settings)}
                          onClick={() => onToggleGroupSettings(activeGroup)}
                        >
                          <NavIcon d={ICON_SETTINGS} />
                        </button>
                      ) : null}
                    </div>
                    {settings ? (
                      <form className="card stack" id="group-settings" onSubmit={onSaveGroupSettings}>
                        <h3>Group Settings</h3>
                        <label className="fieldLabel" htmlFor="group-settings-name">Group name</label>
                        <input
                          id="group-settings-name"
                          value={settings.name}
                          onChange={(e) => setGroupSettings({ ...settings, name: e.target.value, error: '' })}
                        />
                        <label className="fieldLabel" htmlFor="group-settings-visibility">Who can join</label>
                        <select
                          id="group-settings-visibility"
                          value={settings.visibility}
                          onChange={(e) =>
                            setGroupSettings({ ...settings, visibility: e.target.value as 'PUBLIC' | 'PRIVATE', error: '' })
                          }
                        >
                          <option value="PUBLIC">Public - anyone can join</option>
                          <option value="PRIVATE">Private - password needed</option>
                        </select>
                        {settings.visibility === 'PRIVATE' ? (
                          <>
                            <label className="fieldLabel" htmlFor="group-settings-password">Group password</label>
                            <input
                              id="group-settings-password"
                              value={settings.password}
                              autoComplete="off"
                              onChange={(e) => setGroupSettings({ ...settings, password: e.target.value, error: '' })}
                            />
                          </>
                        ) : null}
                        {activeGroup.visibility === 'PRIVATE' &&
                        (settings.visibility !== 'PRIVATE' ||
                          settings.name.trim().toLowerCase() !== activeGroup.name.toLowerCase() ||
                          settings.password.trim() !== (activeGroup.joinCode ?? '')) ? (
                          <p className="muted">
                            Invite links you've already sent will stop working. Current members stay in the group.
                          </p>
                        ) : null}
                        {settings.error ? <p className="errorInline" role="alert">{settings.error}</p> : null}
                        <div className="row gap">
                          <button type="submit" className="ctaBtn" disabled={isSavingGroupSettings}>
                            {isSavingGroupSettings ? 'Saving...' : 'Save'}
                          </button>
                          <button type="button" className="secondary" onClick={() => setGroupSettings(null)}>Cancel</button>
                        </div>
                      </form>
                    ) : null}
                    <p className="muted">{activeGroup.visibility} · {activeGroup.role}</p>
                    {activeGroup.memberCount != null ? (
                      <p className="muted">Group Size: {activeGroup.memberCount}</p>
                    ) : null}
                    {activeGroup.visibility === 'PRIVATE' && activeGroup.joinCode ? (
                      <p className="muted groupPassword">Group Password: {activeGroup.joinCode}</p>
                    ) : null}
                    <div className="row gap groupDetailActions">
                    {activeGroup.visibility === 'PRIVATE' && activeGroup.joinCode && selectedGroupContestId && selectedGroupContest?.status !== 'COMPLETE' ? (
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => {
                          const payload = encodeInvitePayload({
                            contestId: selectedGroupContestId,
                            name: activeGroup.name,
                            password: activeGroup.joinCode!
                          });
                          const url = `${window.location.origin}/invite/${payload}`;
                          navigator.clipboard.writeText(url);
                          setStatus('Invite link copied.');
                        }}
                      >
                        Copy Invite Link
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => void onLeaveGroup(activeGroup.id, activeGroup.name)}
                    >
                      Leave Group
                    </button>
                    {activeGroup.ownerUserId === userId ? (
                      <button
                        type="button"
                        className="secondary"
                        aria-expanded={managedMembers?.groupId === activeGroup.id}
                        onClick={() => void onToggleManageMembers(activeGroup.id)}
                      >
                        Manage Members
                      </button>
                    ) : null}
                    </div>
                    {managedMembers?.groupId === activeGroup.id ? (
                      <section className="card" id="group-members">
                        <h3>Members</h3>
                        <ul className="list myGroupsList">
                          {managedMembers.members.map((member) => (
                            <li key={member.userId}>
                              <strong>{member.displayName}</strong>
                              <span className="muted">Joined {new Date(member.joinedAt).toLocaleDateString()}</span>
                              {member.userId === userId ? (
                                <span className="leaderboardYouTag">You</span>
                              ) : (
                                <button
                                  type="button"
                                  className="secondary"
                                  disabled={Boolean(removingMemberId)}
                                  onClick={() => void onRemoveGroupMember(activeGroup, member)}
                                >
                                  {removingMemberId === member.userId ? 'Removing...' : 'Remove'}
                                </button>
                              )}
                            </li>
                          ))}
                        </ul>
                        {managedMembers.removed.length > 0 ? (
                          <>
                            <h3>Removed</h3>
                            <p className="muted">These people can't rejoin unless you allow them back.</p>
                            <ul className="list myGroupsList">
                              {managedMembers.removed.map((member) => (
                                <li key={member.userId}>
                                  <strong>{member.displayName}</strong>
                                  <span className="muted">Removed {new Date(member.removedAt).toLocaleDateString()}</span>
                                  <button
                                    type="button"
                                    className="secondary"
                                    disabled={Boolean(removingMemberId)}
                                    onClick={() => void onAllowRemovedMember(activeGroup.id, member)}
                                  >
                                    Allow Back
                                  </button>
                                </li>
                              ))}
                            </ul>
                          </>
                        ) : null}
                      </section>
                    ) : null}
                  </>
                );
              })()}

              {groupPicksSupported ? (
                <div className="row gap groupViewToggle">
                  <button
                    type="button"
                    className={groupViewMode === 'results' ? 'ctaBtn' : 'secondary'}
                    onClick={() => setGroupViewMode('results')}
                  >
                    Group Results
                  </button>
                  <button
                    type="button"
                    className={groupViewMode === 'picks' ? 'ctaBtn' : 'secondary'}
                    onClick={() => {
                      setGroupViewMode('picks');
                      if (!groupPicksGrid && !groupStreakPicksGrid && selectedGroupId && selectedGroupContestId) {
                        void loadGroupPicksGrid(selectedGroupId, selectedGroupContestId);
                      }
                    }}
                  >
                    Group Picks
                  </button>
                </div>
              ) : null}

              {groupViewMode === 'results' ? (
                <>
                  {isGroupLeaderboardLoading ? <p className="muted">Loading group leaderboard...</p> : null}
                  {!isGroupLeaderboardLoading && selectedGroupId && leaderboardRows.length === 0 ? (
                    <p className="muted">No entries yet in this group.</p>
                  ) : null}
                  {leaderboardRows.length > 0 ? (
                    <>
                      {selectedGroupContest?.type === 'STREAK' ? (() => {
                        const contestRowsForPercentile = selectedGroupContestId ? (contestLeaderboards[selectedGroupContestId] ?? []) : [];
                        const sortKey = streakLeaderboardSort.key;
                        const sortDir = streakLeaderboardSort.dir;
                        const sortedRows = [...leaderboardRows].sort((a, b) => {
                          const av = sortKey === 'current' ? a.currentStreak ?? 0 : sortKey === 'best' ? a.bestStreak ?? 0 : a.wins ?? 0;
                          const bv = sortKey === 'current' ? b.currentStreak ?? 0 : sortKey === 'best' ? b.bestStreak ?? 0 : b.wins ?? 0;
                          return sortDir === 'desc' ? bv - av : av - bv;
                        });
                        const sortArrow = (key: 'current' | 'best' | 'wins') => (sortKey === key ? (sortDir === 'desc' ? ' ▼' : ' ▲') : '');
                        const ownIndex = sortedRows.findIndex((row) => row.userId === userId);
                        const ownRow = ownIndex >= 0 ? sortedRows[ownIndex] : null;
                        const renderStreakGroupRow = (row: (typeof sortedRows)[number], rank: number, isYou: boolean) => {
                          const isTopOneStreak = isTopOnePercentStreakEntry(contestRowsForPercentile, row);
                          const isTopOneWins = isTopOnePercentWinsEntry(contestRowsForPercentile, row);
                          const longestPercentile = streakPercentile(contestRowsForPercentile, row);
                          const winPercentile = winsPercentile(contestRowsForPercentile, row);
                          return (
                            <li key={`${row.userId}${isYou ? '-you' : ''}`} className={'leaderboardRow' + (isYou ? ' isYourEntry' : '')}>
                              <span className="leaderboardRank">{rank}</span>
                              <div className="leaderboardEntryBody">
                                <div className="leaderboardNameCell streakNameCell">
                                  <button
                                    type="button"
                                    className="contestNameLink"
                                    onClick={() => {
                                      if (!selectedGroupContestId) return;
                                      onLeaderboardNameClick(selectedGroupContestId, row.userId);
                                    }}
                                  >
                                    {row.displayName}
                                  </button>
                                  {isYou ? <span className="leaderboardYouTag">You</span> : null}
                                  {isTopOneStreak ? (
                                    <img
                                      src="/logo-the-1-percent.png"
                                      alt="Top 1%"
                                      title="Top 1% - Longest Streak"
                                      className="leaderboardTopOneLogo"
                                    />
                                  ) : null}
                                  {isTopOneWins ? (
                                    <img
                                      src="/logo-the-1-percent.png"
                                      alt="Top 1%"
                                      title="Top 1% - Wins"
                                      className="leaderboardTopOneLogo"
                                    />
                                  ) : null}
                                  <button type="button" className="secondary miniBtn" onClick={() => void onOpenUserStats(row.userId)}>Stats</button>
                                </div>
                                <span className={'leaderboardPickStatus ' + (row.pickStatus === 'REVEALED' ? 'revealed' : row.pickStatus === 'PICK_MADE' ? 'pickMade' : 'noPick')}>
                                  {streakPickStatusText(row)}
                                </span>
                                <div className="leaderboardMeta">
                                  <span className="leaderboardPercentile">{row.currentStreak ?? 0}</span>
                                  <span className="leaderboardPoints">{row.bestStreak ?? 0}</span>
                                  <span className="leaderboardStreakPct">{longestPercentile.toFixed(1)}%</span>
                                  <span className="leaderboardWins">{(row.wins ?? 0)}-{(row.losses ?? 0)}</span>
                                  <span className="leaderboardWinsPct">{winPercentile.toFixed(1)}%</span>
                                </div>
                              </div>
                            </li>
                          );
                        };
                        return (
                          <div className="leaderboardScrollWrap streakScrollWrap">
                            <div className="leaderboardHeader">
                              <span>Rank</span>
                              <span>User</span>
                              <span className="leaderboardHeaderMeta">
                                <button type="button" className="leaderboardSortBtn" onClick={() => toggleStreakLeaderboardSort('current')}>Current{sortArrow('current')}</button>
                                <button type="button" className="leaderboardSortBtn" onClick={() => toggleStreakLeaderboardSort('best')}>Longest{sortArrow('best')}</button>
                                <span className="leaderboardPctHeader">Longest %</span>
                                <button type="button" className="leaderboardSortBtn" onClick={() => toggleStreakLeaderboardSort('wins')}>Record{sortArrow('wins')}</button>
                                <span className="leaderboardPctHeader">Wins %</span>
                              </span>
                            </div>
                            {ownRow ? (
                              <>
                                <div className="leaderboardYourEntryLabel">Your Entry</div>
                                <ol className="list leaderboardList leaderboardYourEntryList">
                                  {renderStreakGroupRow(ownRow, ownIndex + 1, true)}
                                </ol>
                              </>
                            ) : null}
                            <ol className="list leaderboardList">
                              {sortedRows.map((row, index) => renderStreakGroupRow(row, index + 1, row.userId === userId))}
                            </ol>
                          </div>
                        );
                      })() : (() => {
                        const contestRowsForPercentile = selectedGroupContestId ? (contestLeaderboards[selectedGroupContestId] ?? []) : [];
                        const ownGroupIndex = leaderboardRows.findIndex((row) => row.userId === userId);
                        const ownGroupRow = ownGroupIndex >= 0 ? leaderboardRows[ownGroupIndex] : null;
                        const renderGroupRow = (row: (typeof leaderboardRows)[number], index: number, isYou: boolean) => {
                          const rank = rankFromPoints(leaderboardRows, index);
                          const overallIndex = contestRowsForPercentile.findIndex(
                            (contestRow) => contestRow.userId.trim().toLowerCase() === row.userId.trim().toLowerCase()
                          );
                          const overallRank = rankForUserByPoints(contestRowsForPercentile, row.userId);
                          const percentile = overallRank ? percentileFromRank(contestRowsForPercentile.length, overallRank) : 0;
                          const overallRow = overallIndex >= 0 ? contestRowsForPercentile[overallIndex] : null;
                          const isTopOne = overallRow ? isTopOnePercentEntry(contestRowsForPercentile, overallRow) : false;
                          return (
                            <li key={`${row.userId}${isYou ? '-you' : ''}`} className={'leaderboardRow' + (isYou ? ' isYourEntry' : '')}>
                              <span className="leaderboardRank">{rank}</span>
                              <div className="leaderboardEntryBody">
                                <div className="leaderboardNameCell">
                                  <button
                                    type="button"
                                    className="contestNameLink"
                                    onClick={() => {
                                      if (!selectedGroupContestId) return;
                                      onLeaderboardNameClick(selectedGroupContestId, row.userId);
                                    }}
                                  >
                                    {row.displayName}
                                  </button>
                                  {isYou ? <span className="leaderboardYouTag">You</span> : null}
                                  {isTopOne ? (
                                    <img
                                      src="/logo-the-1-percent.png"
                                      alt="Top 1%"
                                      title="Top 1% finish"
                                      className="leaderboardTopOneLogo"
                                    />
                                  ) : null}
                                  <button type="button" className="secondary miniBtn" onClick={() => void onOpenUserStats(row.userId)}>Stats</button>
                                </div>
                                <div className="leaderboardMeta">
                                  <span className="leaderboardPercentile">{percentile.toFixed(2)}%</span>
                                  <span className="leaderboardPoints">{row.totalPoints} pts</span>
                                </div>
                              </div>
                            </li>
                          );
                        };
                        return (
                      <div className="leaderboardScrollWrap">
                      <div className="leaderboardHeader">
                        <span>Rank</span>
                        <span>User name</span>
                        <span className="leaderboardHeaderMeta"><span>Percentile</span><span>Points</span></span>
                      </div>
                      {ownGroupRow ? (
                        <>
                          <div className="leaderboardYourEntryLabel">Your Entry</div>
                          <ol className="list leaderboardList leaderboardYourEntryList">
                            {renderGroupRow(ownGroupRow, ownGroupIndex, true)}
                          </ol>
                        </>
                      ) : null}
                      <ol className="list leaderboardList">
                      {leaderboardRows.map((row, index) => renderGroupRow(row, index, row.userId === userId))}
                    </ol>
                      </div>
                        );
                      })()}
                    </>
                  ) : null}

                  {selectedGroupContestId && isLeaderboardEntryLoading && leaderboardEntryContestId === selectedGroupContestId ? (
                    <p className="muted">Loading selected entry...</p>
                  ) : null}
                  {selectedGroupContestId && selectedLeaderboardEntry && leaderboardEntryContestId === selectedGroupContestId ? (
                    <div className="card">
                      <div className="row between gap">
                        <h3>{selectedLeaderboardEntry.entry.displayName}'s Entry</h3>
                        <button
                          type="button"
                          className="secondary"
                          onClick={() => {
                            setSelectedLeaderboardEntry(null);
                            setLeaderboardEntryContestId('');
                          }}
                        >
                          Close
                        </button>
                      </div>
                      <p className="muted">{selectedLeaderboardEntry.entry.totalPoints} pts</p>
                      {selectedLeaderboardEntry.contestType === 'PICKEM_NFL' || selectedLeaderboardEntry.contestType === 'PICKEM_NBA' || selectedLeaderboardEntry.contestType === 'PICKEM_NHL' ? (
                        <ul className="list">
                          {(selectedLeaderboardEntry.picks as ParticipantEntryPickemPick[]).map((pick) => (
                            <li key={pick.gameId}>
                              <span>{pick.awayTeam} at {pick.homeTeam}</span>
                              <span>
                                <strong>{pick.pickedWinner}</strong>
                                {' · '}
                                {formatPickResult(pick.isCorrect)}
                                {' · '}
                                {pick.pointsAwarded} pts
                              </span>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <ul className="list">
                          {(selectedLeaderboardEntry.picks as ParticipantEntryBracketPick[]).map((pick) => (
                            <li key={pick.gameSlot}>
                              <span>{pick.gameSlot}</span>
                              <span>
                                <strong>{pick.pickedTeam}</strong>
                                {' · '}
                                {formatPickResult(pick.isCorrect)}
                                {' · '}
                                {pick.pointsAwarded} pts
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  ) : null}
                </>
              ) : selectedGroupContest?.type === 'STREAK' ? (
                <>
                  {groupStreakPicksGrid && groupStreakPicksGrid.dates.length > 0 ? (
                    <div className="row gap groupPicksWeekRow">
                      <p className="muted">Day</p>
                      <select
                        value={groupStreakPicksGrid.date ?? ''}
                        onChange={(e) => {
                          const nextDate = e.target.value;
                          if (selectedGroupId && selectedGroupContestId) {
                            void loadGroupPicksGrid(selectedGroupId, selectedGroupContestId, nextDate);
                          }
                        }}
                      >
                        {groupStreakPicksGrid.dates.map((date) => (
                          <option key={date} value={date}>{easternDateTabLabel(`${date}T12:00:00-05:00`)}</option>
                        ))}
                      </select>
                    </div>
                  ) : null}

                  <p className="muted">Picks for a game stay hidden from other group members until that game locks and kicks off.</p>

                  {isGroupPicksLoading ? <p className="muted">Loading group picks...</p> : null}
                  {!isGroupPicksLoading && groupStreakPicksGrid && groupStreakPicksGrid.games.length === 0 ? (
                    <p className="muted">No games to show for this day.</p>
                  ) : null}
                  {!isGroupPicksLoading && groupStreakPicksGrid && groupStreakPicksGrid.games.length > 0 ? (
                    <div className="groupPicksGridWrap">
                      <table className="groupPicksTable">
                        <thead>
                          <tr>
                            <th className="groupPicksEntryCol">Group Entries</th>
                            {groupStreakPicksGrid.games.map((game) => {
                              const awayLogo = teamLogoUrlForSport(game.sport, game.awayTeam);
                              const homeLogo = teamLogoUrlForSport(game.sport, game.homeTeam);
                              return (
                                <th key={game.id} className="groupPicksMatchupCol">
                                  <div className="groupPicksMatchup">
                                    {awayLogo ? <img src={awayLogo} alt={game.awayTeam} className="groupPicksLogo" /> : <span>{game.awayTeam}</span>}
                                    <span className="groupPicksAt">@</span>
                                    {homeLogo ? <img src={homeLogo} alt={game.homeTeam} className="groupPicksLogo" /> : <span>{game.homeTeam}</span>}
                                  </div>
                                </th>
                              );
                            })}
                          </tr>
                        </thead>
                        <tbody>
                          {groupStreakPicksGrid.rows.map((row) => (
                            <tr key={row.userId} className={row.userId === userId ? 'groupPicksOwnRow' : undefined}>
                              <td className="groupPicksEntryCol">
                                <button type="button" className="contestNameLink" onClick={() => void onOpenUserStats(row.userId)}>{row.displayName}</button>
                              </td>
                              {groupStreakPicksGrid.games.map((game) => {
                                const pick = row.picks[game.id];
                                if (!pick) return <td key={game.id} className="groupPicksCell muted">—</td>;
                                const label = pick.propLabel ? `${pick.selectedOptionLabel ?? pick.pickedWinner} - ${pick.propLabel}` : pick.pickedWinner;
                                const logo = pick.propLabel ? null : teamLogoUrlForSport(game.sport, pick.pickedWinner);
                                const resultClass = pick.status === 'WON' ? 'correct' : pick.status === 'LOST' || pick.status === 'FORFEITED' ? 'incorrect' : '';
                                return (
                                  <td key={game.id} className={'groupPicksCell ' + resultClass}>
                                    {logo ? <img src={logo} alt={label} className="groupPicksLogo" /> : <span>{label}</span>}
                                  </td>
                                );
                              })}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : null}
                </>
              ) : (
                <>
                  {groupPicksGrid && groupPicksGrid.weeks.length > 0 ? (
                    <div className="row gap groupPicksWeekRow">
                      <p className="muted">Week</p>
                      <select
                        value={groupPicksWeek ?? ''}
                        onChange={(e) => {
                          const nextWeek = Number(e.target.value);
                          if (selectedGroupId && selectedGroupContestId) {
                            void loadGroupPicksGrid(selectedGroupId, selectedGroupContestId, nextWeek);
                          }
                        }}
                      >
                        {groupPicksGrid.weeks.map((week) => (
                          <option key={week} value={week}>{nflWeekLabel(week)}</option>
                        ))}
                      </select>
                    </div>
                  ) : null}

                  {isGroupPicksLoading ? <p className="muted">Loading group picks...</p> : null}
                  {!isGroupPicksLoading && groupPicksGrid && groupPicksGrid.games.length === 0 ? (
                    <p className="muted">No games to show yet.</p>
                  ) : null}
                  {!isGroupPicksLoading && groupPicksGrid && groupPicksGrid.games.length > 0 ? (
                    <div className="groupPicksGridWrap">
                      <table className="groupPicksTable">
                        <thead>
                          <tr>
                            <th className="groupPicksEntryCol">Group Entries</th>
                            <th>Pts</th>
                            {groupPicksGrid.games.map((game) => {
                              const awayLogo = selectedGroupContest ? teamLogoUrlForContestType(selectedGroupContest.type, game.awayTeam) : null;
                              const homeLogo = selectedGroupContest ? teamLogoUrlForContestType(selectedGroupContest.type, game.homeTeam) : null;
                              return (
                                <th key={game.id} className="groupPicksMatchupCol">
                                  <div className="groupPicksMatchup">
                                    {awayLogo ? <img src={awayLogo} alt={game.awayTeam} className="groupPicksLogo" /> : <span>{game.awayTeam}</span>}
                                    <span className="groupPicksAt">@</span>
                                    {homeLogo ? <img src={homeLogo} alt={game.homeTeam} className="groupPicksLogo" /> : <span>{game.homeTeam}</span>}
                                  </div>
                                </th>
                              );
                            })}
                            {groupPicksGrid.rows.some((row) => row.tiebreaker) ? (
                              <th className="groupPicksTiebreakerCol">
                                {groupPicksGrid.rows.find((row) => row.tiebreaker)?.tiebreaker?.prompt ?? 'Tiebreaker'}
                              </th>
                            ) : null}
                          </tr>
                        </thead>
                        <tbody>
                          {groupPicksGrid.rows.map((row, index) => (
                            <tr key={row.userId} className={row.userId === userId ? 'groupPicksOwnRow' : undefined}>
                              <td className="groupPicksEntryCol">
                                <span className="leaderboardRank">{rankFromPoints(groupPicksGrid.rows.map((r) => ({ totalPoints: r.weekPoints })), index)}</span>{' '}
                                <button type="button" className="contestNameLink" onClick={() => void onOpenUserStats(row.userId)}>{row.displayName}</button>
                              </td>
                              <td>{row.weekPoints}</td>
                              {groupPicksGrid.games.map((game) => {
                                const pick = row.picks[game.id];
                                if (!pick) return <td key={game.id} className="groupPicksCell muted">—</td>;
                                const logo = selectedGroupContest ? teamLogoUrlForContestType(selectedGroupContest.type, pick.pickedWinner) : null;
                                const resultClass = pick.isCorrect === true ? 'correct' : pick.isCorrect === false ? 'incorrect' : '';
                                return (
                                  <td key={game.id} className={'groupPicksCell ' + resultClass}>
                                    {logo ? <img src={logo} alt={pick.pickedWinner} className="groupPicksLogo" /> : <span>{pick.pickedWinner}</span>}
                                  </td>
                                );
                              })}
                              {groupPicksGrid.rows.some((r) => r.tiebreaker) ? (
                                <td className="groupPicksTiebreakerCol muted">{row.tiebreaker?.answer ?? '—'}</td>
                              ) : null}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : null}
                </>
              )}
            </section>
                    ) : authToken && activeTopPage === 'user-stats' ? (
            <section className={'card lift' + (selectedUserStats?.tier === 'THE_ONE_PERCENT' ? ' profileGoldBorder' : '')} id="user-stats-page">
              {isUserStatsLoading ? <p className="muted">Loading user stats...</p> : null}
              {!isUserStatsLoading && !selectedUserStats ? <p className="muted">Select a user from a leaderboard to view stats.</p> : null}
              {selectedUserStats ? (
                <>
                  <div className="row between gap">
                    <div>
                      <div className="row gap">
                        <h2>{selectedUserStats.displayName} - User Stats</h2>
                        {selectedUserStats.tier ? (
                          <span className={'tierBadge ' + TIER_INFO[selectedUserStats.tier].className}>
                            {TIER_INFO[selectedUserStats.tier].emoji} {TIER_INFO[selectedUserStats.tier].label}
                          </span>
                        ) : null}
                        {selectedUserStats.tier === 'THE_ONE_PERCENT' ? (
                          <span className="verifiedBadge">✓ Verified Performance</span>
                        ) : null}
                      </div>
                      <p className="muted">Member Since {fmtMonthYear(selectedUserStats.memberSince)}</p>
                      {selectedUserStats.nationalRank ? (
                        <p className="muted">National Rank #{selectedUserStats.nationalRank} of {selectedUserStats.qualifiedTotal} qualified players</p>
                      ) : (
                        <p className="muted">Complete a contest with {MIN_ENTRIES_FOR_TOP_FINISH}+ entries to get officially ranked.</p>
                      )}
                      {selectedUserStats.userId === userId ? (
                        <button
                          type="button"
                          className="secondary miniBtn shareStatsButton"
                          onClick={() => {
                            const url = `${window.location.origin}/${selectedUserStats.slug}`;
                            void navigator.clipboard.writeText(url);
                            setStatus('Link copied.');
                          }}
                        >
                          Share My Stats
                        </button>
                      ) : null}
                    </div>
                    <button type="button" className="secondary" onClick={closeUserStats}>Back</button>
                  </div>

                  <h3>All Time Stats</h3>
                  <div className="statsGrid">
                    <article className="statsTile"><span className="muted">Contests Entered</span><strong>{selectedUserStats.lifetime.contestsEntered}</strong></article>
                    <article className="statsTile"><span className="muted">Contests Won</span><strong>{selectedUserStats.lifetime.contestsWon}</strong></article>
                    <article className="statsTile"><span className="muted">Top 1% Finishes</span><strong>{selectedUserStats.lifetime.topOneFinishes}</strong></article>
                    <article className="statsTile"><span className="muted">Top 10% Finishes</span><strong>{selectedUserStats.lifetime.topTenFinishes}</strong></article>
                    <article className="statsTile"><span className="muted">Avg Percentile</span><strong>{selectedUserStats.lifetime.avgPercentile.toFixed(2)}%</strong></article>
                    <article className="statsTile"><span className="muted">Best Percentile</span><strong>{selectedUserStats.lifetime.bestPercentile.toFixed(2)}%</strong></article>
                  </div>

                  <h3>Yearly Stats</h3>
                  {selectedUserStats.byYear.length === 0 ? (
                    <p className="muted">No yearly stats yet.</p>
                  ) : (
                    <div className="tableWrap">
                      <table>
                        <thead>
                          <tr>
                            <th>Year</th><th>Entered</th><th>Wins</th><th>Top 1%</th><th>Top 10%</th><th>Avg Percentile</th><th>Best Percentile</th>
                          </tr>
                        </thead>
                        <tbody>
                          {selectedUserStats.byYear.map((row) => (
                            <tr key={row.year}>
                              <td>{row.year}</td><td>{row.contestsEntered}</td><td>{row.contestsWon}</td><td>{row.topOneFinishes}</td><td>{row.topTenFinishes}</td><td>{row.avgPercentile.toFixed(2)}%</td><td>{row.bestPercentile.toFixed(2)}%</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  <h3>Streak for the Peak</h3>
                  {selectedUserStats.streakLifetime.contestsEntered === 0 ? (
                    <p className="muted">No Streak for the Peak contests entered yet.</p>
                  ) : (
                    <>
                      <div className="statsGrid">
                        <article className="statsTile"><span className="muted">Longest Streak</span><strong>{selectedUserStats.streakLifetime.longestStreak}</strong></article>
                        <article className="statsTile"><span className="muted">Record</span><strong>{selectedUserStats.streakLifetime.wins}-{selectedUserStats.streakLifetime.losses}</strong></article>
                      </div>

                      <details className="collapsibleCard">
                        <summary><h4>Record by Sport</h4></summary>
                        {selectedUserStats.streakBySport.length === 0 ? (
                          <p className="muted">No graded picks yet.</p>
                        ) : (
                          <ul className="list">
                            {selectedUserStats.streakBySport.map((row) => (
                              <li key={row.sport}>
                                <strong>{row.sport}</strong>
                                <span>{row.wins}-{row.losses}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </details>
                    </>
                  )}

                  <details className="collapsibleCard">
                    <summary><h3>Recent Contests</h3></summary>
                    {selectedUserStats.recentContests.length === 0 ? (
                      <p className="muted">No contest history yet.</p>
                    ) : (
                      <div className="tableWrap">
                        <table>
                          <thead>
                            <tr>
                              <th>Contest</th><th>Date</th><th>Status</th><th>Rank</th><th>Percentile</th><th>Points</th>
                            </tr>
                          </thead>
                          <tbody>
                            {selectedUserStats.recentContests.map((row) => (
                              <tr key={row.contestId}>
                                <td>{row.contestName}</td><td>{fmtDate(row.startsAt)}</td><td>{row.contestStatus}</td><td>{row.rank} of {row.totalEntries}</td><td>{row.percentile.toFixed(2)}%</td><td>{row.contestType === 'STREAK' ? `${row.finishScore} streak` : row.totalPoints}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </details>
                </>
              ) : null}
            </section>
                    ) : activeTopPage === 'leaderboards' ? (
            <section className="card lift" id="leaderboards-page">
              <h2>Contest Leaderboards</h2>
              <p className="muted">Rankings for all contests, past and present.</p>
              <div className="leaderboardFilters">
                <label className="fieldLabel leaderboardContestFilter">
                  Contest
                  <select value={selectedLeaderboardContestId} onChange={(e) => setSelectedLeaderboardContestId(e.target.value)}>
                    {selectedLeaderboardContestId === '' ? <option value="">No contests match</option> : null}
                    <option value={LEADERBOARD_TOP_ONE_OPTION}>Top 1% Finishes (All Contests)</option>
                    {filteredLeaderboardContests.map((contest) => (<option key={contest.id} value={contest.id}>{contest.name}</option>))}
                  </select>
                </label>
                <label className="fieldLabel">
                  Sport
                  <select value={leaderboardSportFilter} onChange={(e) => setLeaderboardSportFilter(e.target.value as ContestSportFilter)}>
                    <option value="ALL">All Sports</option><option value="Basketball">Basketball</option><option value="Olympics">Olympics</option><option value="Football">Football</option><option value="Hockey">Hockey</option><option value="Baseball">Baseball</option><option value="Soccer">Soccer</option>
                  </select>
                </label>
                <label className="fieldLabel">
                  Year
                  <select value={leaderboardYearFilter} onChange={(e) => setLeaderboardYearFilter(e.target.value)}>
                    <option value="ALL">All Time</option>
                    {leaderboardYearOptions.map((year) => (<option key={year} value={year}>{year}</option>))}
                  </select>
                </label>
              </div>
              {selectedLeaderboardContestId === '' && contests.length > 0 ? <p className="muted">No contests match those filters. Try another sport or year.</p> : null}
              {selectedLeaderboardContestId === LEADERBOARD_TOP_ONE_OPTION ? (
                <article className="card">
                  <h3>Top 1% Finishes - {leaderboardYearFilter === 'ALL' ? 'All Time' : leaderboardYearFilter}</h3>
                  <p className="muted topOneMinimumNote">
                    <span aria-hidden="true">&#9432;</span> Only finished contests with {MIN_ENTRIES_FOR_TOP_FINISH} or more entries count toward Top 1% and Top 10% Finishes.
                  </p>
                  {isTopOneAggregateLoading ? <p className="muted">Loading Top 1% leaderboard...</p> : null}
                  {!isTopOneAggregateLoading && !topOneAggregateRows.some((row) => row.nationalRank !== null) ? (
                    <p className="muted">No one is ranked {leaderboardYearFilter === 'ALL' ? 'yet' : `for ${leaderboardYearFilter}`} - no finished contest has reached {MIN_ENTRIES_FOR_TOP_FINISH} entries.</p>
                  ) : null}
                  {!isTopOneAggregateLoading && topOneAggregateRows.length > 0 ? (() => {
                    const sortKey = topOneLeaderboardSort.key;
                    const sortDir = topOneLeaderboardSort.dir;
                    const sortedTopOneRows = [...topOneAggregateRows].sort((a, b) => {
                      const av = sortKey === 'topOne' ? a.topOneCount : sortKey === 'topTen' ? a.topTenCount : a.contestsEntered;
                      const bv = sortKey === 'topOne' ? b.topOneCount : sortKey === 'topTen' ? b.topTenCount : b.contestsEntered;
                      return sortDir === 'desc' ? bv - av : av - bv;
                    });
                    const sortArrow = (key: 'topOne' | 'topTen' | 'contestsEntered') => (sortKey === key ? (sortDir === 'desc' ? ' ▼' : ' ▲') : '');
                    // National rank/tier come straight from the API (the
                    // same tie-aware "1, 2, 2, 4" competition ranking,
                    // computed server-side in computeTiers so every surface
                    // - this leaderboard, the Stats page, the public share
                    // card/OG image - agrees on the same number). The sort
                    // buttons above only change which order rows are
                    // browsed in, never the rank shown next to a row.
                    const ownTopOneRow = sortedTopOneRows.find((row) => row.userId === userId) ?? null;
                    const renderTopOneRow = (row: (typeof sortedTopOneRows)[number], isYou: boolean) => {
                      const tier = row.tier ? TIER_INFO[row.tier] : null;
                      return (
                        <li
                          key={`${row.userId}${isYou ? '-you' : ''}`}
                          className={'topOneGlobalRow' + (isYou ? ' isYourEntry' : '') + (row.tier === 'THE_ONE_PERCENT' ? ' profileGoldBorder' : '')}
                        >
                          <span className="leaderboardRank">{row.nationalRank ?? '-'}</span>
                          <div className="leaderboardNameCell">
                            <span>{row.displayName}</span>
                            {tier ? <span className={'tierBadge ' + tier.className}>{tier.emoji} {tier.label}</span> : null}
                            {isYou ? <span className="leaderboardYouTag">You</span> : null}
                            <button type="button" className="secondary miniBtn" onClick={() => void onOpenUserStats(row.userId)}>Stats</button>
                          </div>
                          <span className="topOneGlobalCount">{row.topOneCount}</span>
                          <span className="topOneGlobalCount">{row.topTenCount}</span>
                          <span className="topOneGlobalCount">{row.contestsEntered}</span>
                        </li>
                      );
                    };
                    return (
                      <div className="leaderboardScrollWrap">
                        <div className="leaderboardHeader topOneGlobalHeader">
                          <span>Rank</span>
                          <span>User</span>
                          <button type="button" className="leaderboardSortBtn" onClick={() => toggleTopOneLeaderboardSort('topOne')}>Top 1%{sortArrow('topOne')}</button>
                          <button type="button" className="leaderboardSortBtn" onClick={() => toggleTopOneLeaderboardSort('topTen')}>Top 10%{sortArrow('topTen')}</button>
                          <button type="button" className="leaderboardSortBtn" onClick={() => toggleTopOneLeaderboardSort('contestsEntered')}>Contests{sortArrow('contestsEntered')}</button>
                        </div>
                        {ownTopOneRow ? (
                          <>
                            <div className="leaderboardYourEntryLabel">Your Entry</div>
                            <ol className="list topOneGlobalList leaderboardYourEntryList">
                              {renderTopOneRow(ownTopOneRow, true)}
                            </ol>
                          </>
                        ) : null}
                        <ol className="list topOneGlobalList">
                          {sortedTopOneRows.map((row) => renderTopOneRow(row, row.userId === userId))}
                        </ol>
                      </div>
                    );
                  })() : null}
                </article>
              ) : null}
              {leaderboardContestsToRender.map((contest) => {
                const rows = contestLeaderboards[contest.id] ?? [];
                return (
                  <article className="card lift" key={contest.id}>
                    <div className="row between gap"><h3>{contest.name}</h3><span className="muted">{contest.status}</span></div>
                    {(weeklyWinners[contest.id] ?? []).length > 0 ? (
                      <details className="collapsibleCard weeklyWinners">
                        <summary><h4>{isNflPlayoffContest(contest) ? 'Round Winners' : 'Weekly Winners'}</h4></summary>
                        <div className="tableWrap">
                          <table>
                            <thead>
                              <tr><th>{isNflPlayoffContest(contest) ? 'Round' : 'Week'}</th><th>Winner</th><th>Points</th>{isNflPlayoffContest(contest) ? null : <th>Tiebreaker</th>}</tr>
                            </thead>
                            <tbody>
                              {weeklyWinners[contest.id].map((week) => (
                                <tr key={week.week}>
                                  <td>{nflWeekLabel(week.week)}</td>
                                  <td>
                                    {week.winners.map((winner) => (
                                      <div key={winner.userId}>
                                        <button type="button" className="contestNameLink" onClick={() => void onOpenUserStats(winner.userId)}>{winner.displayName}</button>
                                      </div>
                                    ))}
                                  </td>
                                  <td>{week.winners[0].points}</td>
                                  {isNflPlayoffContest(contest) ? null : (
                                    <td>
                                      {week.decidedByTiebreaker
                                        ? `Guessed ${[...new Set(week.winners.map((winner) => winner.tiebreakerGuess))].join(' and ')}, actual ${week.tiebreakerTotal}`
                                        : '-'}
                                    </td>
                                  )}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </details>
                    ) : null}
                    {rows.length === 0 ? <p className="muted">No entries yet.</p> : contest.type === 'STREAK' ? (() => {
                      const sortKey = streakLeaderboardSort.key;
                      const sortDir = streakLeaderboardSort.dir;
                      const sortedRows = [...rows].sort((a, b) => {
                        const av = sortKey === 'current' ? a.currentStreak ?? 0 : sortKey === 'best' ? a.bestStreak ?? 0 : a.wins ?? 0;
                        const bv = sortKey === 'current' ? b.currentStreak ?? 0 : sortKey === 'best' ? b.bestStreak ?? 0 : b.wins ?? 0;
                        return sortDir === 'desc' ? bv - av : av - bv;
                      });
                      const sortArrow = (key: 'current' | 'best' | 'wins') => (sortKey === key ? (sortDir === 'desc' ? ' ▼' : ' ▲') : '');
                      const ownIndex = sortedRows.findIndex((row) => row.userId === userId);
                      const ownRow = ownIndex >= 0 ? sortedRows[ownIndex] : null;
                      const renderStreakRow = (row: (typeof sortedRows)[number], rank: number, isYou: boolean) => {
                        const isTopOneStreak = isTopOnePercentStreakEntry(rows, row);
                        const isTopOneWins = isTopOnePercentWinsEntry(rows, row);
                        const longestPercentile = streakPercentile(rows, row);
                        const winPercentile = winsPercentile(rows, row);
                        return (
                          <li key={`${contest.id}-${row.userId}${isYou ? '-you' : ''}`} className={'leaderboardRow' + (isYou ? ' isYourEntry' : '')}>
                            <span className="leaderboardRank">{rank}</span>
                            <div className="leaderboardEntryBody">
                              <div className="leaderboardNameCell streakNameCell">
                                <button type="button" className="contestNameLink" onClick={() => onLeaderboardNameClick(contest.id, row.userId)}>{leaderboardDisplayName(row)}</button>
                                {isYou ? <span className="leaderboardYouTag">You</span> : null}
                                {isTopOneStreak ? (
                                  <img
                                    src="/logo-the-1-percent.png"
                                    alt="Top 1%"
                                    title="Top 1% - Longest Streak"
                                    className="leaderboardTopOneLogo"
                                  />
                                ) : null}
                                {isTopOneWins ? (
                                  <img
                                    src="/logo-the-1-percent.png"
                                    alt="Top 1%"
                                    title="Top 1% - Wins"
                                    className="leaderboardTopOneLogo"
                                  />
                                ) : null}
                                <button type="button" className="secondary miniBtn" onClick={() => void onOpenUserStats(row.userId)}>Stats</button>
                              </div>
                              <span className={'leaderboardPickStatus ' + (row.pickStatus === 'REVEALED' ? 'revealed' : row.pickStatus === 'PICK_MADE' ? 'pickMade' : 'noPick')}>
                                {streakPickStatusText(row)}
                              </span>
                              <div className="leaderboardMeta">
                                <span className="leaderboardPercentile">{row.currentStreak ?? 0}</span>
                                <span className="leaderboardPoints">{row.bestStreak ?? 0}</span>
                                <span className="leaderboardStreakPct">{longestPercentile.toFixed(1)}%</span>
                                <span className="leaderboardWins">{(row.wins ?? 0)}-{(row.losses ?? 0)}</span>
                                <span className="leaderboardWinsPct">{winPercentile.toFixed(1)}%</span>
                              </div>
                            </div>
                          </li>
                        );
                      };
                      return (
                      <div className="leaderboardScrollWrap streakScrollWrap">
                        <div className="leaderboardHeader">
                          <span>Rank</span>
                          <span>User</span>
                          <span className="leaderboardHeaderMeta">
                            <button type="button" className="leaderboardSortBtn" onClick={() => toggleStreakLeaderboardSort('current')}>Current{sortArrow('current')}</button>
                            <button type="button" className="leaderboardSortBtn" onClick={() => toggleStreakLeaderboardSort('best')}>Longest{sortArrow('best')}</button>
                            <span className="leaderboardPctHeader">Longest %</span>
                            <button type="button" className="leaderboardSortBtn" onClick={() => toggleStreakLeaderboardSort('wins')}>Record{sortArrow('wins')}</button>
                            <span className="leaderboardPctHeader">Wins %</span>
                          </span>
                        </div>
                        {ownRow ? (
                          <>
                            <div className="leaderboardYourEntryLabel">Your Entry</div>
                            <ol className="list leaderboardList leaderboardYourEntryList">
                              {renderStreakRow(ownRow, ownIndex + 1, true)}
                            </ol>
                          </>
                        ) : null}
                        <ol className="list leaderboardList">
                        {sortedRows.map((row, index) => renderStreakRow(row, index + 1, row.userId === userId))}
                        </ol>
                      </div>
                      );
                    })() : (() => {
                      const showRecord = contest.type !== 'BRACKET_NCAAM';
                      const ownIndex = rows.findIndex((row) => row.userId === userId);
                      const ownRow = ownIndex >= 0 ? rows[ownIndex] : null;
                      const renderPointsRow = (row: (typeof rows)[number], index: number, isYou: boolean) => {
                        const rank = rankFromPoints(rows, index);
                        const percentile = percentileFromRank(rows.length, rank);
                        const isTopOne = isTopOnePercentEntry(rows, row);
                        return (
                            <li key={`${contest.id}-${row.userId}${isYou ? '-you' : ''}`} className={'leaderboardRow' + (isYou ? ' isYourEntry' : '')}>
                              <span className="leaderboardRank">{rank}</span>
                              <div className="leaderboardEntryBody">
                                <div className="leaderboardNameCell">
                                  <button type="button" className="contestNameLink" onClick={() => onLeaderboardNameClick(contest.id, row.userId)}>{leaderboardDisplayName(row)}</button>
                                  {isYou ? <span className="leaderboardYouTag">You</span> : null}
                                  {isTopOne ? (
                                    <img
                                      src="/logo-the-1-percent.png"
                                      alt="Top 1%"
                                      title="Top 1% finish"
                                      className="leaderboardTopOneLogo"
                                    />
                                  ) : null}
                                  <button type="button" className="secondary miniBtn" onClick={() => void onOpenUserStats(row.userId)}>Stats</button>
                                  {row.tiebreakerTotal != null ? <span className="muted">Tiebreaker: {row.tiebreakerGuess ?? 'no answer'}</span> : null}
                                </div>
                                <div className="leaderboardMeta">
                                  {showRecord ? <span className="leaderboardRecord">{row.wins}-{row.losses}</span> : null}
                                  <span className="leaderboardPercentile">{percentile.toFixed(2)}%</span>
                                  <span className="leaderboardPoints">{row.totalPoints} pts</span>
                                </div>
                              </div>
                            </li>
                        );
                      };
                      return (
                      <>
                        {rows[0].tiebreakerTotal != null ? (
                          <p className="muted">Total points in all playoff games: {rows[0].tiebreakerTotal}. Players level on points are ranked by the closest tiebreaker answer.</p>
                        ) : null}
                        <div className="leaderboardScrollWrap">
                        <div className="leaderboardHeader">
                          <span>Rank</span>
                          <span>User</span>
                          <span className="leaderboardHeaderMeta">
                            {showRecord ? <span className="leaderboardRecordHeader">W-L</span> : null}
                            <span>Percentile</span>
                            <span>Points</span>
                          </span>
                        </div>
                        {ownRow ? (
                          <>
                            <div className="leaderboardYourEntryLabel">Your Entry</div>
                            <ol className="list leaderboardList leaderboardYourEntryList">
                              {renderPointsRow(ownRow, ownIndex, true)}
                            </ol>
                          </>
                        ) : null}
                        <ol className="list leaderboardList">
                        {rows.map((row, index) => renderPointsRow(row, index, row.userId === userId))}
                        </ol>
                        </div>
                      </>
                      );
                    })()}
                  </article>
                );
              })}
            </section>
          ) : (
            <>
              {activeTopPage === 'home' && !contestPageId && !authToken ? (
                <section className="card lift heroSection" id="home-hero">
                  <p className="heroEyebrow">ARE YOU IN THE TOP 1%?</p>
                  <h1 className="heroHeadline">Put your sports knowledge to the test.</h1>
                  <p className="heroSubhead">
                    Compete in free sports prediction contests, climb the leaderboards and prove you're better than 99% of fans.
                  </p>
                  <div className="heroActions">
                    <button
                      type="button"
                      className="ctaBtn heroPrimaryBtn"
                      onClick={() => {
                        if (openForPicksContests.length > 0) {
                          openContestPicks(openForPicksContests[0].id);
                        } else {
                          scrollToSection('contests-page');
                        }
                      }}
                    >
                      Play For Free
                    </button>
                    <button type="button" className="secondary heroSecondaryBtn" onClick={() => scrollToSection('contests-page')}>
                      Explore Contests
                    </button>
                  </div>
                  <p className="muted heroFinePrint">No entry fees. No deposits. Just bragging rights.</p>
                </section>
              ) : null}

              {activeTopPage === 'home' && !contestPageId ? (
                <section className="card lift contestsOpenSection" id="contests-page">
                  <h2>{authToken ? 'Open Now' : 'Featured Contests'}</h2>
                  <p className="muted">Pick now before these lock.</p>
                  {openForPicksContests.length === 0 ? (
                    <p className="muted">No contests open for picks right now.</p>
                  ) : (
                    <ul className="list contestCardList">
                      {openForPicksContests.map((contest) => {
                        const contestEntry = entryByContestId.get(contest.id);
                        const hasEntered = !!contestEntry;
                        const isComplete = contestEntry?.isComplete === true;
                        const streakWindowEnd = contest.type === 'STREAK' ? contest.scoringConfig?.streakWindowEnd : null;
                        const timingIso = streakWindowEnd ? streakContestEndIso(streakWindowEnd) : contest.lockAt;
                        const timingVerb = streakWindowEnd || contest.lockMode === 'PER_GAME' ? 'Ends' : 'Locks';
                        const lockCountdown = isNflPlayoffContest(contest) || isContestTimeTbd(contest, timingIso) ? null : countdownWithin24h(timingIso, nowMs);
                        const lockLabel = isNflPlayoffContest(contest) ? 'after the Super Bowl' : timingIso ? contestTimeLabel(contest, timingIso) : null;
                        const nextGameLockIso = contest.nextGameLockAt || (contest.lockMode !== 'PER_GAME' ? contest.startTime || contest.startsAt : null);
                        const action = contestPrimaryAction(contest);
                        const showCurrentStreak = contest.type === 'STREAK' && hasEntered;

                        return (
                          <li key={contest.id} className="contestCard">
                            <div className="contestCardMain">
                              <button type="button" className="contestNameLink" onClick={() => openContestPage(contest.id)}>{contest.name}</button>
                              {nextGameLockIso && !isContestTimeTbd(contest, nextGameLockIso) ? (
                                <span className="contestTimingLine contestCountdownLine">
                                  <span>Next game locks in <LiveCountdown targetIso={nextGameLockIso} /></span>
                                </span>
                              ) : null}
                              <span className="contestMeta">
                                {entryCountLabel(contest)}
                                {lockLabel ? ` · ${timingVerb} ${lockLabel}${lockCountdown ? ` (${lockCountdown})` : ''}` : ''}
                              </span>
                              {showCurrentStreak ? (
                                <span className="contestMeta">Current Streak: {contestEntry?.currentStreak ?? 0}</span>
                              ) : null}
                              {authToken ? (
                                <span className={isComplete ? 'entryBadge entered' : hasEntered ? 'entryBadge incomplete' : 'entryBadge notEntered'}>{isComplete ? 'Entered' : hasEntered ? unfinishedEntryLabel(contest) : 'Not Entered'}</span>
                              ) : null}
                            </div>
                            <button type="button" className="ctaBtn" onClick={() => openContestPage(contest.id)}>{action.label}</button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>
              ) : null}

              {activeTopPage === 'home' && !contestPageId && lockedContests.length > 0 ? (
                <section className="card lift" id="contests-locked-page">
                  <h2>In Progress</h2>
                  <p className="muted">Picks are locked. Follow along on the leaderboard.</p>
                  <ul className="list contestCardList">
                    {lockedContests.map((contest) => {
                      const contestEntry = entryByContestId.get(contest.id);
                      const hasEntered = !!contestEntry;
                      const endCountdown = countdownWithin24h(contest.endAt, nowMs);
                      const endLabel = contest.endAt ? contestTimeLabel(contest, contest.endAt) : null;
                      const action = contestPrimaryAction(contest);

                      return (
                        <li key={contest.id} className="contestCard contestCardCompact">
                          <div className="contestCardMain">
                            <button type="button" className="contestNameLink" onClick={() => openContestPage(contest.id)}>{contest.name}</button>
                            <span className="contestMeta">{contestTypeLabel(contest)} · {contest.status}</span>
                            {endLabel ? <span className="contestTimingLine"><span>Ends {endLabel}{endCountdown ? ` (${endCountdown})` : ''}</span></span> : null}
                            {authToken ? <span className={hasEntered ? 'entryBadge entered' : 'entryBadge notEntered'}>{hasEntered ? 'Entered' : 'Not Entered'}</span> : null}
                          </div>
                          <button type="button" className="secondary" onClick={() => openContestPage(contest.id)}>{action.label}</button>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ) : null}

              {activeTopPage === 'home' && !contestPageId ? (
                <section className="card lift" id="upcoming-contests-page">
                  <h2>Upcoming Contests</h2>
                  {(isContestCreator ? upcomingDraftContests : visibleUpcomingContests).length === 0 ? (
                    <p className="muted">More contests are on the way - check back soon.</p>
                  ) : (
                    <ul className="list">
                      {isContestCreator
                        ? upcomingDraftContests.map((contest) => (
                            <li key={contest.id}>
                              <button type="button" className="contestNameLink" onClick={() => openContestPage(contest.id)}>{contest.name}</button>
                              <span>{contestTypeLabel(contest)} · {contest.goLiveOn ? goLiveLabel(contest.goLiveOn, nowMs) : 'Draft - only you see this until you add a go-live date'}</span>
                            </li>
                          ))
                        : visibleUpcomingContests.map((contest) => (
                            <li key={contest.name}>
                              <strong>{contest.name}</strong>
                              <span>{contestTypeLabel(contest)} · {goLiveLabel(contest.goLiveOn, nowMs)}</span>
                            </li>
                          ))}
                    </ul>
                  )}
                </section>
              ) : null}

              {activeTopPage === 'home' && !contestPageId && !authToken ? (
                <section className="card lift" id="how-it-works-page">
                  <h2>How It Works</h2>
                  <ol className="howItWorksList">
                    <li>
                      <strong>Pick a contest.</strong>
                      <span className="muted">Browse free sports prediction contests across every sport - NFL, NBA, NHL, soccer brackets and more.</span>
                    </li>
                    <li>
                      <strong>Make your picks.</strong>
                      <span className="muted">Call winners, rank your confidence, fill out a bracket, or build a Streak - no account needed to try it out.</span>
                    </li>
                    <li>
                      <strong>Climb the leaderboard.</strong>
                      <span className="muted">See how your picks stack up against everyone else in real time.</span>
                    </li>
                    <li>
                      <strong>Create a free account to go official.</strong>
                      <span className="muted">Save your picks, track your record, join groups, and compete for the Top 1%.</span>
                    </li>
                  </ol>
                </section>
              ) : null}

              {activeTopPage === 'home' && !contestPageId && isContestCreator ? (
                <details className="card lift collapsibleCard" id="create-contest-page">
                  <summary><h2>Create Contest</h2></summary>
                  <form className="stack" onSubmit={onCreateContest}>
                    <input
                      value={newContestName}
                      onChange={(e) => setNewContestName(e.target.value)}
                      placeholder="Contest name (e.g. Streak for the Peak - December 2026)"
                    />
                    <select value={newContestType} onChange={(e) => setNewContestType(e.target.value as typeof newContestType)}>
                      <option value="STREAK">Streak</option>
                      <option value="PICKEM_NFL">NFL Pick'em</option>
                      <option value="PICKEM_NBA">NBA Pick'em</option>
                      <option value="PICKEM_NHL">NHL Pick'em</option>
                      <option value="BRACKET_NCAAM">Bracket</option>
                    </select>
                    {newContestType === 'PICKEM_NFL' ? (
                      <select
                        aria-label="Which NFL games"
                        value={newContestNflPhase}
                        onChange={(e) => setNewContestNflPhase(e.target.value as typeof newContestNflPhase)}
                      >
                        <option value="REGULAR">Regular season (from the start date through Week 18)</option>
                        <option value="POSTSEASON">Playoffs (Wild Card through the Super Bowl)</option>
                      </select>
                    ) : null}
                    <input
                      value={newContestSeason}
                      onChange={(e) => setNewContestSeason(e.target.value)}
                      placeholder="Year it counts toward - the year it ends (e.g. 2027)"
                      inputMode="numeric"
                    />
                    <input
                      type="datetime-local"
                      value={newContestStartsAt}
                      onChange={(e) => setNewContestStartsAt(e.target.value)}
                    />
                    <label className="fieldLabel" htmlFor="new-contest-go-live">Go-live date to show users (optional)</label>
                    <input id="new-contest-go-live" type="date" value={newContestGoLive} onChange={(e) => setNewContestGoLive(e.target.value)} />
                    <button type="submit">Create Contest (Draft)</button>
                  </form>
                </details>
              ) : null}

              {activeTopPage === 'home' && !contestPageId && filteredPriorEntries.length > 0 ? (
                <details className="card lift collapsibleCard" id="prior-contests-page">
                  <summary><h2>Completed</h2></summary>
                  <ul className="list">
                    {filteredPriorEntries.map((entry) => {
                      const contest = contests.find((c) => c.id === entry.contestId);
                      const action = contest ? contestPrimaryAction(contest) : { label: 'View Results' };
                      return (
                        <li key={entry.id}>
                          <strong>{contest?.name ?? entry.contestId}</strong>
                          <span>{contest?.type === 'STREAK' ? `${entry.bestStreak ?? 0} best streak` : `${entry.totalPoints} pts`}</span>
                          <button type="button" className="secondary" onClick={() => openContestPage(entry.contestId)}>{action.label}</button>
                        </li>
                      );
                    })}
                  </ul>
                </details>
              ) : null}

              {showContestTeaser ? (() => {
                if (!selectedContest) return null;
                const lockTarget = selectedContest.lockMode === 'PER_GAME'
                  ? (selectedContest.nextGameLockAt || selectedContest.lockAt)
                  : selectedContest.lockAt;

                return (
                  <section className="card lift contestTeaser" id="contest-teaser">
                    <span className={'statusPill statusPill-' + selectedContest.status.toLowerCase()}>{selectedContest.status}</span>
                    <h2 className="contestTeaserTitle">{selectedContest.name}</h2>
                    <p className="contestTeaserMeta">{entryCountLabel(selectedContest)}</p>
                    {selectedContest.status === 'OPEN' && lockTarget && new Date(lockTarget).getTime() > nowMs ? (
                      <p className="contestTeaserMeta">Locks in <LiveCountdown targetIso={lockTarget} /></p>
                    ) : null}
                    <p className="contestTeaserDescription">
                      {selectedContest.description || `Make your picks in ${contestTypeLabel(selectedContest)} and climb the leaderboard.`}
                    </p>
                    <button type="button" className="ctaBtn contestTeaserCta" onClick={() => setLandingDismissed(true)}>
                      Make Your Picks
                    </button>
                  </section>
                );
              })() : null}

              {arrivedViaSharedLink && sharedPlayerCard ? (() => {
                const card = sharedPlayerCard;
                const tier = card.tier ? TIER_INFO[card.tier] : null;
                return (
                  <section className={'card lift contestTeaser playerCardTeaser' + (card.tier === 'THE_ONE_PERCENT' ? ' profileGoldBorder' : '')} id="player-card-teaser">
                    {tier ? (
                      <span className={'tierBadge ' + tier.className}>{tier.emoji} {tier.label}</span>
                    ) : (
                      <span className="tierBadge tier-unranked">Unranked</span>
                    )}
                    <h2 className="contestTeaserTitle">{card.displayName}</h2>
                    {card.nationalRank ? (
                      <p className="contestTeaserMeta">National Rank #{card.nationalRank} of {card.qualifiedTotal}</p>
                    ) : null}
                    <div className="statsGrid">
                      <article className="statsTile"><span className="muted">Top 1% Finishes</span><strong>{card.topOneCount}</strong></article>
                      <article className="statsTile"><span className="muted">Top 10% Finishes</span><strong>{card.topTenCount}</strong></article>
                      <article className="statsTile"><span className="muted">Contests Entered</span><strong>{card.contestsEntered}</strong></article>
                      <article className="statsTile"><span className="muted">Longest Streak</span><strong>{card.longestStreak}</strong></article>
                    </div>
                    <p className="contestTeaserDescription">Think you can beat {card.displayName}?</p>
                    <button
                      type="button"
                      className="ctaBtn contestTeaserCta"
                      onClick={() => {
                        setArrivedViaSharedLink(false);
                        setSharedPlayerCard(null);
                        setActiveTopPage('home');
                      }}
                    >
                      Play Free
                    </button>
                  </section>
                );
              })() : null}

              {activeTopPage === 'contest' && contestPageId && selectedContest && !showContestTeaser ? (() => {
                const primaryAction = contestPrimaryAction(selectedContest);
                const primaryOnClick = primaryAction.label === 'View Leaderboard'
                  ? () => openContestLeaderboard(selectedContest.id)
                  : () => scrollToSection('contest-workspace');
                const streakWindowEnd = selectedContest.type === 'STREAK' ? selectedContest.scoringConfig?.streakWindowEnd : null;
                const timingIso = streakWindowEnd ? streakContestEndIso(streakWindowEnd) : selectedContest.lockAt;
                const timingVerb = streakWindowEnd || selectedContest.lockMode === 'PER_GAME' ? 'Ends' : 'Locks';
                const lockCountdown = isNflPlayoffContest(selectedContest) || isContestTimeTbd(selectedContest, timingIso) ? null : countdownWithin24h(timingIso, nowMs);
                const lockLabel = isNflPlayoffContest(selectedContest) ? 'after the Super Bowl' : timingIso ? contestTimeLabel(selectedContest, timingIso) : null;
                const nextGameLockIso =
                  selectedContest.nextGameLockAt ||
                  (selectedContest.lockMode !== 'PER_GAME' ? selectedContest.startTime || selectedContest.startsAt : null);

                return (
                  <section className="card lift contestDetailHeader" id="contest-detail">
                    <div className="row between gap contestDetailTop">
                      <div>
                        <span className={'statusPill statusPill-' + selectedContest.status.toLowerCase()}>{selectedContest.status}</span>
                        <h2>{selectedContest.name}</h2>
                        {displayedEntryName ? <p className="entryOwnerLine">{displayedEntryName}'s Entry</p> : null}
                        <p className="muted">{contestTypeLabel(selectedContest)}{lockLabel ? ` · ${timingVerb} ${lockLabel}${lockCountdown ? ` (${lockCountdown})` : ''}` : ''}</p>
                        {nextGameLockIso && !isContestTimeTbd(selectedContest, nextGameLockIso) ? (
                          <p className="firstGameLockLine">Next game locks in <LiveCountdown targetIso={nextGameLockIso} /></p>
                        ) : null}
                      </div>
                      <button type="button" className="secondary" onClick={closeContestPage}>Back to Contests</button>
                    </div>

                    {isNflPickemContest ? (
                      <>
                        <div className="entryStatsBar seasonStatsBar">
                          <div className="entryStat">
                            <span className="entryStatLabel">W-L</span>
                            <span className="entryStatValue">{seasonRecord.wins}-{seasonRecord.losses}</span>
                          </div>
                          <span className="entryStatDivider" aria-hidden="true" />
                          <div className="entryStat">
                            <span className="entryStatLabel">Rank</span>
                            <span className="entryStatValue">{displayedEntryRank ?? '-'}</span>
                          </div>
                          <span className="entryStatDivider" aria-hidden="true" />
                          <div className="entryStat">
                            <span className="entryStatLabel">Pct</span>
                            <span className="entryStatValue">{displayedEntryPercentile !== null ? `${displayedEntryPercentile.toFixed(1)}%` : '-'}</span>
                          </div>
                          <span className="entryStatDivider" aria-hidden="true" />
                          <div className="entryStat">
                            <span className="entryStatLabel">Points</span>
                            <span className="entryStatValue">{displayedEntryPoints}</span>
                          </div>
                        </div>

                        <div className="weekProgressRow">
                          <span className="muted">
                            {activeWeek != null ? nflWeekLabel(activeWeek) : selectedContest.name}
                            {currentWeekPicksMade.total > 0 ? `: ${currentWeekRecord.wins}-${currentWeekRecord.losses}` : ''}
                          </span>
                          {currentWeekPicksMade.total > 0 ? (
                            <span className="muted">{currentWeekPicksMade.made}/{currentWeekPicksMade.total} picks made</span>
                          ) : null}
                        </div>
                        {currentWeekPicksMade.total > 0 ? (
                          <div className="weekProgressBar">
                            <div
                              className="weekProgressFill"
                              style={{ width: `${Math.round((currentWeekPicksMade.made / currentWeekPicksMade.total) * 100)}%` }}
                            />
                          </div>
                        ) : null}

                        {contestWeeks.length > 1 ? (
                          <ScrollingTabRow activeTab={activeWeek}>
                            {contestWeeks.map((week) => (
                              <button
                                key={week}
                                type="button"
                                className={'weekTabBtn ' + (week === activeWeek ? 'active' : '')}
                                onClick={() => setSelectedWeek(week)}
                              >
                                <span>{nflWeekLabel(week)}</span>
                              </button>
                            ))}
                          </ScrollingTabRow>
                        ) : null}
                      </>
                    ) : isStreakContest ? (
                      <div className="entryStatsBar">
                        <div className="entryStat">
                          <span className="entryStatLabel">Current Streak</span>
                          <span className="entryStatValue">{(isViewingContestParticipantEntry ? contestViewEntry?.entry.currentStreak : streakState?.currentStreak) ?? 0}</span>
                        </div>
                        <span className="entryStatDivider" aria-hidden="true" />
                        <div className="entryStat">
                          <span className="entryStatLabel">Best Streak</span>
                          <span className="entryStatValue">{(isViewingContestParticipantEntry ? contestViewEntry?.entry.bestStreak : streakState?.bestStreak) ?? 0}</span>
                        </div>
                        <span className="entryStatDivider" aria-hidden="true" />
                        <div className="entryStat">
                          <span className="entryStatLabel">Wins</span>
                          <span className="entryStatValue">{(isViewingContestParticipantEntry ? contestViewEntry?.entry.wins : streakState?.wins) ?? 0}</span>
                        </div>
                      </div>
                    ) : (
                      <div className="entryStatsBar">
                        <div className="entryStat">
                          <span className="entryStatLabel">Points</span>
                          <span className="entryStatValue">{displayedEntryPoints}</span>
                        </div>
                        <span className="entryStatDivider" aria-hidden="true" />
                        <div className="entryStat">
                          <span className="entryStatLabel">Rank</span>
                          <span className="entryStatValue">{displayedEntryRank ?? '-'}</span>
                        </div>
                        <span className="entryStatDivider" aria-hidden="true" />
                        <div className="entryStat">
                          <span className="entryStatLabel">Percentile</span>
                          <span className="entryStatValue">{displayedEntryPercentile !== null ? `${displayedEntryPercentile.toFixed(2)}%` : '-'}</span>
                        </div>
                      </div>
                    )}

                    <div className="row gap contestDetailActions">
                      <button type="button" className="ctaBtn ctaBtnLarge" onClick={primaryOnClick}>{primaryAction.label}</button>
                      <button type="button" className="secondary" onClick={() => openContestLeaderboard(selectedContest.id)}>Leaderboard</button>
                      <button type="button" className="secondary" onClick={() => setShowMyGroupsPanel((prev) => !prev)}>My Groups</button>
                      <button type="button" className="secondary" onClick={() => openRulesPage(selectedContest.id)}>Rules</button>
                      {selectedContest.slug && selectedContest.status !== 'DRAFT' ? (
                        <button type="button" className="secondary" onClick={() => void onShareContest()}>Share</button>
                      ) : null}
                      {isContestCreator ? (
                        <button
                          type="button"
                          className="secondary"
                          onClick={() => void onSetContestStatus(selectedContest.status === 'DRAFT' ? 'OPEN' : 'DRAFT')}
                        >
                          {selectedContest.status === 'DRAFT' ? 'Publish' : 'Send to Draft'}
                        </button>
                      ) : null}
                    </div>

                    {showMyGroupsPanel ? (() => {
                      const myContestGroups = groups.filter((group) => !!selectedContestId && group.contestId === selectedContestId);
                      return (
                        <section className="card lift" id="my-groups">
                          <h3>My Groups</h3>
                          {myContestGroups.length === 0 ? (
                            <p className="muted">You haven't joined any groups for this contest yet.</p>
                          ) : (
                            <ul className="list myGroupsList">
                              {myContestGroups.map((group) => (
                                <li key={group.id}>
                                  <strong>{group.name}</strong>
                                  <span>{groupSummaryText(group)}</span>
                                  <button type="button" className="secondary" onClick={() => openGroupPage(group.id)}>Open Group</button>
                                </li>
                              ))}
                            </ul>
                          )}
                        </section>
                      );
                    })() : null}
                  </section>
                );
              })() : null}



              {activeTopPage === 'contest' && contestPageId && selectedContest && isContestCreator && !showContestTeaser ? (
                <details className="card lift collapsibleCard adminPanel" id="contest-admin-status">
                  <summary><h3>Admin Tools</h3></summary>
                  <h4 className="adminSubheading">System Status</h4>
                  <div className="adminStatusGrid">
                    <article className="adminStatusItem">
                      <span className="adminStatusLabel">Backend</span>
                      <strong className={backendHealth?.ok ? 'adminStatusOk' : 'adminStatusBad'}>{backendHealth?.ok ? 'Online' : 'Offline'}</strong>
                      <span className="muted">{backendHealth?.service ?? 'Unavailable'}</span>
                    </article>
                    <article className="adminStatusItem">
                      <span className="adminStatusLabel">Database</span>
                      <strong className={databaseHealth?.ok ? 'adminStatusOk' : 'adminStatusBad'}>{databaseHealth?.ok ? 'Connected' : 'Disconnected'}</strong>
                      <span className="muted">{databaseHealth ? databaseHealth.host + ' · ' + databaseHealth.latencyMs + 'ms' : 'Unavailable'}</span>
                    </article>
                    <article className="adminStatusItem">
                      <span className="adminStatusLabel">Last Auto-Grading Run</span>
                      <strong className={workerHealth?.lastError ? 'adminStatusWarn' : 'adminStatusOk'}>{formatStatusTimestamp(workerHealth?.lastCompletedAt)}</strong>
                      <span className="muted">{workerHealth ? 'Synced ' + workerHealth.lastSyncedContests + ' · Graded ' + workerHealth.lastGradedContests + ' · Changed ' + workerHealth.lastChangedEntries : 'Unavailable'}</span>
                    </article>
                  </div>
                  {databaseHealth?.error ? <p className="error">DB: {databaseHealth.error}</p> : null}
                  {workerHealth?.lastError ? <p className="error">Worker: {workerHealth.lastError}</p> : null}
                  {workerHealth?.lastWarnings && workerHealth.lastWarnings.length > 0 ? (
                    <div className="adminWarningList">
                      <p className="muted">Blocked syncs (suspicious game-count growth):</p>
                      {workerHealth.lastWarnings.map((warning, index) => (
                        <p key={index} className="error">{warning}</p>
                      ))}
                    </div>
                  ) : null}

                  <h4 className="adminSubheading">Admin Actions</h4>
                  <div className="grid two">
                    <form className="stack" onSubmit={onCloneContest}>
                      <h4>Clone Contest</h4>
                      <input
                        value={cloneName}
                        onChange={(e) => setCloneName(e.target.value)}
                        placeholder="Cloned contest name"
                      />
                      <input
                        value={cloneSeason}
                        onChange={(e) => setCloneSeason(e.target.value)}
                        placeholder="Season"
                        inputMode="numeric"
                      />
                      <input
                        type="datetime-local"
                        value={cloneStartsAt}
                        onChange={(e) => setCloneStartsAt(e.target.value)}
                      />
                      <label className="row gap">
                        <input
                          type="checkbox"
                          checked={cloneIncludeGames}
                          onChange={(e) => setCloneIncludeGames(e.target.checked)}
                        />
                        <span>Copy games from source contest</span>
                      </label>
                      <button type="submit">Clone Contest</button>
                    </form>

                    {selectedContest.status === 'DRAFT' ? (
                      <form className="stack" onSubmit={onSaveGoLive}>
                        <h4>Go-Live Date</h4>
                        <p className="muted">Lists this draft under Upcoming Contests for everyone, without a link. Leave it empty to keep the draft to yourself. It won't publish by itself - you still press Publish.</p>
                        <input type="date" aria-label="Go-live date" value={goLiveDraft} onChange={(e) => setGoLiveDraft(e.target.value)} />
                        <button type="submit">Save Go-Live Date</button>
                      </form>
                    ) : null}

                    <form className="stack" onSubmit={onSaveContestShare}>
                      <h4>Sharing</h4>
                      <label className="fieldLabel" htmlFor="share-slug-input">URL slug</label>
                      <input
                        id="share-slug-input"
                        value={shareSlugDraft}
                        onChange={(e) => setShareSlugDraft(e.target.value)}
                        placeholder="nfl"
                      />
                      <label className="fieldLabel" htmlFor="share-description-input">Description</label>
                      <textarea
                        id="share-description-input"
                        value={shareDescriptionDraft}
                        onChange={(e) => setShareDescriptionDraft(e.target.value)}
                        placeholder="Pick the winners of this week's games. The most correct predictions wins."
                        rows={3}
                      />
                      <div className="row gap">
                        <input readOnly value={`${window.location.origin}/${shareSlugDraft.trim().toLowerCase() || selectedContest.slug || ''}`} />
                        <button
                          type="button"
                          className="secondary"
                          onClick={() => {
                            const url = `${window.location.origin}/${shareSlugDraft.trim().toLowerCase() || selectedContest.slug || ''}`;
                            void navigator.clipboard.writeText(url);
                            setStatus('Link copied.');
                          }}
                        >
                          Copy Link
                        </button>
                      </div>
                      <button type="submit" disabled={isSavingShare}>{isSavingShare ? 'Saving...' : 'Save Sharing Details'}</button>
                    </form>

                    <div className="stack">
                      <h4>Run Grading Now</h4>
                      <p className="muted">Force a contest regrade immediately using the latest saved game results.</p>
                      <button type="button" onClick={() => void onRunContestGrading()}>Run Grading Now</button>
                    </div>

                    <div className="stack">
                      <h4>Game Results</h4>
                      {games.length > 0 ? (
                        <ol className="list">
                          {games.map((game) => (
                            <li key={game.providerGameId}>
                              <span>{game.awayTeam} @ {game.homeTeam}</span>
                              <span className="muted">{game.status}{game.winner ? `: ${game.winner}` : ''}{game.resultOverridden ? ' · Locked' : ''}</span>
                              <div className="row gap">
                                <button
                                  type="button"
                                  className="secondary miniBtn"
                                  onClick={() => void onQuickOverrideGameWinner(game.providerGameId, game.awayTeam)}
                                >
                                  Set {game.awayTeam}
                                </button>
                                <button
                                  type="button"
                                  className="secondary miniBtn"
                                  onClick={() => void onQuickOverrideGameWinner(game.providerGameId, game.homeTeam)}
                                >
                                  Set {game.homeTeam}
                                </button>
                                <button
                                  type="button"
                                  className="secondary miniBtn"
                                  onClick={() => void onQuickOverrideGameWinner(game.providerGameId, null)}
                                >
                                  Void
                                </button>
                                {game.resultOverridden ? (
                                  <button
                                    type="button"
                                    className="secondary miniBtn"
                                    onClick={() => void onUnlockGameResult(game.providerGameId)}
                                  >
                                    Unlock
                                  </button>
                                ) : null}
                              </div>
                            </li>
                          ))}
                        </ol>
                      ) : null}
                    </div>

                    <form className="stack" onSubmit={onOverrideGameResult}>
                      <h4>Admin Result Override</h4>
                      <select value={overrideProviderGameId} onChange={(e) => setOverrideProviderGameId(e.target.value)}>
                        <option value="">Select game</option>
                        {games.map((game) => (
                          <option key={game.providerGameId} value={game.providerGameId}>
                            {game.providerGameId} - {game.awayTeam} vs {game.homeTeam}
                          </option>
                        ))}
                      </select>
                      <input
                        value={overrideStatus}
                        onChange={(e) => setOverrideStatus(e.target.value)}
                        placeholder="Status (e.g. FINAL)"
                      />
                      <div className="grid two">
                        <input
                          value={overrideAwayScore}
                          onChange={(e) => setOverrideAwayScore(e.target.value)}
                          placeholder="Away score"
                          inputMode="numeric"
                        />
                        <input
                          value={overrideHomeScore}
                          onChange={(e) => setOverrideHomeScore(e.target.value)}
                          placeholder="Home score"
                          inputMode="numeric"
                        />
                      </div>
                      <input
                        value={overrideWinner}
                        onChange={(e) => setOverrideWinner(e.target.value)}
                        placeholder={selectedOverrideGame ? `Winner (${selectedOverrideGame.awayTeam} or ${selectedOverrideGame.homeTeam})` : 'Winner'}
                      />
                      <button type="submit">Save Override</button>
                    </form>

                    {isStreakContest ? (
                      <form className="stack" onSubmit={onCreateStreakProp}>
                        <h4>Add Prop</h4>
                        <select value={newPropGameId} onChange={(e) => setNewPropGameId(e.target.value)} required>
                          <option value="">Select game</option>
                          {games.map((game) => (
                            <option key={game.id} value={game.id}>
                              {game.sport} - {game.awayTeam} @ {game.homeTeam}
                            </option>
                          ))}
                        </select>
                        <select value={newPropType} onChange={(e) => setNewPropType(e.target.value as 'FIRST_TD' | 'PLAYER_STAT_OU')}>
                          <option value="FIRST_TD">First Team to Score a TD</option>
                          <option value="PLAYER_STAT_OU">Player Stat Over/Under</option>
                        </select>
                        <input
                          value={newPropLabel}
                          onChange={(e) => setNewPropLabel(e.target.value)}
                          placeholder={newPropType === 'FIRST_TD' ? 'Label (e.g. First TD Scorer)' : 'Label (e.g. LeBron James - Points)'}
                          required
                        />
                        {newPropType === 'PLAYER_STAT_OU' ? (
                          <>
                            <input
                              value={newPropPlayerName}
                              onChange={(e) => setNewPropPlayerName(e.target.value)}
                              placeholder="Player name (exact ESPN display name, e.g. LeBron James)"
                            />
                            <input
                              value={newPropStatKey}
                              onChange={(e) => setNewPropStatKey(e.target.value)}
                              placeholder="Stat key (e.g. PTS, REB, AST)"
                            />
                            <input
                              value={newPropStatLine}
                              onChange={(e) => setNewPropStatLine(e.target.value)}
                              placeholder="Line (e.g. 19.5)"
                              inputMode="decimal"
                            />
                          </>
                        ) : null}
                        <button type="submit">Add Prop</button>
                        {streakProps.length > 0 ? (
                          <ol className="list">
                            {streakProps.map((prop) => (
                              <li key={prop.id}>
                                <span>{prop.label}</span>
                                <span className="muted">{prop.status}{prop.resultKey ? `: ${prop.resultKey}` : ''}</span>
                                <div className="row gap">
                                  <button
                                    type="button"
                                    className="secondary miniBtn"
                                    onClick={() => void onOverrideStreakPropResult(prop.id, 'OPTION_A')}
                                  >
                                    Set {prop.optionALabel}
                                  </button>
                                  <button
                                    type="button"
                                    className="secondary miniBtn"
                                    onClick={() => void onOverrideStreakPropResult(prop.id, 'OPTION_B')}
                                  >
                                    Set {prop.optionBLabel}
                                  </button>
                                  <button
                                    type="button"
                                    className="secondary miniBtn"
                                    onClick={() => void onOverrideStreakPropResult(prop.id, 'VOID')}
                                  >
                                    Void
                                  </button>
                                </div>
                              </li>
                            ))}
                          </ol>
                        ) : null}
                      </form>
                    ) : null}
                  </div>
                </details>
              ) : null}

              {activeTopPage === 'contest' && contestPageId && selectedContest && !showContestTeaser ? (
                <section className="card lift" id="contest-workspace">
                  <h3>{selectedContest.type === 'BRACKET_NCAAM' ? 'Bracket Workspace' : 'Contest Workspace'}</h3>
                  {!authToken && hasGuestDraftContent(guestDrafts[selectedContestId]) ? (
                    <div className="row gap" style={{ marginBottom: '1rem' }}>
                      <p className="muted" style={{ margin: 0 }}>Your picks are ready!</p>
                      <button
                        type="button"
                        onClick={() => { setAuthMode('register'); setAuthModalContext('guest-submit'); setShowAuthModal(true); }}
                      >
                        Submit Your Picks
                      </button>
                    </div>
                  ) : null}
                  {isGamesLoading ? <p className="muted">Loading contest games...</p> : null}
                  {!isGamesLoading && (isPlayoffContest ? weekGames : games).length === 0 ? <p className="muted">{isPlayoffContest && activeWeek != null ? `${nflWeekLabel(activeWeek)} matchups will appear here as soon as the teams are set.` : 'No games loaded for this contest yet.'}</p> : null}

                  {!isGamesLoading && isMarchMadnessStandardContest ? (
                    <section className="uefaClassicBoard march64Board">
                      <div className="march64Toolbar">
                        <div className="march64ControlGroup">
                          <span className="muted">View</span>
                          <select value={marchRegionView} onChange={(event) => setMarchRegionView(event.target.value as MarchRegionView)}>
                            <option value="WEST">West Region</option>
                            <option value="EAST">East Region</option>
                            <option value="MIDWEST">Midwest Region</option>
                            <option value="SOUTH">South Region</option>
                            <option value="FINAL_FOUR">Final Four</option>
                          </select>
                        </div>
                        <div className="march64ControlGroup">
                          <span className="muted">Zoom</span>
                          {[75, 100, 125].map((zoom) => (
                            <button
                              key={zoom}
                              type="button"
                              className={zoom === marchBracketZoom ? 'secondary miniBtn' : 'miniBtn'}
                              onClick={() => setMarchBracketZoom(zoom)}
                            >
                              {zoom}%
                            </button>
                          ))}
                        </div>
                      </div>
                      <div className="march64Scroller" ref={marchBracketScrollerRef}>
                        <div
                          className={`march64Grid ${marchRegionView === 'FINAL_FOUR' ? 'march64GridFinal' : 'march64GridRegion'}`}
                          style={{ zoom: marchBracketZoom + '%' }}
                        >
                          {marchRoundsForView.map((round, roundIndex) => (
                            <article key={round.key} id={'march-round-' + round.key} className="march64Col">
                              <h4 className="olympicStage march64Stage">{round.label}</h4>
                              {round.rows.map((game, gameIndex) => {
                                const { awayTeam: resolvedAwayTeam, homeTeam: resolvedHomeTeam } = resolvedMarchGameTeams(game);
                                const awayName = formatMarchTeamLabel(game.awayTeam);
                                const homeName = formatMarchTeamLabel(game.homeTeam);
                                const savedWinner = savedBracketBySlot.get(game.providerGameId);
                                const savedRow = savedBracketRowBySlot.get(game.providerGameId);
                                const awayResult =
                                  savedRow?.pickedTeam === resolvedAwayTeam && savedRow.isCorrect !== null
                                    ? savedRow.isCorrect
                                      ? <span className="saveCheck" aria-label="Correct">✓</span>
                                      : <span className="saveMiss" aria-label="Wrong">✕</span>
                                    : null;
                                const homeResult =
                                  savedRow?.pickedTeam === resolvedHomeTeam && savedRow.isCorrect !== null
                                    ? savedRow.isCorrect
                                      ? <span className="saveCheck" aria-label="Correct">✓</span>
                                      : <span className="saveMiss" aria-label="Wrong">✕</span>
                                    : null;
                                const joinClass = roundIndex === marchRoundsForView.length - 1 ? '' : gameIndex % 2 === 0 ? 'marchJoinTop' : 'marchJoinBottom';

                                return (
                                  <article
                                    key={game.id}
                                    className={`pickRow olympicGameCard uefaClassicGame marchGame marchRound-${round.key}`}
                                    data-stage={marchRoundStage(round.key)}
                                    data-game-index={gameIndex}
                                    style={{ gridRow: String(marchGridRowForView(round.key, gameIndex, marchRegionView)) }}
                                  >
                                    <div className="muted olympicMeta">{fmtDateEastern(game.startTime)} ET · {game.providerGameId}</div>
                                    <div className="olympicTeamButtons">
                                      <button
                                        type="button"
                                        className={'teamPickBtn ' + (savedWinner === resolvedAwayTeam ? 'selected' : '')}
                                        onClick={() => onSelectMarchMadnessTeam(game.providerGameId, resolvedAwayTeam)}
                                        disabled={isSavedLoading || isViewingContestParticipantEntry}
                                      >
                                        <span>{awayName}</span>
                                        <span className="pickPct">{pickPercentFor(game.providerGameId, resolvedAwayTeam)}</span>
                                        {awayResult}
                                      </button>
                                      <button
                                        type="button"
                                        className={'teamPickBtn ' + (savedWinner === resolvedHomeTeam ? 'selected' : '')}
                                        onClick={() => onSelectMarchMadnessTeam(game.providerGameId, resolvedHomeTeam)}
                                        disabled={isSavedLoading || isViewingContestParticipantEntry}
                                      >
                                        <span>{homeName}</span>
                                        <span className="pickPct">{pickPercentFor(game.providerGameId, resolvedHomeTeam)}</span>
                                        {homeResult}
                                      </button>
                                    </div>
                                    {joinClass ? <span className={`marchJoin ${joinClass}`} aria-hidden="true" /> : null}
                                  </article>
                                );
                              })}
                            </article>
                          ))}
                        </div>
                      </div>
                    </section>
                  ) : null}

                  {!isGamesLoading && isOlympicBracketContest ? (
                    <section className="olympicBracketBoard">
                      <div className="olympicBracketGrid">
                        {OLYMPIC_STAGE_COLUMNS.map((stageColumn, columnIndex) => (
                          <article key={stageColumn.join('-')} className="olympicColumn" data-stage={columnIndex}>
                            {stageColumn.map((stageName) => (
                              <div key={stageName}>
                                <h4 className={'olympicStage ' + (stageName === 'Bronze medal game' ? 'subStage' : '')}>{stageName}</h4>
                                {olympicGames
                                  .filter((game) => game.stage === stageName)
                                  .map((game, gameIndex) => renderOlympicClassicGame(game, gameIndex))}
                              </div>
                            ))}
                          </article>
                        ))}
                      </div>
                    </section>
                  ) : null}

                  {!isGamesLoading && isUefaBracketContest ? (
                    <section className="uefaIsoBoard">
                      <div className="uefaIsoBracket">
                        <article className="uefaIsoCol" data-stage="r16">
                          <h4 className="olympicStage">Round of 16</h4>
                          {['R16-1', 'R16-2', 'R16-3', 'R16-4', 'R16-5', 'R16-6', 'R16-7', 'R16-8'].flatMap((slot, index) => {
                            const game = getUefaGame(slot);
                            return game ? [renderUefaClassicGame(game, 'r16', index)] : [];
                          })}
                        </article>
                        <article className="uefaIsoCol" data-stage="qf">
                          <h4 className="olympicStage">Quarter-finals</h4>
                          {['QF1', 'QF2', 'QF3', 'QF4'].flatMap((slot, index) => {
                            const game = getUefaGame(slot);
                            return game ? [renderUefaClassicGame(game, 'qf', index)] : [];
                          })}
                        </article>
                        <article className="uefaIsoCol" data-stage="sf">
                          <h4 className="olympicStage">Semi-finals</h4>
                          {['SF1', 'SF2'].flatMap((slot, index) => {
                            const game = getUefaGame(slot);
                            return game ? [renderUefaClassicGame(game, 'sf', index)] : [];
                          })}
                        </article>
                        <article className="uefaIsoCol" data-stage="final">
                          <h4 className="olympicStage">Final</h4>
                          {['FINAL'].flatMap((slot, index) => {
                            const game = getUefaGame(slot);
                            return game ? [renderUefaClassicGame(game, 'final', index)] : [];
                          })}
                        </article>
                      </div>
                    </section>
                  ) : null}

                  {!isGamesLoading && isUefaBracketContest ? (
                    <section className="card uefaTiebreakerCard">
                      <h3>Tiebreaker</h3>
                      <p className="muted">How many combined total goals will be scored in the knockout stage? (15 games)</p>
                      <div className="row gap">
                        <input
                          value={tiebreakerGuess}
                          onChange={(e) => setTiebreakerGuess(e.target.value.replace(/[^0-9]/g, ''))}
                          placeholder="Enter your guess"
                          inputMode="numeric"
                          disabled={isViewingContestParticipantEntry}
                        />
                        {!isViewingContestParticipantEntry ? (
                          <button type="button" onClick={() => void onSaveUefaTiebreaker()}>Save Tiebreaker</button>
                        ) : null}
                      </div>
                    </section>
                  ) : null}

                  {!isGamesLoading && isConferenceChampionsContest ? (
                    <section className="conferenceChampionsBoard">
                      {NCAAB_CONFERENCE_TEAMS.map((conference) => {
                        const selectedTeam = savedBracketBySlot.get(conference.slot) ?? '';
                        const savedRow = savedBracketRowBySlot.get(conference.slot);
                        const resultIcon =
                          savedRow?.isCorrect === null || savedRow?.isCorrect === undefined
                            ? null
                            : savedRow.isCorrect
                              ? <span className="saveCheck" aria-label="Correct">✓</span>
                              : <span className="saveMiss" aria-label="Wrong">✕</span>;

                        return (
                          <article key={conference.slot} className="pickRow conferenceChampionRow">
                            <div className="conferenceHeaderRow">
                              <strong>{conference.conference}</strong>
                              <span className="muted">1 point</span>
                            </div>
                            <div className="conferenceSelectRow">
                              <select
                                value={selectedTeam}
                                onChange={(event) => {
                                  const value = event.target.value;
                                  if (!value) return;
                                  void onSelectConferenceChampion(conference.slot, value);
                                }}
                                disabled={isSavedLoading || isViewingContestParticipantEntry}
                              >
                                <option value="">Select champion...</option>
                                {conference.teams.map((team) => (
                                  <option key={team} value={team}>{team}</option>
                                ))}
                              </select>
                              {resultIcon}
                            </div>
                          </article>
                        );
                      })}
                    </section>
                  ) : null}

                  {!isGamesLoading && isPickemContest ? (
                    <form className={'pickemBoard' + (isNflPickemContest ? ' nflPickemBoard' : '')} onSubmit={onSubmitPicks}>
                      {(isNflPickemContest ? weekGames : games).map((game) => {
                        const savedRow = savedPickRowByGame.get(game.id);
                        const draft = pickDraft[game.id];
                        const selectedWinner = draft?.pickedWinner || savedRow?.pickedWinner || '';
                        const awayResult =
                          savedRow?.pickedWinner === game.awayTeam && savedRow.isCorrect !== null
                            ? savedRow.isCorrect
                              ? <span className="saveCheck" aria-label="Correct">✓</span>
                              : <span className="saveMiss" aria-label="Wrong">✕</span>
                            : null;
                        const homeResult =
                          savedRow?.pickedWinner === game.homeTeam && savedRow.isCorrect !== null
                            ? savedRow.isCorrect
                              ? <span className="saveCheck" aria-label="Correct">✓</span>
                              : <span className="saveMiss" aria-label="Wrong">✕</span>
                            : null;

                        if (isNflPickemContest) {
                          const statusLower = game.status.toLowerCase();
                          const isGraded = Boolean(game.winner) || statusLower.includes('final') || statusLower.includes('complete');
                          const isTie = isGraded && game.winner == null;
                          const isLive = !isGraded && new Date(game.startTime).getTime() <= nowMs;
                          const isLocked = isGraded || isLive;
                          const awayWon = isGraded && game.winner === game.awayTeam;
                          const homeWon = isGraded && game.winner === game.homeTeam;
                          const awayLogo = nflLogoUrl(game.awayTeam);
                          const homeLogo = nflLogoUrl(game.homeTeam);
                          const bannerLabel = isGraded ? 'FINAL' : isLive ? 'LIVE' : gameTimeLabel(game);
                          const bannerClass = isGraded ? 'final' : isLive ? 'live' : 'upcoming';

                          return (
                            <article key={game.id} className="nflPickCard">
                              <div className={'nflPickBanner ' + bannerClass}>{bannerLabel}</div>
                              <div className="nflPickTeams">
                                <button
                                  type="button"
                                  className={
                                    'nflPickTeamTile ' +
                                    (selectedWinner === game.awayTeam ? 'selected ' : '') +
                                    (isGraded && !isTie ? (awayWon ? (selectedWinner === game.awayTeam ? 'winner' : '') : 'loser') : '')
                                  }
                                  onClick={() => isStraightPickemContest ? void onSelectStraightPickemTeam(game, game.awayTeam) : onDraftPickemTeam(game.id, game.awayTeam)}
                                  disabled={isSavedLoading || isViewingContestParticipantEntry || isLocked}
                                >
                                  {awayLogo ? <img className="nflPickTeamLogo" src={awayLogo} alt="" onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} /> : null}
                                  <span className="nflPickTeamName">{game.awayTeam}</span>
                                  <span className="pickPct">{pickPercentFor(game.id, game.awayTeam)}</span>
                                  {awayResult}
                                </button>
                                <span className="nflPickAt">@</span>
                                <button
                                  type="button"
                                  className={
                                    'nflPickTeamTile ' +
                                    (selectedWinner === game.homeTeam ? 'selected ' : '') +
                                    (isGraded && !isTie ? (homeWon ? (selectedWinner === game.homeTeam ? 'winner' : '') : 'loser') : '')
                                  }
                                  onClick={() => isStraightPickemContest ? void onSelectStraightPickemTeam(game, game.homeTeam) : onDraftPickemTeam(game.id, game.homeTeam)}
                                  disabled={isSavedLoading || isViewingContestParticipantEntry || isLocked}
                                >
                                  {homeLogo ? <img className="nflPickTeamLogo" src={homeLogo} alt="" onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} /> : null}
                                  <span className="nflPickTeamName">{game.homeTeam}</span>
                                  <span className="pickPct">{pickPercentFor(game.id, game.homeTeam)}</span>
                                  {homeResult}
                                </button>
                              </div>
                              {game.awayScore !== null && game.homeScore !== null && (isGraded || hasGameActuallyStarted(game.status, game.startTime, nowMs)) ? (
                                <div className="nflPickScoreBar">
                                  <span className="nflScoreValue">{game.awayScore}</span>
                                  <span className="nflScoreSep">-</span>
                                  <span className="nflScoreValue">{game.homeScore}</span>
                                </div>
                              ) : null}
                              {!isStraightPickemContest ? (
                                <label className="confidenceInputRow">
                                  <span className="muted">Confidence points</span>
                                  <input
                                    value={draft?.confidencePoints ?? ''}
                                    onChange={(e) => onDraftConfidence(game.id, e.target.value)}
                                    inputMode="numeric"
                                    placeholder="e.g. 10"
                                    disabled={isViewingContestParticipantEntry}
                                  />
                                </label>
                              ) : null}
                            </article>
                          );
                        }

                        return (
                          <article key={game.id} className="pickRow pickemGameCard">
                            <div className="muted olympicMeta">{fmtDateEastern(game.startTime)} ET · {game.status}</div>
                            <div className="olympicTeamButtons">
                              <button
                                type="button"
                                className={'teamPickBtn ' + (selectedWinner === game.awayTeam ? 'selected' : '')}
                                onClick={() => isStraightPickemContest ? void onSelectStraightPickemTeam(game, game.awayTeam) : onDraftPickemTeam(game.id, game.awayTeam)}
                                disabled={isSavedLoading || isViewingContestParticipantEntry}
                              >
                                <span>{game.awayTeam}</span>
                                <span className="pickPct">{pickPercentFor(game.id, game.awayTeam)}</span>
                                {awayResult}
                              </button>
                              <button
                                type="button"
                                className={'teamPickBtn ' + (selectedWinner === game.homeTeam ? 'selected' : '')}
                                onClick={() => isStraightPickemContest ? void onSelectStraightPickemTeam(game, game.homeTeam) : onDraftPickemTeam(game.id, game.homeTeam)}
                                disabled={isSavedLoading || isViewingContestParticipantEntry}
                              >
                                <span>{game.homeTeam}</span>
                                <span className="pickPct">{pickPercentFor(game.id, game.homeTeam)}</span>
                                {homeResult}
                              </button>
                            </div>
                            {!isStraightPickemContest ? (
                              <label className="confidenceInputRow">
                                <span className="muted">Confidence points</span>
                                <input
                                  value={draft?.confidencePoints ?? ''}
                                  onChange={(e) => onDraftConfidence(game.id, e.target.value)}
                                  inputMode="numeric"
                                  placeholder="e.g. 10"
                                  disabled={isViewingContestParticipantEntry}
                                />
                              </label>
                            ) : null}
                          </article>
                        );
                      })}
                      {!isStraightPickemContest && !isViewingContestParticipantEntry ? (
                        <button type="submit" className="ctaBtn">Submit Picks</button>
                      ) : null}
                    </form>
                  ) : null}

                  {!isGamesLoading && tiebreakerPrompt && !isUefaBracketContest ? (
                    <section className="card tiebreakerCard">
                      <h3>Tiebreaker</h3>
                      <p className="muted">{tiebreakerPrompt}</p>
                      <div className="row gap">
                        <input
                          value={tiebreakerGuess}
                          onChange={(e) => onTiebreakerInput(e.target.value)}
                          placeholder={isTiebreakerLocked ? 'No answer' : 'Enter your answer'}
                          inputMode="numeric"
                          disabled={isViewingContestParticipantEntry || isTiebreakerLocked}
                        />
                      </div>
                      <p className="muted tiebreakerHint">
                        {isTiebreakerLocked
                          ? isOverallTiebreaker ? 'Locked - the first playoff game has started.' : 'Locked - this game has started.'
                          : isOverallTiebreaker
                            ? "Saves automatically as you type. You only answer this once, and it locks when the first playoff game starts. If you tie on points in the final standings, the closest answer ranks higher."
                          : isNflPickemContest
                            ? "Saves automatically as you type. If you tie for the most points this week, the closest answer wins the week."
                            : 'Saves automatically as you type.'}
                      </p>
                    </section>
                  ) : null}

                  {!isGamesLoading && isStreakContest ? (
                    <section className="streakBoard">
                      {isViewingContestParticipantEntry ? (
                        <h4>{contestViewEntry?.entry.displayName}'s Picks</h4>
                      ) : (
                        <p className="muted streakGradingNote">
                          Once a game goes final, please allow a maximum of five minutes for the game to be graded. Thank you for your patience.
                        </p>
                      )}
                      {isStreakLoading ? <p className="muted">Loading your streak...</p> : null}

                      {!isStreakLoading && !isViewingContestParticipantEntry && (streakState?.activePick ?? guestActiveStreakPick) ? (() => {
                        const effectiveActivePick = streakState?.activePick ?? guestActiveStreakPick!;
                        return (
                          <article className="card streakActivePick">
                            <h4>Your Active Pick</h4>
                            {effectiveActivePick.propId ? (
                              <p>
                                <strong>{effectiveActivePick.selectedOptionLabel}</strong> - {effectiveActivePick.propLabel}
                                <br />
                                <span className="muted">{effectiveActivePick.awayTeam} @ {effectiveActivePick.homeTeam}</span>
                              </p>
                            ) : (
                              <p>
                                <strong>{effectiveActivePick.pickedWinner}</strong> to{' '}
                                {effectiveActivePick.sport === 'SOCCER' &&
                                effectiveActivePick.favoriteTeam &&
                                effectiveActivePick.pickedWinner !== effectiveActivePick.favoriteTeam
                                  ? 'win or tie'
                                  : 'win'}{' '}
                                {effectiveActivePick.awayTeam} @ {effectiveActivePick.homeTeam}
                              </p>
                            )}
                            <p className="muted">Starts {fmtDateEastern(effectiveActivePick.startTime)} ET</p>
                            {!authToken ? (
                              <p className="muted">Create an account to lock this pick in - until then, pick another game anytime.</p>
                            ) : hasGameActuallyStarted(effectiveActivePick.gameStatus, effectiveActivePick.startTime, nowMs) ? (
                              <button
                                type="button"
                                className="secondary"
                                onClick={() => void onForfeitStreakPick(effectiveActivePick.id)}
                                disabled={isViewingContestParticipantEntry}
                              >
                                Forfeit Pick
                              </button>
                            ) : (
                              <p className="muted">
                                {new Date(effectiveActivePick.startTime).getTime() <= nowMs
                                  ? "This game is delayed and hasn't started yet - pick another game anytime, no forfeit needed."
                                  : 'Pick another game anytime before this one starts - no forfeit needed.'}
                              </p>
                            )}
                          </article>
                        );
                      })() : null}

                      {!isStreakLoading ? (
                        <>
                          <h4>Pick a Game</h4>
                          {streakDates.length > 1 ? (
                            <ScrollingTabRow activeTab={activeStreakDate}>
                              {streakDates.map((date) => (
                                <button
                                  key={date}
                                  type="button"
                                  className={'weekTabBtn ' + (date === activeStreakDate ? 'active' : '')}
                                  onClick={() => setSelectedStreakDate(date)}
                                >
                                  <span>{easternDateTabLabel(`${date}T12:00:00-05:00`)}</span>
                                </button>
                              ))}
                            </ScrollingTabRow>
                          ) : null}
                          {activeStreakDate && nowMs < Date.parse(streakSlateCutoffIso(activeStreakDate)) ? (
                            <p className="muted streakFinalizeNotice">
                              Games for {easternDateTabLabel(`${activeStreakDate}T12:00:00-05:00`)} finalize in{' '}
                              <LiveCountdown targetIso={streakSlateCutoffIso(activeStreakDate)} /> - no more games or props will be
                              added after that.
                            </p>
                          ) : null}
                          {streakSlateGames.length === 0 ? (
                            <p className="muted">No games for this day.</p>
                          ) : null}
                          {streakSlateGames
                            .map((game) => {
                              const gameProp = streakProps.find((prop) => prop.gameId === game.id);
                              const awayLogo = teamLogoUrlForSport(game.sport, game.awayTeam);
                              const homeLogo = teamLogoUrlForSport(game.sport, game.homeTeam);
                              const activePick = isViewingContestParticipantEntry ? undefined : (streakState?.activePick ?? guestActiveStreakPick ?? undefined);
                              const activePickStarted = activePick ? hasGameActuallyStarted(activePick.gameStatus, activePick.startTime, nowMs) : false;
                              const pickDisabled = isViewingContestParticipantEntry || (Boolean(activePick) && activePickStarted);
                              const isActiveGame = activePick?.gameId === game.id;
                              const hasStarted = new Date(game.startTime).getTime() <= nowMs;
                              const statusLower = game.status.toLowerCase();
                              const isGraded = Boolean(game.winner) || statusLower.includes('final') || statusLower.includes('complete') || statusLower.startsWith('ft');
                              const statusLabel = isGraded ? 'FINAL' : hasStarted ? 'LIVE' : `${fmtDateEastern(game.startTime)} ET`;
                              const myPick = isViewingContestParticipantEntry
                                ? viewedStreakPicksByGame.get(game.id)
                                : streakState?.history.find((pick) => pick.gameId === game.id);
                              const myPickLabel = isViewingContestParticipantEntry
                                ? `${contestViewEntry?.entry.displayName}'s pick`
                                : 'Your pick';
                              const myPickClass =
                                myPick?.status === 'WON'
                                  ? 'myPickCorrect'
                                  : myPick?.status === 'LOST' || myPick?.status === 'FORFEITED'
                                    ? 'myPickWrong'
                                    : '';
                              const underdogTeam =
                                game.sport === 'SOCCER' && game.favoriteTeam
                                  ? game.favoriteTeam === game.homeTeam
                                    ? game.awayTeam
                                    : game.homeTeam
                                  : null;
                              return (
                                <article key={game.id} className={'pickRow pickemGameCard ' + myPickClass}>
                                  <div className="muted olympicMeta">
                                    {game.sport} · {statusLabel}
                                    {hasStarted ? <span className="lockIcon" aria-label="Locked" title="Picks closed">🔒</span> : null}
                                  </div>
                                  <div className="streakGameTitle">{game.awayTeam} vs. {game.homeTeam}</div>
                                  {gameProp ? (
                                    <>
                                      <div className="muted olympicMeta">{gameProp.label}</div>
                                      {hasStarted ? (
                                        <div className="olympicTeamButtons">
                                          <div
                                            className={
                                              'teamPickBtn readOnly ' +
                                              (isActiveGame && activePick?.pickedWinner === gameProp.optionAKey
                                                ? 'selected'
                                                : gameProp.status === 'GRADED' && gameProp.resultKey === gameProp.optionAKey
                                                  ? 'gameWinner'
                                                  : '')
                                            }
                                          >
                                            <span>{gameProp.optionALabel}</span>
                                            <span className="pickPct">{pickPercentFor(game.id, gameProp.optionAKey)}</span>
                                          </div>
                                          <div
                                            className={
                                              'teamPickBtn readOnly ' +
                                              (isActiveGame && activePick?.pickedWinner === gameProp.optionBKey
                                                ? 'selected'
                                                : gameProp.status === 'GRADED' && gameProp.resultKey === gameProp.optionBKey
                                                  ? 'gameWinner'
                                                  : '')
                                            }
                                          >
                                            <span>{gameProp.optionBLabel}</span>
                                            <span className="pickPct">{pickPercentFor(game.id, gameProp.optionBKey)}</span>
                                          </div>
                                          {gameProp.status === 'VOID' ? (
                                            <p className="muted">Voided - this prop couldn't be resolved.</p>
                                          ) : gameProp.status === 'OPEN' ? (
                                            <p className="muted">Pending result</p>
                                          ) : null}
                                          {myPick ? (
                                            <p className={'streakMyPickNote ' + myPickClass}>
                                              {myPickLabel}: {myPick.selectedOptionLabel} - {myPick.status}
                                            </p>
                                          ) : null}
                                          {isActiveGame ? (
                                            <button
                                              type="button"
                                              className="secondary"
                                              onClick={() => void onForfeitStreakPick(activePick!.id)}
                                              disabled={isViewingContestParticipantEntry}
                                            >
                                              Forfeit Pick
                                            </button>
                                          ) : null}
                                        </div>
                                      ) : (
                                        <div className="olympicTeamButtons">
                                          <button
                                            type="button"
                                            className={'teamPickBtn ' + (isActiveGame && activePick?.pickedWinner === gameProp.optionAKey ? 'selected' : '')}
                                            onClick={() => void onCreateStreakPropPick(game, gameProp, gameProp.optionAKey)}
                                            disabled={pickDisabled}
                                          >
                                            <span>{gameProp.optionALabel}</span>
                                            <span className="pickPct">{pickPercentFor(game.id, gameProp.optionAKey)}</span>
                                          </button>
                                          <button
                                            type="button"
                                            className={'teamPickBtn ' + (isActiveGame && activePick?.pickedWinner === gameProp.optionBKey ? 'selected' : '')}
                                            onClick={() => void onCreateStreakPropPick(game, gameProp, gameProp.optionBKey)}
                                            disabled={pickDisabled}
                                          >
                                            <span>{gameProp.optionBLabel}</span>
                                            <span className="pickPct">{pickPercentFor(game.id, gameProp.optionBKey)}</span>
                                          </button>
                                        </div>
                                      )}
                                    </>
                                  ) : hasStarted ? (
                                    <>
                                      <div className="muted olympicMeta">
                                        {underdogTeam && game.favoriteTeam
                                          ? `${underdogTeam} to win or tie or ${game.favoriteTeam} to win`
                                          : 'Who will win this game?'}
                                      </div>
                                      <div className="olympicTeamButtons">
                                        <div
                                          className={
                                            'teamPickBtn readOnly ' +
                                            (isActiveGame && activePick?.pickedWinner === game.awayTeam
                                              ? 'selected'
                                              : isGraded &&
                                                  (game.winner === game.awayTeam || (game.winner == null && underdogTeam === game.awayTeam))
                                                ? 'gameWinner'
                                                : '')
                                          }
                                        >
                                          <span className="streakTeamNameGroup">
                                            {awayLogo ? <img className="nflPickTeamLogo" src={awayLogo} alt="" onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} /> : null}
                                            <span>{game.awayTeam}</span>
                                          </span>
                                          <span className="pickPct">{pickPercentFor(game.id, game.awayTeam)}</span>
                                          {game.awayScore != null && (isGraded || hasGameActuallyStarted(game.status, game.startTime, nowMs)) ? <span className="streakScoreValue">{game.awayScore}</span> : null}
                                        </div>
                                        <div
                                          className={
                                            'teamPickBtn readOnly ' +
                                            (isActiveGame && activePick?.pickedWinner === game.homeTeam
                                              ? 'selected'
                                              : isGraded &&
                                                  (game.winner === game.homeTeam || (game.winner == null && underdogTeam === game.homeTeam))
                                                ? 'gameWinner'
                                                : '')
                                          }
                                        >
                                          <span className="streakTeamNameGroup">
                                            {homeLogo ? <img className="nflPickTeamLogo" src={homeLogo} alt="" onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} /> : null}
                                            <span>{game.homeTeam}</span>
                                          </span>
                                          <span className="pickPct">{pickPercentFor(game.id, game.homeTeam)}</span>
                                          {game.homeScore != null && (isGraded || hasGameActuallyStarted(game.status, game.startTime, nowMs)) ? <span className="streakScoreValue">{game.homeScore}</span> : null}
                                        </div>
                                        {isGraded && game.winner == null && underdogTeam && game.favoriteTeam ? (
                                          <p className="muted">Draw - {underdogTeam} pick wins, {game.favoriteTeam} pick loses.</p>
                                        ) : null}
                                        {myPick ? (
                                          <p className={'streakMyPickNote ' + myPickClass}>
                                            {myPickLabel}: {myPick.pickedWinner} - {myPick.status}
                                          </p>
                                        ) : null}
                                        {isActiveGame ? (
                                          <button
                                            type="button"
                                            className="secondary"
                                            onClick={() => void onForfeitStreakPick(activePick!.id)}
                                            disabled={isViewingContestParticipantEntry}
                                          >
                                            Forfeit Pick
                                          </button>
                                        ) : null}
                                      </div>
                                    </>
                                  ) : (
                                    <>
                                      <div className="muted olympicMeta">
                                        {underdogTeam && game.favoriteTeam
                                          ? `${underdogTeam} to win or tie or ${game.favoriteTeam} to win`
                                          : 'Who will win this game?'}
                                      </div>
                                      <div className="olympicTeamButtons">
                                        <button
                                          type="button"
                                          className={'teamPickBtn ' + (isActiveGame && activePick?.pickedWinner === game.awayTeam ? 'selected' : '')}
                                          onClick={() => void onCreateStreakPick(game, game.awayTeam)}
                                          disabled={pickDisabled}
                                        >
                                          <span className="streakTeamNameGroup">
                                            {awayLogo ? <img className="nflPickTeamLogo" src={awayLogo} alt="" onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} /> : null}
                                            <span>{game.awayTeam}</span>
                                          </span>
                                          <span className="pickPct">{pickPercentFor(game.id, game.awayTeam)}</span>
                                        </button>
                                        <button
                                          type="button"
                                          className={'teamPickBtn ' + (isActiveGame && activePick?.pickedWinner === game.homeTeam ? 'selected' : '')}
                                          onClick={() => void onCreateStreakPick(game, game.homeTeam)}
                                          disabled={pickDisabled}
                                        >
                                          <span className="streakTeamNameGroup">
                                            {homeLogo ? <img className="nflPickTeamLogo" src={homeLogo} alt="" onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} /> : null}
                                            <span>{game.homeTeam}</span>
                                          </span>
                                          <span className="pickPct">{pickPercentFor(game.id, game.homeTeam)}</span>
                                        </button>
                                      </div>
                                    </>
                                  )}
                                </article>
                              );
                            })}
                        </>
                      ) : null}

                      {!isViewingContestParticipantEntry && streakState && streakState.history.length > 0 ? (
                        <details className="collapsibleCard">
                          <summary><h4>Recent Picks</h4></summary>
                          <ol className="list">
                            {streakState.history.map((pick) => (
                              <li key={pick.id}>
                                <span>
                                  {pick.propId
                                    ? `${pick.selectedOptionLabel} - ${pick.propLabel}`
                                    : `${pick.pickedWinner} (${pick.awayTeam} @ ${pick.homeTeam})`}
                                </span>
                                <span className={pick.status === 'WON' ? 'saveCheck' : pick.status === 'LOST' || pick.status === 'FORFEITED' ? 'saveMiss' : 'muted'}>
                                  {pick.status}
                                </span>
                              </li>
                            ))}
                          </ol>
                        </details>
                      ) : null}
                    </section>
                  ) : null}

                  {!isGamesLoading && games.length > 0 && !isMarchMadnessStandardContest && !isOlympicBracketContest && !isUefaBracketContest && !isConferenceChampionsContest && !isPickemContest && !isStreakContest ? (
                    <div className="tableWrap">
                      <table>
                        <thead>
                          <tr>
                            <th>Slot</th>
                            <th>Matchup</th>
                            <th>Start (ET)</th>
                            <th>Status</th>
                          </tr>
                        </thead>
                        <tbody>
                          {games.map((game) => (
                            <tr key={game.id}>
                              <td>{game.providerGameId}</td>
                              <td>{game.awayTeam} vs {game.homeTeam}</td>
                              <td>{gameTimeLabel(game)}</td>
                              <td>{game.status}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : null}
                </section>
              ) : null}

            </>
          )}
        </>

      <footer className="siteFooter">
        <nav className="siteFooterLinks" aria-label="Site information">
          <button type="button" className="contestNameLink" onClick={() => { setActiveTopPage('how-to-play'); setTimeout(() => scrollToSection('how-to-play-page'), 0); }}>
            How to Play
          </button>
          <button type="button" className="contestNameLink" onClick={() => openRulesPage()}>
            Official Contest Rules
          </button>
          <button type="button" className="contestNameLink" onClick={() => { setActiveTopPage('terms'); setTimeout(() => scrollToSection('terms-page'), 0); }}>
            Terms of Service
          </button>
          <button type="button" className="contestNameLink" onClick={() => { setActiveTopPage('privacy'); setTimeout(() => scrollToSection('privacy-page'), 0); }}>
            Privacy Policy
          </button>
          <button type="button" className="contestNameLink" onClick={() => { setActiveTopPage('contact'); setTimeout(() => scrollToSection('contact-page'), 0); }}>
            Contact Us
          </button>
        </nav>
        <p className="siteFooterCopyright muted">&copy; {new Date().getFullYear()} The 1%</p>
      </footer>

      {!showAuthModal && (status || error) ? (
        <footer key={`${statusToken}-${errorToken}`} className="statusBar">
          {status ? <span className="statusMessage">{status}</span> : null}
          {error ? <span className="error statusMessage">{error}</span> : null}
        </footer>
      ) : null}
    </div>
  );
}
