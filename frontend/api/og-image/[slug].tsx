import { ImageResponse } from '@vercel/og';

export const config = { runtime: 'edge' };

const API_BASE = process.env.API_BASE_URL ?? 'https://api.the1percentpicks.com/api';

export default async function handler(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const slug = url.pathname.split('/').filter(Boolean).pop() ?? '';

  let contest: { name: string; entryCount?: number } | null = null;
  try {
    const res = await fetch(`${API_BASE}/contests/by-slug/${encodeURIComponent(slug)}`);
    if (res.ok) {
      const data = (await res.json()) as { contest: { name: string; entryCount?: number } };
      contest = data.contest;
    }
  } catch {
    // Backend unreachable - render the generic fallback below.
  }

  const name = contest?.name ?? 'The 1%';
  const entryCount = contest?.entryCount ?? 0;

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
        <div style={{ fontSize: 28, fontWeight: 700, letterSpacing: 4, color: '#e3b23c', marginBottom: 24 }}>
          THE 1%
        </div>
        <div style={{ fontSize: 56, fontWeight: 800, textAlign: 'center', padding: '0 80px' }}>{name}</div>
        {contest ? (
          <div style={{ fontSize: 28, marginTop: 24, color: '#cbb98a' }}>
            {entryCount} {entryCount === 1 ? 'Entry' : 'Entries'}
          </div>
        ) : null}
      </div>
    ),
    { width: 1200, height: 630 }
  );
}
