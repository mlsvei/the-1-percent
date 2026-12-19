import { ImageResponse } from '@vercel/og';

export const config = { runtime: 'edge' };

const API_BASE = process.env.API_BASE_URL ?? 'https://api.the1percentpicks.com/api';

const TIER_DISPLAY: Record<string, { emoji: string; label: string }> = {
  THE_ONE_PERCENT: { emoji: '\u{1F451}', label: 'THE 1%' },
  DIAMOND: { emoji: '\u{1F48E}', label: 'DIAMOND' },
  GOLD: { emoji: '\u{1F947}', label: 'GOLD' },
  SILVER: { emoji: '\u{1F948}', label: 'SILVER' },
  BRONZE: { emoji: '\u{1F949}', label: 'BRONZE' },
  CHALLENGER: { emoji: '', label: 'CHALLENGER' }
};

type PlayerCard = {
  displayName: string;
  tier: string | null;
  nationalRank: number | null;
  qualifiedTotal: number;
  topOneCount: number;
  topTenCount: number;
  contestsEntered: number;
  longestStreak: number;
};

function statTile(label: string, value: number) {
  // satori requires string JSX children - a raw number (even 0) breaks
  // rendering in a way that isn't surfaced as an HTTP error (confirmed via
  // a local @vercel/og repro): the response comes back 200 with an empty
  // body instead.
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '0 28px' }}>
      <div style={{ fontSize: 22, color: '#cbb98a' }}>{label}</div>
      <div style={{ fontSize: 40, fontWeight: 800 }}>{String(value)}</div>
    </div>
  );
}

export default async function handler(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const slug = url.searchParams.get('slug') ?? '';

  let player: PlayerCard | null = null;
  try {
    const res = await fetch(`${API_BASE}/users/by-slug/${encodeURIComponent(slug)}/card`);
    if (res.ok) {
      player = (await res.json()) as PlayerCard;
    }
  } catch {
    // Backend unreachable - render the generic fallback below.
  }

  const name = player?.displayName ?? 'The 1%';
  const tier = player?.tier ? TIER_DISPLAY[player.tier] : null;

  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'linear-gradient(135deg, #14110a, #26200f)',
          color: '#f5e6c4',
          fontFamily: 'sans-serif'
        }}
      >
        {tier ? (
          <div style={{ fontSize: 28, fontWeight: 700, letterSpacing: 4, color: '#e3b23c', marginBottom: 16 }}>
            {`${tier.emoji} ${tier.label}`}
          </div>
        ) : null}
        <div style={{ fontSize: 56, fontWeight: 800, textAlign: 'center', padding: '0 80px', marginBottom: 8 }}>{name}</div>
        {player?.nationalRank ? (
          <div style={{ fontSize: 26, color: '#cbb98a', marginBottom: 32 }}>
            {`National Rank #${player.nationalRank} of ${player.qualifiedTotal}`}
          </div>
        ) : null}
        {player ? (
          <div style={{ display: 'flex', flexDirection: 'row', marginTop: 16 }}>
            {statTile('Top 1%', player.topOneCount)}
            {statTile('Top 10%', player.topTenCount)}
            {statTile('Contests', player.contestsEntered)}
            {statTile('Best Streak', player.longestStreak)}
          </div>
        ) : null}
      </div>
    ),
    { width: 1200, height: 630 }
  );
}
