export const config = { runtime: 'edge' };

const API_BASE = process.env.API_BASE_URL ?? 'https://api.the1percentpicks.com/api';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export default async function handler(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const slug = url.pathname.split('/').filter(Boolean).pop() ?? '';

  const indexHtml = await fetch(new URL('/index.html', url.origin)).then((r) => r.text());

  let contest: { name: string; description?: string | null } | null = null;
  try {
    const res = await fetch(`${API_BASE}/contests/by-slug/${encodeURIComponent(slug)}`);
    if (res.ok) {
      const data = (await res.json()) as { contest: { name: string; description?: string | null } };
      contest = data.contest;
    }
  } catch {
    // Backend unreachable - fall through and serve the unmodified index.html.
  }

  if (!contest) {
    return new Response(indexHtml, { headers: { 'content-type': 'text/html; charset=utf-8' } });
  }

  const title = `${contest.name} | The 1%`;
  const description = contest.description?.trim() || 'Pick the winners and climb the leaderboard on The 1%.';
  const imageUrl = `${url.origin}/api/og-image/${encodeURIComponent(slug)}`;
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
    .replace(/<title>.*?<\/title>/i, `<title>${escapeHtml(title)}</title>`)
    .replace('</head>', `    ${metaTags}\n  </head>`);

  return new Response(injected, { headers: { 'content-type': 'text/html; charset=utf-8' } });
}
