export const API_BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? '/api';

// `error` is normally a sentence, but a form check sends its details instead.
type FormProblems = { formErrors?: string[]; fieldErrors?: Record<string, string[]> };

export type ApiError = { error?: string | FormProblems; detail?: string; lockedGameIds?: string[]; missingGameIds?: string[] };

export class ApiRequestError extends Error {
  status: number;
  // Games a picks submission was refused for (already started, or no longer
  // in the contest) - the rest of the picks can be resent without them.
  rejectedGameIds: string[];

  constructor(message: string, status: number, rejectedGameIds: string[] = []) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.rejectedGameIds = rejectedGameIds;
  }
}

function errorMessage(error: ApiError['error'], status: number): string {
  if (typeof error === 'string' && error) return error;
  if (error && typeof error === 'object') {
    const first = [...(error.formErrors ?? []), ...Object.values(error.fieldErrors ?? {}).flat()][0];
    if (first) return first;
  }
  return status >= 500 ? 'Something went wrong on our end. Please try again in a moment.' : 'Something went wrong. Please try again.';
}

// Tracks saves (picks, tiebreakers, ...), so a background score refresh can
// tell when its answer may already be out of date.
let savesInProgress = 0;
let lastSaveAt = 0;

export function savedSince(time: number): boolean {
  return savesInProgress > 0 || lastSaveAt >= time;
}

async function request<T>(path: string, options: RequestInit = {}, authToken?: string): Promise<T> {
  if (!options.method || options.method === 'GET') return send<T>(path, options, authToken);
  savesInProgress += 1;
  try {
    return await send<T>(path, options, authToken);
  } finally {
    savesInProgress -= 1;
    lastSaveAt = Date.now();
  }
}

async function send<T>(path: string, options: RequestInit, authToken?: string): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string> | undefined)
  };

  if (authToken) {
    headers.Authorization = `Bearer ${authToken}`;
  }

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      ...options,
      headers
    });
  } catch {
    throw new Error("Can't reach The 1% right now. Check your internet connection and try again.");
  }

  const text = await response.text();

  let body: unknown = {};
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      // Not from our server, but from something in front of it, e.g. while it
      // restarts.
      throw new Error('The 1% is temporarily unavailable. Please try again in a moment.');
    }
  }

  if (!response.ok) {
    const { error, lockedGameIds = [], missingGameIds = [] } = body as ApiError;
    throw new ApiRequestError(errorMessage(error, response.status), response.status, [...lockedGameIds, ...missingGameIds]);
  }

  return body as T;
}

export type AccountDeletionPreview = {
  groupsToTransfer: { name: string; newOwnerName: string }[];
  groupsToDelete: string[];
};

export type Contest = {
  id: string;
  name: string;
  type: 'PICKEM_NFL' | 'PICKEM_NBA' | 'PICKEM_NHL' | 'BRACKET_NCAAM' | 'STREAK';
  season: number;
  startsAt: string;
  lockMode: 'PER_GAME' | 'FULL_BRACKET' | 'PER_ROUND';
  status: string;
  slug?: string | null;
  description?: string | null;
  goLiveOn?: string | null;
  entryCount?: number;
  startTime?: string;
  lockAt?: string;
  endAt?: string;
  nextGameLockAt?: string | null;
  scoringConfig?: {
    pickem?: { useConfidence?: boolean; basePoints?: number };
    bracket?: { roundPoints?: Record<string, number> };
    tiebreaker?: { prompt?: string };
    tiebreakers?: Record<string, string>;
    nfl?: { fromDate?: string; toDate?: string; phase?: 'REGULAR' | 'POSTSEASON' };
    streakWindowStart?: string;
    streakWindowEnd?: string;
  } | null;
};

// A draft with a planned go-live date, as everyone sees it.
export type UpcomingContest = Pick<Contest, 'name' | 'type'> & { goLiveOn: string };

export type Group = {
  id: string;
  contestId?: string;
  name: string;
  visibility: 'PUBLIC' | 'PRIVATE';
  joinCode: string | null;
  role: string;
  memberCount?: number;
  ownerUserId?: string;
};

export type GroupMember = {
  userId: string;
  displayName: string;
  role: string;
  joinedAt: string;
};

