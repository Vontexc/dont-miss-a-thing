import {FreeGame} from "@/entrypoints/types/freeGame.ts";

// A game whose claim can't finish stays unclaimed, so without a limit every
// scheduled run (hourly, at the shortest setting) would open its claim tab
// again. Automatic runs retry a game at most this often; "Claim now" skips it.
export const CLAIM_RETRY_INTERVAL_MS = 24 * 60 * 60 * 1000;

// Game link -> when its claim tab last opened (ISO time).
export type ClaimAttempts = Record<string, string>;

export function excludeRecentlyAttempted(
    games: FreeGame[],
    attempts: Readonly<ClaimAttempts>,
    now: Date,
    intervalMs = CLAIM_RETRY_INTERVAL_MS
): FreeGame[] {
  return games.filter((game) => {
    const last = attempts[game.link];
    return !last || now.getTime() - new Date(last).getTime() >= intervalMs;
  });
}

// Returns a new record: attempted links stamped with `now`, entries for
// games no longer listed dropped so the record can't grow forever.
export function updateClaimAttempts(
    attempts: Readonly<ClaimAttempts>,
    attempted: FreeGame[],
    listed: readonly Pick<FreeGame, "link">[],
    now: Date
): ClaimAttempts {
  const listedLinks = new Set(listed.map((game) => game.link));
  const kept = Object.entries(attempts).filter(([link]) => listedLinks.has(link));
  return {
    ...Object.fromEntries(kept),
    ...Object.fromEntries(attempted.map((game) => [game.link, now.toISOString()])),
  };
}
