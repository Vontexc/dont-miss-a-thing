import {MessageRequest} from "@/entrypoints/types/messageRequest.ts";
import { removeRetiredStoreData } from "@/entrypoints/utils/retiredStores.ts";
import {getStorageItem, getStorageItems, setStorageItem} from "@/entrypoints/hooks/useStorage.ts";
import {updateStorageItem} from "@/entrypoints/utils/storageQueue.ts";
import {FreeGame} from "@/entrypoints/types/freeGame.ts";
import {readCounter} from "@/entrypoints/utils/helpers.ts";
import {Platforms} from "@/entrypoints/enums/platforms.ts";
import {ClaimFrequency, ClaimFrequencyMinutes} from "@/entrypoints/enums/claimFrequency.ts";
import {
  hasSteamResultList,
  parseSteamFreeGames,
  parseSteamLoginState,
  STEAM_CLAIM_ATTEMPTS_KEY,
  STEAM_GAMES_URL,
} from "@/entrypoints/utils/steamGames.ts";
import {
  addFreeLicenseInMainWorld,
  parseSteamFreeLicenseOutcome,
  SteamFreeLicenseOutcome,
} from "@/entrypoints/utils/steamFreeLicense.ts";
import {isSteamAgeCheckPage, parseSteamAgeCheckOutcome, passAgeCheckInMainWorld, SteamAgeCheckOutcome} from "@/entrypoints/utils/steamAgeCheck.ts";
import {GOG_HOME_URL, fetchGiveaway} from "@/entrypoints/utils/gogGiveaway.ts";

// When getGogGamesList last opened a claim tab, and for which giveaway.
type GogClaimAttempt = { title: string; at: string };
import {markSteamOwned, parseSteamOwnedApps, STEAM_USERDATA_URL} from "@/entrypoints/utils/steamOwnership.ts";
import {ClaimAttempts, excludeRecentlyAttempted, updateClaimAttempts} from "@/entrypoints/utils/claimAttempts.ts";
import {
  LOGIN_STATE_KEYS,
  LoginState,
  recordLoginState,
} from "@/entrypoints/utils/loginState.ts";
import {
  setBadgeBackgroundColor as setActionBadgeBackgroundColor,
  setBadgeText as setActionBadgeText,
} from "@/entrypoints/utils/badge.ts";
import {shouldClaimSteamGame} from "@/entrypoints/utils/steamReviews.ts";
import {browser, type Browser} from "wxt/browser";
import {EpicElement, EpicSearchResponse} from "@/entrypoints/types/epicGame.ts";
import {
  EPIC_API_URL,
  EPIC_CLAIMED_KEY,
  EPIC_UNAVAILABLE_KEY,
  epicProductKey,
  forgetEpicClaimAttempt,
  formatEpicFreeGame,
  mergeEpicGames,
  partitionEpicPromotions,
  pruneProductKeys,
  readProductKeys,
  withEpicClaimStatus,
  withEpicEnglishLocale,
} from "@/entrypoints/utils/epicGames.ts";
import {
  EPIC_EXTRA_TIMEOUT_MS,
  epicExtraSources,
  EpicExtras,
  loadEpicExtraGames,
} from "@/entrypoints/utils/epicExtras.ts";
import {
  ALARM_NAME,
  areDatesDifferent,
  didEnoughTimePass,
  firstClaimTime,
  FIRST_CLAIM_ALARM,
  FIRST_CLAIM_AT_KEY,
  isActive,
  isDailyClaimDue,
  isFirstClaimWaiting,
  nextHourStart,
  OFFLINE_RETRY_ALARM,
  readClaimHour,
} from "@/entrypoints/utils/scheduling.ts";
import {
  enabledStores,
  PLATFORM_ACCESS_TOGGLES,
  PLATFORM_FLAG_KEYS,
  resolveEpicExtras,
  resolvePlatformToggles,
} from "@/entrypoints/utils/platformToggles.ts";
import { CLAIM_PROGRESS_KEY } from "@/entrypoints/utils/claimProgress.ts";
import { LAST_CHECK_AT_KEY } from "@/entrypoints/utils/newGames.ts";
import {
  BADGE_SEEN_COUNTER_KEY,
  claimedSince,
  PROBLEM_BADGE_COLOR,
  RunResult,
  runResultBadge,
  storeNeedsYou,
  waitingGames,
} from "@/entrypoints/utils/runResult.ts";
import {
  AccessGroup,
  hasAccessFor,
  PENDING_ACCESS_REQUEST_KEY,
  readGrantedAccessGroups,
  toggleToCompleteAfterGrant,
  TOGGLES_ENABLED_WITH,
} from "@/entrypoints/utils/optionalAccess.ts";
import {syncRuntimeContentScripts} from "@/entrypoints/utils/runtimeContentScripts.ts";
import {
  assertStoreOk,
  fetchWithRetry,
  SignedOutError,
  StoreChangedError,
} from "@/entrypoints/utils/network.ts";
import {
  activeProblem,
  classifyFailure,
  healthKey,
  parseHealthDetailKey,
  parseHealthNote,
  parseHealthProblem,
  PlatformHealth,
  recordHealthError,
  recordHealthOk,
} from "@/entrypoints/utils/health.ts";
import {logActivity, logError, pageAddress} from "@/entrypoints/utils/activityLog.ts";
import {scrubText} from "@/entrypoints/utils/diagnosticText.ts";
import {t} from "@/entrypoints/utils/i18n.ts";
import {markWhatsNewSeen} from "@/entrypoints/utils/whatsNew.ts";
import {WELCOME_PENDING_KEY, WELCOME_URL} from "@/entrypoints/utils/welcome.ts";
import {withSiteLanguage} from "@/entrypoints/utils/siteLanguage.ts";
import {INSTALLED_ON_KEY, setUninstallPage} from "@/entrypoints/utils/uninstallPage.ts";
import {todayUtc} from "@/entrypoints/utils/lifecycleUrls.ts";
import {
  CLAIM_TAB_SPACING_MS,
  EPIC_CLAIM_TAB_MAX_WAIT_MS,
  pauseWithKeepAlive,
  randomEpicPauseMs,
  waitForTabToClose,
} from "@/entrypoints/utils/claimPacing.ts";
import {
  isListOnly,
  LIST_ONLY_KEY,
  GamePick,
  parseGamePick,
  PICKABLE_GAME_LISTS,
  PickablePlatform,
  pickablePlatforms,
} from "@/entrypoints/utils/listOnly.ts";

// One-off: a run where no store could be reached (offline, e.g. right after
// browser start) is tried again this soon instead of at the next due check.
const OFFLINE_RETRY_MINUTES = 15;
// How long a claim tab may take to load its page before it's given up on,
// so one page that never loads can't stall the rest of a claim run.
const TAB_LOAD_TIMEOUT_MS = 60_000;
const TAB_LOAD_POLL_MS = 100;
const HOURLY_CHECK_MINUTES = 60;
let isChecking = false;

// The first-claim alarm fired while another run was going: ask again shortly.
const FIRST_CLAIM_BUSY_RETRY_MINUTES = 5;
// A first-claim alarm re-created after its time passed fires this soon.
const FIRST_CLAIM_MIN_DELAY_MS = 60_000;

// recheckLogins: when it last ran, and the least time between two rechecks
// (every popup opening asks).
export const LOGIN_RECHECK_AT_KEY = "loginRecheckAt";
export const LOGIN_RECHECK_MIN_GAP_MS = 120_000;

// Distinct from the run result's green (see runResult.ts) so "still working"
// never reads as "done".
const CLAIMING_BADGE_COLOR = "#f0ad4e";
// Each store's list, for the list-only badge's count of games left to claim.
const GAME_LIST_KEYS: Record<Platforms, string> = {
  [Platforms.Epic]: "epicGames",
  [Platforms.Steam]: "steamGames",
  [Platforms.GOG]: "gogGames",
};
// Chains every syncContentScripts call: main() and a permissions event can
// start one at the same moment (a grant wakes the worker), and two overlapping
// syncs would both try to register the same script id.
let contentScriptSync: Promise<void> = Promise.resolve();

// The popup's messages that start claim tabs, a run or a card's pick: answered
// at once (see answerMessage).
const RUN_REQUEST_ACTIONS: ReadonlySet<string> = new Set(["claim", "retryEpicClaim", "claimListedGame"]);

export function isRunRequest(request: MessageRequest): boolean {
  return request?.target === "background" && RUN_REQUEST_ACTIONS.has(String(request.action));
}

// Why claimGames stopped opening claim tabs, for the activity log.
type ClaimStop = "signed out" | "list only";
const CLAIM_STOP_NOTES: Record<ClaimStop, string> = {
  "signed out": "stopped after a claim tab found the account signed out",
  "list only": "stopped because list-only mode was switched on",
};