export type RemovedGroupMember = {
  userId: string;
  displayName: string;
  removedAt: string;
};

export type StreakPick = {
  id: string;
  gameId: string;
  pickedWinner: string;
  status: 'ACTIVE' | 'WON' | 'LOST' | 'FORFEITED' | 'VOIDED';
  createdAt: string;
  homeTeam: string;
  awayTeam: string;
  startTime: string;
  gameStatus: string;
  sport: string;
  favoriteTeam: string | null;
  propId?: string | null;
  propLabel?: string | null;
  selectedOptionLabel?: string | null;
};

export type StreakPickState = {
  currentStreak: number;
  bestStreak: number;
  wins: number;
  activePick: StreakPick | null;
  history: StreakPick[];
};

export type StreakProp = {
  id: string;
  gameId: string;
  propType: 'FIRST_TD' | 'PLAYER_STAT_OU';
  label: string;
  optionAKey: string;
  optionALabel: string;
  optionBKey: string;
  optionBLabel: string;
  status: 'OPEN' | 'GRADED' | 'VOID';
  resultKey: string | null;
};

export type GroupPicksGridGame = {
  id: string;
  homeTeam: string;
  awayTeam: string;
  startTime: string;
  status: string;
  week: number | null;
};

export type GroupPicksGridRow = {
  userId: string;
  displayName: string;
  weekPoints: number;
  picks: Record<string, { pickedWinner: string; isCorrect: boolean | null }>;
  tiebreaker: { prompt: string; answer: string; numericGuess: number | null } | null;
};

export type GroupPicksGrid = {
  groupId: string;
  contestId: string;
  week: number | null;
  weeks: number[];
  games: GroupPicksGridGame[];
  rows: GroupPicksGridRow[];
};

export type GroupStreakPicksGridGame = {
  id: string;
  homeTeam: string;
  awayTeam: string;
  startTime: string;
  status: string;
  sport: string;
};

export type GroupStreakPicksGridRow = {
  userId: string;
  displayName: string;
  currentStreak: number;
  bestStreak: number;
  picks: Record<string, { pickedWinner: string; status: string; propLabel: string | null; selectedOptionLabel: string | null }>;
};

export type GroupStreakPicksGrid = {
  groupId: string;
  contestId: string;
  date: string | null;
  dates: string[];
  games: GroupStreakPicksGridGame[];
  rows: GroupStreakPicksGridRow[];
};

export type PublicGroupRow = {
  id: string;
  contestId: string;
  name: string;
  visibility: 'PUBLIC';
  memberCount: number;
  isMember: boolean;
};

export type GroupSearchRow = {
  id: string;
  contestId: string;
  name: string;
  visibility: 'PUBLIC' | 'PRIVATE';
  memberCount: number;
  isMember: boolean;
};

export type Entry = {
  id: string;
  contestId: string;
  userId: string;
  submittedAt: string;
  totalPoints: number;
  currentStreak?: number;
  bestStreak?: number;
  isComplete: boolean;
};

export type Game = {
  id: string;
  providerGameId: string;
  sport: string;
  homeTeam: string;
  awayTeam: string;
  startTime: string;
  status: string;
  homeScore: number | null;
  awayScore: number | null;
  winner: string | null;
  week: number | null;
  favoriteTeam: string | null;
  resultOverridden: boolean;
};

export type CbbSpotMatchGame = {
  rowId: number;
  gameDate: string;
  awayTeam: string;
  homeTeam: string;
  marketSpread: number;
  score: number;
  qualified: boolean;
  factors: Record<string, number>;
  unavailableFactors: string[];
};

export type CbbSpotMatchesResponse = {
  from: string;
  to: string;
  days: number;
  threshold: number;
  weights: Record<string, number>;
  counts: {
    totalUpcoming: number;
    qualified: number;
    historicalFinalsUsed: number;
  };
  games: CbbSpotMatchGame[];
};

export type StreakLeaderboardActivePick = {
  pickedWinner: string;
  homeTeam: string;
  awayTeam: string;
  sport: string;
  favoriteTeam: string | null;
  propLabel: string | null;
  selectedOptionLabel: string | null;
};

