import type { Contest } from '../api';
import { hasOverallTiebreaker, isNflPlayoffContest, nflWeekLabel } from './format';

export type RulesSection = { title: string; intro?: string; items: string[] };

// Mirrors readBracketRoundPoints in backend/src/services/grading.ts.
const DEFAULT_ROUND_POINTS: Record<string, number> = { 1: 1, 2: 2, 3: 4, 4: 8, 5: 16, 6: 32 };

function points(count: number): string {
  return `${count} point${count === 1 ? '' : 's'}`;
}

function listOf(values: Array<string | number>): string {
  if (values.length < 2) return values.join('');
  return `${values.slice(0, -1).join(', ')} and ${values[values.length - 1]}`;
}

function longDate(dateKey: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'long', day: 'numeric', year: 'numeric' }).format(new Date(`${dateKey}T00:00:00Z`));
}

function pickemRules(contest: Contest): RulesSection[] {
  const config = contest.scoringConfig;
  const isPlayoffs = isNflPlayoffContest(contest);
  const isNfl = contest.type === 'PICKEM_NFL';
  const period = isPlayoffs ? 'round' : isNfl ? 'week' : null;
  const configuredPoints = config?.pickem?.basePoints;
  const basePoints = typeof configuredPoints === 'number' && configuredPoints > 0 ? Math.floor(configuredPoints) : 1;

  const scoring = config?.pickem?.useConfidence
    ? [
        `Give each pick a confidence value from 1 up to the number of games${period ? ` that ${period}` : ''}. Use each number once.`,
        'A correct pick scores the value you gave it. An incorrect pick scores zero.'
      ]
    : [`Each correct pick is worth ${points(basePoints)}. An incorrect pick scores zero.`];
  scoring.push('A pick scores once its game is final. If a game ends in a tie or is canceled, no one scores for it.');

  const sections: RulesSection[] = [
    {
      title: 'Making picks',
      items: [
        isPlayoffs
          ? 'Pick the winner of every playoff game, from Wild Card through the Super Bowl. Each round\'s games are added once the matchups are known.'
          : `Pick the winner of every game${period ? ` each ${period}` : ''}.`,
        contest.lockMode === 'PER_GAME'
          ? 'Each pick locks when its game starts. You can change it until then. A game you don\'t pick scores zero.'
          : 'All picks lock when the contest starts. You can change them until then. A game you don\'t pick scores zero.'
      ]
    },
    { title: 'Scoring', items: scoring }
  ];

  if (hasOverallTiebreaker(contest)) {
    sections.push({
      title: 'Tiebreaker',
      intro: config?.tiebreaker?.prompt,
      items: [
        'There is one tiebreaker for the whole contest. Overtime points count.',
        'Answers lock when the first playoff game starts. Other players can\'t see yours until then.',
        'After the Super Bowl, players with the same number of points are ranked by whose answer is closest, above or below.',
        'A player who didn\'t answer ranks behind tied players who did. Equally close answers share the same place.',
        'The tiebreaker isn\'t used for single rounds, so players who tie for the most points in a round share that win.'
      ]
    });
  } else if (isNfl && !isPlayoffs) {
    const questions = Object.entries(config?.tiebreakers ?? {}).sort(([a], [b]) => Number(a) - Number(b));
    sections.push({
      title: 'Weekly winners',
      items: [
        'Whoever has the most points in a week wins that week.',
        ...(questions.length > 0
          ? [
              'If players tie, the closest answer to that week\'s tiebreaker question wins the week, above or below. If they\'re still tied, they share the win.',
              'Each answer locks when the game it asks about starts.',
              'Tiebreakers only decide weekly winners. They don\'t change the contest standings.'
            ]
          : ['If players tie, they share the win.'])
      ]
    });
    if (questions.length > 0) {
      sections.push({ title: 'Tiebreaker questions', items: questions.map(([week, prompt]) => `${nflWeekLabel(Number(week))}: ${prompt}`) });
    }
  }

  sections.push({
    title: 'Final standings',
    items: [
      hasOverallTiebreaker(contest)
        ? 'The most points when the contest ends wins, with ties settled by the tiebreaker.'
        : 'The most points when the contest ends wins. Players with the same number of points share the same place.'
    ]
  });
  return sections;
}

function bracketRules(contest: Contest): RulesSection[] {
  const configured = Object.entries(contest.scoringConfig?.bracket?.roundPoints ?? {}).filter(([, value]) => value > 0);
  const roundPoints = (configured.length > 0 ? configured : Object.entries(DEFAULT_ROUND_POINTS))
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([, value]) => Math.floor(value));
  const prompt = contest.scoringConfig?.tiebreaker?.prompt;

  return [
    {
      title: 'Making picks',
      items: [
        roundPoints.length === 1 ? 'Pick the winner of every matchup.' : 'Pick the winner of every matchup in every round, through the final.',
        'The whole bracket locks when its first game starts. You can change your picks until then.'
      ]
    },
    {
      title: 'Scoring',
      items: [
        roundPoints.length === 1
          ? `Each correct pick is worth ${points(roundPoints[0])}.`
          : `Each correct pick is worth more in later rounds: ${listOf(roundPoints)} points, from the first round to the last.`,
        'A pick scores once its game is final.'
      ]
    },
    ...(prompt ? [{ title: 'Tiebreaker', intro: prompt, items: ['Answers lock with the bracket, when its first game starts.'] }] : []),
    { title: 'Final standings', items: ['The most points when the contest ends wins.'] }
  ];
}

function streakRules(contest: Contest): RulesSection[] {
  const { streakWindowStart: from, streakWindowEnd: to } = contest.scoringConfig ?? {};
  return [
    {
      title: 'Making picks',
      items: [
        ...(from && to ? [`This contest covers games from ${longDate(from)} through ${longDate(to)}, Eastern time.`] : []),
        'You can have one active pick at a time: either a team to win its game, or over or under on a player\'s stat line.',
        'You can switch your pick for free until its game starts. After that, wait for the result or forfeit it.',
        'Forfeiting resets your current streak to zero, the same as a loss, and lets you make a new pick right away.'
      ]
    },
    {
      title: 'Scoring',
      items: [
        'A correct pick adds one to your current streak. An incorrect pick resets it to zero.',
        'Your best streak is saved separately and never goes down.',
        'If a game ends in a tie, is postponed or canceled, or a player\'s stat never gets a result, the pick doesn\'t count and your streak stays the same.',
        'In soccer games with a favorite, the favorite has to win outright. If the game ends in a draw, picking the underdog counts as correct.'
      ]
    },
    { title: 'Final standings', items: ['The longest best streak when the contest ends wins.'] }
  ];
}

// The rules for one contest, written from its own settings so they always
// match how it's scored. Shared rules live on the Official Contest Rules page.
export function contestRules(contest: Contest): RulesSection[] {
  if (contest.type === 'STREAK') return streakRules(contest);
  if (contest.type === 'BRACKET_NCAAM') return bracketRules(contest);
  return pickemRules(contest);
}
