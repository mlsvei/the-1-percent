export const config = { runtime: 'edge' };

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function decodeInvitePayload(encoded: string): { contestId: string; name: string } | null {
  try {
    const padded = encoded.replace(/-/g, '+').replace(/_/g, '/');
    const base64 = padded + '='.repeat((4 - (padded.length % 4)) % 4);
    const json = decodeURIComponent(escape(atob(base64)));
    const data = JSON.parse(json) as { contestId?: unknown; name?: unknown };
    if (typeof data.contestId !== 'string' || typeof data.name !== 'string') return null;
    return { contestId: data.contestId, name: data.name };
  } catch {
    return null;
  }
}

export default async function handler(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const payload = url.searchParams.get('payload') ?? '';

  const indexHtml = await fetch(new URL('/index.html', url.origin)).then((r) => r.text());

  const decoded = decodeInvitePayload(payload);
  if (!decoded) {
    return new Response(indexHtml, { headers: { 'content-type': 'text/html; charset=utf-8' } });
  }

  const title = `Join "${decoded.name}" on The 1%!`;
  const description = "You're invited to a private group - pick winners and compete for Top 1% Finishes.";
  const imageUrl = `${url.origin}/api/group-invite-og-image?name=${encodeURIComponent(decoded.name)}`;
  const pageUrl = `${url.origin}/invite/${encodeURIComponent(payload)}`;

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
