import { Platforms } from "@/entrypoints/enums/platforms.ts";

// Where a store's "Log in" link goes. Only a sign-in page: the store's own page
// (or the popup's sign-in recheck) records the state, and nothing is claimed.

// Confirmed live: the plain login page sends an already signed-in user to
// their account page, where no content script runs. Redirected to the store,
// epic.content.ts sees the session and records it (which also lifts the
// background's "signed out" pause on claiming).
export const EPIC_LOGIN_URL = "https://www.epicgames.com/id/login?redirectUrl=https%3A%2F%2Fstore.epicgames.com%2Fde%2F";
export const STEAM_LOGIN_URL = "https://store.steampowered.com/login/";
export const GOG_LOGIN_URL = "https://www.gog.com/de";

export function storeLoginUrl(platform: Platforms): string {
    switch (platform) {
        case Platforms.Epic:
            return EPIC_LOGIN_URL;
        case Platforms.Steam:
            return STEAM_LOGIN_URL;
        case Platforms.GOG:
            return GOG_LOGIN_URL;
    }
}
