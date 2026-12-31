// An entry only counts (toward entry totals, ranks and the 100-entry minimum)
// once at least one pick has been made with it. `alias` is the entries table's
// alias in the surrounding query.
export function entryHasPicksSql(alias: string): string {
  return `(exists (select 1 from picks hp where hp.entry_id = ${alias}.id)
        or exists (select 1 from bracket_picks hb where hb.entry_id = ${alias}.id)
        or exists (select 1 from streak_picks hs where hs.entry_id = ${alias}.id))`;
}

const BRACKET_ROUND_BY_SLOT_PREFIX: Array<[RegExp, number]> = [
  // March Madness
  [/^R64-\d+$/, 1],
  [/^R32-\d+$/, 2],
  [/^S16-\d+$/, 3],
  [/^E8-\d+$/, 4],
  [/^F4-\d+$/, 5],
  [/^CHAMP-\d+$/, 6],
  // Conference tournament champions
  [/^CONF_[A-Z0-9]+$/, 1],
  // Champions League and Olympic hockey
  [/^R16-\d+$/, 1],
  [/^QPO\d+$/, 1],
  [/^QF\d+$/, 2],
  [/^SF\d+$/, 3],
  [/^BRONZE$/, 3],
  [/^(FINAL|GOLD)$/, 4]
];

// Which round a bracket game belongs to, which decides what a correct pick is
// worth - so it's worked out here rather than trusted from the browser. Keep
// in sync with the slots in frontend/src/lib/brackets.ts and marchMadness.ts.
export function bracketRoundForSlot(slot: string): number | null {
  return BRACKET_ROUND_BY_SLOT_PREFIX.find(([pattern]) => pattern.test(slot))?.[1] ?? null;
}
