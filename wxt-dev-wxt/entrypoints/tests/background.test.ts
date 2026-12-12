// @vitest-environment node
// Lives under entrypoints/tests/ (not entrypoints/ root) so WXT doesn't treat it
// as a duplicate "background" entrypoint. Node env avoids the esbuild/jsdom clash
// from importing background.ts (which pulls in `#imports`).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing';
import { background } from '../background';
import { areDatesDifferent } from '../utils/scheduling';
import { Platforms } from '../enums/platforms';
import { getStorageItem, setStorageItem } from '../hooks/useStorage';
import { GOG_HOME_URL, fetchGiveaway } from '../utils/gogGiveaway';
import { AccessGroup } from '../utils/optionalAccess';
import { fetchWithRetry } from '../utils/network';
import { activeProblem, HEALTH_KEYS, healthKey, PlatformHealth, recordHealthError, recordHealthOk } from '../utils/health';
import { NetworkError, StoreChangedError } from '../utils/network';
import { WHATS_NEW_SEEN_KEY, WHATS_NEW_VERSION } from '../utils/whatsNew';
import { readActivityLog } from '../utils/activityLog';
import { storage } from '#imports';
import { LAST_CHECK_AT_KEY } from '../utils/newGames';
import { CLAIM_PROGRESS_KEY } from '../utils/claimProgress';

// Passthrough spies: only the recheckLogins suite swaps in answers.
vi.mock('../utils/gogGiveaway', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/gogGiveaway')>();
  return { ...actual, fetchGiveaway: vi.fn(actual.fetchGiveaway) };
});

// fake-browser implements neither `permissions` nor `scripting`. Every optional
// host reads as granted by default, so the suites below run with the full
// access those hosts had while they were still required; the access-specific
// tests narrow it per runner via readGrantedAccess. It does not implement the
// toolbar badge either (any run sets it).
beforeEach(() => {
  // Not in fake-browser either; the lifecycle suites below read what it was given.
  vi.spyOn(fakeBrowser.runtime, 'setUninstallURL' as never).mockResolvedValue(undefined as never);
  // getManifest throws in fake-browser; the uninstall address reads the version from it.
  vi.spyOn(fakeBrowser.runtime, 'getManifest' as never).mockReturnValue({ version: '4.1.0' } as never);
  vi.spyOn(fakeBrowser.permissions, 'contains').mockResolvedValue(true as never);
  vi.spyOn(fakeBrowser.action, 'setBadgeText' as never).mockResolvedValue(undefined as never);
  vi.spyOn(fakeBrowser.action, 'setBadgeBackgroundColor' as never).mockResolvedValue(undefined as never);
});

function withAccess(runner: { readGrantedAccess: () => Promise<ReadonlySet<AccessGroup>> }, groups: AccessGroup[]) {
  runner.readGrantedAccess = async () => new Set(groups);
}

describe('handleInstall', () => {
  beforeEach(() => {
    fakeBrowser.reset();
    // The install opens a tab; calls and stubs from one test must not leak into the next.
    vi.spyOn(fakeBrowser.tabs, 'create').mockReset().mockResolvedValue({} as never);
  });

  // A fresh install claims nothing: the user logs in to the stores first, and
  // the first claim is a one-shot alarm 30 minutes later.
  it('claims nothing at install', async () => {
    const runner = Object.create(background);
    let claims = 0;
    runner.getFreeGamesAndSetOpenedFlag = async () => { claims++; };
    runner.getFreeGamesList = async () => { claims++; };
    runner.listGamesAfterInstall = async () => {};

    await runner.handleInstall({ reason: 'install' });

    expect(claims).toBe(0);
    expect(await getStorageItem('lastOpened')).toBeNull();
    // The version stub reaches setUninstallPage's success path, not its catch.
    expect(fakeBrowser.runtime.setUninstallURL).toHaveBeenCalledWith(expect.stringContaining('&v=4.1.0&'));
  });

  it('waits 30 minutes from install', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-04T10:00:00Z'));
    const runner = Object.create(background);
    runner.listGamesAfterInstall = async () => {};

    await runner.handleInstall({ reason: 'install' });
    vi.useRealTimers();

    expect(await getStorageItem('firstClaimAt')).toBe('2026-12-04T10:30:00.000Z');
    expect((await fakeBrowser.alarms.get('firstClaim'))?.scheduledTime).toBe(Date.parse('2026-12-04T10:30:00.000Z'));
    expect(await getStorageItem('welcomePending')).toBe(true);
  });

  it('opens the setup section of the website', async () => {
    const create = vi.spyOn(fakeBrowser.tabs, 'create').mockResolvedValue({} as never);
    const runner = Object.create(background);
    runner.listGamesAfterInstall = async () => {};

    await runner.handleInstall({ reason: 'install' });

    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith({ url: 'https://svitspindler.com/free-game-claimer?welcome=1#setup', active: true });
  });

  it("opens the setup section in the popup's language when it has a translation", async () => {
    const englishGetMessage = fakeBrowser.i18n.getMessage;
    const getMessage = vi.spyOn(fakeBrowser.i18n, 'getMessage').mockImplementation(((name: string, substitutions?: string | string[]) =>
      name === 'catalogLocale' ? 'zh_CN' : englishGetMessage(name, substitutions)) as typeof englishGetMessage);
    const create = vi.spyOn(fakeBrowser.tabs, 'create').mockResolvedValue({} as never);
    const runner = Object.create(background);
    runner.listGamesAfterInstall = async () => {};

    try {
      await runner.handleInstall({ reason: 'install' });
    } finally {
      getMessage.mockRestore();
    }

    expect(create).toHaveBeenCalledWith({ url: 'https://svitspindler.com/free-game-claimer?welcome=1&lang=zh-CN#setup', active: true });
  });

  it('still lists and schedules when the tab cannot open', async () => {
    vi.spyOn(fakeBrowser.tabs, 'create').mockRejectedValue(new Error('no window') as never);
    const runner = Object.create(background);
    let listed = 0;
    runner.listGamesAfterInstall = async () => { listed++; };

    await runner.handleInstall({ reason: 'install' });

    expect(listed).toBe(1);
    expect(await getStorageItem('firstClaimAt')).not.toBeNull();
  });

  describe('uninstall address', () => {
    const uninstallUrl = (installed?: string) =>
      'https://svitspindler.com/uninstall?extension=Free+Game+Claimer&v=4.1.0&browser=chrome&lang=en-US' +
      (installed ? `&installed=${installed}` : '');

    beforeEach(() => {
      // One spy per test: calls from the global stub must not count.
      vi.mocked(fakeBrowser.runtime.setUninstallURL).mockClear();
    });

    it('is set on install with today as the install date, before the welcome tab opens', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-04T23:30:00Z'));
      const order: string[] = [];
      const set = vi.spyOn(fakeBrowser.runtime, 'setUninstallURL' as never).mockImplementation((async () => { order.push('uninstall'); }) as never);
      vi.spyOn(fakeBrowser.tabs, 'create').mockImplementation((async () => { order.push('tab'); return {}; }) as never);
      const runner = Object.create(background);
      runner.listGamesAfterInstall = async () => {};

      await runner.handleInstall({ reason: 'install' });
      vi.useRealTimers();

      expect(set).toHaveBeenCalledExactlyOnceWith(uninstallUrl('2026-12-04'));
      expect(order).toEqual(['uninstall', 'tab']);
      expect(await getStorageItem('installedOn')).toBe('2026-12-04');
    });

    it('is set again on an update with the saved date, and opens no tab', async () => {
      await setStorageItem('installedOn', '2026-11-20');
      const set = vi.spyOn(fakeBrowser.runtime, 'setUninstallURL' as never).mockResolvedValue(undefined as never);
      const create = vi.spyOn(fakeBrowser.tabs, 'create').mockResolvedValue({} as never);
      const runner = Object.create(background);

      await runner.handleInstall({ reason: 'update', previousVersion: '4.0.0' });

      expect(set).toHaveBeenCalledExactlyOnceWith(uninstallUrl('2026-11-20'));
      expect(create).not.toHaveBeenCalled();
    });

    it('leaves installed out for a user who updated from before the date was saved', async () => {
      const set = vi.spyOn(fakeBrowser.runtime, 'setUninstallURL' as never).mockResolvedValue(undefined as never);
      const runner = Object.create(background);

      await runner.handleInstall({ reason: 'update', previousVersion: '3.6.0' });

      expect(set).toHaveBeenCalledExactlyOnceWith(uninstallUrl());
      expect(String(set.mock.calls[0][0])).not.toContain('undefined');
    });

    it('is set again when the browser starts', async () => {
      await setStorageItem('installedOn', '2026-11-20');
      const set = vi.spyOn(fakeBrowser.runtime, 'setUninstallURL' as never).mockResolvedValue(undefined as never);
      const create = vi.spyOn(fakeBrowser.tabs, 'create').mockResolvedValue({} as never);
      const runner = Object.create(background);
      runner.checkIfActiveAndDue = async () => {};

      await runner.handleStartup();

      expect(set).toHaveBeenCalledExactlyOnceWith(uninstallUrl('2026-11-20'));
      expect(create).not.toHaveBeenCalled();
    });

    it('still lists, schedules and opens the tab when the browser refuses the address', async () => {
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.spyOn(fakeBrowser.runtime, 'setUninstallURL' as never).mockRejectedValue(new Error('not supported') as never);
      const create = vi.spyOn(fakeBrowser.tabs, 'create').mockResolvedValue({} as never);
      const runner = Object.create(background);
      let listed = 0;
      runner.listGamesAfterInstall = async () => { listed++; };

      await expect(runner.handleInstall({ reason: 'install' })).resolves.toBeUndefined();

      expect(listed).toBe(1);
      expect(create).toHaveBeenCalledTimes(1);
      expect(errors).toHaveBeenCalled();
      errors.mockRestore();
    });
  });

  it('lists the games after install', async () => {
    const runner = Object.create(background);
    let listed = 0;
    runner.listGamesAfterInstall = async () => { listed++; };

    await runner.handleInstall({ reason: 'install' });

    expect(listed).toBe(1);
  });

  it('opens nothing on an update', async () => {
    vi.spyOn(fakeBrowser.action, 'setBadgeText').mockResolvedValue(undefined as never);
    vi.spyOn(fakeBrowser.action, 'setBadgeBackgroundColor').mockResolvedValue(undefined as never);
    const create = vi.spyOn(fakeBrowser.tabs, 'create').mockResolvedValue({} as never);
    const runner = Object.create(background);

    await runner.handleInstall({ reason: 'update', previousVersion: '4.0.0' });

    expect(create).not.toHaveBeenCalled();
    expect(await getStorageItem('firstClaimAt')).toBeNull();
  });

  // IndieGala and Prime Gaming are gone: their lists and settings go too.
  it('removes what was stored for the removed stores on an update, and keeps the rest', async () => {
    await setStorageItem('primeGamingGames', [{ title: 'Offer' }]);
    await setStorageItem('indieGalaCheck', true);
    await setStorageItem('gogCheck', true);
    const runner = Object.create(background);

    await runner.handleInstall({ reason: 'update', previousVersion: '4.2.0' });

    expect(await getStorageItem('primeGamingGames')).toBeNull();
    expect(await getStorageItem('indieGalaCheck')).toBeNull();
    expect(await getStorageItem('gogCheck')).toBe(true);
  });

  it('only sets the update badge on an update, never triggers a check', async () => {
    // fake-browser doesn't implement action.setBadgeText/setBadgeBackgroundColor
    // (the update branch's own, pre-existing behavior, unrelated to this test).
    vi.spyOn(fakeBrowser.action, 'setBadgeText').mockResolvedValue(undefined as never);
    vi.spyOn(fakeBrowser.action, 'setBadgeBackgroundColor').mockResolvedValue(undefined as never);

    const runner = Object.create(background);
    let calls = 0;
    runner.getFreeGamesAndSetOpenedFlag = async () => { calls++; };

    runner.handleInstall({ reason: 'update' });
    await new Promise(process.nextTick);

    expect(calls).toBe(0);
  });

  // A new user has nothing to compare with: "what's new" is for updates.
  it("marks this release's notes as seen on a fresh install, before the games are listed", async () => {
    const runner = Object.create(background);
    let seenAtCheck: unknown = 'not checked';
    runner.listGamesAfterInstall = async () => {
      seenAtCheck = await getStorageItem(WHATS_NEW_SEEN_KEY);
    };

    await runner.handleInstall({ reason: 'install' });

    expect(await getStorageItem(WHATS_NEW_SEEN_KEY)).toBe(WHATS_NEW_VERSION);
    // The listing can run for minutes; the popup may open meanwhile.
    expect(seenAtCheck).toBe(WHATS_NEW_VERSION);
  });

  it('still schedules the first claim when the notes cannot be marked seen', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const set = vi.spyOn(fakeBrowser.storage.local, 'set').mockRejectedValueOnce(new Error('quota') as never);
    const runner = Object.create(background);
    let listed = 0;
    runner.listGamesAfterInstall = async () => { listed++; };

    await runner.handleInstall({ reason: 'install' });

    expect(listed).toBe(1);
    expect(await fakeBrowser.alarms.get('firstClaim')).toBeDefined();
    expect(errors).toHaveBeenCalled();
    set.mockRestore();
    errors.mockRestore();
  });

  // When an update happened, next to what went wrong after it (#21, #24).
  it('logs an install and an update with their versions', async () => {
    vi.spyOn(fakeBrowser.action, 'setBadgeText').mockResolvedValue(undefined as never);
    vi.spyOn(fakeBrowser.action, 'setBadgeBackgroundColor').mockResolvedValue(undefined as never);
    vi.spyOn(fakeBrowser.runtime, 'getManifest' as never).mockReturnValue({ version: '4.0.1' } as never);
    const runner = Object.create(background);
    runner.listGamesAfterInstall = async () => {};

    await runner.handleInstall({ reason: 'install' });
    await runner.handleInstall({ reason: 'update', previousVersion: '4.0.0' });

    const firstClaimAt = await getStorageItem('firstClaimAt');
    expect((await readActivityLog()).map((entry) => entry.text)).toEqual([`installed 4.0.1; first claim ${firstClaimAt}`, 'updated from 4.0.0 to 4.0.1']);
  });

  it("leaves the notes unseen on an update, so an existing user is told what's new", async () => {
    vi.spyOn(fakeBrowser.action, 'setBadgeText').mockResolvedValue(undefined as never);
    vi.spyOn(fakeBrowser.action, 'setBadgeBackgroundColor').mockResolvedValue(undefined as never);
    const runner = Object.create(background);
    runner.getFreeGamesAndSetOpenedFlag = async () => {};

    await runner.handleInstall({ reason: 'update' });

    expect(await getStorageItem(WHATS_NEW_SEEN_KEY)).toBeNull();
  });
});

describe('first claim wait', () => {
  const minutesFromNow = (minutes: number) => new Date(Date.now() + minutes * 60 * 1000).toISOString();

  beforeEach(() => {
    fakeBrowser.reset();
  });

  function countingRunner() {
    const runner = Object.create(background);
    const state = { claims: 0 };
    runner.getFreeGamesAndSetOpenedFlag = async () => { state.claims++; };
    return { runner, state };
  }

  it('skips a due check during the wait', async () => {
    await setStorageItem('firstClaimAt', minutesFromNow(20));
    const { runner, state } = countingRunner();

    await runner.checkAndClaimIfDue('daily');

    expect(state.claims).toBe(0);
  });

  it('claims once the wait is over', async () => {
    await setStorageItem('firstClaimAt', minutesFromNow(-1));
    const { runner, state } = countingRunner();

    await runner.checkAndClaimIfDue('daily');

    expect(state.claims).toBe(1);
  });

  it('the first-claim alarm claims without comparing the time', async () => {
    await setStorageItem('firstClaimAt', new Date(Date.now() + 1000).toISOString());
    const { runner, state } = countingRunner();

    await runner.handleFirstClaimAlarm();

    expect(await getStorageItem('firstClaimAt')).toBeNull();
    expect(state.claims).toBe(1);
  });

  it('the first-claim alarm waits 5 minutes while a run is going', async () => {
    const firstClaimAt = minutesFromNow(1);
    await setStorageItem('firstClaimAt', firstClaimAt);
    const { runner, state } = countingRunner();
    runner.isRunInProgress = true;

    await runner.handleFirstClaimAlarm();

    expect(state.claims).toBe(0);
    const alarm = await fakeBrowser.alarms.get('firstClaim');
    expect(alarm).toBeDefined();
    expect(Math.abs(alarm!.scheduledTime - (Date.now() + 5 * 60 * 1000))).toBeLessThan(5000);
    expect(await getStorageItem('firstClaimAt')).toBe(firstClaimAt);
  });

  it('recreates the first-claim alarm on start while waiting', async () => {
    const firstClaimAt = minutesFromNow(20);
    await setStorageItem('firstClaimAt', firstClaimAt);
    const runner = Object.create(background);

    await runner.initializeAlarms();

    expect((await fakeBrowser.alarms.get('firstClaim'))?.scheduledTime).toBe(Date.parse(firstClaimAt));
  });

  it('creates no first-claim alarm on start without a firstClaimAt', async () => {
    const runner = Object.create(background);

    await runner.initializeAlarms();

    expect(await fakeBrowser.alarms.get('firstClaim')).toBeUndefined();
  });

  it('creates no first-claim alarm on start once a run has stamped lastOpened', async () => {
    await setStorageItem('firstClaimAt', minutesFromNow(-5));
    await setStorageItem('lastOpened', new Date().toISOString());
    const runner = Object.create(background);

    await runner.initializeAlarms();

    expect(await fakeBrowser.alarms.get('firstClaim')).toBeUndefined();
  });

  it('recreates a lost first-claim alarm whose time has passed, a minute out', async () => {
    await setStorageItem('firstClaimAt', minutesFromNow(-5));
    const runner = Object.create(background);

    await runner.initializeAlarms();

    const alarm = await fakeBrowser.alarms.get('firstClaim');
    expect(alarm).toBeDefined();
    expect(Math.abs(alarm!.scheduledTime - (Date.now() + 60 * 1000))).toBeLessThan(5000);
  });

  it('claims when Auto-claim is switched on after the wait', async () => {
    await setStorageItem('active', false);
    await setStorageItem('firstClaimAt', minutesFromNow(1));
    const { runner, state } = countingRunner();

    await runner.handleFirstClaimAlarm();
    expect(state.claims).toBe(0);

    await setStorageItem('active', true);
    await runner.checkIfActiveAndDue();
    expect(state.claims).toBe(1);
  });
});

describe('ending the first claim wait', () => {
  beforeEach(() => {
    fakeBrowser.reset();
  });

  // The failure test rejects alarms.clear and silences console.error.
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const firstClaimAt = new Date(Date.now() + 20 * 60 * 1000).toISOString();

  async function startWaiting() {
    await setStorageItem('firstClaimAt', firstClaimAt);
    await setStorageItem('welcomePending', true);
    await fakeBrowser.alarms.create('firstClaim', { when: Date.parse(firstClaimAt) });
  }

  it('a run that reached a store ends the wait', async () => {
    await startWaiting();
    const runner = Object.create(background);

    await runner.getFreeGamesList(true, async () => { runner.storeChecksThisRun = 1; });

    expect(await getStorageItem('firstClaimAt')).toBeNull();
    expect(await getStorageItem('welcomePending')).toBe(false);
    expect(await fakeBrowser.alarms.get('firstClaim')).toBeUndefined();
    expect(await getStorageItem('lastOpened')).toBeTruthy();
  });

  it('keeps the wait when the run reached no store', async () => {
    await startWaiting();
    const runner = Object.create(background);

    await runner.getFreeGamesList(true, async () => {
      runner.storeChecksThisRun = 2;
      runner.unreachableStoresThisRun = 2;
    });

    expect(await getStorageItem('firstClaimAt')).toBe(firstClaimAt);
    expect(await getStorageItem('welcomePending')).toBe(true);
    expect(await fakeBrowser.alarms.get('firstClaim')).toBeDefined();
    expect(await getStorageItem('lastOpened')).toBeFalsy();
  });

  it('leaves an existing user alone: no lastOpened stamp, no alarm cleared', async () => {
    const clear = vi.spyOn(fakeBrowser.alarms, 'clear');
    const runner = Object.create(background);

    await runner.getFreeGamesList(true, async () => { runner.storeChecksThisRun = 1; });

    expect(await getStorageItem('lastOpened')).toBeNull();
    expect(clear).not.toHaveBeenCalled();
  });

  it('ends the wait after the alarm already cleared firstClaimAt', async () => {
    await setStorageItem('welcomePending', true);
    const runner = Object.create(background);

    await runner.getFreeGamesList(true, async () => { runner.storeChecksThisRun = 1; });

    expect(await getStorageItem('welcomePending')).toBe(false);
  });

  it('does not move an existing lastOpened', async () => {
    await startWaiting();
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    await setStorageItem('lastOpened', yesterday);
    const runner = Object.create(background);

    await runner.getFreeGamesList(true, async () => { runner.storeChecksThisRun = 1; });

    expect(await getStorageItem('lastOpened')).toBe(yesterday);
  });

  it('a failed write does not break the run', async () => {
    await startWaiting();
    const runner = Object.create(background);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(fakeBrowser.alarms, 'clear').mockRejectedValue(new Error('boom'));

    await runner.getFreeGamesList(true, async () => { runner.storeChecksThisRun = 1; });

    expect(runner.isRunInProgress).toBe(false);
    expect(await getStorageItem('isClaiming')).toBe(false);
    expect((await readActivityLog()).some((entry) => entry.text.includes('error in endFirstClaimWait'))).toBe(true);
  });
});

