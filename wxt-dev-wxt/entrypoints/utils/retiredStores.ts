import { storage } from "#imports";

// What versions with IndieGala and Prime Gaming (and its Microsoft and Legacy
// Games redemptions) stored. Removed once on the update, so nothing of those
// stores lingers in the browser's storage.
export const RETIRED_STORE_KEYS: readonly string[] = [
    "indieGalaCheck", "indieGalaGames", "indieGalaClaimed", "indieGalaClaimAttempts", "indieGalaLoggedIn",
    "indieGalaHealth", "indieGalaClaimHealth", "indieGalaKnownGifts", "indieGalaLastPrize", "indieGalaLastSteamKey",
    "indieGalaWheelCheck", "indieGalaWheelLastCheck", "indieGalaWheelLastPrize",
    "primeGamingCheck", "primeGamingGames", "primeGamingLoggedIn", "primeGamingHasPrime", "primeGamingHealth",
    "primeGamingClaimHealth", "primeGamingLastCheck", "primeGamingClaimAttempts", "primeGamingLegacyEmail",
    "primeGamingRegionCheckedAt", "primeGamingRegionalHost", "primeGamingClaimEpic", "primeGamingClaimGog",
    "primeGamingClaimWindows", "primeGamingClaimLegacy", "primeGamingClaimAmazonGames",
    "pendingRedemptions", "pendingLegacyRedeemSubmissions",
];

export async function removeRetiredStoreData(): Promise<void> {
    await storage.removeItems(RETIRED_STORE_KEYS.map((key) => `local:${key}` as const));
}
