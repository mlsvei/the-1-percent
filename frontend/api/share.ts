export const config = { runtime: 'edge' };

const API_BASE = process.env.API_BASE_URL ?? 'https://api.the1percentpicks.com/api';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const TIER_LABELS: Record<string, string> = {
  THE_ONE_PERCENT: 'The 1%',
  DIAMOND: 'Diamond',
  GOLD: 'Gold',
  SILVER: 'Silver',
  BRONZE: 'Bronze',
  CHALLENGER: 'Challenger'
};

export default async function handler(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const slug = url.searchParams.get('slug') ?? '';

  const indexHtml = await fetch(new URL('/index.html', url.origin)).then((r) => r.text());

  let contest: { name: string; description?: string | null } | null = null;
  try {
    const res = await fetch(`${API_BASE}/contests/by-slug/${encodeURIComponent(slug)}`);
    if (res.ok) {
      const data = (await res.json()) as { contest: { name: string; description?: string | null } };
      contest = data.contest;
    }
  } catch {
    // Backend unreachable - fall through and try a player slug instead.
  }

  let title: string;
  let description: string;
  let imageUrl: string;

  if (contest) {
    title = `${contest.name} | The 1%`;
    description = contest.description?.trim() || 'Pick the winners and climb the leaderboard on The 1%.';
    imageUrl = `${url.origin}/api/og-image?slug=${encodeURIComponent(slug)}`;
  } else {
    type Player = { displayName: string; tier: string | null; nationalRank: number | null; qualifiedTotal: number; topOneCount: number };
    let player = null as Player | null;
    try {
      const res = await fetch(`${API_BASE}/users/by-slug/${encodeURIComponent(slug)}/card`);
      if (res.ok) {
        player = (await res.json()) as Player;
      }
    } catch {
      // Backend unreachable - fall through and serve the unmodified index.html.
    }

    if (!player) {
      return new Response(indexHtml, { headers: { 'content-type': 'text/html; charset=utf-8' } });
    }

    const tierLabel = player.tier ? TIER_LABELS[player.tier] : 'Challenger';
    title = `${player.displayName} - ${tierLabel} | The 1%`;
    description = player.nationalRank
      ? `National Rank #${player.nationalRank} of ${player.qualifiedTotal} - ${player.topOneCount} Top 1% finishes on The 1%.`
      : `Think you can beat ${player.displayName}? Play free on The 1%.`;
    imageUrl = `${url.origin}/api/player-og-image?slug=${encodeURIComponent(slug)}`;
  }

  const pageUrl = `${url.origin}/${slug}`;

  const metaTags = [
    `<meta name="description" content="${escapeHtml(description)}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:title" content="${escapeHtml(title)}" />`,
    `<meta property="og:description" content="${escapeHtml(description)}" />`,
    `<meta property="og:image" content="${escapeHtml(imageUrl)}" />`,
    `<meta property="og:url" content="${escapeHtml(pageUrl)}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${escapeHtml(title)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(description)}" />`,
    `<meta name="twitter:image" content="${escapeHtml(imageUrl)}" />`
  ].join('\n    ');

  const injected = indexHtml
    // Apps use the first preview they find, so the homepage's has to go.
    .replace(/<!-- preview:start -->[\s\S]*?<!-- preview:end -->/, '')
    .replace(/<title>.*?<\/title>/i, `<title>${escapeHtml(title)}</title>`)
    .replace('</head>', `    ${metaTags}\n  </head>`);

  return new Response(injected, { headers: { 'content-type': 'text/html; charset=utf-8' } });
}