export const background = {
  // While getFreeGamesList runs, in this worker. "Claim now" and "Try again"
  // wait for it to end rather than start a second run, which would open a
  // second claim tab for every game the first is still claiming. Not the
  // stored isClaiming: a worker stopped mid-run leaves that one set.
  isRunInProgress: false,
  // How many store checks ran this run, and how many couldn't reach their
  // store (see getFreeGamesAndSetOpenedFlag).
  storeChecksThisRun: 0,
  // For the run's line in the activity log (see logActivity): each store's
  // outcome, and how many claim tabs it opened.
  runOutcomes: [] as string[],
  claimTabsThisRun: 0,
  unreachableStoresThisRun: 0,
  // Whether this run only listed (list-only mode, see runFreeGamesChecks),
  // for its line in the activity log.
  listOnlyThisRun: false,
  // The card picks still to claim, one after another (see claimListedGame).
  pickQueue: Promise.resolve() as Promise<void>,
  // Epic claim tabs that clicked "Get" (epicCheckoutStarted), until claimGames
  // sees them close: only those are followed by the pause between checkouts.
  epicCheckoutTabs: new Set<number>(),

  async main() {
    // First, so nothing below can fail unseen.
    this.watchErrors();

    browser.runtime.onStartup.addListener(() => this.handleStartup());

    browser.runtime.onMessage.addListener((request: MessageRequest, sender: Browser.runtime.MessageSender) =>
        this.answerMessage(request, sender)
    );

    browser.runtime.onInstalled.addListener((r: Browser.runtime.InstalledDetails) => this.handleInstall(r));

    // Every confirmed claim raises the counter, from whichever tab made it.
    browser.storage.onChanged.addListener((changes, areaName) => {
      if (areaName === "local" && "counter" in changes) void this.handleCounterChange();
    });

    browser.alarms.onAlarm.addListener((alarm: Browser.alarms.Alarm) => {
      if (alarm.name === ALARM_NAME || alarm.name === OFFLINE_RETRY_ALARM) {
        void this.checkIfActiveAndDue();
      } else if (alarm.name === FIRST_CLAIM_ALARM) {
        void this.handleFirstClaimAlarm();
      }
    });

    // A grant from the popup, or a revoke from the browser's own extension
    // settings, changes which runtime content scripts may run.
    browser.permissions.onAdded.addListener(() => {
      void this.syncContentScripts();
      void this.completePendingAccessRequest();
    });
    browser.permissions.onRemoved.addListener(() => void this.syncContentScripts());

    // Runtime registrations don't outlive the browser session, so every start
    // re-syncs. Started before the alarm setup so a claim run, which waits for
    // it (see runFreeGamesChecks), can't get ahead of it.
    const contentScriptsSynced = this.syncContentScripts();

    // Initialize alarms on startup
    await this.initializeAlarms();
    await contentScriptsSynced;
  },

  // An error nothing catches (a listener's, a start-up step's) goes to the
  // activity log, so a problem report shows it. A service worker and a
  // background page both fire these on their global scope.
  watchErrors() {
    const scope = globalThis as Partial<Pick<EventTarget, "addEventListener">>;
    scope.addEventListener?.("error", (event) => {
      const { error, message } = event as ErrorEvent;
      void logError("background", error ?? message);
    });
    scope.addEventListener?.("unhandledrejection", (event) => {
      void logError("background", (event as PromiseRejectionEvent).reason);
    });
  },

  // Separate so tests can stand in for the permissions API.
  readGrantedAccess(): Promise<ReadonlySet<AccessGroup>> {
    return readGrantedAccessGroups(browser.permissions);
  },

  // Never rejects: a failed sync is logged and the next start or permission
  // change retries it, rather than breaking background start-up.
  syncContentScripts(): Promise<void> {
    contentScriptSync = contentScriptSync
        .then(async () => syncRuntimeContentScripts(browser.scripting, await this.readGrantedAccess()))
        .catch((e) => {
          console.error("syncContentScripts failed:", e);
          void logError("syncContentScripts", e);
        });
    return contentScriptSync;
  },

  // The popup turns a toggle on itself once its request is granted, but it
  // may have closed while the prompt was open (Firefox closes it), leaving
  // nobody to — see toggleWithAccess.
  async completePendingAccessRequest() {
    try {
      const pending = await getStorageItem(PENDING_ACCESS_REQUEST_KEY);
      const toggle = toggleToCompleteAfterGrant(pending, await this.readGrantedAccess(), new Date());
      if (!toggle) return;
      for (const enabled of [toggle, ...(TOGGLES_ENABLED_WITH[toggle] ?? [])]) {
        await setStorageItem(enabled, true);
      }
      await setStorageItem(PENDING_ACCESS_REQUEST_KEY, null);
    } catch (e) {
      console.error("completePendingAccessRequest failed:", e);
      await logError("completePendingAccessRequest", e);
    }
  },

  // Browser start, the alarm and switching the power button on all ask the
  // same thing: if active, check now when claimFrequency says a check is due
  // (checkAndClaimIfDue). A fresh install waits for the first-claim alarm
  // instead (see handleInstall).
  async checkIfActiveAndDue() {
    const result = await getStorageItems(["active", "claimFrequency", "claimHour"]);
    if (!isActive(result?.active)) return;

    const frequency = result.claimFrequency || ClaimFrequency.DAILY;
    await this.checkAndClaimIfDue(frequency, readClaimHour(result.claimHour));
  },

  async checkAndClaimIfDue(frequency: ClaimFrequency, claimHour: number | null = null) {
    if (isChecking) return;
    isChecking = true;
    try {
      const today = new Date().toISOString();
      const lastOpened = await getStorageItem("lastOpened");
      const firstClaimAt = await getStorageItem(FIRST_CLAIM_AT_KEY);
      if (isFirstClaimWaiting(lastOpened, firstClaimAt, new Date())) return;
      if (!lastOpened) {
        await this.getFreeGamesAndSetOpenedFlag(today);
        return;
      }
      if (frequency === ClaimFrequency.DAILY) {
        if (isDailyClaimDue(lastOpened, new Date(), claimHour)) {
          await this.getFreeGamesAndSetOpenedFlag(today);
        }
      } else if (frequency === ClaimFrequency.BROWSER_START) {
        if (areDatesDifferent(lastOpened, today)) {
          await this.getFreeGamesAndSetOpenedFlag(today);
        }
      } else {
        const requiredMinutes = ClaimFrequencyMinutes[frequency];
          if (didEnoughTimePass(lastOpened, requiredMinutes)) {
            await this.getFreeGamesAndSetOpenedFlag(today);
          }
      }
    } finally {
      isChecking = false;
    }

  },

  async getFreeGamesAndSetOpenedFlag(opened: string) {
    await this.getFreeGamesList();
    // Not stamped when no store could be reached: on the daily or
    // browser-start setting that would skip the rest of the day.
    if (this.storeChecksThisRun > 0 && this.unreachableStoresThisRun === this.storeChecksThisRun) {
      await browser.alarms.create(OFFLINE_RETRY_ALARM, { delayInMinutes: OFFLINE_RETRY_MINUTES });
      return;
    }
    await setStorageItem("lastOpened", opened);
  },

  // The one-shot first claim, 30 minutes after install. Alarms can be lost
  // across a browser restart, so a start re-creates it while the wait lasts.
  async handleFirstClaimAlarm() {
    if (this.isRunInProgress || isChecking) {
      await browser.alarms.create(FIRST_CLAIM_ALARM, { delayInMinutes: FIRST_CLAIM_BUSY_RETRY_MINUTES });
      return;
    }
    // Ends the wait without comparing times: the alarm firing is the signal.
    await setStorageItem(FIRST_CLAIM_AT_KEY, null);
    await this.checkIfActiveAndDue();
  },

  async initializeAlarms() {
    // Kept while no run has happened since install (lastOpened unset). A time
    // that already passed, with the alarm lost (Firefox keeps none), fires a
    // minute from now instead of waiting for the next daily tick.
    const waiting = await getStorageItems(["lastOpened", FIRST_CLAIM_AT_KEY]);
    const storedTime = waiting?.[FIRST_CLAIM_AT_KEY];
    const dueAt = typeof storedTime === "string" ? Date.parse(storedTime) : NaN;
    if (!waiting?.lastOpened && !Number.isNaN(dueAt) && !(await browser.alarms.get(FIRST_CLAIM_ALARM))) {
      await browser.alarms.create(FIRST_CLAIM_ALARM, { when: Math.max(dueAt, Date.now() + FIRST_CLAIM_MIN_DELAY_MS) });
    }

    const result = await getStorageItems(["active", "claimFrequency", "claimHour"]);
    if (!isActive(result?.active)) {
      try {
        await browser.alarms.clear(ALARM_NAME);
      } catch (e) {
        // Alarm might not exist, ignore error
      }
      return;
    }

    const frequency = result.claimFrequency || ClaimFrequency.DAILY;
    
    if (frequency === ClaimFrequency.BROWSER_START) {
      try {
        await browser.alarms.clear(ALARM_NAME);
      } catch (e) {
        // Alarm might not exist, ignore error
      }
      return;
    }

    // Once Daily at a chosen hour checks on every hour, on the hour, so the
    // hour is caught on time (isDailyClaimDue claims once that day).
    const hasClaimHour = frequency === ClaimFrequency.DAILY && readClaimHour(result.claimHour) !== null;
    const minutes = hasClaimHour ? HOURLY_CHECK_MINUTES : ClaimFrequencyMinutes[frequency as ClaimFrequency];
    if (minutes > 0) {
      // Check if alarm already exists with correct period
      try {
        const existingAlarm = await browser.alarms.get(ALARM_NAME);
        const isOnTheHour = !hasClaimHour || (existingAlarm && new Date(existingAlarm.scheduledTime).getMinutes() === 0);
        if (existingAlarm && existingAlarm.periodInMinutes === minutes && isOnTheHour) {
          // Alarm already set correctly, no need to update
          return;
        }
      } catch (e) {
        // Alarm doesn't exist, will create it
      }

      // Create or update alarm
      await browser.alarms.create(ALARM_NAME, hasClaimHour
          ? { when: nextHourStart(new Date()).getTime(), periodInMinutes: minutes }
          : { periodInMinutes: minutes });
    }
  },

  // Wraps the whole check/claim run with a visible "in progress" signal — the
  // popup (via the isClaiming storage flag) and the toolbar badge both need
  // to know a run that can open many tabs and take a while is happening,
  // rather than giving no feedback until (or unless) it finishes.
  // `force` is set only for the popup's manual "Claim now" (see handleMessage):
  // an explicit request to check now skips the automatic throttles (the
  // once-a-day retry per game and the signed-out pause).
  // `checks` narrows the run to some stores (see retryEpicClaim).
  // `trigger` names what started the run, for the activity log.
  async getFreeGamesList(
      force: boolean = false,
      checks: () => Promise<void> = () => this.runFreeGamesChecks(force),
      trigger: string = "scheduled"
  ) {
    this.isRunInProgress = true;
    this.storeChecksThisRun = 0;
    this.unreachableStoresThisRun = 0;
    this.runOutcomes = [];
    this.claimTabsThisRun = 0;
    this.listOnlyThisRun = false;
    // One left behind by a worker stopped mid-run would show until a claim tab.
    await setStorageItem(CLAIM_PROGRESS_KEY, null);
    await setStorageItem("isClaiming", true);
    await this.setBadgeText("…");
    await setActionBadgeBackgroundColor(CLAIMING_BADGE_COLOR);
    try {
      await checks();
      // A run that reached a store is the first claim, whoever started it.
      if (this.storeChecksThisRun > 0 && this.unreachableStoresThisRun < this.storeChecksThisRun) {
        await setStorageItem(LAST_CHECK_AT_KEY, new Date().toISOString());
        await this.endFirstClaimWait();
      }
    } finally {
      this.isRunInProgress = false;
      await setStorageItem("isClaiming", false);
      await this.showRunResult();
      await logActivity(`run (${trigger}${this.listOnlyThisRun ? ", list only" : ""}): ${this.describeRun()}`);
    }
  },

  // Any run that reached a store ("Claim now", "Try again", scheduled) ends
  // the wait after install: the welcome page stops waiting for it and the
  // alarm goes. lastOpened is stamped only if unset so a run never moves it.
  // Only while a wait is on (firstClaimAt set, or welcomePending still true
  // after the alarm cleared firstClaimAt): any other run belongs to an
  // existing user and changes nothing.
  // Never throws: a failed write must not break the run's bookkeeping.
  async endFirstClaimWait() {
    try {
      const { firstClaimAt, welcomePending } = await getStorageItems([FIRST_CLAIM_AT_KEY, WELCOME_PENDING_KEY]);
      if (firstClaimAt == null && welcomePending !== true) return;
      await setStorageItem(FIRST_CLAIM_AT_KEY, null);
      await setStorageItem(WELCOME_PENDING_KEY, false);
      await browser.alarms.clear(FIRST_CLAIM_ALARM);
      if (!(await getStorageItem("lastOpened"))) {
        await setStorageItem("lastOpened", new Date().toISOString());
      }
    } catch (e) {
      console.error("endFirstClaimWait failed:", e);
      await logError("endFirstClaimWait", e);
    }
  },

  // "Epic Games OK, Steam network; 2 claim tabs"
  describeRun(): string {
    const stores = this.runOutcomes.length > 0 ? this.runOutcomes.join(", ") : "no store checked";
    const tabs = this.claimTabsThisRun;
    return tabs > 0 ? `${stores}; ${tabs} claim ${tabs === 1 ? "tab" : "tabs"}` : stores;
  },

  // Each store that's switched on is checked and listed. In list-only mode
  // (see listOnly.ts) none claims: no claim tab; login state, health and the
  // log are as on any run.
  async runFreeGamesChecks(force: boolean = false) {
    const { steamCheck, epicCheck, gogCheck, [LIST_ONLY_KEY]: listOnly } =
        await getStorageItems(["steamCheck", "epicCheck", "gogCheck", LIST_ONLY_KEY]);
    const toggles = resolvePlatformToggles({ steamCheck, epicCheck, gogCheck });
    this.listOnlyThisRun = isListOnly(listOnly);
    // Asked before each store: switched on during the run (Epic's claims can
    // take minutes), list-only mode stops the claims still to come.
    const shouldClaim = async () => !this.listOnlyThisRun && !(await this.readListOnly());
    // Flag AND granted hosts (see hasAccessFor): a flag left on while its
    // hosts aren't granted (e.g. revoked, or set before an update) is off.
    const granted = await this.readGrantedAccess();
    const { claimSteam, claimEpic } = toggles;
    const claimGog = toggles.claimGog && hasAccessFor("gogCheck", granted);
    // A claim tab opened before its content script is registered would just
    // sit there unclaimed.
    await contentScriptSync;
    // No fallback tab for Epic: the store page it used to scrape lost those
    // selectors in Epic's 2026 redesign, and the API rarely fails for long.
    // Its extras are listed whenever Epic is on, claiming or not.
    await this.runStoreCheck(Platforms.Epic, claimEpic, async () => this.getEpicGamesList(claimEpic && await shouldClaim(), force, claimEpic));
    await this.runStoreCheck(Platforms.Steam, claimSteam, async () => this.getSteamGamesList(claimSteam && await shouldClaim(), force), STEAM_GAMES_URL);
    // Skipped entirely (not just un-claimed) when disabled — unlike the other
    // platforms' public/no-auth APIs, GOG's status endpoint needs the user's
    // session and has genuine failure modes (signed out, transport errors)
    // worth avoiding altogether when the user doesn't want GOG at all.
    if (claimGog) {
      try {
        await this.checkGog(force, await shouldClaim());
      } catch (e) {
        console.error("checkGog failed:", e);
        await logError("checkGog", e);
      }
    }
  },

  // One store's check, recorded for the popup's health status (see
  // health.ts), but only while the store is switched on: the popup shows
  // nothing for one that's off. A fallback tab, if any, is a last attempt
  // through a real page and must not abort the other stores' checks.
  async runStoreCheck(platform: Platforms, isEnabled: boolean, check: () => Promise<void>, fallbackUrl?: string) {
    try {
      await check();
      if (isEnabled) await this.recordStoreOk(platform);
    } catch (e) {
      if (!isEnabled) {
        console.error(`${platform} check failed:`, e);
        return;
      }
      await this.recordStoreFailure(platform, e);
      // A page that can't load offline would only add a dead tab.
      if (!fallbackUrl || classifyFailure(e) === "network") return;
      try {
        await this.openTabAndSendActionToContent(fallbackUrl, "getFreeGames");
      } catch (fallbackError) {
        console.error(`${platform} fallback tab failed:`, fallbackError);
        await logError(`${platform} fallback tab`, fallbackError);
      }
    }
  },

  // Runs a user's request ("Claim now", "Try again") unless a run is going
  // (see isRunInProgress). The flag is taken before anything awaits, so two
  // requests a moment apart (a double click) can't both start one.
  async unlessRunning(run: () => Promise<void>) {
    if (this.isRunInProgress) return;
    this.isRunInProgress = true;
    try {
      await run();
    } finally {
      this.isRunInProgress = false;
    }
  },

  async recordStoreOk(platform: Platforms, outcome: string = "OK") {
    this.storeChecksThisRun++;
    this.runOutcomes = [...this.runOutcomes, `${platform} ${outcome}`];
    await recordHealthOk(platform);
  },

  async recordStoreFailure(platform: Platforms, error: unknown) {
    console.error(`${platform} check failed:`, error);
    const problem = classifyFailure(error);
    // Signed out: the store answered, which is all health tracks.
    if (!problem) return this.recordStoreOk(platform, "signed out");
    this.storeChecksThisRun++;
    this.runOutcomes = [...this.runOutcomes, `${platform} ${problem}`];
    if (problem === "network") this.unreachableStoresThisRun++;
    await recordHealthError(platform, problem, error instanceof Error ? error.message : String(error));
  },

  async showProblemBadge() {
    await setActionBadgeBackgroundColor(PROBLEM_BADGE_COLOR);
    await this.setBadgeText("!");
  },

  // The toolbar badge after a run, and after a claim that lands once its run
  // is over (see runResultBadge). Never throws: the run's log line comes after it.
  async showRunResult() {
    try {
      const badge = runResultBadge(await this.readRunResult());
      await setActionBadgeBackgroundColor(badge.color);
      await this.setBadgeText(badge.text);
    } catch (e) {
      console.error("showRunResult failed:", e);
      await logError("showRunResult", e);
    }
  },

  // From storage, as the popup reads it, so the badge and the popup agree.
  async readRunResult(): Promise<RunResult> {
    const granted = await this.readGrantedAccess();
    const enabled = enabledStores(await getStorageItems([...PLATFORM_FLAG_KEYS]), granted);
    const stored = await getStorageItems([
      ...enabled.flatMap((platform) => [healthKey(platform, "check"), healthKey(platform, "claim"), LOGIN_STATE_KEYS[platform]]),
      "counter", BADGE_SEEN_COUNTER_KEY, LIST_ONLY_KEY,
    ]);
    const needsYou = enabled.some((platform) => storeNeedsYou(
        stored[healthKey(platform, "check")] ?? null,
        stored[healthKey(platform, "claim")] ?? null,
        stored[LOGIN_STATE_KEYS[platform]] ?? null,
    ));
    const listOnly = isListOnly(stored[LIST_ONLY_KEY]);
    return {
      needsYou,
      claimedSinceSeen: claimedSince(stored.counter, stored[BADGE_SEEN_COUNTER_KEY]),
      listOnly,
      waitingCount: listOnly ? waitingGames(await this.readListedGames(enabled)).length : 0,
    };
  },

  // The enabled stores' lists, Epic's with its claim records applied.
  async readListedGames(enabled: readonly Platforms[]): Promise<FreeGame[]> {
    const stored = await getStorageItems([...enabled.map((platform) => GAME_LIST_KEYS[platform]), EPIC_CLAIMED_KEY, EPIC_UNAVAILABLE_KEY]);
    return enabled.flatMap((platform) => {
      const listed = Array.isArray(stored[GAME_LIST_KEYS[platform]]) ? stored[GAME_LIST_KEYS[platform]] as FreeGame[] : [];
      return platform === Platforms.Epic
          ? withEpicClaimStatus(listed, readProductKeys(stored[EPIC_CLAIMED_KEY]), readProductKeys(stored[EPIC_UNAVAILABLE_KEY]))
          : listed;
    });
  },

  // Only Epic's claim tabs are waited for: the others confirm after the run.
  async handleCounterChange() {
    if (this.isRunInProgress) return;
    await this.showRunResult();
  },

  // Every store request from the background goes through here: retried while
  // the network is down or the store is overloaded (see fetchWithRetry).
  // Separate so tests can skip the retry delays.
  fetchStore(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    return fetchWithRetry(input, init);
  },

  // Epic's claim tabs open one at a time (see claimPacing.ts): each is waited
  // for until it closes, and the next Epic game opens after a random pause.
  // Other stores' tabs open 3 s apart and aren't waited for. The run stays in
  // progress meanwhile.
  // `shouldContinue` is asked before each tab after the first: a store whose
  // first tab found the account signed out stops there (see claimEpicGames,
  // claimSteamGames). `pickedByUser` is a game the user
  // picked from its card (see claimListedGame): Steam's minimum rating only
  // chooses for runs, and the run's log counts only its own claim tabs.
  async claimGames(
      games: FreeGame[],
      shouldContinue: () => Promise<boolean> = async () => true,
      { pickedByUser = false }: { pickedByUser?: boolean } = {}
  ) {
    // Filter before the tab loop: each game costs a tab plus a spacing wait.
    const claimable = pickedByUser ? games : await this.filterByReviewThreshold(games);
    if (claimable.length === 0) return;

    // Epic's slug-less fallback link is the one case where links can collide;
    // collapsing those to one hub visit is correct (that fallback was already
    // non-functional for claiming — see epic.content.ts's purchase-button
    // lookup, which needs a real product page).
    const uniqueByLink = Array.from(new Map(claimable.map((g) => [g.link, g])).values());

    // A game the user picked is claimed in list-only mode; a run's claims stop
    // once it is on.
    const listOnlyStop = async (): Promise<ClaimStop | null> => (!pickedByUser && await this.readListOnly() ? "list only" : null);
    const stopBeforeNext = async () => (await listOnlyStop()) ?? ((await shouldContinue()) ? null : "signed out");
    let startedCheckout = false;
    try {
      for (let i = 0; i < uniqueByLink.length; i++) {
        const game = uniqueByLink[i];
        const stop = i === 0
            ? await listOnlyStop()
            : await this.readyForNextClaim(uniqueByLink[i - 1], game, stopBeforeNext, startedCheckout);
        if (stop) {
          await logActivity(`${game.platform}: ${CLAIM_STOP_NOTES[stop]}; ${uniqueByLink.length - i} not opened`);
          break;
        }
        if (!pickedByUser) {
          this.claimTabsThisRun++;
          await setStorageItem(CLAIM_PROGRESS_KEY, { current: i + 1, total: uniqueByLink.length });
        }
        const tabId = await this.openClaimTab(game);
        // A tab that never got its message was closed already: nothing to wait for.
        const isWaitedFor = game.platform === Platforms.Epic && tabId !== undefined;
        if (isWaitedFor) await this.waitForClaimTabToClose(tabId, game.link);
        startedCheckout = isWaitedFor && this.epicCheckoutTabs.delete(tabId);
      }
    } finally {
      if (!pickedByUser) await setStorageItem(CLAIM_PROGRESS_KEY, null);
    }
  },

  // The claim tab's id once its content script has the message; undefined
  // when it couldn't open or never answered. One unreachable tab (404 product
  // page, content script never injected, navigation error) must not cancel
  // the remaining claims.
  async openClaimTab(game: FreeGame): Promise<number | undefined> {
    try {
      return await this.openTabAndSendActionToContent(withEpicEnglishLocale(game.link), "claimGames");
    } catch (e) {
      console.error(`claimGames: failed to claim "${game.title}" (${game.link})`, e);
      return undefined;
    }
  },

  // Before each claim tab after the first: a random pause between two Epic
  // games when the tab before started a checkout (it has closed by then), 3 s
  // otherwise. The reason to stop, if any, asked before the spacing (an Epic
  // tab reports a signed-out store before it closes, so no pause is spent on
  // a stop) and after it.
  async readyForNextClaim(
      previous: FreeGame,
      next: FreeGame,
      stopReason: () => Promise<ClaimStop | null>,
      previousStartedCheckout: boolean,
  ): Promise<ClaimStop | null> {
    const stop = await stopReason();
    if (stop) return stop;
    const isCheckoutPair = previousStartedCheckout && previous.platform === Platforms.Epic && next.platform === Platforms.Epic;
    await (isCheckoutPair ? this.pauseBetweenEpicClaims() : this.wait(CLAIM_TAB_SPACING_MS));
    return stopReason();
  },

  // Every Epic claim tab closes itself at the end (see epicClaimEnd.ts); one
  // still open after the cap is left to the user, and the run goes on.
  async waitForClaimTabToClose(tabId: number, link: string): Promise<void> {
    const outcome = await waitForTabToClose(() => this.isTabOpen(tabId), (ms) => this.wait(ms));
    if (outcome === "timed out") {
      const minutes = EPIC_CLAIM_TAB_MAX_WAIT_MS / 60_000;
      await logActivity(`${Platforms.Epic} claim ${pageAddress(link)}: tab still open after ${minutes} minutes, so the next claim goes on`);
    }
  },

  async pauseBetweenEpicClaims(): Promise<void> {
    await pauseWithKeepAlive(randomEpicPauseMs(), () => this.keepWorkerAlive(), (ms) => this.wait(ms));
  },

  // An extension API call, so polling it also keeps Chrome's worker awake
  // (see claimPacing.ts). Chrome and Firefox reject for a closed tab.
  async isTabOpen(tabId: number): Promise<boolean> {
    try {
      return (await browser.tabs.get(tabId)) != null;
    } catch {
      return false;
    }
  },

  // The cheapest extension API call: each one resets Chrome's 30 s idle timer
  // for an MV3 worker, which a pending timer doesn't (see claimPacing.ts).
  // Firefox's background page needs none, and gets it anyway. Never throws.
  async keepWorkerAlive(): Promise<void> {
    try {
      await browser.runtime.getPlatformInfo();
    } catch {
      // Only the call matters, not its answer.
    }
  },

  // Applies the optional Steam positive-review gate. Epic games are never
  // filtered — the setting is Steam-only — and a blank setting is a no-op.
  async filterByReviewThreshold(games: FreeGame[]): Promise<FreeGame[]> {
    const threshold = await getStorageItem<number>("steamMinPositivePercent");
    if (threshold == null) return games;

    const verdicts = await Promise.all(
        games.map((game) =>
            game.platform === Platforms.Steam
                ? shouldClaimSteamGame(game.link, threshold)
                : Promise.resolve(true)
        )
    );
    return games.filter((_, index) => verdicts[index]);
  },

  // Answers once Steam has: the claim tab closes after this (see
  // steamFreeLicense.ts).
  async steamAddFreeLicense(tabId: number, subId: number): Promise<SteamFreeLicenseOutcome> {
    const [injection] = await browser.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      args: [subId],
      func: addFreeLicenseInMainWorld,
    });
    return parseSteamFreeLicenseOutcome(injection?.result);
  },

  // Steam's age check in a claim tab (see steamAgeCheck.ts): answered with the
  // page's own button, as the user would.
  async steamPassAgeCheck(tabId: number): Promise<SteamAgeCheckOutcome> {
    const [injection] = await browser.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: passAgeCheckInMainWorld,
    });
    return parseSteamAgeCheckOutcome(injection?.result);
  },

  // Background tabs so a claim run never steals focus from whatever the user
  // is actually doing — content scripts don't need the tab visible to work.
  // A tab whose page never loads, or whose script never takes the message,
  // has nothing driving it, so it's closed rather than left sitting there.
  // Gives back the tab's id once its script has the message (claimGames waits
  // for an Epic claim tab to close).
  async openTabAndSendActionToContent(url: string, action: string, data?: unknown): Promise<number | undefined> {
    const tab = await browser.tabs.create({ url, active: false });
    if (!tab || !tab.id) return undefined;
    try {
      await this.waitForTabToLoad(tab.id);
      await this.sendMessageWithRetry(tab.id, data === undefined ? { target: "content", action } : { target: "content", action, data });
      return tab.id;
    } catch (e) {
      await this.logUnansweredTab(url, action, tab.id, e);
      await browser.tabs.remove(tab.id).catch(() => {
        // Already closed (e.g. by the user).
      });
      throw e;
    }
  },

  // A tab whose page never answered: often one that ended up somewhere else
  // (a sign-in page, an error page) where no content script runs, and
  // otherwise silent. Never throws.
  async logUnansweredTab(url: string, action: string, tabId: number, error: unknown) {
    const landed = await browser.tabs.get(tabId).then((tab) => tab?.url, () => undefined);
    const requested = pageAddress(url);
    const elsewhere = landed && pageAddress(landed) !== requested ? `; it was on ${pageAddress(landed)}` : "";
    const reason = error instanceof Error ? error.message : String(error);
    await logActivity(`${action} tab for ${requested} got no answer${elsewhere} (${reason})`);
  },

  // The content script registers its onMessage listener at document_idle, which
  // can land slightly after tab status reaches "complete". Retry until the
  // receiver is ready rather than losing the claim on the first
  // "Could not establish connection" rejection.
  async sendMessageWithRetry(
      tabId: number,
      message: MessageRequest,
      maxRetries = 10,
      delayMs = 300
  ) {
    for (let attempt = 0; attempt < maxRetries; attempt++) {
      try {
        return await browser.tabs.sendMessage(tabId, message);
      } catch (e) {
        if (attempt === maxRetries - 1) {
          console.error(`sendMessageWithRetry: content script unreachable in tab ${tabId}`, e);
          throw e;
        }
        await this.wait(delayMs);
      }
    }
  },

  // "Claim now", "Try again" and a card's "Claim" are answered at once and
  // their claims go on: with Epic's claims paced (see claimGames) they can take
  // many minutes, and nothing in the popup reads the answer. Holding the popup's message open
  // that long would depend on how Chrome treats an event that takes over five
  // minutes. receiveMessage has logged a failed run.
  answerMessage(request: MessageRequest, sender?: Browser.runtime.MessageSender): Promise<unknown> {
    const handling = this.receiveMessage(request, sender);
    if (!isRunRequest(request)) return handling;
    handling.catch(() => undefined);
    return Promise.resolve(undefined);
  },

  // A message's error is logged; it still goes back to the sender, as before.
  async receiveMessage(request: MessageRequest, sender?: Browser.runtime.MessageSender) {
    try {
      return await this.handleMessage(request, sender);
    } catch (e) {
      await logError(`message "${scrubText(String(request?.action), 40)}"`, e);
      throw e;
    }
  },

  async handleMessage(request: MessageRequest, sender?: Browser.runtime.MessageSender) {
    if (request.target !== "background") return;

    if (request.action === "claim") {
      await this.unlessRunning(async () => {
        await this.clearGamesList();
        await this.getFreeGamesList(true, undefined, "Claim now");
      });
    } else if (request.action === "retryEpicClaim") {
      await this.unlessRunning(() => this.retryEpicClaim());
    } else if (request.action === "claimListedGame") {
      await this.claimListedGame(request.data);
    } else if (request.action === "claimFreeGames") {
      // A store page's listing (see runStoreCheck's fallback tab); list-only
      // mode claims nothing from it.
      const listed: FreeGame[] = Array.isArray(request.data?.freeGames) ? request.data.freeGames : [];
      if (request.data?.loggedIn === false) return;
      if (await this.readListOnly()) {
        const count = Array.isArray(request.data?.freeGames) ? request.data.freeGames.length : 0;
        await logActivity(`list only: ${count} ${count === 1 ? "game a store page listed was" : "games a store page listed were"} not claimed`);
        return;
      }
      if (listed.length > 0) await this.claimGames(listed);
    } else if (request.action === "steamAddFreeLicense") {
      const subId = Number(request.data?.subId);
      const tabId = sender?.tab?.id;
      const isSteamPage = sender?.url?.startsWith("https://store.steampowered.com/") === true;
      if (tabId == null || !isSteamPage || !Number.isInteger(subId)) return "failed";
      return this.steamAddFreeLicense(tabId, subId);
    } else if (request.action === "steamPassAgeCheck") {
      const tabId = sender?.tab?.id;
      if (tabId == null || !isSteamAgeCheckPage(sender?.url)) return "failed";
      const outcome = await this.steamPassAgeCheck(tabId);
      await logActivity(`${Platforms.Steam} claim ${pageAddress(sender?.url)}: ${outcome === "sent" ? "answered Steam's age check" : `Steam's age check not answered (${outcome})`}`);
      return outcome;
    } else if (request.action === "updateFrequency") {
      await this.initializeAlarms();
    } else if (request.action === "updateActive") {
      await this.initializeAlarms();
      // Switching it on checks now if a check is due, not only from the next
      // alarm or browser start on.
      await this.checkIfActiveAndDue();
    } else if (request.action === "recheckLogins") {
      await this.recheckLogins();
    } else if (request.action === "reportHealth") {
      // A claim tab's outcome (see epic.content.ts); no problem means it worked.
      const platform = request.data?.platform as Platforms | undefined;
      if (!platform) return;
      const page = pageAddress(sender?.url);
      // A claim's note: what the page showed, or the checkout's steps.
      const note = parseHealthNote(request.data?.note);
      if (request.data?.problem === undefined) {
        await recordHealthOk(platform, new Date(), "claim");
        await logActivity(`${platform} claim ${page}: OK${note ? ` (${note})` : ""}`);
        return;
      }
      const problem = parseHealthProblem(request.data.problem);
      if (!problem) return;
      const detailKey = parseHealthDetailKey(request.data?.detailKey);
      const health = await recordHealthError(platform, problem, detailKey ? { key: detailKey, note } : (note ?? ""), new Date(), "claim");
      await logActivity(`${platform} claim ${page}: ${problem}${detailKey ? ` ${detailKey}` : ""}${note ? ` (${note})` : ""}`);
      // At once, over the run's "…": a claim that needs the user shouldn't
      // wait for the run to end. Only what the popup shows: a "can't reach"
      // waits a day (see activeProblem).
      if (activeProblem(health)) await this.showProblemBadge();
    } else if (request.action === "bringTabToFront") {
      const tab = sender?.tab;
      if (tab?.id != null) await this.bringTabToFront(tab.id, tab.windowId);
    } else if (request.action === "epicClaimSignedOut") {
      // A claim tab found the store signed out (see epicPageState.ts): no claim
      // tab opens until an Epic page shows the session again, and that game is
      // tried on the first run after it.
      await recordLoginState(Platforms.Epic, false);
      await updateStorageItem<ClaimAttempts>("epicClaimAttempts", (attempts) => attempts && forgetEpicClaimAttempt(attempts, sender?.url));
      await logActivity(`${Platforms.Epic} claim ${pageAddress(sender?.url)}: signed out, so not claimed`);
      await this.showProblemBadge();
    } else if (request.action === "epicClaimUnavailable") {
      // A claim tab found Epic's region gate (see epicPageState.ts); the game
      // comes from the tab's own address, not the message.
      const url = sender?.url;
      const key = url ? epicProductKey(url) : null;
      if (!key) return;
      await this.addEpicProductKey(EPIC_UNAVAILABLE_KEY, key);
      await logActivity(`${Platforms.Epic} claim ${pageAddress(url)}: not available in this account's region or platform, so not tried again while it's free`);
    } else if (request.action === "epicCheckoutStarted") {
      const tabId = sender?.tab?.id;
      if (tabId != null) this.epicCheckoutTabs.add(tabId);
    } else if (request.action === "epicClaimed") {
      // A claim tab confirmed its game, claimed or already in the library;
      // the game comes from the tab's own address, as above.
      const key = sender?.url ? epicProductKey(sender.url) : null;
      if (key) await this.addEpicProductKey(EPIC_CLAIMED_KEY, key);
    } else if (request.action === "closeTab") {
      const tabId = sender?.tab?.id;
      if (tabId != null) {
        try {
          await browser.tabs.remove(tabId);
        } catch (e) {
          // Tab may already be closed (e.g. the user closed it manually).
        }
      }
    }
  },

  // For a tab only the user can finish (a captcha), opened in the background:
  // selected in its window, and the window flagged (dock bounce, taskbar
  // flash) rather than raised over whatever the user is doing. Needs no
  // permission, unlike a desktop notification.
  async bringTabToFront(tabId: number, windowId?: number) {
    try {
      await browser.tabs.update(tabId, { active: true });
      if (windowId != null) await browser.windows.update(windowId, { drawAttention: true });
    } catch (e) {
      // The tab may already be closed (e.g. the user closed it).
      console.warn("bringTabToFront failed:", e);
    }
  },

  wait(ms: number) {
    return new Promise((r) => setTimeout(r, ms));
  },

  // A new tab starts on about:blank, and Firefox reports that as "complete"
  // before the real page has even started loading (confirmed live), so only
  // a complete page of the tab's own counts as loaded.
  async waitForTabToLoad(tabId: number, timeoutMs: number = TAB_LOAD_TIMEOUT_MS): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const tab = await browser.tabs.get(tabId);
      if (!tab) throw new Error("tab not found");
      if (tab.status === "complete" && tab.url !== "about:blank") return;
      if (Date.now() >= deadline) {
        throw new Error(`tab ${tabId} didn't load its page within ${timeoutMs / 1000}s`);
      }
      await new Promise((resolve) => setTimeout(resolve, TAB_LOAD_POLL_MS));
    }
  },

  async handleStartup() {
    void logActivity("browser started");
    // Firefox forgets the uninstall address when it restarts. Never rejects.
    await setUninstallPage();
    return this.checkIfActiveAndDue();
  },

  // A fresh install claims nothing: the user first logs in to the stores (the
  // website's setup page opens for that), the games are only listed, and the
  // first automatic claim is a one-shot alarm 30 minutes later, kept in
  // storage too so a browser restart can re-create it (initializeAlarms). An
  // update badges and sets the uninstall address again, and leaves the popup's "What's new" unseen; a fresh
  // install has nothing to compare with, so it starts with this release's
  // notes seen.
  async handleInstall(r: Browser.runtime.InstalledDetails) {
    if (r.reason === "update") {
      void setActionBadgeBackgroundColor("#50ca26");
      void this.setBadgeText(t("badgeUpdated"));
      // The claims made before this version don't count as new on the badge.
      if (await getStorageItem(BADGE_SEEN_COUNTER_KEY) == null) {
        await setStorageItem(BADGE_SEEN_COUNTER_KEY, readCounter(await getStorageItem("counter")));
      }
      await logActivity(`updated from ${r.previousVersion ?? "?"} to ${extensionVersion()}`);
      await removeRetiredStoreData().catch((e) => logError("removeRetiredStoreData", e));
      await setUninstallPage();
    } else if (r.reason === "install") {
      // Before the listing, which can run for minutes with the popup opened
      // meanwhile. A failed write only shows the card once; it can't stop the setup.
      await markWhatsNewSeen().catch((e) => {
        console.error("Could not mark What's new as seen:", e);
        void logError("markWhatsNewSeen", e);
      });
      const firstClaimAt = firstClaimTime(new Date());
      await setStorageItem(FIRST_CLAIM_AT_KEY, firstClaimAt);
      await setStorageItem(WELCOME_PENDING_KEY, true);
      await browser.alarms.create(FIRST_CLAIM_ALARM, { when: Date.parse(firstClaimAt) });
      await logActivity(`installed ${extensionVersion()}; first claim ${firstClaimAt}`);
      // Before the welcome tab. The install date is what the uninstall address reports
      // as "kept for"; a failed write only leaves `installed` out of the address.
      try {
        await setStorageItem(INSTALLED_ON_KEY, todayUtc(new Date()));
      } catch (e) {
        await logError("saveInstalledOn", e);
      }
      await setUninstallPage();
      try {
        await browser.tabs.create({ url: withSiteLanguage(WELCOME_URL), active: true });
      } catch (e) {
        await logError("openWelcomePage", e);
      }
      await this.listGamesAfterInstall();
    }
  },
  // listExtras: whether the extras (sales, mobile giveaways) are listed; a
  // listing without claiming (see listGamesAfterInstall) still wants them.
  async getEpicGamesList(shouldClaim: boolean = true, force: boolean = false, listExtras: boolean = shouldClaim) {
    // Asked alongside the curated feed, each within EPIC_EXTRA_TIMEOUT_MS.
    // Never rejects, so it's safe to leave running if the feed fails.
    const extrasLoading = this.loadEpicExtras(listExtras);
    const response = assertStoreOk(await this.fetchStore(EPIC_API_URL), "Epic's free-games API");
    const data = (await response.json()) as EpicSearchResponse;

    const games: EpicElement[] | undefined = data?.data?.Catalog?.searchStore?.elements;
    if (!Array.isArray(games)) {
      throw new StoreChangedError("Epic's free-games API answered without a game list");
    }

    const { current: freeGames, future: futureFreeGames } = partitionEpicPromotions(games);
    const curated = freeGames.map(g => formatEpicFreeGame(g, false));

    // Both lists are persisted before any claiming happens, and both are written
    // unconditionally. Claiming used to sit between the two writes, so a failed
    // claim aborted the futureGames refresh and left last week's "upcoming"
    // entry next to this week's free entry in the popup. The curated list
    // doesn't wait for the extras either: a worker stopped while they're slow
    // must still leave this week's games listed.
    await setStorageItem("epicGames", curated);
    await setStorageItem("futureGames", futureFreeGames.map(g => formatEpicFreeGame(g, true)));
    const extras = await extrasLoading;
    const listed = mergeEpicGames(curated, extras.games);
    if (listed.length > curated.length) await setStorageItem("epicGames", listed);

    if (shouldClaim) await this.claimEpicGames(listed, force, extras.failures.length === 0);
    // Last: a failed extra source costs neither the listing nor the claims
    // of the rest, yet still shows as Epic's health problem.
    if (extras.failures.length > 0) throw extras.failures[0];
  },

  // Right after install: fills the popup with Epic's free games, extras
  // included, and claims nothing. Only Epic: Steam claims just the games
  // missing from its stored list, so listing them now would make the first
  // claim skip them. Never throws.
  async listGamesAfterInstall(): Promise<void> {
    try {
      const { epicCheck } = await getStorageItems(["epicCheck"]);
      if (!resolvePlatformToggles({ epicCheck }).claimEpic) return;
      await this.getEpicGamesList(false, false, true);
    } catch (e) {
      console.error("Could not list Epic's games after install:", e);
      await logError("listGamesAfterInstall", e);
    }
  },

  // Separate so tests can shorten it.
  epicExtraTimeoutMs: EPIC_EXTRA_TIMEOUT_MS,

  // Free games beyond Epic's curated feed: publishers' -100% sales and Epic's
  // mobile giveaways, each when effective (see resolveEpicExtras). Never
  // rejects: what failed comes back for getEpicGamesList to report.
  async loadEpicExtras(isEpicOn: boolean): Promise<EpicExtras> {
    try {
      const flags = await getStorageItems(["epicSalesCheck", "epicAndroidCheck", "epicIosCheck"]);
      const sources = epicExtraSources(resolveEpicExtras(flags, isEpicOn, await this.readGrantedAccess()), new Date());
      const extras = await loadEpicExtraGames(
          sources, (input, init) => this.fetchStore(input, init), this.epicExtraTimeoutMs
      );
      // Only the first is reported; the rest would otherwise go unseen.
      extras.failures.slice(1).forEach((failure) => console.error("Epic check failed:", failure));
      return extras;
    } catch (e) {
      return { games: [], failures: [e] };
    }
  },

  // A game is done only once its claim tab confirmed it, as claimed or already
  // owned (EPIC_CLAIMED_KEY), or found Epic's region gate on it
  // (EPIC_UNAVAILABLE_KEY), which "Claim now" doesn't retry either: only a
  // list-only card's Claim does. It used to be done as soon as it was listed, so
  // one failed tab meant no retry that week. Any other listed game is retried
  // at most once a day (see claimAttempts.ts) and not
  // while Epic reports the account signed out, since every tab would only land
  // on Epic's login page. `force` (manual claim) skips both.
  // `isComplete` is false when a source failed this run (see
  // getEpicGamesList): its games aren't listed, yet their records stand, or
  // a game already claimed would get a claim tab again once it's back.
  async claimEpicGames(listed: FreeGame[], force: boolean, isComplete: boolean = true) {
    // Every Epic page records what its header shows, and a claim tab finding
    // the store signed out records it too (epicClaimSignedOut).
    const isSignedOut = async () => (await getStorageItem<LoginState>(LOGIN_STATE_KEYS[Platforms.Epic])) === false;
    const listedKeys = new Set(listed.map((game) => epicProductKey(game.link)));
    // Pruned to what's still free, so the records can't grow forever.
    const isKept = (key: string) => !isComplete || listedKeys.has(key);
    const claimedKeys = readProductKeys(await updateStorageItem<unknown>(EPIC_CLAIMED_KEY, (stored) => pruneProductKeys(stored, isKept)));
    const unavailableKeys = readProductKeys(await updateStorageItem<unknown>(EPIC_UNAVAILABLE_KEY, (stored) => pruneProductKeys(stored, isKept)));
    const isSettled = (game: FreeGame) => {
      const key = epicProductKey(game.link) ?? "";
      return claimedKeys.includes(key) || unavailableKeys.includes(key);
    };
    if (isComplete && listed.every(isSettled)) await this.clearSettledEpicClaimWarning();

    if (!force && await isSignedOut()) {
      await logActivity(`${Platforms.Epic}: signed out, so no claim tab opened`);
      return;
    }

    // A game whose claim tab is still open (left for the user on a captcha)
    // is theirs to finish; another tab would only pile up next to it.
    const openKeys = await this.openEpicProductKeys();
    const pending = listed.filter((game) => !isSettled(game) && !openKeys.has(epicProductKey(game.link) ?? ""));
    const now = new Date();
    let toClaim: FreeGame[] = [];
    // Recorded before claiming, so even a run that dies mid-claim still
    // counts as an attempt and can't turn into a reopen-every-run loop.
    await updateStorageItem<ClaimAttempts>("epicClaimAttempts", (stored) => {
      const attempts = stored ?? {};
      toClaim = force ? pending : excludeRecentlyAttempted(pending, attempts, now);
      const stillListed = isComplete ? listed : [...listed, ...Object.keys(attempts).map((link) => ({ link }))];
      return updateClaimAttempts(attempts, toClaim, stillListed, now);
    });
    const waiting = pending.length - toClaim.length;
    if (waiting > 0) {
      await logActivity(`${Platforms.Epic}: ${waiting} ${waiting === 1 ? "game" : "games"} tried less than a day ago ${waiting === 1 ? "waits for its" : "wait for their"} retry`);
    }
    // Stops once a claim tab found the store signed out: the rest would only
    // land on Epic's sign-in page. "Claim now" skips the gate above, not this.
    if (toClaim.length > 0) await this.claimGames(toClaim, async () => !(await isSignedOut()));
  },

  // A claim tab's warning ("unfinished", "captcha", ...) clears only when a
  // later claim tab reports OK. Called once every listed game is claimed or
  // behind Epic's region gate, from a run whose sources all answered: no claim tab will open again, so the
  // warning and its "Try again" have nothing left to act on (issue #99: an
  // Android game's tab ended unfinished, and the game was no longer listed).
  // Kept while any Epic product tab is open, since a captcha may be waiting
  // there. Only a warning that is up is cleared and logged, so a run with
  // nothing to clear adds no line to the activity log.
  async clearSettledEpicClaimWarning() {
    const problem = activeProblem(await getStorageItem<PlatformHealth>(healthKey(Platforms.Epic, "claim")));
    if (!problem || (await this.openEpicProductKeys()).size > 0) return;
    await recordHealthOk(Platforms.Epic, new Date(), "claim");
    await logActivity(`${Platforms.Epic}: every listed game is claimed or not available here, and no claim tab is open, so the claim warning (${problem.problem}) is cleared`);
  },

  // The captcha warning's "Try again" (see HealthStatus): "Claim now" for Epic
  // alone, forced past the once-a-day retry limit, shown in progress and
  // recorded in Epic's health like any run. A game whose claim tab is still
  // open (on its captcha) gets no second tab: that one is still the user's.
  // In list-only mode it only lists, like every run: it would claim every
  // game Epic lists. The popup offers it there no more (canRetryClaim).
  async retryEpicClaim() {
    const { epicCheck, [LIST_ONLY_KEY]: listOnly } = await getStorageItems(["epicCheck", LIST_ONLY_KEY]);
    if (!resolvePlatformToggles({ epicCheck }).claimEpic) return;
    await this.getFreeGamesList(true, async () => {
      this.listOnlyThisRun = isListOnly(listOnly);
      await this.runStoreCheck(Platforms.Epic, true, () => this.getEpicGamesList(!this.listOnlyThisRun, true, true));
    }, "Try again");
  },

  async readListOnly(): Promise<boolean> {
    return isListOnly(await getStorageItem(LIST_ONLY_KEY));
  },

  // A card's "Claim" in list-only mode (see GameCard): the one game the user
  // picked, with the claim tab a run opens for it, at once (no once-a-day
  // limit, no signed-out pause: the user asked, as with "Claim now"). Only a
  // game in that store's stored list, at that list's address: the message's
  // link only finds it. Not through claimEpicGames:
  // they prune their claimed records to the games they're given, which would
  // wipe every other game's.
  // Only in list-only mode, where no run opens a claim tab: so a pick needs no
  // run lock, and a run ("Check now" included) can list alongside it. An Epic
  // pick holds its place until its tab closes (see claimGames), which can be
  // minutes. Picks wait for each other, so two quick clicks both claim, one
  // tab after the other.
  claimListedGame(data: unknown): Promise<void> {
    const claim = this.pickQueue.then(() => this.claimPickInListOnlyMode(data));
    this.pickQueue = claim.catch(() => undefined);
    return claim;
  },

  async claimPickInListOnlyMode(data: unknown) {
    const pick = parseGamePick(data);
    if (!pick) return;
    if (!(await this.readListOnly())) {
      await logActivity(`${pick.platform}: a game picked in the popup was not claimed, list-only mode is off`);
      return;
    }
    await this.claimPick(pick);
  },

  async claimPick(pick: GamePick) {
    const listed = await getStorageItem<FreeGame[]>(PICKABLE_GAME_LISTS[pick.platform]);
    const game = Array.isArray(listed) ? listed.find((entry) => entry?.link === pick.link && !entry.future) : undefined;
    if (!game) {
      await logActivity(`${pick.platform}: a game picked in the popup is not in its list, so not claimed`);
      return;
    }
    const flags = await getStorageItems(["steamCheck", "epicCheck", "gogCheck"]);
    if (!pickablePlatforms(flags, await this.readGrantedAccess()).has(pick.platform)) {
      await logActivity(`${pick.platform}: a game picked in the popup was not claimed, the store is off or lacks site access`);
      return;
    }
    if (!(await this.recordListedClaim(pick.platform, game))) return;
    await logActivity(`${pick.platform}: claiming ${pageAddress(game.link)}, picked in the popup`);
    await this.claimGames([game], undefined, { pickedByUser: true });
  },

  // Each store's own rules for one picked game (see claimListedGame), kept
  // together so another store's can be added. False when no claim tab is
  // needed: the game is on the account already, or (Epic) its claim tab is
  // still open. Otherwise the attempt is stamped where that store's runs
  // record theirs, so a run after list-only mode doesn't reopen it that day.
  async recordListedClaim(platform: PickablePlatform, game: FreeGame): Promise<boolean> {
    const now = new Date().toISOString();
    switch (platform) {
      case Platforms.Epic: {
        const key = epicProductKey(game.link);
        const claimed = (await getStorageItem<string[]>(EPIC_CLAIMED_KEY)) ?? [];
        if (key !== null && (claimed.includes(key) || (await this.openEpicProductKeys()).has(key))) return false;
        await this.stampClaimAttempt("epicClaimAttempts", game.link, now);
        return true;
      }
      case Platforms.GOG: {
        if (game.claimed === true) return false;
        const attempt: GogClaimAttempt = { title: game.title, at: now };
        await setStorageItem("gogClaimAttempt", attempt);
        return true;
      }
      case Platforms.Steam: {
        if (game.claimed === true) return false;
        await this.stampClaimAttempt(STEAM_CLAIM_ATTEMPTS_KEY, game.link, now);
        return true;
      }
    }
  },

  // One game's attempt, stamped; every other game's stays as it was.
  async stampClaimAttempt(key: string, link: string, at: string) {
    await updateStorageItem<ClaimAttempts>(key, (attempts) => ({ ...(attempts ?? {}), [link]: at }));
  },

  // Epic's claimed or region-locked record (see claimEpicGames), one more game.
  async addEpicProductKey(storageKey: string, key: string) {
    await updateStorageItem<unknown>(storageKey, (stored) => {
      const keys = readProductKeys(stored);
      return keys.includes(key) ? stored : [...keys, key];
    });
  },

  // Separate so tests can stand in for the tabs API.
  async openEpicProductKeys(): Promise<Set<string>> {
    const tabs = await browser.tabs.query({ url: "https://store.epicgames.com/*" });
    return new Set(tabs.map((tab) => epicProductKey(tab.url ?? "")).filter((key): key is string => key !== null));
  },

  // `force` is "Claim now" (see claimSteamGames).
  async getSteamGamesList(shouldClaim: boolean = true, force: boolean = false) {
    // Credentialed so the page carries the user's own header — an anonymous
    // request could never show a session.
    const response = assertStoreOk(await this.fetchStore(STEAM_GAMES_URL, { credentials: "include" }), "Steam's search page");
    const html = await response.text();
    // "No free game" and "no result list at all" both parse to null below;
    // only the second means the page changed.
    if (!hasSteamResultList(html)) throw new StoreChangedError("Steam's search page has no result list");

    // Read before the games: Steam rarely lists a free one, and no claim tab
    // (the only other place this gets recorded) opens without one. Only a
    // signed-in header counts — same reasoning as GOG's 401: the worker's
    // request is the one that may lack the cookie, so a signed-out page from
    // here isn't proof. A real Steam tab records that.
    if (parseSteamLoginState(html) === true) await recordLoginState(Platforms.Steam, true);

    const parsed = parseSteamFreeGames(html);
    // The result list is there but empty: nothing is free now, so the last
    // giveaway is over and leaves the popup.
    if (!parsed) {
      await setStorageItem("steamGames", []);
      return;
    }
    const currFreeGames: FreeGame[] = await getStorageItem("steamGames") || [];
    const owned = await this.loadSteamOwnedApps();
    // Without an answer the last known marks stand, rather than every game
    // reading as not owned until the next run.
    const gamesArr = owned
        ? markSteamOwned(parsed, owned)
        : parsed.map((game) => currFreeGames.some((g) => g?.link === game.link && g.claimed) ? { ...game, claimed: true } : game);

    // The whole current list, so the popup's in-library marks stay current
    // on runs that find nothing new.
    await setStorageItem('steamGames', gamesArr);
    if (shouldClaim) await this.claimSteamGames(gamesArr, force);
  },

  // A game is done once the account owns it (the in-library mark). Any other
  // listed game is claimed again at most once a day, and not while Steam is
  // recorded signed out, as with Epic. It used to be done as
  // soon as it was listed, so a claim that didn't land was never retried by a
  // scheduled run. `force` ("Claim now") skips the day and the signed-out gate.
  async claimSteamGames(listed: FreeGame[], force: boolean = false) {
    const pending = listed.filter((game) => !game.claimed);
    if (pending.length === 0) return;
    const isSignedOut = async () => (await getStorageItem<LoginState>(LOGIN_STATE_KEYS[Platforms.Steam])) === false;
    const wasSignedOut = await isSignedOut();
    if (!force && wasSignedOut) {
      await logActivity(`${Platforms.Steam}: signed out, so no claim tab opened`);
      return;
    }
    const now = new Date();
    let toClaim: FreeGame[] = [];
    // Recorded before claiming, so even a run that dies mid-claim still
    // counts as an attempt and can't turn into a reopen-every-run loop.
    await updateStorageItem<ClaimAttempts>(STEAM_CLAIM_ATTEMPTS_KEY, (stored) => {
      const attempts = stored ?? {};
      toClaim = force ? pending : excludeRecentlyAttempted(pending, attempts, now);
      return updateClaimAttempts(attempts, toClaim, listed, now);
    });
    const waiting = pending.length - toClaim.length;
    if (waiting > 0) {
      await logActivity(`${Platforms.Steam}: ${waiting} ${waiting === 1 ? "game" : "games"} tried less than a day ago ${waiting === 1 ? "waits for its" : "wait for their"} retry`);
    }
    // Stops once a claim tab's header records Steam signed out (see
    // steam.content.ts). A record from before a "Claim now" may be out of date,
    // and its first tab takes a few seconds to correct it: not a reason to stop.
    if (toClaim.length > 0) await this.claimGames(toClaim, async () => wasSignedOut || !(await isSignedOut()));
  },

  // Never throws: ownership only adds the in-library marks and spares a claim
  // tab, so a failed lookup costs neither the listing nor the claim.
  async loadSteamOwnedApps(): Promise<Set<number> | null> {
    try {
      const response = assertStoreOk(
          await this.fetchStore(STEAM_USERDATA_URL, { credentials: "include" }),
          "Steam's ownership lookup"
      );
      const owned = parseSteamOwnedApps(await response.json());
      if (!owned) console.warn("Steam's ownership lookup answered in an unexpected shape");
      return owned;
    } catch (e) {
      console.warn("Steam's ownership lookup failed:", e);
      return null;
    }
  },

  // GOG runs one giveaway at a time. Its game comes from the public homepage,
  // so it's listed signed in or not; only claiming needs the session. A 401
  // from the status is ambiguous here — the service worker may simply not
  // have attached the cookie — so it is thrown rather than recorded as
  // "signed out", letting checkGog retry from a real gog.com tab.
  async getGogGamesList(shouldClaim: boolean = true, force: boolean = false) {
    const lookup = await fetchGiveaway((input, init) => this.fetchStore(input, init));
    // No giveaway running clears the last one from the popup.
    await setStorageItem("gogGames", lookup.game ? [lookup.game] : []);
    if (lookup.unauthorized) {
      throw new SignedOutError("GOG giveaway status requires a signed-in session");
    }
    // Confirmed live: a signed-out request gets a 401 whether or not a
    // giveaway is running, so any other answer means the session went along.
    await recordLoginState(Platforms.GOG, true);
    const game = lookup.game;
    if (!game || lookup.isClaimed || !shouldClaim) return;

    // At most one claim tab per giveaway a day: the status only flips once
    // GOG has the claim, so a failing claim would otherwise reopen it every
    // run. `force` (manual claim) skips that.
    const now = new Date().toISOString();
    const lastAttempt = await getStorageItem<GogClaimAttempt>("gogClaimAttempt");
    if (!force && lastAttempt?.title === game.title && !areDatesDifferent(lastAttempt.at, now)) return;
    await setStorageItem("gogClaimAttempt", { title: game.title, at: now });
    await this.claimGames([game]);
  },

  // getGogGamesList's ambiguous 401 is settled by a real gog.com tab, but not
  // on every run (hourly at the shortest setting): at most once a day, and not
  // at all once a gog.com page has already said "signed out" — reopening it
  // would only repeat that. Signing in ends it either way: the worker's own
  // check then gets through. `force` (manual claim) skips both.
  // `shouldClaim` is false in list-only mode: the giveaway is only listed.
  async checkGog(force: boolean = false, shouldClaim: boolean = true) {
    try {
      await this.getGogGamesList(shouldClaim, force);
      await this.recordStoreOk(Platforms.GOG);
      return;
    } catch (e) {
      await this.recordStoreFailure(Platforms.GOG, e);
    }

    const now = new Date().toISOString();
    if (!force) {
      if ((await getStorageItem<LoginState>(LOGIN_STATE_KEYS[Platforms.GOG])) === false) return;
      const lastCheck = await getStorageItem<string>("gogLastTabCheck");
      if (lastCheck && !areDatesDifferent(lastCheck, now)) return;
    }

    // Flag set only after the tab/message actually goes out, so a failed
    // attempt is retried on the next run.
    await this.openTabAndSendActionToContent(GOG_HOME_URL, "getFreeGames");
    await setStorageItem("gogLastTabCheck", now);
  },

  // Sign-in only, asked for by the popup when it opens: GOG's content script
  // sees a session only on a gog.com visit, so a user who is already signed
  // in would stay "unchecked". Records only `true` (the worker's request may simply lack the
  // cookie, so a negative answer proves nothing), and never writes a game
  // list, health or `lastOpened`, opens a tab or claims. Throttled, and
  // skipped during a run, which records the same things itself.
  async recheckLogins(now: Date = new Date()) {
    if (this.isRunInProgress) return;
    const last = await getStorageItem<string>(LOGIN_RECHECK_AT_KEY);
    if (last && now.getTime() - new Date(last).getTime() < LOGIN_RECHECK_MIN_GAP_MS) return;
    await setStorageItem(LOGIN_RECHECK_AT_KEY, now.toISOString());

    const { gogCheck } = await getStorageItems(["gogCheck"]);
    const toggles = resolvePlatformToggles({ gogCheck });
    const granted = await this.readGrantedAccess();
    const fetchImpl = (input: RequestInfo | URL, init?: RequestInit) => this.fetchStore(input, init);

    const rechecks: [Platforms, boolean, () => Promise<void>][] = [
      [Platforms.GOG, toggles.claimGog && hasAccessFor(PLATFORM_ACCESS_TOGGLES[Platforms.GOG]!, granted), async () => {
        // Any answer but a 401 means the session went along (see getGogGamesList).
        const lookup = await fetchGiveaway(fetchImpl);
        if (!lookup.unauthorized) await recordLoginState(Platforms.GOG, true);
      }],
    ];
    for (const [platform, isEffective, recheck] of rechecks) {
      if (!isEffective) continue;
      try {
        if ((await getStorageItem<LoginState>(LOGIN_STATE_KEYS[platform])) === true) continue;
        await recheck();
      } catch (e) {
        console.error(`recheckLogins failed for ${platform}:`, e);
      }
    }
  },

  async clearGamesList() {
    await setStorageItem("epicGames", []);
    await setStorageItem("futureGames", []);
    await setStorageItem("steamGames", []);
    await setStorageItem("gogGames", []);
  },

  async setBadgeText(text: string) {
    await setActionBadgeText(text);
  }
};

// For the activity log. Never throws.
function extensionVersion(): string {
  try {
    return browser.runtime.getManifest().version;
  } catch {
    return "?";
  }
}

export default defineBackground(background);
