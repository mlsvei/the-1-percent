import { ImageResponse } from '@vercel/og';

export const config = { runtime: 'edge' };

export default async function handler(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const name = url.searchParams.get('name') ?? 'Private Group';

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
        <div style={{ fontSize: 48, fontWeight: 800, textAlign: 'center', padding: '0 80px' }}>{`Join "${name}"`}</div>
        <div style={{ fontSize: 28, marginTop: 24, color: '#cbb98a' }}>You&apos;re invited to a private group</div>
      </div>
    ),
    { width: 1200, height: 630 }
  );
}