export type LeaderboardRow = {
  userId: string;
  displayName: string;
  totalPoints: number;
  // totalPoints with a finished contest's overall tiebreaker applied.
  rankScore?: number;
  tiebreakerGuess?: number | null;
  tiebreakerTotal?: number | null;
  submittedAt: string | null;
  wins: number;
  losses: number;
  currentStreak?: number;
  bestStreak?: number;
  pickStatus?: 'NO_PICK' | 'PICK_MADE' | 'REVEALED';
  activePick?: StreakLeaderboardActivePick | null;
};

export type PickPercentageRow = {
  gameKey: string;
  team: string;
  picks: number;
  totalPicks: number;
  percent: number;
};

export type TierKey = 'THE_ONE_PERCENT' | 'DIAMOND' | 'GOLD' | 'SILVER' | 'BRONZE' | 'CHALLENGER';

export type TopOneAggregateRow = {
  userId: string;
  displayName: string;
  topOneCount: number;
  topTenCount: number;
  contestsEntered: number;
  qualifyingContests: number;
  nationalRank: number | null;
  qualifiedTotal: number;
  tier: TierKey | null;
};

export type PlayerCard = {
  displayName: string;
  tier: TierKey | null;
  nationalRank: number | null;
  qualifiedTotal: number;
  topOneCount: number;
  topTenCount: number;
  contestsEntered: number;
  longestStreak: number;
};

export type ParticipantEntryPickemPick = {
  gameId: string;
  pickedWinner: string;
  confidencePoints: number | null;
  isCorrect: boolean | null;
  pointsAwarded: number;
  homeTeam: string;
  awayTeam: string;
  startTime: string;
  week: number | null;
};

export type ParticipantEntryBracketPick = {
  gameSlot: string;
  pickedTeam: string;
  round: number;
  isCorrect: boolean | null;
  pointsAwarded: number;
};

export type ParticipantEntryStreakPick = {
  gameId: string;
  pickedWinner: string;
  status: string;
  startTime: string;
  homeTeam: string;
  awayTeam: string;
  propLabel: string | null;
  selectedOptionLabel: string | null;
};

export type EntryTiebreaker = {
  week?: number;
  prompt: string;
  answer: string;
  numericGuess: number | null;
};

export type ParticipantContestEntry = {
  contestId: string;
  contestType: Contest['type'];
  entry: {
    id: string;
    contestId: string;
    userId: string;
    displayName: string;
    submittedAt: string;
    totalPoints: number;
    currentStreak?: number;
    bestStreak?: number;
    wins?: number;
  };
  picks: Array<ParticipantEntryPickemPick | ParticipantEntryBracketPick | ParticipantEntryStreakPick>;
  tiebreaker?: EntryTiebreaker | null;
  tiebreakers?: EntryTiebreaker[];
};

export type WeeklyWinnersRow = {
  week: number;
  tiebreakerTotal: number | null;
  decidedByTiebreaker: boolean;
  winners: Array<{ userId: string; displayName: string; points: number; tiebreakerGuess: number | null }>;
};

export type UserStatsYearRow = {
  year: number;
  contestsEntered: number;
  contestsWon: number;
  topOneFinishes: number;
  topTenFinishes: number;
  totalPoints: number;
  avgPercentile: number;
  bestPercentile: number;
};

export type StreakSportRecordRow = {
  sport: string;
  wins: number;
  losses: number;
};

export type UserStatsContestRow = {
  contestId: string;
  contestName: string;
  contestStatus: string;
  contestType: string;
  startsAt: string;
  year: number;
  totalPoints: number;
  finishScore: number;
  rank: number;
  totalEntries: number;
  percentile: number;
  isWin: boolean;
  isTopOne: boolean;
  isTopTen: boolean;
};

export type SystemDbHealth = {
  ok: boolean;
  host: string;
  latencyMs: number;
  mode: string;
  error?: string;
};

export type SystemWorkerHealth = {
  enabled: boolean;
  intervalSeconds: number;
  running: boolean;
  lastStartedAt: string | null;
  lastCompletedAt: string | null;
  lastSucceededAt: string | null;
  lastFailedAt: string | null;
  lastError: string | null;
  lastSyncedContests: number;
  lastGradedContests: number;
  lastChangedEntries: number;
  lastWarnings: string[];
};

