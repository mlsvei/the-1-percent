import { config } from '../config.js';
import { getFailingEspnFeeds, type FailingFeed } from '../integrations/espn.js';
import { sendEmail } from './email.js';

// Long enough that a brief ESPN hiccup never sends an email.
const ALERT_AFTER_MS = 20 * 60 * 1000;

const FEED_LABELS: Record<string, string> = {
  'football/nfl': 'NFL',
  'football/college-football': 'College football',
  'basketball/nba': 'NBA',
  'basketball/wnba': 'WNBA',
  'basketball/mens-college-basketball': "Men's college basketball",
  'baseball/mlb': 'MLB',
  'hockey/nhl': 'NHL',
  'soccer/uefa.champions': 'Champions League',
  'soccer/eng.1': 'Premier League',
  'soccer/esp.1': 'La Liga',
  'soccer/ger.1': 'Bundesliga',
  'soccer/usa.1': 'MLS',
  props: 'Player props'
};

const alertedFeeds = new Set<string>();

function labelFor(feed: string): string {
  return FEED_LABELS[feed] ?? feed;
}

function fmtPacific(ms: number): string {
  return new Date(ms).toLocaleString('en-US', { timeZone: 'America/Los_Angeles', dateStyle: 'medium', timeStyle: 'short' }) + ' PT';
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function emailCreators(subject: string, html: string): Promise<void> {
  for (const email of config.creatorEmails) {
    await sendEmail(email, subject, html);
  }
}

function outageEmail(feeds: FailingFeed[]): string {
  const items = feeds
    .map((f) => `<li><strong>${labelFor(f.feed)}</strong>: not working since ${fmtPacific(f.since)}<br><small>${escapeHtml(f.error.slice(0, 200))}</small></li>`)
    .join('');
  return `<p>The 1% can't get scores from ESPN for:</p>
    <ul>${items}</ul>
    <p>Picks are safe and games still lock at their scheduled times, but these scores and results won't update until ESPN is back. The site keeps retrying on its own.</p>
    <p>If a game has ended and players are waiting, you can set the result yourself with Admin Result Override on the contest's page.</p>
    <p>You'll get another email when it's working again.</p>`;
}

// Runs after every score sync. Sends one email when a sport has been failing
// for a while and one when it recovers. A feed counts only if it failed during
// this sync, so an old failure nothing has retried since doesn't alert.
// Production only, so a developer's computer losing its internet never does.
export async function checkScoreFeedAlerts(syncStartedAtMs: number, now = Date.now()): Promise<void> {
  if (config.nodeEnv !== 'production') return;

  const failing = getFailingEspnFeeds();
  const newOutages = failing.filter(
    (f) => !alertedFeeds.has(f.feed) && f.lastFailedAt >= syncStartedAtMs && now - f.since >= ALERT_AFTER_MS
  );
  const failingNames = new Set(failing.map((f) => f.feed));
  const recovered = [...alertedFeeds].filter((feed) => !failingNames.has(feed));

  // Marked only once the email has gone out, so a failed send is retried after
  // the next sync.
  try {
    if (newOutages.length > 0) {
      await emailCreators(`The 1%: scores not updating (${newOutages.map((f) => labelFor(f.feed)).join(', ')})`, outageEmail(newOutages));
      newOutages.forEach((f) => alertedFeeds.add(f.feed));
    }
    if (recovered.length > 0) {
      const names = recovered.map(labelFor).join(', ');
      await emailCreators(`The 1%: scores are updating again (${names})`, `<p>ESPN is working again for: ${names}.</p><p>Scores and results are catching up on their own.</p>`);
      recovered.forEach((feed) => alertedFeeds.delete(feed));
    }
  } catch (error) {
    console.error('[score-feed-alerts] Failed to send email:', error);
  }
}
