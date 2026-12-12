// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { enabledStores, resolveEpicExtras, resolvePlatformToggles, signedOutStores } from './platformToggles';
import { Platforms } from '../enums/platforms';
import { AccessGroup } from './optionalAccess';

describe('resolvePlatformToggles', () => {
  // Regression: a fresh install has never written any of these keys, so
  // getStorageItems returns undefined/null for all five — this must not be
  // read as "enabled" for the two platforms that default off on install, and
  // (a real bug this caught) must still resolve to "enabled" for Steam/Epic
  // despite getEpicGamesList/getSteamGamesList's own `= true` default params
  // never actually firing for a raw `null` argument.
  // GOG is opt-in: it needs optional site access.
  it('treats Steam and Epic as enabled by default (unset) but GOG as disabled', () => {
    expect(resolvePlatformToggles({})).toEqual({
      claimSteam: true,
      claimEpic: true,
      claimGog: false,
    });
  });

  it('respects an explicit false for Steam and Epic', () => {
    const result = resolvePlatformToggles({ steamCheck: false, epicCheck: false });
    expect(result.claimSteam).toBe(false);
    expect(result.claimEpic).toBe(false);
  });

  it('respects an explicit true and false for GOG', () => {
    expect(resolvePlatformToggles({ gogCheck: true }).claimGog).toBe(true);
    expect(resolvePlatformToggles({ gogCheck: false }).claimGog).toBe(false);
  });
});

describe('resolveEpicExtras', () => {
  const bothGroups = new Set<AccessGroup>(['epicStore', 'epicMobile']);

  // Chrome counts store.epicgames.com as granted through epic.content.ts's
  // match, so the sales search runs there from the start.
  it('searches sales by default (unset) but checks a mobile platform only once switched on', () => {
    expect(resolveEpicExtras({}, true, bothGroups)).toEqual({ searchSales: true, mobilePlatforms: [] });
    expect(resolveEpicExtras({ epicAndroidCheck: true, epicIosCheck: true }, true, bothGroups))
        .toEqual({ searchSales: true, mobilePlatforms: ['android', 'ios'] });
  });

  // Most people own only one kind of phone.
  it('checks only the mobile platform switched on', () => {
    expect(resolveEpicExtras({ epicAndroidCheck: true }, true, bothGroups).mobilePlatforms).toEqual(['android']);
    expect(resolveEpicExtras({ epicIosCheck: true, epicAndroidCheck: false }, true, bothGroups).mobilePlatforms).toEqual(['ios']);
  });

  it('respects the sales switch turned off', () => {
    expect(resolveEpicExtras({ epicSalesCheck: false }, true, bothGroups).searchSales).toBe(false);
  });

  // Firefox: store.epicgames.com starts ungranted, whatever the switch says.
  it('needs each one\'s site access, not just its switch', () => {
    const none = new Set<AccessGroup>();
    expect(resolveEpicExtras({ epicSalesCheck: true, epicAndroidCheck: true, epicIosCheck: true }, true, none))
        .toEqual({ searchSales: false, mobilePlatforms: [] });
  });

  it('runs neither while Epic itself is off', () => {
    expect(resolveEpicExtras({ epicSalesCheck: true, epicAndroidCheck: true, epicIosCheck: true }, false, bothGroups))
        .toEqual({ searchSales: false, mobilePlatforms: [] });
  });
});

describe('enabledStores', () => {
  const all = new Set<AccessGroup>(['gog']);

  it('has Steam and Epic on a fresh install', () => {
    expect(enabledStores({}, new Set())).toEqual([Platforms.Steam, Platforms.Epic]);
  });

  it('needs a store\'s site access as well as its switch', () => {
    const flags = { gogCheck: true };

    expect(enabledStores(flags, new Set<AccessGroup>())).toEqual([Platforms.Steam, Platforms.Epic]);
    expect(enabledStores(flags, all)).toEqual([Platforms.Steam, Platforms.Epic, Platforms.GOG]);
  });

  it('leaves out a store switched off', () => {
    expect(enabledStores({ steamCheck: false, epicCheck: false }, all)).toEqual([]);
  });
});

describe('signedOutStores', () => {
  it('lists the enabled stores recorded signed out', () => {
    const states = { [Platforms.Steam]: false, [Platforms.Epic]: true, [Platforms.GOG]: false };

    expect(signedOutStores([Platforms.Steam, Platforms.Epic], states)).toEqual([Platforms.Steam]);
  });

  it('does not count a store with no answer yet', () => {
    expect(signedOutStores([Platforms.Epic], { [Platforms.Epic]: null })).toEqual([]);
  });
});