export type UserStatsProfile = {
  userId: string;
  displayName: string;
  memberSince: string;
  slug: string;
  nationalRank: number | null;
  qualifiedTotal: number;
  tier: TierKey | null;
  qualifyingContests: number;
  lifetime: {
    contestsEntered: number;
    contestsWon: number;
    topOneFinishes: number;
    topTenFinishes: number;
    totalPoints: number;
    avgPercentile: number;
    bestPercentile: number;
  };
  streakLifetime: {
    contestsEntered: number;
    longestStreak: number;
    wins: number;
    losses: number;
  };
  streakBySport: StreakSportRecordRow[];
  byYear: UserStatsYearRow[];
  recentContests: UserStatsContestRow[];
};

export type AuthUser = {
  id: string;
  email: string;
  displayName: string;
  timezone: string;
  createdAt?: string;
  emailVerified?: boolean;
};

export type AuthResponse = {
  token: string;
  user: AuthUser;
};

export const api = {
  async register(email: string, password: string, displayName: string, timezone = 'America/New_York') {
    return request<AuthResponse>('/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email, password, displayName, timezone })
    });
  },

  async login(email: string, password: string) {
    return request<AuthResponse>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password })
    });
  },

  async me(authToken: string) {
    return request<AuthUser>('/auth/me', {}, authToken);
  },

  async verifyEmail(token: string) {
    return request<{ ok: true }>('/auth/verify-email', { method: 'POST', body: JSON.stringify({ token }) });
  },

  async resendVerification(authToken: string) {
    return request<{ ok: true; emailVerified: boolean }>('/auth/resend-verification', { method: 'POST' }, authToken);
  },

  async forgotPassword(email: string) {
    return request<{ ok: true }>('/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email })
    });
  },

  async resetPassword(token: string, newPassword: string) {
    return request<AuthResponse>('/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ token, newPassword })
    });
  },

  async contests() {
    return request<{ contests: Contest[]; upcoming?: UpcomingContest[] }>('/contests');
  },

  async contestBySlug(slug: string) {
    return request<{ contest: Contest }>(`/contests/by-slug/${encodeURIComponent(slug)}`);
  },

  async userCardBySlug(slug: string) {
    return request<PlayerCard>(`/users/by-slug/${encodeURIComponent(slug)}/card`);
  },

  async updateDisplayName(authToken: string, displayName: string) {
    return request<{ id: string; displayName: string }>(
      '/users/me/display-name',
      { method: 'PATCH', body: JSON.stringify({ displayName }) },
      authToken
    );
  },

  async accountDeletionPreview(authToken: string) {
    return request<AccountDeletionPreview>('/users/me/deletion-preview', {}, authToken);
  },

  async deleteAccount(authToken: string, password: string) {
    return request<{ ok: boolean }>('/users/me/delete', { method: 'POST', body: JSON.stringify({ password }) }, authToken);
  },

  async updateContestShare(authToken: string, contestId: string, updates: { slug?: string; description?: string | null }) {
    return request<{ id: string; slug: string; description: string | null }>(
      `/contests/${contestId}/share`,
      { method: 'PATCH', body: JSON.stringify(updates) },
      authToken
    );
  },

  async setContestGoLive(authToken: string, contestId: string, goLiveOn: string | null) {
    return request<{ id: string; goLiveOn: string | null }>(
      `/contests/${contestId}/go-live`,
      { method: 'PATCH', body: JSON.stringify({ goLiveOn }) },
      authToken
    );
  },

  async adminContests(userId: string) {
    return request<{ contests: Contest[] }>('/contests/admin', {}, userId);
  },

  async cbbUpcomingSpotMatches(params?: { from?: string; days?: number; historyDays?: number }) {
    const qp = new URLSearchParams();
    if (params?.from) qp.set('from', params.from);
    if (typeof params?.days === 'number') qp.set('days', String(params.days));
    if (typeof params?.historyDays === 'number') qp.set('historyDays', String(params.historyDays));
    const suffix = qp.toString() ? `?${qp.toString()}` : '';
    return request<CbbSpotMatchesResponse>(`/cbb/spot-matches/upcoming${suffix}`);
  },

  async createContest(
    userId: string,
    payload: {
      name: string;
      type: 'PICKEM_NFL' | 'PICKEM_NBA' | 'PICKEM_NHL' | 'BRACKET_NCAAM' | 'STREAK';
      season: number;
      startsAt: string;
      lockMode: 'PER_GAME' | 'FULL_BRACKET' | 'PER_ROUND';
      scoringConfig: Record<string, unknown>;
      goLiveOn?: string | null;
      groupIds: string[];
      status?: 'DRAFT' | 'OPEN';
    }
  ) {
    return request<{ id: string; status: string; gamesLoaded?: number }>('/contests', { method: 'POST', body: JSON.stringify(payload) }, userId);
  },
  async cloneContest(
    userId: string,
    contestId: string,
    payload: { name: string; season: number; startsAt: string; includeGames: boolean; status?: 'DRAFT' | 'OPEN' }
  ) {
    return request<{ id: string; status: string }>(
      '/contests/' + contestId + '/clone',
      { method: 'POST', body: JSON.stringify(payload) },
      userId
    );
  },

  async contestGames(contestId: string) {
    return request<{ contestId: string; games: Game[] }>(`/contests/${contestId}/games`);
  },

  async contestPickPercentages(contestId: string) {
    return request<{ contestId: string; type: 'PICKEM_NFL' | 'PICKEM_NBA' | 'PICKEM_NHL' | 'BRACKET_NCAAM' | 'STREAK'; rows: PickPercentageRow[] }>(
      `/contests/${contestId}/pick-percentages`
    );
  },

  async contestLeaderboard(userId: string, contestId: string) {
    return request<{
      contestId: string;
      contestName: string;
      contestStatus: string;
      leaderboard: LeaderboardRow[];
    }>(`/contests/${contestId}/leaderboard`, {}, userId);
  },

  async weeklyWinners(contestId: string) {
    return request<{ contestId: string; weeks: WeeklyWinnersRow[] }>(`/contests/${contestId}/weekly-winners`);
  },

  async topOneLeaderboard(userId: string, year?: string) {
    const query = year ? `?year=${encodeURIComponent(year)}` : '';
    return request<{ leaderboard: TopOneAggregateRow[] }>(`/leaderboards/top-one${query}`, {}, userId);
  },

  async groups(userId: string, contestId?: string) {
    const query = contestId ? `?contestId=${encodeURIComponent(contestId)}` : '';
    return request<{ groups: Group[] }>(`/groups${query}`, {}, userId);
  },

  async publicGroups(userId: string, contestId: string) {
    return request<{ groups: PublicGroupRow[] }>(
      `/groups/public?contestId=${encodeURIComponent(contestId)}`,
      {},
      userId
    );
  },

  async searchGroups(userId: string, contestId: string, q: string) {
    return request<{ groups: GroupSearchRow[] }>(
      `/groups/search?contestId=${encodeURIComponent(contestId)}&q=${encodeURIComponent(q)}`,
      {},
      userId
    );
  },

  async createGroup(userId: string, contestId: string, name: string, visibility: 'PUBLIC' | 'PRIVATE', password?: string) {
    return request<{ id: string; contestId: string; name: string; visibility: 'PUBLIC' | 'PRIVATE' }>(
      '/groups',
      { method: 'POST', body: JSON.stringify({ contestId, name, visibility, password }) },
      userId
    );
  },

  async joinGroup(userId: string, contestId: string, groupId: string) {
    return request(`/groups/${groupId}/join`, { method: 'POST', body: JSON.stringify({ contestId }) }, userId);
  },

  async leaveGroup(userId: string, groupId: string) {
    return request<{ ok: boolean }>(`/groups/${groupId}/leave`, { method: 'POST' }, userId);
  },

  async updateGroup(
    userId: string,
    groupId: string,
    payload: { name: string; visibility: 'PUBLIC' | 'PRIVATE'; password?: string }
  ) {
    return request<{ id: string; name: string; visibility: 'PUBLIC' | 'PRIVATE'; joinCode: string | null }>(
      `/groups/${groupId}`,
      { method: 'PATCH', body: JSON.stringify(payload) },
      userId
    );
  },

  async groupMembers(userId: string, groupId: string) {
    return request<{ members: GroupMember[]; removed: RemovedGroupMember[] }>(`/groups/${groupId}/members`, {}, userId);
  },

  async removeGroupMember(userId: string, groupId: string, memberUserId: string) {
    return request<{ ok: boolean }>(`/groups/${groupId}/members/${memberUserId}`, { method: 'DELETE' }, userId);
  },

  async allowRemovedGroupMember(userId: string, groupId: string, memberUserId: string) {
    return request<{ ok: boolean }>(`/groups/${groupId}/removed/${memberUserId}`, { method: 'DELETE' }, userId);
  },

  async joinPrivateGroup(userId: string, contestId: string, name: string, password: string) {
    return request<{ ok: boolean; contestId: string; groupId: string }>(
      '/groups/private/join',
      { method: 'POST', body: JSON.stringify({ contestId, name, password }) },
      userId
    );
  },

  async groupLeaderboard(userId: string, groupId: string, contestId: string) {
    return request<{ leaderboard: LeaderboardRow[] }>(
      `/groups/${groupId}/leaderboard?contestId=${encodeURIComponent(contestId)}`,
      {},
      userId
    );
  },

  async groupPicksGrid(userId: string, groupId: string, contestId: string, week?: number | null) {
    const weekParam = typeof week === 'number' ? `&week=${encodeURIComponent(String(week))}` : '';
    return request<GroupPicksGrid>(
      `/groups/${groupId}/picks-grid?contestId=${encodeURIComponent(contestId)}${weekParam}`,
      {},
      userId
    );
  },

  async groupStreakPicksGrid(userId: string, groupId: string, contestId: string, date?: string | null) {
    const dateParam = date ? `&date=${encodeURIComponent(date)}` : '';
    return request<GroupStreakPicksGrid>(
      `/groups/${groupId}/picks-grid?contestId=${encodeURIComponent(contestId)}${dateParam}`,
      {},
      userId
    );
  },

  async entriesMe(userId: string) {
    return request<{ entries: Entry[] }>('/entries/me', {}, userId);
  },

  async createEntry(userId: string, contestId: string) {
    return request<Entry>(`/contests/${contestId}/entries`, { method: 'POST', body: JSON.stringify({}) }, userId);
  },

  async submitPicks(
    userId: string,
    contestId: string,
    picks: Array<{ gameId: string; pickedWinner: string; confidencePoints?: number }>
  ) {
    return request(`/contests/${contestId}/picks`, { method: 'POST', body: JSON.stringify({ picks }) }, userId);
  },

  async getPicks(userId: string, contestId: string, entryId: string) {
    return request<{ picks: Array<{ gameId: string; pickedWinner: string; pointsAwarded: number; isCorrect: boolean | null }> }>(
      `/contests/${contestId}/entries/${entryId}/picks`,
      {},
      userId
    );
  },

  async createStreakPick(userId: string, contestId: string, gameId: string, pickedWinner: string) {
    return request<{ id: string; entryId: string; gameId: string; pickedWinner: string; status: string }>(
      `/contests/${contestId}/streak-picks`,
      { method: 'POST', body: JSON.stringify({ gameId, pickedWinner }) },
      userId
    );
  },

  async createStreakPropPick(userId: string, contestId: string, gameId: string, propId: string, optionKey: string) {
    return request<{ id: string; entryId: string; gameId: string; propId: string; pickedWinner: string; status: string }>(
      `/contests/${contestId}/streak-picks`,
      { method: 'POST', body: JSON.stringify({ gameId, propId, optionKey }) },
      userId
    );
  },

  async forfeitStreakPick(userId: string, contestId: string, pickId: string) {
    return request<{ id: string; status: string }>(
      `/contests/${contestId}/streak-picks/${pickId}/forfeit`,
      { method: 'POST' },
      userId
    );
  },

  async getMyStreakPick(userId: string, contestId: string) {
    return request<StreakPickState>(`/contests/${contestId}/streak-picks/me`, {}, userId);
  },

  async streakProps(contestId: string) {
    return request<{ props: StreakProp[] }>(`/contests/${contestId}/streak-props`, {});
  },

  async createStreakProp(
    userId: string,
    contestId: string,
    payload: { gameId: string; propType: 'FIRST_TD' | 'PLAYER_STAT_OU'; label: string; statLine?: number; playerName?: string; statKey?: string }
  ) {
    return request<{ id: string; gameId: string; propType: string; status: string }>(
      `/contests/${contestId}/streak-props`,
      { method: 'POST', body: JSON.stringify(payload) },
      userId
    );
  },

  async overrideStreakPropResult(userId: string, contestId: string, propId: string, result: 'OPTION_A' | 'OPTION_B' | 'VOID') {
    return request<{ ok: boolean }>(
      `/contests/${contestId}/streak-props/${propId}/result`,
      { method: 'PATCH', body: JSON.stringify({ result }) },
      userId
    );
  },

  async submitBracket(
    userId: string,
    contestId: string,
    picks: Array<{ gameSlot: string; pickedTeam: string; round: number }>
  ) {
    return request(`/contests/${contestId}/bracket-picks`, { method: 'POST', body: JSON.stringify({ picks }) }, userId);
  },

  async getBracket(userId: string, contestId: string, entryId: string) {
    return request<{ picks: Array<{ gameSlot: string; pickedTeam: string; pointsAwarded: number; isCorrect: boolean | null }> }>(
      `/contests/${contestId}/entries/${entryId}/bracket-picks`,
      {},
      userId
    );
  },

  async getEntryTiebreaker(userId: string, contestId: string, entryId: string, week = 0) {
    return request<{ tiebreaker: EntryTiebreaker | null }>(
      `/contests/${contestId}/entries/${entryId}/tiebreaker?week=${week}`,
      {},
      userId
    );
  },

  async saveEntryTiebreaker(userId: string, contestId: string, entryId: string, payload: EntryTiebreaker) {
    return request<{ tiebreaker: EntryTiebreaker }>(
      `/contests/${contestId}/entries/${entryId}/tiebreaker`,
      { method: 'POST', body: JSON.stringify({ ...payload, week: payload.week ?? 0 }) },
      userId
    );
  },

  async deleteEntryTiebreaker(userId: string, contestId: string, entryId: string, week = 0) {
    return request<Record<string, never>>(
      `/contests/${contestId}/entries/${entryId}/tiebreaker?week=${week}`,
      { method: 'DELETE' },
      userId
    );
  },

  async setContestStatus(userId: string, contestId: string, status: 'DRAFT' | 'OPEN') {
    return request<{ id: string; status: string }>(
      '/contests/' + contestId + '/status',
      { method: 'PATCH', body: JSON.stringify({ status }) },
      userId
    );
  },

  async overrideGameResult(
    userId: string,
    contestId: string,
    providerGameId: string,
    payload: { status?: string; homeScore?: number | null; awayScore?: number | null; winner?: string | null; unlock?: true }
  ) {
    return request<{ ok: boolean; game: Game }>(
      `/contests/${contestId}/games/${encodeURIComponent(providerGameId)}/result`,
      { method: 'PATCH', body: JSON.stringify(payload) },
      userId
    );
  },

  async runContestGrading(userId: string, contestId: string) {
    return request<{ ok: boolean; contestId: string; changedEntries: number }>(
      `/contests/${contestId}/grade`,
      { method: 'POST' },
      userId
    );
  },

  async contestantEntry(userId: string, contestId: string, targetUserId: string) {
    return request<ParticipantContestEntry>(`/contests/${contestId}/users/${targetUserId}/entry`, {}, userId);
  },

  async backendHealth() {
    return request<{ ok: boolean; service: string }>(`/health`);
  },

  async dbHealth() {
    return request<SystemDbHealth>(`/health/db`);
  },

  async workerHealth() {
    return request<SystemWorkerHealth>(`/health/worker`);
  },

  async userStats(userId: string, targetUserId: string) {
    return request<UserStatsProfile>(`/users/${targetUserId}/stats`, {}, userId);
  }
};