describe('power button', () => {
  beforeEach(() => {
    fakeBrowser.reset();
  });

  function powerRunner() {
    const runner = Object.create(background);
    runner.initializeAlarms = async () => {};
    let checks = 0;
    runner.getFreeGamesAndSetOpenedFlag = async () => { checks++; };
    return { runner, checks: () => checks };
  }

  it('checks right away when switched on', async () => {
    await setStorageItem('active', true);
    const { runner, checks } = powerRunner();

    await runner.handleMessage({ target: 'background', action: 'updateActive' });

    expect(checks()).toBe(1);
  });

  it('does not check when switched off', async () => {
    await setStorageItem('active', false);
    const { runner, checks } = powerRunner();

    await runner.handleMessage({ target: 'background', action: 'updateActive' });

    expect(checks()).toBe(0);
  });

  it('still respects the frequency when switched on again the same day', async () => {
    await setStorageItem('active', true);
    await setStorageItem('lastOpened', new Date().toISOString());
    const { runner, checks } = powerRunner();

    await runner.handleMessage({ target: 'background', action: 'updateActive' });

    expect(checks()).toBe(0);
  });
});

describe('claim hour (Once Daily)', () => {
  beforeEach(() => {
    fakeBrowser.reset();
    vi.useFakeTimers({ toFake: ['Date'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function dueRunner() {
    const runner = Object.create(background);
    let checks = 0;
    runner.getFreeGamesAndSetOpenedFlag = async () => { checks++; };
    return { runner, checks: () => checks };
  }

  it('waits for the chosen hour before the day\'s claim', async () => {
    await setStorageItem('claimFrequency', 'daily');
    await setStorageItem('claimHour', 18);
    await setStorageItem('lastOpened', new Date(2026, 10, 5, 20).toISOString());
    const { runner, checks } = dueRunner();

    vi.setSystemTime(new Date(2026, 10, 6, 9));
    await runner.checkIfActiveAndDue();
    expect(checks()).toBe(0);

    vi.setSystemTime(new Date(2026, 10, 6, 18, 0, 5));
    await runner.checkIfActiveAndDue();
    expect(checks()).toBe(1);
  });

  // An hourly alarm on the hour, so the chosen hour is caught on time and a
  // laptop asleep at that hour claims within the hour it wakes up in.
  it('checks every hour on the hour once an hour is chosen', async () => {
    await setStorageItem('claimFrequency', 'daily');
    await setStorageItem('claimHour', 18);
    vi.setSystemTime(new Date(2026, 10, 6, 9, 41));
    const runner = Object.create(background);

    await runner.initializeAlarms();

    const alarm = await fakeBrowser.alarms.get('checkFreeGames');
    expect(alarm?.periodInMinutes).toBe(60);
    expect(alarm?.scheduledTime).toBe(new Date(2026, 10, 6, 10).getTime());
  });

  it('moves an hourly alarm that isn\'t on the hour once an hour is chosen', async () => {
    await setStorageItem('claimFrequency', 'daily');
    await setStorageItem('claimHour', 18);
    vi.setSystemTime(new Date(2026, 10, 6, 9, 41));
    await fakeBrowser.alarms.create('checkFreeGames', { when: new Date(2026, 10, 6, 10, 17).getTime(), periodInMinutes: 60 });
    const runner = Object.create(background);

    await runner.initializeAlarms();

    expect((await fakeBrowser.alarms.get('checkFreeGames'))?.scheduledTime).toBe(new Date(2026, 10, 6, 10).getTime());
  });

  it('keeps the plain daily alarm with no hour chosen', async () => {
    await setStorageItem('claimFrequency', 'daily');
    const runner = Object.create(background);

    await runner.initializeAlarms();

    expect((await fakeBrowser.alarms.get('checkFreeGames'))?.periodInMinutes).toBe(1440);
  });
});

describe('found-issue fixes', () => {
  beforeEach(() => {
    fakeBrowser.reset();
  });

  // A tab whose content script never takes the message has nothing driving
  // it: left open, it just sits there (the Firefox Epic report).
  it('closes a tab whose content script never answered', async () => {
    const create = vi.spyOn(fakeBrowser.tabs, 'create').mockResolvedValue({ id: 5 } as never);
    const remove = vi.spyOn(fakeBrowser.tabs, 'remove').mockResolvedValue(undefined as never);
    const runner = Object.create(background);
    runner.waitForTabToLoad = async () => {};
    runner.sendMessageWithRetry = async () => { throw new Error('Could not establish connection'); };

    await expect(runner.openTabAndSendActionToContent('https://www.gog.com/de/', 'claimGiveaway')).rejects.toThrow();

    expect(remove).toHaveBeenCalledWith(5);
    create.mockRestore();
    remove.mockRestore();
  });

  // claimGames waits on an Epic claim tab with it.
  it('gives back the id of the tab it opened, once its content script has the message', async () => {
    const create = vi.spyOn(fakeBrowser.tabs, 'create').mockResolvedValue({ id: 9 } as never);
    const runner = Object.create(background);
    runner.waitForTabToLoad = async () => {};
    runner.sendMessageWithRetry = async () => undefined;

    try {
      expect(await runner.openTabAndSendActionToContent('https://store.epicgames.com/en-US/p/a', 'claimGames')).toBe(9);
    } finally {
      create.mockRestore();
    }
  });
});

describe('manual claim', () => {
  beforeEach(() => {
    fakeBrowser.reset();
  });

  // "Claim now" skips the retry cooldowns and daily gates.
  it('runs the checks forced', async () => {
    const runner = Object.create(background);
    runner.clearGamesList = async () => {};
    const forcedArgs: boolean[] = [];
    runner.runFreeGamesChecks = async (force: boolean) => { forcedArgs.push(force); };

    await runner.handleMessage({ target: 'background', action: 'claim' });

    expect(forcedArgs).toEqual([true]);
  });

  it('runFreeGamesChecks forwards force to getEpicGamesList', async () => {
    const runner = Object.create(background);
    const epicArgs: [boolean, boolean][] = [];
    runner.getEpicGamesList = async (shouldClaim: boolean, force: boolean) => { epicArgs.push([shouldClaim, force]); };
    runner.getSteamGamesList = async () => {};
    runner.checkGog = async () => {};

    await runner.runFreeGamesChecks(true);
    await runner.runFreeGamesChecks();

    expect(epicArgs).toEqual([[true, true], [true, false]]);
  });

  it('runFreeGamesChecks forwards force to checkGog', async () => {
    await setStorageItem('gogCheck', true);
    const runner = Object.create(background);
    runner.getEpicGamesList = async () => {};
    runner.getSteamGamesList = async () => {};
    const gogArgs: boolean[] = [];
    runner.checkGog = async (force: boolean) => { gogArgs.push(force); };

    await runner.runFreeGamesChecks(true);
    await runner.runFreeGamesChecks();

    expect(gogArgs).toEqual([true, false]);
  });
});

// Only status and body are read from these.
function respondWith(status: number, body: string) {
  return vi.fn(async () => new Response(body, { status }));
}

// GOG's homepage with Dead Age 2 as the running giveaway (or none), cut down
// to the store state the extension reads (shape confirmed live, Nov 2026).
function gogHomepage(withGiveaway = true): string {
  const sectionId = 'giveaway-section';
  const state = {
    'sections.gog/v1/pages/2f?locale=en-US': {
      status: 200,
      body: { sections: withGiveaway ? [{ sectionId, sectionType: 'GIVEAWAY_SECTION' }] : [] },
    },
    [`sections.gog/v1/pages/2f/sections/${sectionId}?locale=en-US`]: {
      status: 200,
      body: { properties: { endDate: '2099-01-01T00:00:00Z', product: { title: 'Dead Age 2', slug: 'dead_age_2' } } },
    },
  };
  return `<script id="gogcom-store-state" type="application/json">${JSON.stringify(state)}</script>`;
}

// The homepage answers 200; the giveaway status answers as given.
function gogRespondWith(status: number, body: string, withGiveaway = true) {
  return vi.fn(async (input: RequestInfo | URL) => String(input).endsWith('/giveaway/status')
    ? new Response(body, { status })
    : new Response(gogHomepage(withGiveaway), { status: 200 }));
}

describe('login state from the background checks', () => {
  beforeEach(() => {
    fakeBrowser.reset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // Regression (3.0 reports: "won't log in even though I'm logged in"): the
  // worker's own checks reached the signed-in account, but only a store tab
  // ever recorded the session, and no tab opens while nothing is claimable.
  it('records a signed-in GOG session once the worker\'s status check gets through', async () => {
    vi.stubGlobal('fetch', gogRespondWith(404, '{"message":"No active giveaway"}', false));
    const runner = Object.create(background);

    await runner.getGogGamesList(true);

    expect(await getStorageItem('gogLoggedIn')).toBe(true);
  });

  it('leaves the GOG login state alone on the worker\'s ambiguous 401', async () => {
    vi.stubGlobal('fetch', gogRespondWith(401, '{"message":"Unauthorized"}'));
    const runner = Object.create(background);

    await expect(runner.getGogGamesList(true)).rejects.toThrow();

    expect(await getStorageItem('gogLoggedIn')).toBeNull();
  });

  it('records a signed-in Steam session from the fetched page, even with no free game', async () => {
    const fetchMock = respondWith(200, '<div id="global_actions"><div id="account_pulldown"></div></div><div id="search_result_container"></div>');
    vi.stubGlobal('fetch', fetchMock);
    const runner = Object.create(background);

    await runner.getSteamGamesList(true);

    expect(await getStorageItem('steamLoggedIn')).toBe(true);
    // An uncredentialed request is anonymous and could never show a session.
    expect(fetchMock.mock.calls[0]).toEqual([expect.any(String), expect.objectContaining({ credentials: 'include' })]);
  });

  // Same reasoning as GOG's 401: the worker's request is the one that may
  // lack the cookie, so only a real Steam tab may record "signed out".
  it('does not record a signed-out Steam session from the worker\'s fetch', async () => {
    vi.stubGlobal('fetch', respondWith(200, '<div id="global_actions"><a>sign in</a></div><div id="search_result_container"></div>'));
    const runner = Object.create(background);

    await runner.getSteamGamesList(true);

    expect(await getStorageItem('steamLoggedIn')).toBeNull();
  });
});

describe('checkGog', () => {
  beforeEach(() => {
    fakeBrowser.reset();
  });

  const unauthorized = async () => { throw new Error('GOG giveaway status requires a signed-in session'); };

  function gogRunner(lookup: () => Promise<void>) {
    const runner = Object.create(background);
    runner.getGogGamesList = lookup;
    const opened: { url: string; action: string }[] = [];
    runner.openTabAndSendActionToContent = async (url: string, action: string) => {
      opened.push({ url, action });
    };
    return { runner, opened };
  }

  it('opens no tab when the worker\'s own check succeeds', async () => {
    const { runner, opened } = gogRunner(async () => {});

    await runner.checkGog();

    expect(opened).toEqual([]);
  });

  it('falls back to a real gog.com tab when the worker\'s check is unauthorized', async () => {
    const { runner, opened } = gogRunner(unauthorized);

    await runner.checkGog();

    expect(opened).toEqual([{ url: GOG_HOME_URL, action: 'getFreeGames' }]);
  });

  // Regression (3.0): gog.com opened on every scheduled run, hourly at the
  // shortest setting, with nothing to claim.
  it('does not reopen the fallback tab on the same calendar day', async () => {
    const { runner, opened } = gogRunner(unauthorized);

    await runner.checkGog();
    await runner.checkGog();

    expect(opened).toHaveLength(1);
  });

  it('opens no fallback tab once a gog.com page has reported the account signed out', async () => {
    await setStorageItem('gogLoggedIn', false);
    const { runner, opened } = gogRunner(unauthorized);

    await runner.checkGog();

    expect(opened).toEqual([]);
  });

  it('opens the fallback tab regardless when forced (a manual claim)', async () => {
    await setStorageItem('gogLoggedIn', false);
    const { runner, opened } = gogRunner(unauthorized);

    await runner.checkGog();
    await runner.checkGog(true);
    await runner.checkGog(true);

    expect(opened).toHaveLength(2);
  });

  it('does not record the fallback date when opening the tab fails, so the next run retries', async () => {
    const { runner } = gogRunner(unauthorized);
    runner.openTabAndSendActionToContent = async () => { throw new Error('tab never loaded'); };

    await expect(runner.checkGog()).rejects.toThrow();

    expect(await getStorageItem('gogLastTabCheck')).toBeNull();
  });
});

describe('recheckLogins', () => {
  const NOW = new Date('2026-12-04T10:00:00Z');
  const LOGIN_KEYS = ['gogLoggedIn', 'epicLoggedIn', 'steamLoggedIn'];
  const GAME_KEYS = ['gogGames'];
  const aGame = (platform: Platforms) => ({ title: 'T', platform, link: 'https://example.com/', img: '' });

  // Every store's answer is stubbed; each test overrides what it needs.
  function recheckRunner(answers: {
    gog?: { unauthorized: boolean };
  } = {}) {
    const runner = Object.create(background);
    withAccess(runner, ['gog']);
    runner.isRunInProgress = false;
    const calls = { gog: 0 };
    vi.mocked(fetchGiveaway).mockImplementation((async () => {
      calls.gog++;
      return { game: aGame(Platforms.GOG), isClaimed: false, unauthorized: answers.gog?.unauthorized ?? false };
    }) as never);
    return { runner, calls };
  }

  beforeEach(() => {
    fakeBrowser.reset();
  });

  afterEach(() => {
    vi.mocked(fetchGiveaway).mockReset();
    // The tabs.create spy of "opens no tab and claims nothing".
    vi.restoreAllMocks();
  });

  async function enableAll() {
    await setStorageItem('gogCheck', true);
  }

  it('records GOG as signed in from the status', async () => {
    await enableAll();
    const { runner } = recheckRunner();
    await runner.recheckLogins(NOW);
    expect(await getStorageItem('gogLoggedIn')).toBe(true);
  });

  it('records nothing on a signed-out answer', async () => {
    await enableAll();
    const { runner } = recheckRunner({ gog: { unauthorized: true } });
    await runner.recheckLogins(NOW);
    for (const key of LOGIN_KEYS) expect(await getStorageItem(key)).toBeNull();
  });

  it('writes no game list', async () => {
    await enableAll();
    const { runner } = recheckRunner();
    await runner.recheckLogins(NOW);
    for (const key of GAME_KEYS) expect(await getStorageItem(key)).toBeNull();
  });

  it('opens no tab and claims nothing', async () => {
    await enableAll();
    const { runner } = recheckRunner();
    const create = vi.spyOn(fakeBrowser.tabs, 'create').mockClear().mockResolvedValue({} as never);
    runner.claimGames = vi.fn();
    runner.openTabAndSendActionToContent = vi.fn();
    await runner.recheckLogins(NOW);
    expect(create).not.toHaveBeenCalled();
    expect(runner.claimGames).not.toHaveBeenCalled();
    expect(runner.openTabAndSendActionToContent).not.toHaveBeenCalled();
  });

  it('skips signed-in stores', async () => {
    await enableAll();
    await setStorageItem('gogLoggedIn', true);
    const { runner, calls } = recheckRunner();
    await runner.recheckLogins(NOW);
    expect(calls).toEqual({ gog: 0 });
  });

  it('skips stores switched off or without access', async () => {
    await setStorageItem('gogCheck', true);
    const { runner, calls } = recheckRunner();
    withAccess(runner, []);
    await runner.recheckLogins(NOW);
    expect(calls).toEqual({ gog: 0 });

    await setStorageItem('gogCheck', false);
    withAccess(runner, ['gog']);
    await setStorageItem('loginRecheckAt', null);
    await runner.recheckLogins(NOW);
    expect(calls).toEqual({ gog: 0 });

    await setStorageItem('gogCheck', true);
    await setStorageItem('loginRecheckAt', null);
    await runner.recheckLogins(NOW);
    expect(calls).toEqual({ gog: 1 });
  });

  it('never rechecks Epic or Steam', async () => {
    await enableAll();
    const { runner } = recheckRunner();
    runner.getEpicGamesList = vi.fn();
    runner.getSteamGamesList = vi.fn();
    await runner.recheckLogins(NOW);
    expect(runner.getEpicGamesList).not.toHaveBeenCalled();
    expect(runner.getSteamGamesList).not.toHaveBeenCalled();
    expect(await getStorageItem('epicLoggedIn')).toBeNull();
    expect(await getStorageItem('steamLoggedIn')).toBeNull();
  });

  it('throttles rechecks', async () => {
    await enableAll();
    const { runner, calls } = recheckRunner({ gog: { unauthorized: true } });
    await runner.recheckLogins(NOW);
    await runner.recheckLogins(new Date(NOW.getTime() + 60_000));
    expect(calls.gog).toBe(1);
    await runner.recheckLogins(new Date(NOW.getTime() + 121_000));
    expect(calls.gog).toBe(2);
  });

  it('skips while a run is going', async () => {
    await enableAll();
    const { runner, calls } = recheckRunner();
    runner.isRunInProgress = true;
    await runner.recheckLogins(NOW);
    expect(calls).toEqual({ gog: 0 });
    expect(await getStorageItem('loginRecheckAt')).toBeNull();
  });

  it('logs a store that throws instead of rejecting', async () => {
    await enableAll();
    const { runner } = recheckRunner();
    vi.mocked(fetchGiveaway).mockRejectedValue(new Error('offline'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await runner.recheckLogins(NOW);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
    expect(await getStorageItem('gogLoggedIn')).toBeNull();
  });

  it('the "recheckLogins" message runs it', async () => {
    const runner = Object.create(background);
    runner.recheckLogins = vi.fn();
    await runner.handleMessage({ target: 'background', action: 'recheckLogins' });
    expect(runner.recheckLogins).toHaveBeenCalledTimes(1);
  });

  it('the old "checkPlatformLogin" message does nothing', async () => {
    const runner = Object.create(background);
    runner.recheckLogins = vi.fn();
    runner.getSteamGamesList = vi.fn();
    runner.openTabAndSendActionToContent = vi.fn();
    await runner.handleMessage({ target: 'background', action: 'checkPlatformLogin', data: { platform: Platforms.Steam } });
    expect(runner.recheckLogins).not.toHaveBeenCalled();
    expect(runner.getSteamGamesList).not.toHaveBeenCalled();
    expect(runner.openTabAndSendActionToContent).not.toHaveBeenCalled();
  });
});

describe('claimGames resilience', () => {
  it('opens every game even when an earlier claim throws', async () => {
    const opened: string[] = [];
    const runner = Object.create(background);
    runner.openTabAndSendActionToContent = async (url: string) => {
      opened.push(url);
      if (opened.length === 1) throw new Error('Receiving end does not exist');
    };
    runner.wait = async () => {};
    runner.setBadgeText = async () => {};

    await runner.claimGames([
      { title: 'A', platform: Platforms.Epic, link: 'https://store.epicgames.com/en-US/p/a' },
      { title: 'B', platform: Platforms.Epic, link: 'https://store.epicgames.com/en-US/p/b' },
    ] as any);

    expect(opened).toHaveLength(2);
    expect(opened[1]).toContain('/p/b');
  });

  // The run's badge comes at its end (see 'the toolbar badge after a run').
  it('dedupes games sharing the same link into a single tab, and sets no badge', async () => {
    const opened: string[] = [];
    const badgeTexts: string[] = [];
    const runner = Object.create(background);
    runner.openTabAndSendActionToContent = async (url: string) => {
      opened.push(url);
    };
    runner.wait = async () => {};
    runner.setBadgeText = async (text: string) => {
      badgeTexts.push(text);
    };

    // Two entries pointing at the same claim page collapse to one visit.
    const sharedLink = 'https://www.gog.com/de/';
    await runner.claimGames([
      { title: 'Offer A', platform: Platforms.GOG, link: sharedLink },
      { title: 'Offer B', platform: Platforms.GOG, link: sharedLink },
    ] as any);

    expect(opened).toEqual([sharedLink]);
    expect(badgeTexts).toEqual([]);
  });

  it('does not dedupe games with distinct links (existing one-link-per-game platforms are unaffected)', async () => {
    const opened: string[] = [];
    const badgeTexts: string[] = [];
    const runner = Object.create(background);
    runner.openTabAndSendActionToContent = async (url: string) => {
      opened.push(url);
    };
    runner.wait = async () => {};
    runner.setBadgeText = async (text: string) => {
      badgeTexts.push(text);
    };

    await runner.claimGames([
      { title: 'A', platform: Platforms.Epic, link: 'https://store.epicgames.com/en-US/p/a' },
      { title: 'B', platform: Platforms.Epic, link: 'https://store.epicgames.com/en-US/p/b' },
    ] as any);

    expect(opened).toHaveLength(2);
    expect(badgeTexts).toEqual([]);
  });

  // Epic's tabs are paced apart (see 'Epic claims, one at a time').
  it('spaces other stores\' tab opens 3 s apart, but skips waiting after the last one', async () => {
    const opened: string[] = [];
    const waits: number[] = [];
    const runner = Object.create(background);
    runner.openTabAndSendActionToContent = async (url: string) => {
      opened.push(url);
    };
    runner.wait = async (ms: number) => {
      waits.push(ms);
    };
    runner.setBadgeText = async () => {};

    await runner.claimGames([
      { title: 'A', platform: Platforms.Steam, link: 'https://store.steampowered.com/app/1' },
      { title: 'B', platform: Platforms.Steam, link: 'https://store.steampowered.com/app/2' },
      { title: 'C', platform: Platforms.Steam, link: 'https://store.steampowered.com/app/3' },
    ] as any);

    expect(opened).toHaveLength(3);
    // One wait between each pair of opens (3 games -> 2 waits), none trailing.
    expect(waits).toEqual([3_000, 3_000]);
  });
});

describe('Steam ownership', () => {
  beforeEach(() => {
    fakeBrowser.reset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const searchPage = `<div id="search_result_container">
    <a class="search_result_row" href="https://store.steampowered.com/app/10/Owned_Game/"><span class="title">Owned Game</span></a>
    <a class="search_result_row" href="https://store.steampowered.com/app/30/New_Game/"><span class="title">New Game</span></a>
  </div>`;

  function stubSteam(userdata: unknown) {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
        String(input).includes('/dynamicstore/userdata/')
            ? new Response(JSON.stringify(userdata), { status: 200 })
            : new Response(searchPage, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('marks the games the account owns in the list and claims only the others', async () => {
    const fetchMock = stubSteam({ rgOwnedApps: [10] });
    const runner = Object.create(background);
    const claimed: string[] = [];
    runner.claimGames = async (games: { title: string }[]) => { claimed.push(...games.map((g) => g.title)); };

    await runner.getSteamGamesList(true);

    expect(claimed).toEqual(['New Game']);
    const stored = await getStorageItem<{ title: string; claimed?: boolean }[]>('steamGames');
    expect(stored?.map((g) => [g.title, g.claimed ?? false])).toEqual([['Owned Game', true], ['New Game', false]]);
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/dynamicstore/userdata/'), expect.objectContaining({ credentials: 'include' }));
  });

  // Ownership is a nicety on top of the listing: losing it must not cost a claim.
  it('still lists and claims when the ownership lookup fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) =>
        String(input).includes('/dynamicstore/userdata/')
            ? new Response('oops', { status: 500 })
            : new Response(searchPage, { status: 200 })));
    const runner = Object.create(background);
    runner.fetchStore = (input: RequestInfo | URL, init?: RequestInit) => fetch(input, init);
    const claimed: string[] = [];
    runner.claimGames = async (games: { title: string }[]) => { claimed.push(...games.map((g) => g.title)); };

    await runner.getSteamGamesList(true);

    expect(claimed).toEqual(['Owned Game', 'New Game']);
  });

  it('keeps the last known in-library marks when the ownership lookup fails', async () => {
    stubSteam({ rgOwnedApps: [10] });
    const runner = Object.create(background);
    runner.claimGames = async () => {};
    await runner.getSteamGamesList(true);

    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) =>
        String(input).includes('/dynamicstore/userdata/')
            ? new Response('{"unexpected": true}', { status: 200 })
            : new Response(searchPage, { status: 200 })));
    await runner.getSteamGamesList(true);

    const stored = await getStorageItem<{ title: string; claimed?: boolean }[]>('steamGames');
    expect(stored?.map((g) => [g.title, g.claimed ?? false])).toEqual([['Owned Game', true], ['New Game', false]]);
  });

  it('updates the in-library marks on a run with no new game', async () => {
    stubSteam({ rgOwnedApps: [] });
    const runner = Object.create(background);
    runner.claimGames = async () => {};
    await runner.getSteamGamesList(true);

    stubSteam({ rgOwnedApps: [10, 30] });
    await runner.getSteamGamesList(true);

    const stored = await getStorageItem<{ claimed?: boolean }[]>('steamGames');
    expect(stored?.map((g) => g.claimed)).toEqual([true, true]);
  });
});

// Before 4.1.6 a game already in the stored list was never claimed again, so
// one claim that didn't land (signed out, a closed tab) lost that giveaway
// to every scheduled run; only "Claim now", which clears the lists, retried.
describe('the toolbar badge after a run', () => {
  const epicGame = (slug: string) =>
    ({ title: slug, platform: Platforms.Epic, link: `https://store.epicgames.com/en-US/p/${slug}`, img: '' });

  beforeEach(() => {
    fakeBrowser.reset();
  });

  function badgeRecorder() {
    const runner = Object.create(background);
    runner.runFreeGamesChecks = async () => {};
    const badges: string[] = [];
    runner.setBadgeText = async (text: string) => { badges.push(text); };
    return { runner, badges };
  }

  async function badgeAfterRun() {
    const { runner, badges } = badgeRecorder();
    await runner.getFreeGamesList();
    return badges.at(-1);
  }

  it('shows a check mark when nothing is new', async () => {
    expect(await badgeAfterRun()).toBe('✓');
  });

  it('stamps when the stores were last checked, on a run that reached one', async () => {
    const { runner } = badgeRecorder();
    runner.runFreeGamesChecks = async () => { await runner.recordStoreOk(Platforms.Steam); };
    const before = Date.now();

    await runner.getFreeGamesList(true, undefined, 'Claim now');

    const stamped = Date.parse(await getStorageItem<string>(LAST_CHECK_AT_KEY) ?? '');
    expect(stamped).toBeGreaterThanOrEqual(before);
  });

  it('leaves the last check time alone when no store could be reached', async () => {
    await setStorageItem(LAST_CHECK_AT_KEY, '2026-12-11T09:00:00.000Z');
    const { runner } = badgeRecorder();
    runner.runFreeGamesChecks = async () => { await runner.recordStoreFailure(Platforms.Steam, new NetworkError('Failed to fetch')); };

    await runner.getFreeGamesList();

    expect(await getStorageItem(LAST_CHECK_AT_KEY)).toBe('2026-12-11T09:00:00.000Z');
  });

  it('shows "!" when a store that is on is recorded signed out', async () => {
    await setStorageItem('steamLoggedIn', false);

    expect(await badgeAfterRun()).toBe('!');
  });

  it('leaves out a signed-out store that is off', async () => {
    await setStorageItem('steamCheck', false);
    await setStorageItem('steamLoggedIn', false);
    await setStorageItem('gogLoggedIn', false);

    expect(await badgeAfterRun()).toBe('✓');
  });

  it('leaves out a store whose site access is not granted', async () => {
    const { runner, badges } = badgeRecorder();
    withAccess(runner, []);
    await setStorageItem('gogCheck', true);
    await setStorageItem('gogLoggedIn', false);

    await runner.getFreeGamesList();

    expect(badges.at(-1)).toBe('✓');
  });

  it('shows the games claimed since the popup was last opened', async () => {
    await setStorageItem('counter', 5);
    await setStorageItem('badgeSeenCounter', 3);

    expect(await badgeAfterRun()).toBe('2');
  });

  it('shows how many games are left to claim after a list-only run', async () => {
    await setStorageItem('listOnly', true);
    await setStorageItem('epicGames', [epicGame('a'), epicGame('b'), { ...epicGame('c'), future: true }]);
    await setStorageItem('epicClaimed', ['p/a']);
    await setStorageItem('steamGames', [{ title: 'Owned', platform: Platforms.Steam, link: 'https://store.steampowered.com/app/1/', img: '', claimed: true }]);

    expect(await badgeAfterRun()).toBe('1');
  });

  it('shows a claim confirmed after its run ended', async () => {
    const { runner, badges } = badgeRecorder();
    await setStorageItem('badgeSeenCounter', 0);
    await setStorageItem('counter', 1);

    await runner.handleCounterChange();

    expect(badges).toEqual(['1']);
  });

  it('keeps the run\'s "…" while a claim lands during it', async () => {
    const { runner, badges } = badgeRecorder();
    runner.isRunInProgress = true;
    await setStorageItem('counter', 1);

    await runner.handleCounterChange();

    expect(badges).toEqual([]);
  });

  it('shows "!" at once when a claim tab finds Epic signed out', async () => {
    const { runner, badges } = badgeRecorder();

    await runner.handleMessage({ target: 'background', action: 'epicClaimSignedOut' }, { url: 'https://store.epicgames.com/en-US/p/a' });

    expect(badges).toEqual(['!']);
    expect(await getStorageItem('epicLoggedIn')).toBe(false);
  });

  it('counts claims from an update on, not the ones before it', async () => {
    const { runner } = badgeRecorder();
    await setStorageItem('counter', 57);

    await runner.handleInstall({ reason: 'update', previousVersion: '4.1.5' });

    expect(await getStorageItem('badgeSeenCounter')).toBe(57);
  });

  it('keeps claims not seen yet across an update', async () => {
    const { runner } = badgeRecorder();
    await setStorageItem('counter', 57);
    await setStorageItem('badgeSeenCounter', 55);

    await runner.handleInstall({ reason: 'update', previousVersion: '4.2.0' });

    expect(await getStorageItem('badgeSeenCounter')).toBe(55);
  });
});

describe('Steam claim retries', () => {
  const NEW_GAME_LINK = 'https://store.steampowered.com/app/30/New_Game/';
  const searchPage = `<div id="search_result_container">
    <a class="search_result_row" href="https://store.steampowered.com/app/10/Owned_Game/"><span class="title">Owned Game</span></a>
    <a class="search_result_row" href="${NEW_GAME_LINK}"><span class="title">New Game</span></a>
  </div>`;
  const hoursAgo = (hours: number) => new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();

  beforeEach(() => {
    fakeBrowser.reset();
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) =>
        String(input).includes('/dynamicstore/userdata/')
            ? new Response(JSON.stringify({ rgOwnedApps: [10] }), { status: 200 })
            : new Response(searchPage, { status: 200 })));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function claimRecorder() {
    const runner = Object.create(background);
    const claimed: string[] = [];
    runner.claimGames = async (games: { title: string }[]) => { claimed.push(...games.map((g) => g.title)); };
    return { runner, claimed };
  }

  it('claims a listed game the account still lacks, even one listed before', async () => {
    await setStorageItem('steamGames', [{ title: 'New Game', link: NEW_GAME_LINK, img: '', platform: Platforms.Steam }]);
    const { runner, claimed } = claimRecorder();

    await runner.getSteamGamesList(true);

    expect(claimed).toEqual(['New Game']);
  });

  it('opens no more claim tabs once a tab records Steam signed out', async () => {
    const runner = Object.create(background);
    const opened: string[] = [];
    runner.openTabAndSendActionToContent = async (url: string) => {
      opened.push(url);
      await setStorageItem('steamLoggedIn', false);
    };
    runner.wait = async () => {};
    runner.filterByReviewThreshold = async (games: unknown[]) => games;
    const game = (id: number) => ({ title: `Game ${id}`, link: `https://store.steampowered.com/app/${id}/`, img: '', platform: Platforms.Steam });

    await runner.claimSteamGames([game(1), game(2)]);

    expect(opened).toEqual(['https://store.steampowered.com/app/1/']);
  });

  it('opens every claim tab on "Claim now" while Steam was recorded signed out before it', async () => {
    await setStorageItem('steamLoggedIn', false);
    const runner = Object.create(background);
    const opened: string[] = [];
    runner.openTabAndSendActionToContent = async (url: string) => { opened.push(url); };
    runner.wait = async () => {};
    runner.filterByReviewThreshold = async (games: unknown[]) => games;
    const game = (id: number) => ({ title: `Game ${id}`, link: `https://store.steampowered.com/app/${id}/`, img: '', platform: Platforms.Steam });

    await runner.claimSteamGames([game(1), game(2)], true);

    expect(opened).toHaveLength(2);
  });

  it('records the attempt and tries a game at most once a day', async () => {
    const { runner, claimed } = claimRecorder();

    await runner.getSteamGamesList(true);
    await runner.getSteamGamesList(true);

    expect(claimed).toEqual(['New Game']);
    const attempts = await getStorageItem<Record<string, string>>('steamClaimAttempts');
    expect(Object.keys(attempts ?? {})).toEqual([NEW_GAME_LINK]);
  });

  it('tries again once a day has passed', async () => {
    await setStorageItem('steamClaimAttempts', { [NEW_GAME_LINK]: hoursAgo(25) });
    const { runner, claimed } = claimRecorder();

    await runner.getSteamGamesList(true);

    expect(claimed).toEqual(['New Game']);
  });

  it('tries again at once on "Claim now"', async () => {
    await setStorageItem('steamClaimAttempts', { [NEW_GAME_LINK]: hoursAgo(1) });
    const { runner, claimed } = claimRecorder();

    await runner.getSteamGamesList(true, true);

    expect(claimed).toEqual(['New Game']);
  });

  it('opens no claim tab while Steam is recorded signed out, except on "Claim now"', async () => {
    await setStorageItem('steamLoggedIn', false);
    const { runner, claimed } = claimRecorder();

    await runner.getSteamGamesList(true);
    expect(claimed).toEqual([]);
    expect(await getStorageItem('steamClaimAttempts')).toBeNull();

    await runner.getSteamGamesList(true, true);
    expect(claimed).toEqual(['New Game']);
  });

  it('drops the attempts of games no longer listed', async () => {
    await setStorageItem('steamClaimAttempts', { 'https://store.steampowered.com/app/99/Old/': hoursAgo(2) });
    const { runner } = claimRecorder();

    await runner.getSteamGamesList(true);

    expect(Object.keys((await getStorageItem<Record<string, string>>('steamClaimAttempts')) ?? {})).toEqual([NEW_GAME_LINK]);
  });

  it('passes "Claim now" on to the Steam check', async () => {
    const runner = Object.create(background);
    runner.getEpicGamesList = vi.fn(async () => {});
    runner.getSteamGamesList = vi.fn(async () => {});
    runner.readGrantedAccess = async () => new Set();
    await setStorageItem('steamCheck', true);
    await setStorageItem('epicCheck', false);

    await runner.runFreeGamesChecks(true);

    expect(runner.getSteamGamesList).toHaveBeenCalledWith(true, true);
  });
});

// Regression (3.5.0): a store with nothing free returned before writing its
// list, so the popup kept showing the last giveaway long after it ended.
describe('a store with nothing free', () => {
  const pastGiveaway = { title: 'Asleep: Act 1', platform: Platforms.Steam, link: 'https://store.steampowered.com/app/1583850/', img: '' };

  beforeEach(() => {
    fakeBrowser.reset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('clears the Steam list when the search page lists no free game', async () => {
    await setStorageItem('steamGames', [pastGiveaway]);
    vi.stubGlobal('fetch', respondWith(200, '<div id="search_result_container"></div>'));
    const runner = Object.create(background);

    await runner.getSteamGamesList(true);

    expect(await getStorageItem('steamGames')).toEqual([]);
  });

  it('keeps the Steam list when the page has no result list at all', async () => {
    await setStorageItem('steamGames', [pastGiveaway]);
    vi.stubGlobal('fetch', respondWith(200, '<title>Just a moment...</title>'));
    const runner = Object.create(background);

    await expect(runner.getSteamGamesList(true)).rejects.toThrow(StoreChangedError);

    expect(await getStorageItem('steamGames')).toEqual([pastGiveaway]);
  });

  it('clears the GOG list when no giveaway is running', async () => {
    await setStorageItem('gogGames', [{ ...pastGiveaway, platform: Platforms.GOG }]);
    vi.stubGlobal('fetch', gogRespondWith(404, '{"message":"No active giveaway"}', false));
    const runner = Object.create(background);

    await runner.getGogGamesList(true);

    expect(await getStorageItem('gogGames')).toEqual([]);
  });

  // Regression (#50): the giveaway comes from the public homepage, so it
  // shows even when the worker's status check isn't signed in.
  it('lists the homepage giveaway on the worker\'s ambiguous 401', async () => {
    await setStorageItem('gogGames', [{ ...pastGiveaway, platform: Platforms.GOG }]);
    vi.stubGlobal('fetch', gogRespondWith(401, '{"message":"Unauthorized"}'));
    const runner = Object.create(background);

    await expect(runner.getGogGamesList(true)).rejects.toThrow();

    expect((await getStorageItem<{ title: string }[]>('gogGames'))?.map((g) => g.title)).toEqual(['Dead Age 2']);
  });

  it('claims the running GOG giveaway for a signed-in account that has not claimed it', async () => {
    vi.stubGlobal('fetch', gogRespondWith(200, '{"isClaimed":false}'));
    const runner = Object.create(background);
    const claimed: string[][] = [];
    runner.claimGames = async (games: { title: string }[]) => { claimed.push(games.map((g) => g.title)); };

    await runner.getGogGamesList(true);

    expect(claimed).toEqual([['Dead Age 2']]);
    expect((await getStorageItem<{ claimed?: boolean }[]>('gogGames'))?.[0]?.claimed).toBe(false);
  });

  it('does not claim a GOG giveaway the account already has', async () => {
    vi.stubGlobal('fetch', gogRespondWith(200, '{"isClaimed":true}'));
    const runner = Object.create(background);
    let claimCalls = 0;
    runner.claimGames = async () => { claimCalls++; };

    await runner.getGogGamesList(true);

    expect(claimCalls).toBe(0);
    expect((await getStorageItem<{ claimed?: boolean }[]>('gogGames'))?.[0]?.claimed).toBe(true);
  });

  it('opens at most one GOG claim tab a day per giveaway, unless forced', async () => {
    vi.stubGlobal('fetch', gogRespondWith(200, '{"isClaimed":false}'));
    const runner = Object.create(background);
    let claimCalls = 0;
    runner.claimGames = async () => { claimCalls++; };

    await runner.getGogGamesList(true);
    await runner.getGogGamesList(true);
    expect(claimCalls).toBe(1);

    await runner.getGogGamesList(true, true);
    expect(claimCalls).toBe(2);
  });
});

describe('waitForTabToLoad', () => {
  beforeEach(() => {
    fakeBrowser.reset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Regression (3.1.0, confirmed live in Firefox 145): right after
  // tabs.create, Firefox reports the new tab as "complete" on about:blank.
  // Taking that as the page's load sent the claim message into a page still
  // loading, so the ~3s of retries ran out and the tab sat there unclaimed
  // (Epic).
  it('waits past the about:blank "complete" Firefox reports for a new tab', async () => {
    const states = [
      { status: 'complete', url: 'about:blank' },
      { status: 'loading', url: 'https://www.gog.com/de/' },
      { status: 'complete', url: 'https://www.gog.com/de/' },
    ];
    let calls = 0;
    vi.spyOn(fakeBrowser.tabs, 'get').mockImplementation((async () => ({ id: 1, ...states[Math.min(calls++, states.length - 1)] })) as never);
    const runner = Object.create(background);

    await runner.waitForTabToLoad(1);

    expect(calls).toBe(3);
  });

  it('resolves at once for a tab that has already loaded its page', async () => {
    const get = vi.spyOn(fakeBrowser.tabs, 'get').mockResolvedValue({ id: 1, status: 'complete', url: 'https://store.epicgames.com/p/flotsam-266287' } as never);
    const runner = Object.create(background);

    await runner.waitForTabToLoad(1);

    expect(get).toHaveBeenCalledTimes(1);
  });

  // Never hangs a claim run: a tab that never gets past about:blank is given up on.
  it('rejects once a tab never loads its page', async () => {
    vi.spyOn(fakeBrowser.tabs, 'get').mockResolvedValue({ id: 1, status: 'complete', url: 'about:blank' } as never);
    const runner = Object.create(background);

    await expect(runner.waitForTabToLoad(1, 300)).rejects.toThrow(/didn't load/);
  });
});

// A feature is effective only when its flag is on AND its optional hosts are
// granted. Updating from a release without these hosts leaves every flag as it
// was but grants nothing, so the flag alone must never be enough.
describe('optional host access', () => {
  beforeEach(() => {
    fakeBrowser.reset();
  });

  function checksRunner() {
    const runner = Object.create(background);
    runner.getEpicGamesList = async () => {};
    runner.getSteamGamesList = async () => {};
    const calls: Record<string, unknown[]> = { gog: [] };
    runner.getGogGamesList = async (shouldClaim: boolean) => { calls.gog.push(shouldClaim); };
    const opened: string[] = [];
    runner.openTabAndSendActionToContent = async (url: string) => { opened.push(url); };
    return { runner, calls, opened };
  }

  it('runFreeGamesChecks skips GOG without gog access, even though its toggle defaults on', async () => {
    const { runner, calls, opened } = checksRunner();
    withAccess(runner, []);

    await runner.runFreeGamesChecks();

    expect(calls.gog).toEqual([]);
    expect(opened).toEqual([]);
  });

  it('runFreeGamesChecks runs every enabled platform once its access is granted', async () => {
    await setStorageItem('gogCheck', true);
    const { runner, calls } = checksRunner();
    withAccess(runner, ['gog']);

    await runner.runFreeGamesChecks();

    expect(calls).toEqual({ gog: [true] });
  });
});

describe('syncContentScripts', () => {
  beforeEach(() => {
    fakeBrowser.reset();
  });

  function stubScripting(registered: { id: string }[] = []) {
    const registeredIds: string[][] = [];
    vi.spyOn(fakeBrowser.scripting, 'getRegisteredContentScripts').mockResolvedValue(registered as never);
    vi.spyOn(fakeBrowser.scripting, 'registerContentScripts').mockImplementation((async (scripts: { id: string }[]) => {
      registeredIds.push(scripts.map((script) => script.id));
    }) as never);
    vi.spyOn(fakeBrowser.scripting, 'unregisterContentScripts').mockResolvedValue(undefined as never);
    return registeredIds;
  }

  it('registers the runtime content scripts of the granted groups', async () => {
    const registeredIds = stubScripting();
    const runner = Object.create(background);
    withAccess(runner, ['gog']);

    await runner.syncContentScripts();

    expect(registeredIds).toEqual([['gog']]);
  });

  // Called from main() and from permissions.onAdded at once when a grant wakes
  // the worker: overlapping syncs would both register the same id and fail.
  it('serializes overlapping syncs so a script is never registered twice', async () => {
    const registeredIds = stubScripting();
    const runner = Object.create(background);
    withAccess(runner, ['gog']);
    let registered: { id: string }[] = [];
    vi.mocked(fakeBrowser.scripting.getRegisteredContentScripts).mockImplementation((async () => registered) as never);
    vi.mocked(fakeBrowser.scripting.registerContentScripts).mockImplementation((async (scripts: { id: string }[]) => {
      registeredIds.push(scripts.map((script) => script.id));
      registered = [...registered, ...scripts];
    }) as never);

    await Promise.all([runner.syncContentScripts(), runner.syncContentScripts()]);

    expect(registeredIds).toEqual([['gog']]);
  });

  it('logs a failing sync instead of rejecting, so background start-up carries on', async () => {
    vi.spyOn(fakeBrowser.scripting, 'getRegisteredContentScripts').mockRejectedValue(new Error('scripting unavailable') as never);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const runner = Object.create(background);
    withAccess(runner, ['gog']);

    await expect(runner.syncContentScripts()).resolves.toBeUndefined();
    expect(errors).toHaveBeenCalled();
    errors.mockRestore();
  });
});

describe('completePendingAccessRequest', () => {
  beforeEach(() => {
    fakeBrowser.reset();
  });

  // The popup may close while its prompt is open (Firefox does), so nothing
  // there is left to turn the flag on when the grant lands.
  it('turns on the toggle whose request the grant answered, and forgets the request', async () => {
    await setStorageItem('pendingAccessRequest', { toggle: 'gogCheck', requestedAt: new Date().toISOString() });
    const runner = Object.create(background);
    withAccess(runner, ['gog']);

    await runner.completePendingAccessRequest();

    expect(await getStorageItem<boolean>('gogCheck')).toBe(true);
    expect(await getStorageItem('pendingAccessRequest')).toBeNull();
  });

  it('leaves the toggle alone while its hosts are still not all granted', async () => {
    await setStorageItem('pendingAccessRequest', { toggle: 'gogCheck', requestedAt: new Date().toISOString() });
    const runner = Object.create(background);
    withAccess(runner, []);

    await runner.completePendingAccessRequest();

    expect(await getStorageItem<boolean>('gogCheck')).toBeNull();
  });

  it('does nothing without a pending request', async () => {
    const runner = Object.create(background);
    withAccess(runner, ['gog']);

    await runner.completePendingAccessRequest();

    expect(await getStorageItem<boolean>('gogCheck')).toBeNull();
  });
});

// A minimal freeGamesPromotions payload: each title free right now.
function epicPromotions(...slugs: string[]) {
  const elements = slugs.map((slug) => ({
    title: slug,
    catalogNs: { mappings: [{ pageSlug: slug }] },
    price: { totalPrice: { discountPrice: 0 } },
    promotions: {
      promotionalOffers: [{ promotionalOffers: [{ startDate: '2026-10-29T15:00:00Z', endDate: '2026-11-05T15:00:00Z' }] }],
    },
  }));
  return respondWith(200, JSON.stringify({ data: { Catalog: { searchStore: { elements } } } }));
}

const epicLink = (slug: string) => `https://store.epicgames.com/en-US/p/${slug}`;

// Holds the first read of one storage key (a run's read before its write) for
// a moment, long enough for a claim tab's report to be handled in between
// unless the report has to wait for the run's write.
function holdFirstRead(key: string): Promise<void> {
  let reached: () => void = () => {};
  const isReached = new Promise<void>((resolve) => { reached = resolve; });
  const read = storage.getItem.bind(storage);
  let isHeld = false;
  vi.spyOn(storage, 'getItem').mockImplementation(async (storageKey: string, ...rest: unknown[]) => {
    const value = await read(storageKey as never, ...(rest as []));
    if (storageKey === `local:${key}` && !isHeld) {
      isHeld = true;
      reached();
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return value as never;
  });
  return isReached;
}

describe('getEpicGamesList claiming', () => {
  beforeEach(() => {
    fakeBrowser.reset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function epicRunner(openKeys: string[] = []) {
    const runner = Object.create(background);
    const claimed: string[][] = [];
    runner.claimGames = async (games: { link: string }[]) => { claimed.push(games.map((g) => g.link)); };
    runner.openEpicProductKeys = async () => new Set(openKeys);
    return { runner, claimed };
  }

  // Regression (3.0 report: "0 games claimed"): a game counted as done as soon
  // as it was listed, so one failed claim tab (e.g. Epic's redesigned buy
  // button) meant it was never tried again that week.
  it('claims a game that was listed before but never confirmed claimed', async () => {
    vi.stubGlobal('fetch', epicPromotions('home-19212a'));
    await setStorageItem('epicGames', [{ title: 'home-19212a', link: epicLink('home-19212a') }]);
    const { runner, claimed } = epicRunner();

    await runner.getEpicGamesList(true);

    expect(claimed).toEqual([[epicLink('home-19212a')]]);
  });

  it('skips games a claim tab confirmed as claimed or already owned', async () => {
    vi.stubGlobal('fetch', epicPromotions('home-19212a', 'sker-ritual-aac702'));
    await setStorageItem('epicClaimed', ['p/home-19212a']);
    const { runner, claimed } = epicRunner();

    await runner.getEpicGamesList(true);

    expect(claimed).toEqual([[epicLink('sker-ritual-aac702')]]);
  });

  it('retries an unconfirmed game at most once a day on automatic runs', async () => {
    vi.stubGlobal('fetch', epicPromotions('home-19212a'));
    const { runner, claimed } = epicRunner();

    await runner.getEpicGamesList(true);
    await runner.getEpicGamesList(true);

    expect(claimed).toHaveLength(1);
  });

  it('a manual claim (force) retries it anyway', async () => {
    vi.stubGlobal('fetch', epicPromotions('home-19212a'));
    const { runner, claimed } = epicRunner();

    await runner.getEpicGamesList(true);
    await runner.getEpicGamesList(true, true);

    expect(claimed).toHaveLength(2);
  });

  // Each claim tab would only land on Epic's login page.
  it('claims nothing automatically while Epic reports the account signed out', async () => {
    vi.stubGlobal('fetch', epicPromotions('home-19212a'));
    await setStorageItem('epicLoggedIn', false);
    const { runner, claimed } = epicRunner();

    await runner.getEpicGamesList(true);
    expect(claimed).toEqual([]);
    expect((await readActivityLog()).at(-1)?.text).toBe('Epic Games: signed out, so no claim tab opened');

    await runner.getEpicGamesList(true, true);
    expect(claimed).toHaveLength(1);
  });

  it('logs the games left for their daily retry', async () => {
    vi.stubGlobal('fetch', epicPromotions('home-19212a'));
    const { runner } = epicRunner();

    await runner.getEpicGamesList(true);
    await runner.getEpicGamesList(true);

    expect((await readActivityLog()).at(-1)?.text).toBe('Epic Games: 1 game tried less than a day ago waits for its retry');
  });

  it('still lists the free games for the popup when nothing is claimed', async () => {
    vi.stubGlobal('fetch', epicPromotions('home-19212a'));
    const { runner, claimed } = epicRunner();

    await runner.getEpicGamesList(false);

    expect(claimed).toEqual([]);
    expect((await getStorageItem<{ link: string }[]>('epicGames'))?.map((g) => g.link)).toEqual([epicLink('home-19212a')]);
  });

  // A tab left open on a captcha is still the user's to finish; another one
  // for the same game would only pile up next to it.
  it('does not open another tab for a game whose claim tab is still open, even when forced', async () => {
    vi.stubGlobal('fetch', epicPromotions('home-19212a', 'sker-ritual-aac702'));
    const { runner, claimed } = epicRunner(['p/home-19212a']);

    await runner.getEpicGamesList(true, true);

    expect(claimed).toEqual([[epicLink('sker-ritual-aac702')]]);
  });

  // #103, #106: Epic shows its region gate on these, so a claim tab can do
  // nothing there, and "Claim now" would only reopen it.
  it('skips games a claim tab found unavailable in the region, even when forced', async () => {
    vi.stubGlobal('fetch', epicPromotions('home-19212a', 'sker-ritual-aac702'));
    await setStorageItem('epicUnavailable', ['p/home-19212a']);
    const { runner, claimed } = epicRunner();

    await runner.getEpicGamesList(true, true);

    expect(claimed).toEqual([[epicLink('sker-ritual-aac702')]]);
  });

  it('forgets unavailable games once Epic stops listing them', async () => {
    vi.stubGlobal('fetch', epicPromotions('home-19212a'));
    await setStorageItem('epicUnavailable', ['p/last-weeks-game', 'p/home-19212a']);
    const { runner } = epicRunner();

    await runner.getEpicGamesList(true);

    expect(await getStorageItem('epicUnavailable')).toEqual(['p/home-19212a']);
  });

  it("records a game whose claim tab found it unavailable in the account's region, once", async () => {
    const { runner } = epicRunner();
    const url = 'https://store.epicgames.com/p/pinlody-midnight-gold-0befd9?lang=en-US';

    await runner.handleMessage({ target: 'background', action: 'epicClaimUnavailable' }, { url } as never);
    await runner.handleMessage({ target: 'background', action: 'epicClaimUnavailable' }, { url } as never);

    expect(await getStorageItem('epicUnavailable')).toEqual(['p/pinlody-midnight-gold-0befd9']);
    expect((await readActivityLog()).at(-1)?.text).toBe(
      "Epic Games claim store.epicgames.com/p/pinlody-midnight-gold-0befd9: not available in this account's region or platform, so not tried again while it's free",
    );
  });

  it('records nothing for a page that is no product page', async () => {
    const { runner } = epicRunner();

    await runner.handleMessage({ target: 'background', action: 'epicClaimUnavailable' }, { url: 'https://store.epicgames.com/en-US/free-games' } as never);

    expect(await getStorageItem('epicUnavailable')).toBeFalsy();
  });

  it("records a game its claim tab confirmed, from the tab's address, once", async () => {
    const { runner } = epicRunner();
    const url = 'https://store.epicgames.com/p/pinlody-midnight-gold-0befd9?lang=en-US';

    await runner.handleMessage({ target: 'background', action: 'epicClaimed' }, { url } as never);
    await runner.handleMessage({ target: 'background', action: 'epicClaimed' }, { url } as never);
    await runner.handleMessage({ target: 'background', action: 'epicClaimed' }, { url: 'https://store.epicgames.com/en-US/free-games' } as never);

    expect(await getStorageItem('epicClaimed')).toEqual(['p/pinlody-midnight-gold-0befd9']);
  });

  // PR #110: a run pruned the record from what it had read, so a claim a tab
  // confirmed between that read and the write was lost, and claimed again.
  it('keeps a claim a tab confirms while a run prunes the record', async () => {
    vi.stubGlobal('fetch', epicPromotions('home-19212a', 'sker-ritual-aac702'));
    await setStorageItem('epicClaimed', ['p/last-weeks-game']);
    const { runner } = epicRunner();
    const pruneIsReached = holdFirstRead('epicClaimed');

    const run = runner.getEpicGamesList(true);
    await pruneIsReached;
    const report = runner.handleMessage({ target: 'background', action: 'epicClaimed' }, { url: epicLink('home-19212a') } as never);
    await Promise.all([run, report]);

    expect(await getStorageItem('epicClaimed')).toEqual(['p/home-19212a']);
  });

  it('forgets the attempt of a game whose tab found Epic signed out, even while a run stamps attempts', async () => {
    vi.stubGlobal('fetch', epicPromotions('home-19212a'));
    await setStorageItem('epicClaimAttempts', { [epicLink('home-19212a')]: new Date().toISOString() });
    const { runner } = epicRunner();
    const stampIsReached = holdFirstRead('epicClaimAttempts');

    const run = runner.getEpicGamesList(true);
    await stampIsReached;
    const report = runner.handleMessage({ target: 'background', action: 'epicClaimSignedOut' }, { url: epicLink('home-19212a') } as never);
    await Promise.all([run, report]);

    expect(await getStorageItem('epicClaimAttempts')).toEqual({});
  });

  it('forgets confirmed games once Epic stops listing them', async () => {
    vi.stubGlobal('fetch', epicPromotions('home-19212a'));
    await setStorageItem('epicClaimed', ['p/last-weeks-game', 'p/home-19212a']);
    const { runner } = epicRunner();

    await runner.getEpicGamesList(true);

    expect(await getStorageItem('epicClaimed')).toEqual(['p/home-19212a']);
  });
});

// Several Epic checkouts at once in background tabs met a captcha on nearly
// every claim, so Epic's claim tabs open one at a time (see claimPacing.ts):
// each is waited for until it closes, then a random pause comes before the
// next one.
describe('Epic claims, one at a time', () => {
  const MINUTE = 60_000;
  // Chrome ends an MV3 worker idle for about 30 s; a timer doesn't count.
  const MAX_API_GAP_MS = 10_000;
  const epicGame = (slug: string) => ({ title: slug, platform: Platforms.Epic, link: epicLink(slug), img: '' });
  const steamGame = (slug: string) =>
    ({ title: slug, platform: Platforms.Steam, link: `https://store.steampowered.com/app/${slug}`, img: '' });
  const longestGap = (times: number[]) => Math.max(0, ...times.slice(1).map((time, i) => time - times[i]));
  const logTexts = async () => (await readActivityLog()).map((entry) => entry.text);

  const spies: { mockRestore(): void }[] = [];

  beforeEach(() => {
    fakeBrowser.reset();
  });

  afterEach(() => {
    spies.splice(0).forEach((spy) => spy.mockRestore());
    vi.unstubAllGlobals();
  });

  // `wait` moves a virtual clock on instead of sleeping. Each claim tab stays
  // open for `openForMs(url)` of it (Infinity: until the background gives up
  // on it), an Epic one reports clicking "Get" unless `startsCheckout(url)`
  // says no, and every extension API call is recorded with its time.
  function pacedRunner(openForMs: (url: string) => number = () => MINUTE, startsCheckout: (url: string) => boolean = () => true) {
    const runner = Object.create(background);
    let clock = 0;
    let nextTabId = 100;
    const closesAt = new Map<number, number>();
    const opened: { url: string; at: number }[] = [];
    const apiCalls: number[] = [];
    runner.setBadgeText = async () => {};
    runner.openEpicProductKeys = async () => new Set();
    runner.wait = async (ms: number) => { clock += ms; };
    runner.openTabAndSendActionToContent = async (url: string) => {
      apiCalls.push(clock);
      opened.push({ url, at: clock });
      const tabId = nextTabId++;
      closesAt.set(tabId, clock + openForMs(url));
      if (url.includes('epicgames.com') && startsCheckout(url)) {
        await runner.handleMessage({ target: 'background', action: 'epicCheckoutStarted' }, { tab: { id: tabId }, url } as never);
      }
      return tabId;
    };
    // Chrome and Firefox reject for a closed tab.
    spies.push(vi.spyOn(fakeBrowser.tabs, 'get').mockImplementation((async (tabId: number) => {
      apiCalls.push(clock);
      if (clock >= (closesAt.get(tabId) ?? 0)) throw new Error(`No tab with id: ${tabId}.`);
      return { id: tabId };
    }) as never));
    const keepAlive = vi.spyOn(fakeBrowser.runtime, 'getPlatformInfo').mockImplementation((async () => {
      apiCalls.push(clock);
      return { os: 'mac', arch: 'arm' };
    }) as never);
    spies.push(keepAlive);
    return { runner, opened, apiCalls, keepAlive, now: () => clock };
  }

  it('opens the next Epic game only once the tab before it has closed, then after a pause of 30 to 90 seconds', async () => {
    const { runner, opened, now } = pacedRunner(() => 5 * MINUTE);

    await runner.claimGames([epicGame('a'), epicGame('b'), epicGame('c')]);

    expect(opened.map((tab) => new URL(tab.url).pathname)).toEqual(['/en-US/p/a', '/en-US/p/b', '/en-US/p/c']);
    for (let i = 1; i < opened.length; i++) {
      const pause = opened[i].at - (opened[i - 1].at + 5 * MINUTE);
      expect(pause).toBeGreaterThanOrEqual(30_000);
      expect(pause).toBeLessThanOrEqual(90_000);
    }
    // The last claim tab is waited for too: the run stays in progress until it closes.
    expect(now()).toBeGreaterThanOrEqual(opened[2].at + 5 * MINUTE);
  });

  it.each([[0, 30_000], [0.999_999_9, 90_000]])('pauses for a random time between Epic claims (random %s: %s ms)', async (random, pauseMs) => {
    spies.push(vi.spyOn(Math, 'random').mockReturnValue(random));
    const { runner, opened } = pacedRunner(() => 5 * MINUTE);

    await runner.claimGames([epicGame('a'), epicGame('b')]);

    expect(opened[1].at - 5 * MINUTE).toBe(pauseMs);
  });

  it('gives a claim tab that never closes 12 minutes, then goes on to the next game', async () => {
    const { runner, opened } = pacedRunner(() => Infinity);

    await runner.claimGames([epicGame('a'), epicGame('b')]);

    expect(opened).toHaveLength(2);
    const pause = opened[1].at - 12 * MINUTE;
    expect(pause).toBeGreaterThanOrEqual(30_000);
    expect(pause).toBeLessThanOrEqual(90_000);
    expect(await logTexts()).toContain(
      'Epic Games claim store.epicgames.com/en-US/p/a: tab still open after 12 minutes, so the next claim goes on'
    );
  });

  it('goes on soon after the user closes a claim tab', async () => {
    const { runner, opened } = pacedRunner((url) => (url.includes('/p/a') ? 20_000 : MINUTE));

    await runner.claimGames([epicGame('a'), epicGame('b')]);

    expect(opened[1].at).toBeGreaterThanOrEqual(20_000 + 30_000);
    expect(opened[1].at).toBeLessThanOrEqual(20_000 + 10_000 + 90_000);
  });

  // openTabAndSendActionToContent closes a tab whose page never loaded.
  it('counts a claim tab that never got its message as closed, and goes on 3 s later', async () => {
    const { runner, opened } = pacedRunner();
    const open = runner.openTabAndSendActionToContent;
    runner.openTabAndSendActionToContent = async (url: string) => {
      if (!url.includes('/p/a')) return open(url);
      opened.push({ url, at: 0 });
      throw new Error("tab didn't load its page within 60s");
    };

    await runner.claimGames([epicGame('a'), epicGame('b')]);

    expect(opened).toHaveLength(2);
    expect(opened[1].at).toBe(3_000);
  });

  // The pause spaces Epic's checkouts. A tab that found the game in the
  // library, or never got to "Get", started none (seen Dec 12 2026: five
  // owned games took five minutes).
  it('goes on 3 s after a claim tab that started no checkout, without a pause', async () => {
    const { runner, opened, keepAlive } = pacedRunner(() => 6_000, () => false);

    await runner.claimGames([epicGame('a'), epicGame('b'), epicGame('c')]);

    expect(opened.map((tab) => tab.at)).toEqual([0, 9_000, 18_000]);
    expect(keepAlive).not.toHaveBeenCalled();
  });

  it('pauses only after the claim tabs that started a checkout', async () => {
    const { runner, opened } = pacedRunner(() => 6_000, (url) => url.includes('/p/b'));

    await runner.claimGames([epicGame('a'), epicGame('b'), epicGame('c')]);

    expect(opened[1].at).toBe(9_000);
    const pause = opened[2].at - (opened[1].at + 6_000);
    expect(pause).toBeGreaterThanOrEqual(30_000);
    expect(pause).toBeLessThanOrEqual(90_000);
  });

  // A claim run can take minutes; switching list-only mode on during it
  // means the user wants no more claims.
  it.each([['Epic', epicGame], ['Steam', steamGame]])(
      'opens no more %s claim tabs once list-only mode is switched on during the run', async (_, game) => {
    const { runner, opened, keepAlive } = pacedRunner();
    const open = runner.openTabAndSendActionToContent;
    runner.openTabAndSendActionToContent = async (url: string) => {
      await setStorageItem('listOnly', true);
      return open(url);
    };

    await runner.claimGames([game('a'), game('b'), game('c')]);

    expect(opened).toHaveLength(1);
    expect(await logTexts()).toContain(`${game('a').platform}: stopped because list-only mode was switched on; 2 not opened`);
    expect(keepAlive).not.toHaveBeenCalled();
  });

  it('opens no claim tab after a pause during which list-only mode was switched on', async () => {
    const { runner, opened, keepAlive } = pacedRunner();
    keepAlive.mockImplementation((async () => {
      await setStorageItem('listOnly', true);
      return { os: 'mac', arch: 'arm' };
    }) as never);

    await runner.claimGames([epicGame('a'), epicGame('b')]);

    expect(opened).toHaveLength(1);
    expect(await logTexts()).toContain('Epic Games: stopped because list-only mode was switched on; 1 not opened');
  });

  it('opens no claim tab for a run\'s claims when list-only mode was switched on before they began', async () => {
    await setStorageItem('listOnly', true);
    const { runner, opened } = pacedRunner();

    await runner.claimGames([epicGame('a'), epicGame('b')]);

    expect(opened).toHaveLength(0);
    expect(await logTexts()).toContain('Epic Games: stopped because list-only mode was switched on; 2 not opened');
  });

  // For the popup's header ("Claiming 2 of 5").
  it('stores which claim tab of how many it is on, and clears it at the end', async () => {
    const { runner } = pacedRunner(() => 6_000, () => false);
    const seen: unknown[] = [];
    const open = runner.openTabAndSendActionToContent;
    runner.openTabAndSendActionToContent = async (url: string) => {
      seen.push(await getStorageItem(CLAIM_PROGRESS_KEY));
      return open(url);
    };

    await runner.claimGames([epicGame('a'), epicGame('b'), epicGame('c')]);

    expect(seen).toEqual([{ current: 1, total: 3 }, { current: 2, total: 3 }, { current: 3, total: 3 }]);
    expect(await getStorageItem(CLAIM_PROGRESS_KEY)).toBeNull();
  });

  it('clears the count when it stops early', async () => {
    const { runner } = pacedRunner();
    const open = runner.openTabAndSendActionToContent;
    runner.openTabAndSendActionToContent = async (url: string) => {
      await setStorageItem('listOnly', true);
      return open(url);
    };

    await runner.claimGames([epicGame('a'), epicGame('b')]);

    expect(await getStorageItem(CLAIM_PROGRESS_KEY)).toBeNull();
  });

  it('clears the count when opening a claim tab throws', async () => {
    const { runner } = pacedRunner();
    runner.filterByReviewThreshold = async (games: unknown[]) => games;
    runner.openClaimTab = async () => { throw new Error('boom'); };

    await expect(runner.claimGames([epicGame('a'), epicGame('b')])).rejects.toThrow('boom');

    expect(await getStorageItem(CLAIM_PROGRESS_KEY)).toBeNull();
  });

  it('still opens the claim tab of a game the user picked in list-only mode', async () => {
    await setStorageItem('listOnly', true);
    const { runner, opened } = pacedRunner();

    await runner.claimGames([epicGame('a')], undefined, { pickedByUser: true });

    expect(opened).toHaveLength(1);
  });

  // A pick is no run: the header shows no run status for it.
  it('stores no count for a game the user picked', async () => {
    await setStorageItem('listOnly', true);
    const { runner } = pacedRunner();
    const seen: unknown[] = [];
    const open = runner.openTabAndSendActionToContent;
    runner.openTabAndSendActionToContent = async (url: string) => {
      seen.push(await getStorageItem(CLAIM_PROGRESS_KEY));
      return open(url);
    };

    await runner.claimGames([epicGame('a')], undefined, { pickedByUser: true });

    expect(seen).toEqual([null]);
  });

  // A worker stopped mid-run leaves its count behind.
  it('clears a count left behind when a run starts', async () => {
    await setStorageItem(CLAIM_PROGRESS_KEY, { current: 2, total: 5 });
    const runner = Object.create(background);
    runner.setBadgeText = async () => {};
    runner.showRunResult = async () => {};
    let atStart: unknown = 'unread';

    await runner.getFreeGamesList(false, async () => { atStart = await getStorageItem(CLAIM_PROGRESS_KEY); });

    expect(atStart).toBeNull();
  });

  it('keeps other stores\' tabs 3 s apart, and does not wait for them to close', async () => {
    const { runner, opened, now } = pacedRunner(() => Infinity);

    await runner.claimGames([steamGame('a'), steamGame('b'), steamGame('c')]);

    expect(opened.map((tab) => tab.at)).toEqual([0, 3_000, 6_000]);
    expect(now()).toBe(6_000);
    expect(fakeBrowser.tabs.get).not.toHaveBeenCalled();
  });

  it('stops opening Epic claim tabs once one found the store signed out, without a pause', async () => {
    const { runner, opened, now, keepAlive } = pacedRunner();
    const open = runner.openTabAndSendActionToContent;
    runner.openTabAndSendActionToContent = async (url: string) => {
      const tabId = await open(url);
      await runner.handleMessage({ target: 'background', action: 'epicClaimSignedOut' }, { url } as never);
      return tabId;
    };

    await runner.claimEpicGames([epicGame('a'), epicGame('b'), epicGame('c')], false);

    expect(opened).toHaveLength(1);
    expect(await logTexts()).toContain('Epic Games: stopped after a claim tab found the account signed out; 2 not opened');
    expect(keepAlive).not.toHaveBeenCalled();
    expect(now()).toBe(MINUTE);
  });

  // "Claim now" skips the signed-out gate: a stored "signed out" may be stale,
  // and the first claim tab records what Epic's page shows.
  it('lets Claim now go on once the first claim tab found the session, though Epic was recorded signed out', async () => {
    await setStorageItem('epicLoggedIn', false);
    const { runner, opened } = pacedRunner();
    const open = runner.openTabAndSendActionToContent;
    runner.openTabAndSendActionToContent = async (url: string) => {
      await setStorageItem('epicLoggedIn', true);
      return open(url);
    };

    await runner.claimEpicGames([epicGame('a'), epicGame('b')], true);

    expect(opened).toHaveLength(2);
  });

  it('makes an extension API call at least every 10 seconds while it waits', async () => {
    const openFor: Record<string, number> = { a: 4 * MINUTE, b: Infinity, c: 37_000 };
    const { runner, apiCalls, keepAlive, now } = pacedRunner((url) => openFor[new URL(url).pathname.split('/').pop()!]);

    await runner.claimGames([epicGame('a'), epicGame('b'), epicGame('c')]);

    expect(now()).toBeGreaterThan(12 * MINUTE);
    expect(apiCalls[0]).toBe(0);
    expect(longestGap(apiCalls)).toBeLessThanOrEqual(MAX_API_GAP_MS);
    expect(now() - apiCalls.at(-1)!).toBeLessThanOrEqual(MAX_API_GAP_MS);
    // The pauses' calls: the closed tab no longer answers.
    expect(keepAlive).toHaveBeenCalled();
  });

  // Every path that claims Epic's games goes through claimEpicGames.
  it.each<[string, (runner: typeof background) => Promise<unknown>]>([
    ['"Claim now"', (runner) => runner.handleMessage({ target: 'background', action: 'claim' })],
    ['"Try again"', (runner) => runner.handleMessage({ target: 'background', action: 'retryEpicClaim' })],
    ['a scheduled run', (runner) => runner.getFreeGamesList()],
  ])('%s claims Epic games one at a time', async (_, run) => {
    vi.stubGlobal('fetch', epicPromotions('a', 'b'));
    await setStorageItem('epicSalesCheck', false);
    const { runner, opened } = pacedRunner(() => 2 * MINUTE);
    runner.fetchStore = (input: RequestInfo | URL, init?: RequestInit) => fetchWithRetry(input, init, []);
    runner.getSteamGamesList = async () => {};
    runner.checkGog = async () => {};

    await run(runner);

    expect(opened).toHaveLength(2);
    expect(opened[1].at - 2 * MINUTE).toBeGreaterThanOrEqual(30_000);
    expect(opened[1].at - 2 * MINUTE).toBeLessThanOrEqual(90_000);
  });
});

// Epic's store search and mobile store, each answering by URL next to the
// curated feed (shapes as confirmed live, Nov 30 2026).
type EpicAnswer = (url: string) => Response | Promise<Response>;

function saleElement(slug: string, title = slug) {
  return {
    title,
    description: 'from the store search',
    offerType: 'BASE_GAME',
    catalogNs: { mappings: [{ pageSlug: slug }] },
    price: { totalPrice: { discountPrice: 0, originalPrice: 449 } },
    promotions: {
      promotionalOffers: [{ promotionalOffers: [{ startDate: '2026-11-17T10:00:00Z', endDate: '2026-12-02T10:00:00Z' }] }],
    },
  };
}

const salesAnswer = (...slugs: string[]): EpicAnswer => () =>
  new Response(JSON.stringify({ data: { Catalog: { searchStore: { elements: slugs.map((slug) => saleElement(slug)) } } } }));

// Each platform's copy has its own slug, e.g. a-tiny-sticker-tale-android-7c58b7.
const mobileAnswer: EpicAnswer = (url) => new Response(JSON.stringify({
  data: [{
    type: 'freeGame',
    offers: [{
      content: {
        title: 'A Tiny Sticker Tale',
        mapping: { slug: `a-tiny-sticker-tale-${new URL(url).searchParams.get('platform')}` },
        media: {},
        purchase: [{ purchaseType: 'Claim', purchaseStateEffectiveDate: '2026-11-30T12:03:00Z' }],
      },
    }],
  }],
}));

function epicSources(answers: { curated: EpicAnswer; sales?: EpicAnswer; mobile?: EpicAnswer }) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith('https://store.epicgames.com/graphql')) return (answers.sales ?? salesAnswer())(url);
    if (url.startsWith('https://egs-platform-service.store.epicgames.com/')) return (answers.mobile ?? mobileAnswer)(url);
    return answers.curated(url);
  });
}

const curatedAnswer = (...slugs: string[]): EpicAnswer => () => epicPromotions(...slugs)();
const requestedHosts = (fetchMock: ReturnType<typeof epicSources>) =>
  fetchMock.mock.calls.map(([input]) => new URL(String(input)).host);

describe('Epic sales and mobile giveaways', () => {
  beforeEach(() => {
    fakeBrowser.reset();
    vi.spyOn(fakeBrowser.action, 'setBadgeText').mockResolvedValue(undefined as never);
    vi.spyOn(fakeBrowser.action, 'setBadgeBackgroundColor').mockResolvedValue(undefined as never);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function epicRunner() {
    const runner = Object.create(background);
    runner.fetchStore = (input: RequestInfo | URL, init?: RequestInit) => fetchWithRetry(input, init, []);
    const claimed: string[][] = [];
    runner.claimGames = async (games: { link: string }[]) => { claimed.push(games.map((g) => g.link)); };
    runner.openEpicProductKeys = async () => new Set();
    // Every other store out of the way, for runFreeGamesChecks.
    runner.getSteamGamesList = async () => {};
    runner.checkGog = async () => {};
    return { runner, claimed };
  }

  const listedLinks = async () => (await getStorageItem<{ link: string }[]>('epicGames'))?.map((g) => g.link);
  const setBothMobileSwitches = async (isOn: boolean) => {
    await setStorageItem('epicAndroidCheck', isOn);
    await setStorageItem('epicIosCheck', isOn);
  };
  const epicProblem = async () => activeProblem(await getStorageItem<PlatformHealth>(HEALTH_KEYS[Platforms.Epic]));

  // Issue #16: a publisher's -100% sale never shows up in the curated feed.
  it('lists and claims a game on a -100% sale after the curated ones', async () => {
    vi.stubGlobal('fetch', epicSources({ curated: curatedAnswer('bread-and-fred-1db362'), sales: salesAnswer('contractor-1b1b57') }));
    const { runner, claimed } = epicRunner();

    await runner.getEpicGamesList(true);

    const expected = [epicLink('bread-and-fred-1db362'), epicLink('contractor-1b1b57')];
    expect(await listedLinks()).toEqual(expected);
    expect(claimed).toEqual([expected]);
  });

  it('keeps the curated entry of a game both list', async () => {
    vi.stubGlobal('fetch', epicSources({ curated: curatedAnswer('bread-and-fred-1db362'), sales: salesAnswer('bread-and-fred-1db362') }));
    const { runner } = epicRunner();

    await runner.getEpicGamesList(true);

    const listed = await getStorageItem<{ link: string; description?: string }[]>('epicGames');
    expect(listed).toHaveLength(1);
    expect(listed?.[0].description).not.toBe('from the store search');
  });

  it('still lists and claims the curated games when the sales search fails, and reports it', async () => {
    vi.stubGlobal('fetch', epicSources({
      curated: curatedAnswer('bread-and-fred-1db362'),
      sales: () => new Response('{"errors":[{"message":"Cannot query field"}]}', { status: 400 }),
    }));
    const { runner, claimed } = epicRunner();

    await runner.runFreeGamesChecks();

    expect(await listedLinks()).toEqual([epicLink('bread-and-fred-1db362')]);
    expect(claimed).toEqual([[epicLink('bread-and-fred-1db362')]]);
    expect((await epicProblem())?.problem).toBe('changed');
  });

  it('reports a sales search that could not reach the store as unreachable', async () => {
    vi.stubGlobal('fetch', epicSources({
      curated: curatedAnswer('bread-and-fred-1db362'),
      sales: () => { throw new TypeError('Failed to fetch'); },
    }));
    const { runner } = epicRunner();

    await runner.runFreeGamesChecks();

    expect((await epicProblem())?.problem).toBe('network');
  });

  // Their games aren't listed this run, but they're no less claimed: a
  // forgotten record would reopen a claim tab once the source is back.
  it('keeps the claim records of games a failed source could not list', async () => {
    const contractor = epicLink('contractor-1b1b57');
    await setStorageItem('epicClaimed', ['p/contractor-1b1b57']);
    await setStorageItem('epicClaimAttempts', { [contractor]: new Date().toISOString() });
    vi.stubGlobal('fetch', epicSources({
      curated: curatedAnswer('bread-and-fred-1db362'),
      sales: () => new Response('', { status: 400 }),
    }));
    const { runner } = epicRunner();

    await expect(runner.getEpicGamesList(true)).rejects.toBeInstanceOf(StoreChangedError);

    expect(await getStorageItem('epicClaimed')).toEqual(['p/contractor-1b1b57']);
    expect(Object.keys((await getStorageItem<Record<string, string>>('epicClaimAttempts')) ?? {}))
        .toEqual(expect.arrayContaining([contractor, epicLink('bread-and-fred-1db362')]));
  });

  it('searches no sales once that switch is off', async () => {
    await setStorageItem('epicSalesCheck', false);
    const fetchMock = epicSources({ curated: curatedAnswer('bread-and-fred-1db362'), sales: salesAnswer('contractor-1b1b57') });
    vi.stubGlobal('fetch', fetchMock);
    const { runner } = epicRunner();

    await runner.getEpicGamesList(true);

    expect(requestedHosts(fetchMock)).not.toContain('store.epicgames.com');
    expect(await listedLinks()).toEqual([epicLink('bread-and-fred-1db362')]);
  });

  // Firefox, until the user grants store.epicgames.com from the popup.
  it('searches no sales without access to the store', async () => {
    const fetchMock = epicSources({ curated: curatedAnswer('bread-and-fred-1db362'), sales: salesAnswer('contractor-1b1b57') });
    vi.stubGlobal('fetch', fetchMock);
    const { runner } = epicRunner();
    withAccess(runner, []);

    await runner.getEpicGamesList(true);

    expect(requestedHosts(fetchMock)).not.toContain('store.epicgames.com');
  });

  it('asks neither extra source while Epic is off', async () => {
    await setBothMobileSwitches(true);
    const fetchMock = epicSources({ curated: curatedAnswer('bread-and-fred-1db362') });
    vi.stubGlobal('fetch', fetchMock);
    const { runner } = epicRunner();

    await runner.getEpicGamesList(false);

    expect(requestedHosts(fetchMock)).toEqual(['store-site-backend-static-ipv4.ak.epicgames.com']);
  });

  it('checks no mobile store until the user switches it on', async () => {
    const fetchMock = epicSources({ curated: curatedAnswer('bread-and-fred-1db362') });
    vi.stubGlobal('fetch', fetchMock);
    const { runner } = epicRunner();

    await runner.getEpicGamesList(true);

    expect(requestedHosts(fetchMock)).not.toContain('egs-platform-service.store.epicgames.com');
  });

  it("lists and claims Epic's mobile giveaways once switched on, one per platform", async () => {
    await setBothMobileSwitches(true);
    vi.stubGlobal('fetch', epicSources({ curated: curatedAnswer('bread-and-fred-1db362') }));
    const { runner, claimed } = epicRunner();

    await runner.getEpicGamesList(true);

    const listed = await getStorageItem<{ title: string; link: string }[]>('epicGames');
    expect(listed?.map((g) => g.title)).toEqual([
      'bread-and-fred-1db362', 'A Tiny Sticker Tale (Android)', 'A Tiny Sticker Tale (iOS)',
    ]);
    expect(claimed[0]).toEqual(expect.arrayContaining([
      epicLink('a-tiny-sticker-tale-android'), epicLink('a-tiny-sticker-tale-ios'),
    ]));
  });

  // Most people own only one kind of phone.
  it('asks only the mobile store of the platform switched on', async () => {
    await setStorageItem('epicAndroidCheck', true);
    const fetchMock = epicSources({ curated: curatedAnswer('bread-and-fred-1db362') });
    vi.stubGlobal('fetch', fetchMock);
    const { runner } = epicRunner();

    await runner.getEpicGamesList(true);

    const mobileRequests = fetchMock.mock.calls.map(([input]) => String(input)).filter((url) => url.includes('egs-platform-service'));
    expect(mobileRequests.map((url) => new URL(url).searchParams.get('platform'))).toEqual(['android']);
    expect((await getStorageItem<{ title: string }[]>('epicGames'))?.map((g) => g.title))
        .toEqual(['bread-and-fred-1db362', 'A Tiny Sticker Tale (Android)']);
  });

  it('checks no mobile store without its access, even switched on', async () => {
    await setBothMobileSwitches(true);
    const fetchMock = epicSources({ curated: curatedAnswer('bread-and-fred-1db362') });
    vi.stubGlobal('fetch', fetchMock);
    const { runner } = epicRunner();
    withAccess(runner, ['epicStore']);

    await runner.getEpicGamesList(true);

    expect(requestedHosts(fetchMock)).not.toContain('egs-platform-service.store.epicgames.com');
  });

  // A worker stopped while an extra source is slow must still leave this
  // week's curated games listed.
  it('stores the curated list before the extra sources answer', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    vi.stubGlobal('fetch', epicSources({
      curated: curatedAnswer('bread-and-fred-1db362'),
      sales: async (url) => { await gate; return salesAnswer('contractor-1b1b57')(url); },
    }));
    const { runner, claimed } = epicRunner();

    const listing = runner.getEpicGamesList(true);
    await vi.waitFor(async () => expect(await listedLinks()).toEqual([epicLink('bread-and-fred-1db362')]));
    release();
    await listing;

    expect(await listedLinks()).toEqual([epicLink('bread-and-fred-1db362'), epicLink('contractor-1b1b57')]);
    expect(claimed).toEqual([[epicLink('bread-and-fred-1db362'), epicLink('contractor-1b1b57')]]);
  });

  it('gives up on an extra source that never answers, and still claims the curated games', async () => {
    vi.stubGlobal('fetch', epicSources({
      curated: curatedAnswer('bread-and-fred-1db362'),
      sales: () => new Promise<Response>(() => {}),
    }));
    const { runner, claimed } = epicRunner();
    runner.epicExtraTimeoutMs = 30;

    await runner.runFreeGamesChecks();

    expect(claimed).toEqual([[epicLink('bread-and-fred-1db362')]]);
    expect((await epicProblem())?.problem).toBe('network');
    expect(activeProblem(await getStorageItem<PlatformHealth>(HEALTH_KEYS[Platforms.Epic]))?.detail)
        .toMatch(/^Epic's store search: /);
  });

  // Epic sells iOS games in the EU only: its iOS store is the likelier to fail.
  it("still lists and claims Android's giveaways when the iOS store fails, and reports it", async () => {
    await setBothMobileSwitches(true);
    vi.stubGlobal('fetch', epicSources({
      curated: curatedAnswer('bread-and-fred-1db362'),
      mobile: (url) => url.includes('platform=ios') ? new Response('', { status: 400 }) : mobileAnswer(url),
    }));
    const { runner, claimed } = epicRunner();

    await runner.runFreeGamesChecks();

    expect(await listedLinks()).toEqual([epicLink('bread-and-fred-1db362'), epicLink('a-tiny-sticker-tale-android')]);
    expect(claimed).toEqual([[epicLink('bread-and-fred-1db362'), epicLink('a-tiny-sticker-tale-android')]]);
    expect(activeProblem(await getStorageItem<PlatformHealth>(HEALTH_KEYS[Platforms.Epic]))?.detail)
        .toBe("Epic's iOS store answered 400");
  });

  it('still lists the sales when the mobile store fails, and reports it', async () => {
    await setBothMobileSwitches(true);
    vi.stubGlobal('fetch', epicSources({
      curated: curatedAnswer('bread-and-fred-1db362'),
      sales: salesAnswer('contractor-1b1b57'),
      mobile: () => new Response('{"data":{}}'),
    }));
    const { runner } = epicRunner();

    await runner.runFreeGamesChecks();

    expect(await listedLinks()).toEqual([epicLink('bread-and-fred-1db362'), epicLink('contractor-1b1b57')]);
    expect((await epicProblem())?.problem).toBe('changed');
  });
});

// Issue #99: a claim tab's warning ("unfinished", "captcha", ...) clears only
// when a later claim tab reports OK. With every listed game claimed no tab
// ever opens, so "Try again" and "Claim now" ran on and the warning stayed.
describe('a claim warning nothing is left to act on', () => {
  beforeEach(() => {
    fakeBrowser.reset();
    vi.spyOn(fakeBrowser.action, 'setBadgeText').mockResolvedValue(undefined as never);
    vi.spyOn(fakeBrowser.action, 'setBadgeBackgroundColor').mockResolvedValue(undefined as never);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // The week of #99: three games, each claimed OK.
  const WEEK = ['julai-03ca17', 'strange-antiquities-e37660', 'next-game-c139be'];
  const CLEARED_LOG = 'Epic Games: every listed game is claimed or not available here, and no claim tab is open, so the claim warning (unfinished) is cleared';

  function settledRunner(openKeys: string[] = []) {
    const runner = Object.create(background);
    runner.fetchStore = (input: RequestInfo | URL, init?: RequestInit) => fetchWithRetry(input, init, []);
    const claimed: string[][] = [];
    runner.claimGames = async (games: { link: string }[]) => { claimed.push(games.map((g) => g.link)); };
    runner.openEpicProductKeys = async () => new Set(openKeys);
    runner.getSteamGamesList = async () => {};
    runner.checkGog = async () => {};
    return { runner, claimed };
  }

  const claimProblem = async () => activeProblem(await getStorageItem<PlatformHealth>(healthKey(Platforms.Epic, 'claim')));
  const logTexts = async () => (await readActivityLog()).map((entry) => entry.text);

  // An Android game's tab ended "unfinished" after its captcha, a minute ago.
  async function leaveUnfinishedClaim() {
    await recordHealthError(Platforms.Epic, 'unfinished',
        { key: 'healthEpicCheckoutUnfinished', note: 'Get 0s > captcha 12s > captcha passed 22s; 60s in all' },
        new Date(Date.now() - 60_000), 'claim');
  }

  async function claimWholeWeek() {
    vi.stubGlobal('fetch', epicSources({ curated: curatedAnswer(...WEEK) }));
    await setStorageItem('epicClaimed', WEEK.map((slug) => `p/${slug}`));
  }

  it('clears it on "Try again" once every listed game is claimed and no claim tab is open', async () => {
    await claimWholeWeek();
    await leaveUnfinishedClaim();
    const { runner, claimed } = settledRunner();

    await runner.handleMessage({ target: 'background', action: 'retryEpicClaim' });

    expect(claimed).toEqual([]);
    expect(await claimProblem()).toBeNull();
    expect(await logTexts()).toContain(CLEARED_LOG);
  });

  // #103: Epic's region gate on two of the week's games; nothing will claim them.
  it('clears it once every listed game is claimed or not available in the region', async () => {
    vi.stubGlobal('fetch', epicSources({ curated: curatedAnswer(...WEEK) }));
    await setStorageItem('epicClaimed', ['p/julai-03ca17']);
    await setStorageItem('epicUnavailable', ['p/strange-antiquities-e37660', 'p/next-game-c139be']);
    await leaveUnfinishedClaim();
    const { runner, claimed } = settledRunner();

    await runner.getEpicGamesList(true);

    expect(claimed).toEqual([]);
    expect(await claimProblem()).toBeNull();
    expect(await logTexts()).toContain(CLEARED_LOG);
  });

  it('clears it on a scheduled run too', async () => {
    await claimWholeWeek();
    await leaveUnfinishedClaim();
    const { runner } = settledRunner();

    await runner.getEpicGamesList(true);

    expect(await claimProblem()).toBeNull();
  });

  // Nothing is left to claim, signed in or not.
  it('clears it while Epic is recorded signed out', async () => {
    await claimWholeWeek();
    await leaveUnfinishedClaim();
    await setStorageItem('epicLoggedIn', false);
    const { runner } = settledRunner();

    await runner.getEpicGamesList(true);

    expect(await claimProblem()).toBeNull();
  });

  // A captcha may be waiting there, even for a game no longer listed.
  it('keeps it while an Epic claim tab is open', async () => {
    await claimWholeWeek();
    await leaveUnfinishedClaim();
    const { runner } = settledRunner(['p/hidden-around-the-world-android-11f5f3']);

    await runner.getEpicGamesList(true, true);

    expect((await claimProblem())?.problem).toBe('unfinished');
    expect(await logTexts()).not.toContain(CLEARED_LOG);
  });

  // Its "Try again" still has a game to claim, even one waiting for its daily retry.
  it('keeps it while a listed game is unclaimed', async () => {
    vi.stubGlobal('fetch', epicSources({ curated: curatedAnswer(...WEEK) }));
    await setStorageItem('epicClaimed', ['p/julai-03ca17', 'p/strange-antiquities-e37660']);
    await setStorageItem('epicClaimAttempts', { [epicLink('next-game-c139be')]: new Date().toISOString() });
    await leaveUnfinishedClaim();
    const { runner, claimed } = settledRunner();

    await runner.getEpicGamesList(true);

    expect(claimed).toEqual([]);
    expect((await claimProblem())?.problem).toBe('unfinished');
  });

  // Its games aren't listed this run, and may well be unclaimed.
  it('keeps it when a source failed this run', async () => {
    vi.stubGlobal('fetch', epicSources({
      curated: curatedAnswer(...WEEK),
      sales: () => new Response('', { status: 400 }),
    }));
    await setStorageItem('epicClaimed', WEEK.map((slug) => `p/${slug}`));
    await leaveUnfinishedClaim();
    const { runner } = settledRunner();

    await expect(runner.getEpicGamesList(true)).rejects.toBeInstanceOf(StoreChangedError);

    expect((await claimProblem())?.problem).toBe('unfinished');
  });

  // Every run would otherwise add a line to the 30-entry activity log.
  it('records and logs nothing when there is no warning', async () => {
    await claimWholeWeek();
    const { runner } = settledRunner();

    await runner.getEpicGamesList(true);

    expect(await getStorageItem(healthKey(Platforms.Epic, 'claim'))).toBeNull();
    expect(await logTexts()).toEqual([]);
  });
});

// The captcha warning's "Try again" (see HealthStatus).
describe('retryEpicClaim', () => {
  beforeEach(() => {
    fakeBrowser.reset();
    vi.spyOn(fakeBrowser.action, 'setBadgeText').mockResolvedValue(undefined as never);
    vi.spyOn(fakeBrowser.action, 'setBadgeBackgroundColor').mockResolvedValue(undefined as never);
  });

  function retryRunner() {
    const runner = Object.create(background);
    const calls: string[] = [];
    const isClaimingDuring: unknown[] = [];
    runner.getEpicGamesList = async (shouldClaim: boolean, force: boolean) => {
      isClaimingDuring.push(await getStorageItem('isClaiming'));
      calls.push(`epic:${shouldClaim}:${force}`);
    };
    runner.getSteamGamesList = async () => { calls.push('steam'); };
    runner.checkGog = async () => { calls.push('gog'); };
    return { runner, calls, isClaimingDuring };
  }

  // Forced like "Claim now" (past the once-a-day retry limit), for Epic only.
  it("reruns Epic's claim right away, and no other store", async () => {
    const { runner, calls } = retryRunner();

    await runner.handleMessage({ target: 'background', action: 'retryEpicClaim' });

    expect(calls).toEqual(['epic:true:true']);
  });

  it('shows the run in progress like any other', async () => {
    const { runner, isClaimingDuring } = retryRunner();

    await runner.handleMessage({ target: 'background', action: 'retryEpicClaim' });

    expect(isClaimingDuring).toEqual([true]);
    expect(await getStorageItem('isClaiming')).toBe(false);
  });

  it('records how the check went in Epic\'s health', async () => {
    const { runner } = retryRunner();
    runner.getEpicGamesList = async () => { throw new StoreChangedError('no game list'); };

    await runner.handleMessage({ target: 'background', action: 'retryEpicClaim' });

    expect(activeProblem(await getStorageItem<PlatformHealth>(HEALTH_KEYS[Platforms.Epic]))?.problem).toBe('changed');
  });

  it('does nothing while Epic is switched off', async () => {
    await setStorageItem('epicCheck', false);
    const { runner, calls } = retryRunner();

    await runner.handleMessage({ target: 'background', action: 'retryEpicClaim' });

    expect(calls).toEqual([]);
  });
});

// "Claim now" and "Try again" while a run is going: a second run would open
// a second claim tab for every game the first is still claiming.
describe('overlapping runs', () => {
  beforeEach(() => {
    fakeBrowser.reset();
    vi.spyOn(fakeBrowser.action, 'setBadgeText').mockResolvedValue(undefined as never);
    vi.spyOn(fakeBrowser.action, 'setBadgeBackgroundColor').mockResolvedValue(undefined as never);
  });

  // A run held open until release() is called.
  function busyRunner() {
    const runner = Object.create(background);
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const runs: string[] = [];
    runner.runFreeGamesChecks = async () => { runs.push('all'); await gate; };
    runner.getEpicGamesList = async () => { runs.push('epic'); };
    runner.clearGamesList = vi.fn(async () => {});
    return { runner, runs, release: () => release() };
  }

  it("ignores \"Claim now\" while a run is in progress, leaving the lists alone", async () => {
    const { runner, runs, release } = busyRunner();
    const first = runner.handleMessage({ target: 'background', action: 'claim' });
    await vi.waitFor(() => expect(runs).toEqual(['all']));
    runner.clearGamesList.mockClear();

    await runner.handleMessage({ target: 'background', action: 'claim' });
    release();
    await first;

    expect(runs).toEqual(['all']);
    expect(runner.clearGamesList).not.toHaveBeenCalled();
  });

  it('ignores "Try again" while a run is in progress', async () => {
    const { runner, runs, release } = busyRunner();
    const first = runner.handleMessage({ target: 'background', action: 'claim' });
    await vi.waitFor(() => expect(runs).toEqual(['all']));

    await runner.handleMessage({ target: 'background', action: 'retryEpicClaim' });
    release();
    await first;

    expect(runs).toEqual(['all']);
  });

  // A double click: the second message arrives before the first run has
  // got as far as starting its checks.
  it('starts one run for two requests a moment apart', async () => {
    const { runner, runs, release } = busyRunner();
    release();

    await Promise.all([
      runner.handleMessage({ target: 'background', action: 'claim' }),
      runner.handleMessage({ target: 'background', action: 'claim' }),
      runner.handleMessage({ target: 'background', action: 'retryEpicClaim' }),
    ]);

    expect(runs).toEqual(['all']);
  });

  // A paced Epic run can take many minutes: the popup's message is answered
  // at once instead of being held open for it.
  it('answers "Claim now" and "Try again" before their run ends', async () => {
    for (const action of ['claim', 'retryEpicClaim']) {
      const runner = Object.create(background);
      runner.isRunInProgress = false;
      let release: () => void = () => {};
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const runs: string[] = [];
      runner.clearGamesList = vi.fn(async () => {});
      runner.runFreeGamesChecks = async () => { runs.push('all'); await gate; };
      runner.getEpicGamesList = async () => { runs.push('epic'); await gate; };

      await expect(runner.answerMessage({ target: 'background', action })).resolves.toBeUndefined();
      await vi.waitFor(() => expect(runs).toHaveLength(1));
      expect(runner.isRunInProgress).toBe(true);
      release();
      await vi.waitFor(() => expect(runner.isRunInProgress).toBe(false));
    }
  });

  it('answers a failed "Claim now" run without an error', async () => {
    const runner = Object.create(background);
    runner.isRunInProgress = false;
    runner.clearGamesList = vi.fn(async () => {});
    runner.runFreeGamesChecks = async () => { throw new Error('boom'); };

    await expect(runner.answerMessage({ target: 'background', action: 'claim' })).resolves.toBeUndefined();
    await vi.waitFor(() => expect(runner.isRunInProgress).toBe(false));
  });

  it('still waits for the answer of any other message', async () => {
    const runner = Object.create(background);
    runner.handleMessage = vi.fn(async () => 'sent');

    await expect(runner.answerMessage({ target: 'background', action: 'steamAddFreeLicense' })).resolves.toBe('sent');
  });

  it('takes "Claim now" again once the run is over', async () => {
    const { runner, runs, release } = busyRunner();
    release();

    await runner.handleMessage({ target: 'background', action: 'claim' });
    await runner.handleMessage({ target: 'background', action: 'retryEpicClaim' });

    expect(runs).toEqual(['all', 'epic']);
  });

  // A worker stopped mid-run never cleared the stored flag; a new worker has
  // no run going, whatever storage says.
  it('is not held up by an "in progress" flag a stopped worker left behind', async () => {
    await setStorageItem('isClaiming', true);
    const { runner, runs, release } = busyRunner();
    release();

    await runner.handleMessage({ target: 'background', action: 'retryEpicClaim' });

    expect(runs).toEqual(['epic']);
  });
});

describe('store health', () => {
  beforeEach(() => {
    fakeBrowser.reset();
    vi.spyOn(fakeBrowser.action, 'setBadgeText').mockResolvedValue(undefined as never);
    vi.spyOn(fakeBrowser.action, 'setBadgeBackgroundColor').mockResolvedValue(undefined as never);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // Every other store's check stubbed out, so only the one under test runs.
  function healthRunner() {
    const runner = Object.create(background);
    runner.fetchStore = (input: RequestInfo | URL, init?: RequestInit) => fetchWithRetry(input, init, []);
    runner.getSteamGamesList = async () => {};
    runner.checkGog = async () => {};
    runner.claimGames = async () => {};
    runner.openEpicProductKeys = async () => new Set();
    const opened: string[] = [];
    runner.openTabAndSendActionToContent = async (url: string) => { opened.push(url); };
    return { runner, opened };
  }

  const epicProblem = async () => activeProblem(await getStorageItem<PlatformHealth>(HEALTH_KEYS[Platforms.Epic]));

  // Regression: after the API failed, a tab opened on the store home page to
  // scrape it with selectors Epic's redesign removed, which never found anything.
  it('records Epic as unreachable and opens no tab when its API cannot be reached', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    const { runner, opened } = healthRunner();

    await runner.runFreeGamesChecks();

    expect((await epicProblem())?.problem).toBe('network');
    expect(opened).toEqual([]);
  });

  it('records Epic as changed when its API answers without a game list', async () => {
    vi.stubGlobal('fetch', respondWith(200, '{"data":{}}'));
    const { runner } = healthRunner();

    await runner.runFreeGamesChecks();

    expect((await epicProblem())?.problem).toBe('changed');
  });

  it('records a working Epic check, clearing an earlier problem', async () => {
    await recordHealthError(Platforms.Epic, 'network', 'Failed to fetch', new Date(Date.now() - 60_000));
    vi.stubGlobal('fetch', epicPromotions('home-19212a'));
    const { runner } = healthRunner();

    await runner.runFreeGamesChecks();

    expect(await epicProblem()).toBeNull();
  });

  it('records nothing for a store the user has switched off', async () => {
    await setStorageItem('epicCheck', false);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    const { runner } = healthRunner();

    await runner.runFreeGamesChecks();

    expect(await getStorageItem(HEALTH_KEYS[Platforms.Epic])).toBeNull();
  });

  it('records Steam as changed when its search page has no result list', async () => {
    vi.stubGlobal('fetch', respondWith(200, '<div id="global_actions"></div><p>new layout</p>'));
    const runner = Object.create(background);
    runner.fetchStore = (input: RequestInfo | URL, init?: RequestInit) => fetchWithRetry(input, init, []);

    await expect(runner.getSteamGamesList(true)).rejects.toBeInstanceOf(StoreChangedError);
  });

  it('does not count a signed-out GOG account as a store problem', async () => {
    vi.stubGlobal('fetch', gogRespondWith(401, '{"message":"Unauthorized"}'));
    const runner = Object.create(background);
    runner.fetchStore = (input: RequestInfo | URL, init?: RequestInit) => fetchWithRetry(input, init, []);
    runner.openTabAndSendActionToContent = async () => {};

    await runner.checkGog();

    expect(activeProblem(await getStorageItem<PlatformHealth>(HEALTH_KEYS[Platforms.GOG]))).toBeNull();
  });

  it('shows "!" on the toolbar after a run where a store check failed and nothing was claimed', async () => {
    const runner = Object.create(background);
    runner.runFreeGamesChecks = async function (this: typeof background) {
      await this.recordStoreFailure(Platforms.Epic, new StoreChangedError('no game list'));
    };
    const badges: string[] = [];
    runner.setBadgeText = async (text: string) => { badges.push(text); };

    await runner.getFreeGamesList();

    expect(badges.at(-1)).toBe('!');
  });

  // The toolbar's "!" follows the popup's warning (see activeProblem): a store
  // that worked within the day before is having a moment (#87, #89-#101).
  describe('the "!" after a run where a store could not be reached', () => {
    const HOUR_MS = 60 * 60 * 1000;

    async function badgeAfterRun(failure: unknown) {
      const runner = Object.create(background);
      runner.runFreeGamesChecks = async function (this: typeof background) {
        await this.recordStoreOk(Platforms.Steam);
        await this.recordStoreFailure(Platforms.Epic, failure);
      };
      const badges: string[] = [];
      runner.setBadgeText = async (text: string) => { badges.push(text); };
      await runner.getFreeGamesList();
      return badges.at(-1);
    }

    it('is not shown for one failure after an OK', async () => {
      await recordHealthOk(Platforms.Epic, new Date(Date.now() - 24 * HOUR_MS));

      expect(await badgeAfterRun(new NetworkError("Epic's store search: no answer within 15 s"))).toBe('✓');
    });

    it('is shown once the store has been failing for 20 hours', async () => {
      await recordHealthOk(Platforms.Epic, new Date(Date.now() - 48 * HOUR_MS));
      await recordHealthError(Platforms.Epic, 'network', 'Failed to fetch', new Date(Date.now() - 24 * HOUR_MS));

      expect(await badgeAfterRun(new NetworkError('Failed to fetch'))).toBe('!');
    });

    it('is shown for a store that never worked', async () => {
      expect(await badgeAfterRun(new NetworkError('Failed to fetch'))).toBe('!');
    });

    it('is shown at once for a store that changed, however recently it worked', async () => {
      await recordHealthOk(Platforms.Epic, new Date(Date.now() - 2 * HOUR_MS));

      expect(await badgeAfterRun(new StoreChangedError('no game list'))).toBe('!');
    });
  });

  // The same rule for a claim tab's report.
  it('flags a claim tab that could not reach its store only once that has lasted 20 hours', async () => {
    const runner = Object.create(background);
    const badges: string[] = [];
    runner.setBadgeText = async (text: string) => { badges.push(text); };
    const report = { target: 'background', action: 'reportHealth', data: { platform: Platforms.Steam, problem: 'network' } };
    const hoursAgo = (hours: number) => new Date(Date.now() - hours * 60 * 60 * 1000);

    await recordHealthOk(Platforms.Steam, hoursAgo(48), 'claim');
    await runner.handleMessage(report);
    expect(badges).toEqual([]);

    // Failing since 21 hours ago.
    const since = hoursAgo(21).toISOString();
    await setStorageItem(healthKey(Platforms.Steam, 'claim'), {
      lastOkAt: hoursAgo(48).toISOString(),
      lastError: { problem: 'network', detail: "Steam didn't answer", at: since, since },
    });
    await runner.handleMessage(report);
    expect(badges).toEqual(['!']);
  });

  it('records what a claim tab reports and flags a problem on the toolbar', async () => {
    const runner = Object.create(background);
    const badges: string[] = [];
    runner.setBadgeText = async (text: string) => { badges.push(text); };

    await runner.handleMessage({
      target: 'background',
      action: 'reportHealth',
      data: { platform: Platforms.Epic, problem: 'changed', detailKey: 'healthEpicGetButtonMissing' },
    });

    const claimProblem = async () => activeProblem(await getStorageItem<PlatformHealth>(healthKey(Platforms.Epic, 'claim')));
    expect((await claimProblem())?.detailKey).toBe('healthEpicGetButtonMissing');
    expect(badges).toEqual(['!']);

    await runner.handleMessage({ target: 'background', action: 'reportHealth', data: { platform: Platforms.Epic } });
    expect(await claimProblem()).toBeNull();
  });

  // What the page showed goes in the record for problem reports, and in the
  // activity log with the page it was on (no query: it can hold a purchase token).
  it('keeps a claim tab\'s note on its page and logs the outcome with the page', async () => {
    const runner = Object.create(background);
    runner.setBadgeText = async () => {};
    const sender = { url: 'https://store.epicgames.com/p/game?lang=en-US&purchaseToken=secret' };

    await runner.handleMessage({
      target: 'background',
      action: 'reportHealth',
      data: { platform: Platforms.Epic, problem: 'changed', detailKey: 'healthEpicGetButtonMissing', note: 'buy button "Unavailable"' },
    }, sender);
    await runner.handleMessage({ target: 'background', action: 'reportHealth', data: { platform: Platforms.Epic } }, sender);

    const health = await getStorageItem<PlatformHealth>(healthKey(Platforms.Epic, 'claim'));
    expect(health?.lastError).toMatchObject({ detail: 'buy button "Unavailable"', detailKey: 'healthEpicGetButtonMissing' });
    expect((await readActivityLog()).map((entry) => entry.text)).toEqual([
      'Epic Games claim store.epicgames.com/p/game: changed healthEpicGetButtonMissing (buy button "Unavailable")',
      'Epic Games claim store.epicgames.com/p/game: OK',
    ]);
  });

  // The steps a claim took, for learning what Epic's checkout asks of real accounts.
  it('logs the note a successful claim sends', async () => {
    const runner = Object.create(background);
    const sender = { url: 'https://store.epicgames.com/p/game' };

    await runner.handleMessage({
      target: 'background',
      action: 'reportHealth',
      data: { platform: Platforms.Epic, note: 'Get 0s > Add to library 3s > confirmed 8s' },
    }, sender);

    expect((await readActivityLog()).at(-1)?.text).toBe('Epic Games claim store.epicgames.com/p/game: OK (Get 0s > Add to library 3s > confirmed 8s)');
  });

  it('drops a claim tab\'s report with a problem it doesn\'t know', async () => {
    const runner = Object.create(background);
    runner.setBadgeText = async () => {};

    await runner.handleMessage({ target: 'background', action: 'reportHealth', data: { platform: Platforms.Epic, problem: 'bogus' } });

    expect(await getStorageItem(healthKey(Platforms.Epic, 'claim'))).toBeNull();
  });

  it('sums each run up in the activity log: what started it, each store and the claim tabs', async () => {
    const runner = Object.create(background);
    runner.setBadgeText = async () => {};
    runner.wait = async () => {};
    runner.openTabAndSendActionToContent = async () => {};
    runner.runFreeGamesChecks = async function (this: typeof background) {
      await this.recordStoreOk(Platforms.Epic);
      await this.recordStoreFailure(Platforms.Steam, new NetworkError('Failed to fetch'));
      await this.claimGames([
        { title: 'A', platform: Platforms.Epic, link: 'https://store.epicgames.com/en-US/p/a', img: '' },
        { title: 'B', platform: Platforms.Epic, link: 'https://store.epicgames.com/en-US/p/b', img: '' },
      ]);
    };

    await runner.getFreeGamesList(true, undefined, 'Claim now');

    expect((await readActivityLog()).at(-1)?.text).toBe('run (Claim now): Epic Games OK, Steam network; 2 claim tabs');
  });

  it('logs a claim tab that got no answer, and where it was instead', async () => {
    const runner = Object.create(background);
    vi.spyOn(fakeBrowser.tabs, 'create').mockResolvedValue({ id: 7 } as never);
    vi.spyOn(fakeBrowser.tabs, 'get').mockResolvedValue({ id: 7, url: 'https://www.epicgames.com/id/login?redirectUrl=x' } as never);
    vi.spyOn(fakeBrowser.tabs, 'remove').mockResolvedValue(undefined as never);
    runner.waitForTabToLoad = async () => {};
    runner.sendMessageWithRetry = async () => { throw new Error('Could not establish connection. Receiving end does not exist.'); };

    await expect(runner.openTabAndSendActionToContent('https://store.epicgames.com/en-US/p/game?lang=en-US', 'claimGames')).rejects.toThrow();

    expect((await readActivityLog()).at(-1)?.text).toBe(
      'claimGames tab for store.epicgames.com/en-US/p/game got no answer; it was on www.epicgames.com/id/login ' +
      '(Could not establish connection. Receiving end does not exist.)'
    );
  });

  // Checked at the message boundary: the popup would show whatever key it got.
  it('keeps a claim tab\'s report but drops an explanation it doesn\'t know', async () => {
    const runner = Object.create(background);
    runner.setBadgeText = async () => {};

    await runner.handleMessage({
      target: 'background',
      action: 'reportHealth',
      data: { platform: Platforms.Epic, problem: 'captcha', detailKey: 'extName' },
    });

    const problem = activeProblem(await getStorageItem<PlatformHealth>(healthKey(Platforms.Epic, 'claim')));
    expect(problem).toMatchObject({ problem: 'captcha', detail: '' });
    expect(problem?.detailKey).toBeUndefined();
  });

  // Regression: a signed-out answer proves GOG is reachable, but used to leave
  // an earlier "can't reach store" up for good.
  it('clears an earlier GOG warning once GOG answers, even signed out', async () => {
    await recordHealthError(Platforms.GOG, 'network', 'Failed to fetch', new Date(Date.now() - 60_000));
    vi.stubGlobal('fetch', gogRespondWith(401, '{"message":"Unauthorized"}'));
    const runner = Object.create(background);
    runner.fetchStore = (input: RequestInfo | URL, init?: RequestInit) => fetchWithRetry(input, init, []);
    runner.openTabAndSendActionToContent = async () => {};

    await runner.checkGog();

    expect(activeProblem(await getStorageItem<PlatformHealth>(HEALTH_KEYS[Platforms.GOG]))).toBeNull();
  });

  it('reads an overloaded GOG (503) as unreachable, not changed', async () => {
    vi.stubGlobal('fetch', respondWith(503, ''));
    const runner = Object.create(background);
    runner.fetchStore = (input: RequestInfo | URL, init?: RequestInit) => fetchWithRetry(input, init, []);
    runner.openTabAndSendActionToContent = async () => {};

    await runner.checkGog();

    expect(activeProblem(await getStorageItem<PlatformHealth>(HEALTH_KEYS[Platforms.GOG]))?.problem).toBe('network');
  });

  // A page that can't load offline would only add a dead tab.
  it('opens no fallback tab when the store could not be reached', async () => {
    const runner = Object.create(background);
    const opened: string[] = [];
    runner.openTabAndSendActionToContent = async (url: string) => { opened.push(url); };

    await runner.runStoreCheck(Platforms.Steam, true, async () => { throw new NetworkError('Failed to fetch'); }, 'https://store.steampowered.com/');
    await runner.runStoreCheck(Platforms.Steam, true, async () => { throw new StoreChangedError('no result list'); }, 'https://store.steampowered.com/');

    expect(opened).toEqual(['https://store.steampowered.com/']);
  });

  // Regression (3.0 report): a check at browser start, before the network was
  // up, used up the whole day.
  it('does not count a run where no store could be reached, and retries it soon', async () => {
    const runner = Object.create(background);
    runner.runFreeGamesChecks = async function (this: typeof background) {
      await this.recordStoreFailure(Platforms.Epic, new NetworkError('Failed to fetch'));
      await this.recordStoreFailure(Platforms.Steam, new NetworkError('Failed to fetch'));
    };
    runner.setBadgeText = async () => {};

    await runner.getFreeGamesAndSetOpenedFlag(new Date().toISOString());

    expect(await getStorageItem('lastOpened')).toBeNull();
    expect(await fakeBrowser.alarms.get('retryAfterOffline')).toBeDefined();
  });

  it('counts a run where at least one store answered', async () => {
    const runner = Object.create(background);
    runner.runFreeGamesChecks = async function (this: typeof background) {
      await this.recordStoreFailure(Platforms.Epic, new NetworkError('Failed to fetch'));
      await this.recordStoreOk(Platforms.Steam);
    };
    runner.setBadgeText = async () => {};
    const opened = new Date().toISOString();

    await runner.getFreeGamesAndSetOpenedFlag(opened);

    expect(await getStorageItem('lastOpened')).toBe(opened);
  });
});

describe('bringing a captcha tab to the user', () => {
  beforeEach(() => {
    fakeBrowser.reset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // A captcha only the user can solve, in a tab opened in the background.
  // Selected and flagged (dock bounce / taskbar flash), but not raised over
  // whatever the user is doing, and with no notifications permission.
  it('selects the tab in its window and flags the window', async () => {
    const tabUpdates: unknown[] = [];
    const windowUpdates: unknown[] = [];
    vi.spyOn(fakeBrowser.tabs, 'update').mockImplementation((async (id: number, props: unknown) => { tabUpdates.push([id, props]); }) as never);
    vi.spyOn(fakeBrowser.windows, 'update').mockImplementation((async (id: number, props: unknown) => { windowUpdates.push([id, props]); }) as never);
    const runner = Object.create(background);

    await runner.handleMessage({ target: 'background', action: 'bringTabToFront' }, { tab: { id: 7, windowId: 3 } });

    expect(tabUpdates).toEqual([[7, { active: true }]]);
    expect(windowUpdates).toEqual([[3, { drawAttention: true }]]);
  });

  it('does nothing for a message that did not come from a tab', async () => {
    const tabsUpdate = vi.spyOn(fakeBrowser.tabs, 'update').mockResolvedValue(undefined as never);
    const runner = Object.create(background);

    await runner.handleMessage({ target: 'background', action: 'bringTabToFront' }, {});

    expect(tabsUpdate).not.toHaveBeenCalled();
  });

  it('survives the tab having been closed meanwhile', async () => {
    vi.spyOn(fakeBrowser.tabs, 'update').mockRejectedValue(new Error('No tab with id: 7') as never);
    const runner = Object.create(background);

    await expect(runner.handleMessage({ target: 'background', action: 'bringTabToFront' }, { tab: { id: 7, windowId: 3 } }))
        .resolves.toBeUndefined();
  });
});

describe('background errors', () => {
  beforeEach(() => {
    fakeBrowser.reset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('logs an error a message caused and still hands it back to the sender', async () => {
    const runner = Object.create(background);
    const error = new Error('No tab with id: 12');
    error.stack = '';
    runner.handleMessage = async () => { throw error; };

    await expect(runner.receiveMessage({ target: 'background', action: 'closeTab' })).rejects.toBe(error);

    expect((await readActivityLog()).map((entry) => entry.text)).toEqual(['error in message "closeTab": Error: No tab with id: 12']);
  });

  it("logs errors and rejections nothing caught", async () => {
    const listeners: Record<string, (event: unknown) => void> = {};
    vi.stubGlobal('addEventListener', (type: string, listener: (event: unknown) => void) => { listeners[type] = listener; });
    const thrown = new TypeError('x is undefined');
    thrown.stack = '';

    Object.create(background).watchErrors();
    listeners.error({ error: thrown, message: 'Uncaught TypeError: x is undefined' });
    listeners.unhandledrejection({ reason: 'quota exceeded' });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect((await readActivityLog()).map((entry) => entry.text)).toEqual([
      'error in background: TypeError: x is undefined',
      'error in background: quota exceeded',
    ]);
  });

  it('logs a GOG check that failed outside its own health record', async () => {
    await setStorageItem('gogCheck', true);
    const runner = Object.create(background);
    runner.runStoreCheck = async () => {};
    const error = new Error('GOG blew up');
    error.stack = '';
    runner.checkGog = async () => { throw error; };
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});

    await runner.runFreeGamesChecks(true);
    errors.mockRestore();

    expect((await readActivityLog()).map((entry) => entry.text)).toContain('error in checkGog: Error: GOG blew up');
  });
});

describe('listing after install', () => {
  beforeEach(() => {
    fakeBrowser.reset();
  });

  // Steam claims only games missing from its stored list, so
  // listing them before the first claim would make that claim skip them.
  it('lists Epic with its extras and claims nothing', async () => {
    const calls: unknown[][] = [];
    const runner = Object.create(background);
    runner.getEpicGamesList = async (...args: unknown[]) => { calls.push(args); };

    await runner.listGamesAfterInstall();

    expect(calls).toEqual([[false, false, true]]);
  });

  it("leaves Steam's list alone", async () => {
    const runner = Object.create(background);
    runner.getEpicGamesList = async () => {};
    runner.getSteamGamesList = async () => { throw new Error('Steam must not be listed'); };

    await runner.listGamesAfterInstall();

    expect(await getStorageItem('steamGames')).toBeNull();
  });

  it('does nothing with Epic switched off', async () => {
    await setStorageItem('epicCheck', false);
    const getEpicGamesList = vi.fn();
    const runner = Object.create(background);
    runner.getEpicGamesList = getEpicGamesList;

    await runner.listGamesAfterInstall();

    expect(getEpicGamesList).not.toHaveBeenCalled();
  });

  it("never throws when Epic's list fails", async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const runner = Object.create(background);
    runner.getEpicGamesList = async () => { throw new Error('Epic is down'); };

    await expect(runner.listGamesAfterInstall()).resolves.toBeUndefined();
    errors.mockRestore();

    expect((await readActivityLog()).map((entry) => entry.text).join('\n')).toContain('listGamesAfterInstall');
  });

  it('getEpicGamesList loads the extras when asked to, though it claims nothing', async () => {
    const asked: boolean[] = [];
    const runner = Object.create(background);
    runner.loadEpicExtras = async (isEpicOn: boolean) => {
      asked.push(isEpicOn);
      return { games: [], failures: [] };
    };
    runner.fetchStore = async () => new Response(JSON.stringify({ data: { Catalog: { searchStore: { elements: [] } } } }));
    runner.claimEpicGames = async () => { throw new Error('must not claim'); };

    await runner.getEpicGamesList(false, false, true);
    await runner.getEpicGamesList(false);

    expect(asked).toEqual([true, false]);
  });
});

// "Only list games": every run lists the stores that are switched on and
// claims nothing; the user claims what they want from its card.
describe('list-only mode', () => {
  beforeEach(async () => {
    fakeBrowser.reset();
    vi.spyOn(fakeBrowser.action, 'setBadgeText').mockResolvedValue(undefined as never);
    vi.spyOn(fakeBrowser.action, 'setBadgeBackgroundColor').mockResolvedValue(undefined as never);
    await setStorageItem('listOnly', true);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const switchEveryStoreOn = async () => {
    await setStorageItem('gogCheck', true);
  };

  // Every store's check stubbed, recording whether it was asked to claim.
  function listingRunner() {
    const runner = Object.create(background);
    const calls: string[] = [];
    runner.getEpicGamesList = async (shouldClaim: boolean, _force: boolean, listExtras: boolean) => { calls.push(`epic:${shouldClaim}:${listExtras}`); };
    runner.getSteamGamesList = async (shouldClaim: boolean) => { calls.push(`steam:${shouldClaim}`); };
    runner.checkGog = async (_force: boolean, shouldClaim: boolean) => { calls.push(`gog:${shouldClaim}`); };
    runner.clearGamesList = async () => {};
    return { runner, calls };
  }

  // Every store's check stubbed but the one under test, which runs for real;
  // claim tabs and any other tab are recorded.
  function storeRunner(keep: 'epic' | 'steam' | 'gog') {
    const runner = Object.create(background);
    runner.fetchStore = (input: RequestInfo | URL, init?: RequestInit) => fetchWithRetry(input, init, []);
    const checks: Record<typeof keep, string[]> = {
      epic: ['getEpicGamesList'],
      steam: ['getSteamGamesList'],
      gog: ['checkGog'],
    };
    for (const [store, methods] of Object.entries(checks)) {
      if (store !== keep) methods.forEach((method) => { runner[method] = async () => {}; });
    }
    const claimed: string[] = [];
    runner.claimGames = async (games: { title: string }[]) => { claimed.push(...games.map((g) => g.title)); };
    const opened: string[] = [];
    runner.openTabAndSendActionToContent = async (url: string) => { opened.push(url); };
    runner.openEpicProductKeys = async () => new Set();
    return { runner, claimed, opened };
  }

  const titles = async (key: string) => (await getStorageItem<{ title: string }[]>(key))?.map((g) => g.title);

  it('lists every store that is switched on and claims at none of them', async () => {
    await switchEveryStoreOn();
    const { runner, calls } = listingRunner();

    await runner.runFreeGamesChecks();

    expect(calls).toEqual(['epic:false:true', 'steam:false', 'gog:false']);
  });

  // Epic's claims can take minutes, time enough to switch it on.
  it('claims at none of the stores still to come once it is switched on during a run', async () => {
    await switchEveryStoreOn();
    await setStorageItem('listOnly', false);
    const { runner, calls } = listingRunner();
    runner.getEpicGamesList = async (shouldClaim: boolean, _force: boolean, listExtras: boolean) => {
      calls.push(`epic:${shouldClaim}:${listExtras}`);
      await setStorageItem('listOnly', true);
    };

    await runner.runFreeGamesChecks();

    expect(calls).toEqual(['epic:true:true', 'steam:false', 'gog:false']);
  });

  it('claims as before once it is switched off', async () => {
    await switchEveryStoreOn();
    await setStorageItem('listOnly', false);
    const { runner, calls } = listingRunner();

    await runner.runFreeGamesChecks();

    expect(calls).toEqual(['epic:true:true', 'steam:true', 'gog:true']);
  });

  it("lists Epic's games, a sale included, with no claim tab", async () => {
    vi.stubGlobal('fetch', epicSources({ curated: curatedAnswer('home-19212a'), sales: salesAnswer('contractor-1b1b57') }));
    const { runner, claimed, opened } = storeRunner('epic');

    await runner.runFreeGamesChecks();

    expect(await titles('epicGames')).toEqual(['home-19212a', 'contractor-1b1b57']);
    expect([claimed, opened]).toEqual([[], []]);
    expect(await getStorageItem('epicClaimAttempts')).toBeNull();
  });

  it("lists Steam's games with no claim tab", async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => String(input).includes('/dynamicstore/userdata/')
      ? new Response(JSON.stringify({ rgOwnedApps: [] }), { status: 200 })
      : new Response(`<div id="search_result_container">
          <a class="search_result_row" href="https://store.steampowered.com/app/30/New_Game/"><span class="title">New Game</span></a>
        </div>`, { status: 200 })));
    const { runner, claimed, opened } = storeRunner('steam');

    await runner.runFreeGamesChecks();

    expect(await titles('steamGames')).toEqual(['New Game']);
    expect([claimed, opened]).toEqual([[], []]);
  });

  it("lists GOG's giveaway with no claim tab", async () => {
    await setStorageItem('gogCheck', true);
    vi.stubGlobal('fetch', gogRespondWith(200, '{"isClaimed":false}'));
    const { runner, claimed, opened } = storeRunner('gog');

    await runner.runFreeGamesChecks();

    expect(await titles('gogGames')).toEqual(['Dead Age 2']);
    expect([claimed, opened]).toEqual([[], []]);
    expect(await getStorageItem('gogClaimAttempt')).toBeNull();
  });

  // GOG's and Steam's own pages list too, when
  // the worker's check could not: what they report is listed already.
  it('claims nothing a store page reports from its listing', async () => {
    const runner = Object.create(background);
    const claimed: string[] = [];
    runner.claimGames = async (games: { title: string }[]) => { claimed.push(...games.map((g) => g.title)); };
    const game = (title: string, platform: Platforms, link: string) => ({ title, platform, link, img: '' });

    await runner.handleMessage({
      target: 'background',
      action: 'claimFreeGames',
      data: {
        loggedIn: true,
        freeGames: [
          game('Dead Age 2', Platforms.GOG, 'https://www.gog.com/de/game/dead_age_2'),
          game('Contractor', Platforms.Steam, 'https://store.steampowered.com/app/30/Contractor/'),
        ],
      },
    });

    expect(claimed).toEqual([]);
    expect((await readActivityLog()).at(-1)?.text).toBe('list only: 2 games a store page listed were not claimed');
  });

  it('"Check now" lists and claims nothing, and its run says it was list-only', async () => {
    const { runner, calls } = listingRunner();

    await runner.handleMessage({ target: 'background', action: 'claim' });

    expect(calls).toEqual(['epic:false:true', 'steam:false']);
    expect((await readActivityLog()).at(-1)?.text).toBe('run (Claim now, list only): Epic Games OK, Steam OK');
  });

  it('a scheduled run says it was list-only too', async () => {
    const { runner } = listingRunner();

    await runner.getFreeGamesList();

    expect((await readActivityLog()).at(-1)?.text).toBe('run (scheduled, list only): Epic Games OK, Steam OK');
  });

  // "Try again" would otherwise claim every game Epic lists.
  it('"Try again" only lists Epic again', async () => {
    const { runner, calls } = listingRunner();

    await runner.handleMessage({ target: 'background', action: 'retryEpicClaim' });

    expect(calls).toEqual(['epic:false:true']);
  });
});

// A card's "Claim" in list-only mode: one game, from that store's own list.
describe('claiming one listed game', () => {
  const DEAD_AGE = 'https://www.gog.com/de/game/dead_age_2';
  const STEAM_GAME = 'https://store.steampowered.com/app/30/New_Game/';

  beforeEach(async () => {
    fakeBrowser.reset();
    vi.spyOn(fakeBrowser.action, 'setBadgeText').mockClear().mockResolvedValue(undefined as never);
    await setStorageItem('listOnly', true);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const listed = (platform: Platforms, link: string, extra: object = {}) => ({ title: link.split('/').filter(Boolean).at(-1), platform, link, img: '', ...extra });
  const epicGame = (slug: string) => listed(Platforms.Epic, epicLink(slug));

  function pickRunner(openEpicKeys: string[] = []) {
    const runner = Object.create(background);
    const claimed: string[][] = [];
    runner.claimGames = async (games: { link: string }[]) => { claimed.push(games.map((g) => g.link)); };
    runner.openEpicProductKeys = async () => new Set(openEpicKeys);
    return { runner, claimed };
  }

  const pick = (runner: typeof background, platform: string, link: string) =>
    runner.handleMessage({ target: 'background', action: 'claimListedGame', data: { platform, link } });

  it('opens one claim tab for a listed Epic game and records the attempt', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-10T10:00:00Z'));
    await setStorageItem('epicGames', [epicGame('home-19212a'), epicGame('sker-ritual-aac702')]);
    const { runner, claimed } = pickRunner();

    await pick(runner, Platforms.Epic, epicLink('sker-ritual-aac702'));

    expect(claimed).toEqual([[epicLink('sker-ritual-aac702')]]);
    expect(await getStorageItem('epicClaimAttempts')).toEqual({ [epicLink('sker-ritual-aac702')]: '2026-12-10T10:00:00.000Z' });
    expect((await readActivityLog()).at(-1)?.text).toBe('Epic Games: claiming store.epicgames.com/en-US/p/sker-ritual-aac702, picked in the popup');
  });

  it('claims a game tried less than a day ago, keeping the other attempts', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-10T10:00:00Z'));
    await setStorageItem('epicGames', [epicGame('home-19212a')]);
    await setStorageItem('epicClaimAttempts', {
      [epicLink('home-19212a')]: '2026-12-10T09:00:00.000Z',
      [epicLink('sker-ritual-aac702')]: '2026-12-10T08:00:00.000Z',
    });
    const { runner, claimed } = pickRunner();

    await pick(runner, Platforms.Epic, epicLink('home-19212a'));

    expect(claimed).toEqual([[epicLink('home-19212a')]]);
    expect(await getStorageItem('epicClaimAttempts')).toEqual({
      [epicLink('home-19212a')]: '2026-12-10T10:00:00.000Z',
      [epicLink('sker-ritual-aac702')]: '2026-12-10T08:00:00.000Z',
    });
  });

  // Runs and "Claim now" skip a game behind Epic's region gate; the card is
  // how a user tries it again (a VPN, a moved account).
  it('still claims a game a claim tab found unavailable in the region', async () => {
    await setStorageItem('epicGames', [epicGame('pinlody-midnight-gold-0befd9')]);
    await setStorageItem('epicUnavailable', ['p/pinlody-midnight-gold-0befd9']);
    const { runner, claimed } = pickRunner();

    await pick(runner, Platforms.Epic, epicLink('pinlody-midnight-gold-0befd9'));

    expect(claimed).toEqual([[epicLink('pinlody-midnight-gold-0befd9')]]);
  });

  // claimEpicGames prunes these records to the games it is given: with one
  // game, every other game's would go.
  it('leaves the claimed records of every other game alone', async () => {
    await setStorageItem('epicGames', [epicGame('home-19212a'), epicGame('sker-ritual-aac702')]);
    await setStorageItem('epicClaimed', ['p/sker-ritual-aac702', 'p/last-weeks-game']);
    const { runner, claimed } = pickRunner();

    await pick(runner, Platforms.Epic, epicLink('home-19212a'));

    expect(claimed).toEqual([[epicLink('home-19212a')]]);
    expect(await getStorageItem('epicClaimed')).toEqual(['p/sker-ritual-aac702', 'p/last-weeks-game']);
  });

  it("claims GOG's giveaway and records the attempt", async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-10T10:00:00Z'));
    await setStorageItem('gogCheck', true);
    await setStorageItem('gogGames', [{ ...listed(Platforms.GOG, DEAD_AGE), title: 'Dead Age 2', claimed: false }]);
    await setStorageItem('gogClaimAttempt', { title: 'Dead Age 2', at: '2026-12-10T09:00:00.000Z' });
    const { runner, claimed } = pickRunner();

    await pick(runner, Platforms.GOG, DEAD_AGE);

    expect(claimed).toEqual([[DEAD_AGE]]);
    expect(await getStorageItem('gogClaimAttempt')).toEqual({ title: 'Dead Age 2', at: '2026-12-10T10:00:00.000Z' });
  });

  // The minimum rating picks for the user on a run; here the user picked.
  it("opens a Steam game's claim tab whatever its rating, and leaves the toolbar badge alone", async () => {
    await setStorageItem('steamMinPositivePercent', 95);
    await setStorageItem('steamGames', [listed(Platforms.Steam, STEAM_GAME)]);
    const reviewLookup = vi.fn(async () => new Response('', { status: 500 }));
    vi.stubGlobal('fetch', reviewLookup);
    const runner = Object.create(background);
    runner.wait = async () => {};
    const opened: string[] = [];
    runner.openTabAndSendActionToContent = async (url: string, action: string) => { opened.push(`${action} ${url}`); };

    await pick(runner, Platforms.Steam, STEAM_GAME);

    expect(opened).toEqual([`claimGames ${STEAM_GAME}`]);
    expect(reviewLookup).not.toHaveBeenCalled();
    expect(fakeBrowser.action.setBadgeText).not.toHaveBeenCalled();
  });

  // So a run after list-only mode doesn't open it again that day.
  it('records the attempt of a picked Steam game', async () => {
    await setStorageItem('steamGames', [listed(Platforms.Steam, STEAM_GAME)]);
    const { runner, claimed } = pickRunner();

    await pick(runner, Platforms.Steam, STEAM_GAME);

    expect(claimed).toEqual([[STEAM_GAME]]);
    expect(Object.keys((await getStorageItem<Record<string, string>>('steamClaimAttempts')) ?? {})).toEqual([STEAM_GAME]);
  });

  it('refuses a link that is not in the store\'s list', async () => {
    await setStorageItem('epicGames', [epicGame('home-19212a')]);
    const { runner, claimed } = pickRunner();

    await pick(runner, Platforms.Epic, 'https://store.epicgames.com/en-US/p/something-else');
    await pick(runner, Platforms.Steam, epicLink('home-19212a'));

    expect(claimed).toEqual([]);
    expect((await readActivityLog()).at(-1)?.text).toBe('Steam: a game picked in the popup is not in its list, so not claimed');
  });

  it('refuses an upcoming game', async () => {
    await setStorageItem('epicGames', [{ ...epicGame('home-19212a'), future: true }]);
    const { runner, claimed } = pickRunner();

    await pick(runner, Platforms.Epic, epicLink('home-19212a'));

    expect(claimed).toEqual([]);
  });

  it('refuses a game already on the account', async () => {
    await setStorageItem('epicGames', [epicGame('home-19212a')]);
    await setStorageItem('epicClaimed', ['p/home-19212a']);
    await setStorageItem('steamGames', [listed(Platforms.Steam, STEAM_GAME, { claimed: true })]);
    const { runner, claimed } = pickRunner();

    await pick(runner, Platforms.Epic, epicLink('home-19212a'));
    await pick(runner, Platforms.Steam, STEAM_GAME);

    expect(claimed).toEqual([]);
  });

  it('opens no second tab for an Epic game whose claim tab is still open', async () => {
    await setStorageItem('epicGames', [epicGame('home-19212a')]);
    const { runner, claimed } = pickRunner(['p/home-19212a']);

    await pick(runner, Platforms.Epic, epicLink('home-19212a'));

    expect(claimed).toEqual([]);
  });

  it('refuses a store that is switched off or lacks its site access', async () => {
    await setStorageItem('epicCheck', false);
    await setStorageItem('gogCheck', true);
    await setStorageItem('epicGames', [epicGame('home-19212a')]);
    await setStorageItem('gogGames', [{ ...listed(Platforms.GOG, DEAD_AGE), title: 'Dead Age 2', claimed: false }]);
    const { runner, claimed } = pickRunner();
    withAccess(runner, []);

    await pick(runner, Platforms.Epic, epicLink('home-19212a'));
    await pick(runner, Platforms.GOG, DEAD_AGE);

    expect(claimed).toEqual([]);
  });

  // A popup left open from before list-only mode went off: runs claim again
  // then, and a pick alongside one could open the same claim tab.
  it('is refused once list-only mode is off', async () => {
    await setStorageItem('listOnly', false);
    await setStorageItem('epicGames', [epicGame('home-19212a')]);
    const { runner, claimed } = pickRunner();

    await pick(runner, Platforms.Epic, epicLink('home-19212a'));

    expect(claimed).toEqual([]);
    expect(await getStorageItem('epicClaimAttempts')).toBeNull();
  });

  // A list-only run opens no claim tab, so the two can't meet.
  it('claims while a list-only run is going', async () => {
    await setStorageItem('epicGames', [epicGame('home-19212a')]);
    const { runner, claimed } = pickRunner();
    runner.isRunInProgress = true;

    await pick(runner, Platforms.Epic, epicLink('home-19212a'));

    expect(claimed).toEqual([[epicLink('home-19212a')]]);
  });

  // Two quick clicks on two cards: both claim, one tab after the other, and
  // the second sees the first's tab (Epic opens no second tab for a game).
  it('takes picks one at a time, so a second click waits for the first', async () => {
    await setStorageItem('epicGames', [epicGame('home-19212a'), epicGame('sker-ritual-aac702')]);
    const { runner } = pickRunner();
    const events: string[] = [];
    let finishFirst = () => {};
    runner.claimGames = async (games: { link: string }[]) => {
      events.push(`start ${games[0].link}`);
      if (events.length === 1) await new Promise<void>((resolve) => { finishFirst = resolve; });
      events.push(`end ${games[0].link}`);
    };

    const first = pick(runner, Platforms.Epic, epicLink('home-19212a'));
    const second = pick(runner, Platforms.Epic, epicLink('sker-ritual-aac702'));
    await vi.waitFor(() => expect(events).toEqual([`start ${epicLink('home-19212a')}`]));
    finishFirst();
    await Promise.all([first, second]);

    expect(events).toEqual([
      `start ${epicLink('home-19212a')}`, `end ${epicLink('home-19212a')}`,
      `start ${epicLink('sker-ritual-aac702')}`, `end ${epicLink('sker-ritual-aac702')}`,
    ]);
  });

  // An Epic pick waits for its tab to close, which can take minutes: "Check
  // now" must still run meanwhile.
  it('leaves the run flag alone, so "Check now" runs alongside', async () => {
    await setStorageItem('epicGames', [epicGame('home-19212a')]);
    const { runner } = pickRunner();
    let flagWhileClaiming: boolean | undefined;
    runner.claimGames = async () => { flagWhileClaiming = runner.isRunInProgress; };

    await pick(runner, Platforms.Epic, epicLink('home-19212a'));

    expect(flagWhileClaiming).toBe(false);
  });

  it("answers a card's Claim at once while its tab is still open", async () => {
    await setStorageItem('epicGames', [epicGame('home-19212a')]);
    const { runner } = pickRunner();
    let finish = () => {};
    let started = false;
    runner.claimGames = async () => { started = true; await new Promise<void>((resolve) => { finish = resolve; }); };

    await expect(runner.answerMessage({
      target: 'background', action: 'claimListedGame', data: { platform: Platforms.Epic, link: epicLink('home-19212a') },
    })).resolves.toBeUndefined();
    await vi.waitFor(() => expect(started).toBe(true));
    finish();
  });

  it('frees the queue and the flag when a pick fails', async () => {
    await setStorageItem('epicGames', [epicGame('home-19212a'), epicGame('sker-ritual-aac702')]);
    const { runner, claimed } = pickRunner();
    const claimOne = runner.claimGames;
    runner.claimGames = async () => { throw new Error('tab failed'); };

    await expect(runner.claimListedGame({ platform: Platforms.Epic, link: epicLink('home-19212a') })).rejects.toThrow('tab failed');
    runner.claimGames = claimOne;
    await pick(runner, Platforms.Epic, epicLink('sker-ritual-aac702'));

    expect(runner.isRunInProgress).toBe(false);
    expect(claimed).toEqual([[epicLink('sker-ritual-aac702')]]);
  });
});

// Issue #116: a claim tab on Steam's age check asks the background to press
// the page's own View Page button.
describe("a Steam claim tab on Steam's age check", () => {
  const AGE_CHECK = 'https://store.steampowered.com/agecheck/app/204450/?snr=1_7_7_2300_150_1';

  beforeEach(() => {
    fakeBrowser.reset();
  });

  function ageCheckRunner(outcome: string) {
    const runner = Object.create(background);
    const tabs: number[] = [];
    runner.steamPassAgeCheck = async (tabId: number) => { tabs.push(tabId); return outcome; };
    return { runner, tabs };
  }

  it('answers it in that tab and logs it', async () => {
    const { runner, tabs } = ageCheckRunner('sent');

    const answer = await runner.handleMessage({ target: 'background', action: 'steamPassAgeCheck' }, { url: AGE_CHECK, tab: { id: 7 } } as never);

    expect(answer).toBe('sent');
    expect(tabs).toEqual([7]);
    expect((await readActivityLog()).at(-1)?.text).toBe("Steam claim store.steampowered.com/agecheck/app/204450/: answered Steam's age check");
  });

  it('logs an age check it could not answer', async () => {
    const { runner } = ageCheckRunner('no-form');

    await runner.handleMessage({ target: 'background', action: 'steamPassAgeCheck' }, { url: AGE_CHECK, tab: { id: 7 } } as never);

    expect((await readActivityLog()).at(-1)?.text).toBe("Steam claim store.steampowered.com/agecheck/app/204450/: Steam's age check not answered (no-form)");
  });

  it.each([
    ['a Steam page that is no age check', { url: 'https://store.steampowered.com/app/204450/', tab: { id: 7 } }],
    ['another site', { url: 'https://example.com/agecheck/app/204450/', tab: { id: 7 } }],
    ['no tab', { url: AGE_CHECK }],
  ])('runs nothing for %s', async (_case, sender) => {
    const { runner, tabs } = ageCheckRunner('sent');

    const answer = await runner.handleMessage({ target: 'background', action: 'steamPassAgeCheck' }, sender as never);

    expect(answer).toBe('failed');
    expect(tabs).toEqual([]);
  });
});
