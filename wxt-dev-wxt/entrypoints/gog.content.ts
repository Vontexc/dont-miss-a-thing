import {oncePerPageRun} from "@/entrypoints/utils/oncePerPageRun.ts";
import {browser} from "wxt/browser";
import {FreeGamesResponse} from "@/entrypoints/types/freeGamesResponse.ts";
import {Platforms} from "@/entrypoints/enums/platforms.ts";
import {setStorageItem} from "@/entrypoints/hooks/useStorage.ts";
import {closeCurrentTab, onClaimMessage} from "@/entrypoints/utils/contentMessaging.ts";
import {recordLoginState} from "@/entrypoints/utils/loginState.ts";
import {claimGiveaway, fetchGiveaway, readGogSession} from "@/entrypoints/utils/gogGiveaway.ts";
import {incrementCounter, waitForPageLoad} from "@/entrypoints/utils/helpers.ts";
import {runtimeContentScriptOptions} from "@/entrypoints/utils/runtimeContentScripts.ts";

const { matches, runAt, allFrames, registration } = runtimeContentScriptOptions('gog');

// Unlike the Epic and Steam scripts this one never touches the page's DOM — GOG
// exposes the giveaway as JSON. It exists purely so the requests run in a
// first-party gog.com context, where the session cookie is guaranteed to be
// attached; the background service worker cannot promise that.
export default defineContentScript({
    matches, runAt, allFrames, registration,
    main(_: any) {
        if (!oncePerPageRun('_myGogContentScriptInjected' as keyof Window)) {
            return;
        }

        void recordGogSession();

        onClaimMessage({getFreeGames: getFreeGamesList, claimGames: claimCurrentGiveaway});

        // The worker's own check may go out without GOG's cookie, so only a
        // gog.com page (where the popup's "Log in" link lands) settles it (#120).
        async function recordGogSession() {
            try {
                await recordLoginState(Platforms.GOG, await readGogSession());
            } catch (error: unknown) {
                console.warn("[gog] couldn't record the sign-in state:", error);
            }
        }

        async function getFreeGamesList() {
            await waitForPageLoad();

            let lookup;
            try {
                lookup = await fetchGiveaway();
            } catch (error: unknown) {
                console.error("[gog] giveaway status lookup failed:", error);
                await closeCurrentTab();
                return;
            }

            // Here a 401 is authoritative: the request went out from gog.com
            // itself, so a rejected session really is a signed-out user.
            await recordLoginState(Platforms.GOG, !lookup.unauthorized);
            // The game comes from the public homepage, so it's listed either
            // way; no giveaway running clears the last one.
            await setStorageItem("gogGames", lookup.game ? [lookup.game] : []);
            if (lookup.unauthorized || !lookup.game || lookup.isClaimed) {
                await closeCurrentTab();
                return;
            }

            const gamesArr = [lookup.game];

            const freeGamesResponse: FreeGamesResponse = {
                freeGames: gamesArr,
                loggedIn: true
            };

            await browser.runtime.sendMessage({
                target: 'background',
                action: 'claimFreeGames',
                data: freeGamesResponse
            });
            // Nothing further needed from this tab — background opens its own
            // claim tab for whatever this reported.
            await closeCurrentTab();
        }

        async function claimCurrentGiveaway() {
            await waitForPageLoad();

            const outcome = await claimGiveaway();
            if (outcome === "unauthorized") {
                await recordLoginState(Platforms.GOG, false);
                await closeCurrentTab();
                return;
            }

            await recordLoginState(Platforms.GOG, true);
            // "already-claimed" is a success for the user but not a new game, so
            // it must not inflate the claimed counter.
            if (outcome === "claimed") await incrementCounter();
            await closeCurrentTab();
        }
    },
});
