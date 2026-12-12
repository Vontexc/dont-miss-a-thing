import { describe, it, expect, vi } from 'vitest';
import {
  ACCESS_GROUP_ORIGINS,
  AccessGroup,
  accessHosts,
  accessOrigins,
  requestOrigins,
  hasAccessFor,
  OPTIONAL_ORIGINS,
  readGrantedAccessGroups,
  PendingAccessRequest,
  toggleToCompleteAfterGrant,
  toggleWithAccess,
  withOptionalHostAccess,
} from './optionalAccess';

const REQUIRED_HOSTS = [
  'https://store.steampowered.com/*',
  'https://store-site-backend-static-ipv4.ak.epicgames.com/*',
];

// Fake permissions.contains: true only when every requested origin is granted.
function containsFor(grantedOrigins: string[]) {
  return vi.fn(async ({ origins = [] }: { origins?: string[] }) =>
      origins.every((origin) => grantedOrigins.includes(origin)));
}

describe('hasAccessFor', () => {
  it('needs only the GOG group for the GOG toggle', () => {
    expect(hasAccessFor('gogCheck', new Set<AccessGroup>(['gog']))).toBe(true);
    expect(hasAccessFor('gogCheck', new Set<AccessGroup>(['epicStore']))).toBe(false);
  });

  it('gates the Epic sales search and mobile giveaways on their own Epic hosts', () => {
    expect(hasAccessFor('epicSalesCheck', new Set<AccessGroup>(['epicStore']))).toBe(true);
    expect(hasAccessFor('epicSalesCheck', new Set<AccessGroup>(['epicMobile']))).toBe(false);
    for (const toggle of ['epicAndroidCheck', 'epicIosCheck'] as const) {
      expect(hasAccessFor(toggle, new Set<AccessGroup>(['epicMobile']))).toBe(true);
      expect(hasAccessFor(toggle, new Set<AccessGroup>(['epicStore']))).toBe(false);
    }
  });
});

describe('accessOrigins', () => {
  it('lists the origins of the groups a toggle needs', () => {
    expect(accessOrigins('gogCheck')).toEqual([...ACCESS_GROUP_ORIGINS.gog]);
  });
});

describe('requestOrigins', () => {
  it('asks only for its own hosts', () => {
    expect(requestOrigins('gogCheck')).toEqual(['https://www.gog.com/*']);
    expect(requestOrigins('epicSalesCheck')).toEqual(['https://store.epicgames.com/*']);
    expect(requestOrigins('epicAndroidCheck')).toEqual(['https://egs-platform-service.store.epicgames.com/*']);
    expect(requestOrigins('epicIosCheck')).toEqual(['https://egs-platform-service.store.epicgames.com/*']);
  });

  it('asks for no host of a removed store', () => {
    expect(OPTIONAL_ORIGINS.some((origin) => /amazon|indiegala|microsoft|legacygames/.test(origin))).toBe(false);
  });
});

describe('accessHosts', () => {
  it("names the sites a toggle asks for, for the popup's messages", () => {
    expect(accessHosts('epicSalesCheck')).toEqual(['store.epicgames.com']);
    expect(accessHosts('gogCheck')).toEqual(['www.gog.com']);
  });
});

describe('readGrantedAccessGroups', () => {
  it('reports a group only when every one of its origins is granted', async () => {
    const contains = containsFor([...ACCESS_GROUP_ORIGINS.gog]);

    const granted = await readGrantedAccessGroups({ contains });

    expect([...granted]).toEqual(['gog']);
  });

  it('reports nothing on an install that never granted an optional host', async () => {
    expect((await readGrantedAccessGroups({ contains: containsFor([]) })).size).toBe(0);
  });
});

describe('toggleWithAccess', () => {
  type Pending = PendingAccessRequest | null;

  // Firefox only shows the prompt for a request made inside the user gesture,
  // i.e. before anything awaits, and may close the popup once it does.
  it('requests the toggle\'s origins synchronously, and remembers the request', () => {
    const calls: string[] = [];
    const request = vi.fn(() => { calls.push('request'); return new Promise<boolean>(() => {}); });

    toggleWithAccess('epicAndroidCheck', true, (value) => calls.push(`set:${value}`), { request },
        (pending: Pending) => calls.push(`pending:${pending?.toggle ?? null}`));

    expect(request).toHaveBeenCalledWith({ origins: requestOrigins('epicAndroidCheck') });
    expect(calls).toEqual(['request', 'pending:epicAndroidCheck']);
  });

  it('turns the flag on and forgets the request once access is granted', async () => {
    const values: boolean[] = [];
    const pending: Pending[] = [];

    toggleWithAccess('gogCheck', true, (value) => values.push(value), { request: async () => true },
        (request) => pending.push(request));
    await vi.waitFor(() => expect(values).toEqual([true]));

    expect(pending.at(-1)).toBeNull();
  });

  // A denial must leave nothing switched on: a flag set ahead of the answer
  // would come back to life the next time these hosts are granted for any
  // other feature.
  it('never turns the flag on when the user denies the request', async () => {
    const values: boolean[] = [];
    const pending: Pending[] = [];

    toggleWithAccess('gogCheck', true, (value) => values.push(value), { request: async () => false },
        (request) => pending.push(request));
    await vi.waitFor(() => expect(pending.at(-1)).toBeNull());

    expect(values).toEqual([]);
  });

  it('never turns the flag on when the request fails', async () => {
    const values: boolean[] = [];
    const pending: Pending[] = [];
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});

    toggleWithAccess('gogCheck', true, (value) => values.push(value), {
      request: async () => { throw new Error('Only permissions specified in the manifest may be requested'); },
    }, (request) => pending.push(request));
    await vi.waitFor(() => expect(pending.at(-1)).toBeNull());

    expect(values).toEqual([]);
    errors.mockRestore();
  });

  // Chrome: the Epic store is granted through a content-script match and not
  // declared optional, so a request for it would throw.
  it('turns the flag on without a request when its groups are already granted', async () => {
    const request = vi.fn();
    const values: boolean[] = [];
    const pending: Pending[] = [];

    const outcome = toggleWithAccess('epicSalesCheck', true, (value) => values.push(value), { request },
        (request) => pending.push(request), new Set<AccessGroup>(['epicStore']));

    expect(request).not.toHaveBeenCalled();
    expect(values).toEqual([true]);
    expect(pending).toEqual([]);
    expect(await outcome).toBe('granted');
  });

  // The popup's first read of the granted groups hasn't answered yet: an
  // empty set then would request the Epic store in Chrome, where it isn't
  // declared optional and the request throws.
  it('turns nothing on while the granted access is not known yet', async () => {
    const request = vi.fn();
    const values: boolean[] = [];

    const outcome = toggleWithAccess('epicSalesCheck', true, (value) => values.push(value), { request }, () => {}, null);

    expect(request).not.toHaveBeenCalled();
    expect(values).toEqual([]);
    expect(await outcome).toBe('notReady');
  });

  it('still turns a toggle off while the granted access is not known yet', async () => {
    const values: boolean[] = [];

    expect(await toggleWithAccess('epicSalesCheck', false, (value) => values.push(value), { request: vi.fn() }, () => {}, null))
        .toBe('off');
    expect(values).toEqual([false]);
  });

  it('answers what became of the request', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const toggle = (request: () => Promise<boolean>) =>
        toggleWithAccess('epicSalesCheck', true, () => {}, { request }, () => {});

    expect(await toggle(async () => true)).toBe('granted');
    expect(await toggle(async () => false)).toBe('denied');
    // What Chrome answers for an origin the manifest doesn't declare: the
    // Epic store, while the user has withheld the extension's site access.
    expect(await toggle(async () => { throw new Error('Only permissions specified in the manifest may be requested.'); }))
        .toBe('failed');
    expect(await toggleWithAccess('epicSalesCheck', false, () => {}, { request: vi.fn() }, () => {})).toBe('off');
    errors.mockRestore();
  });

  it('answers "failed" when the request throws before it starts', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});

    const outcome = toggleWithAccess('epicSalesCheck', true, () => {}, {
      request: () => { throw new TypeError('permissions.request is not a function'); },
    }, () => {});

    expect(await outcome).toBe('failed');
    errors.mockRestore();
  });

  // Groups are shared between toggles (Android and iOS), so turning one off
  // must never revoke what the other still uses.
  it('turning a toggle off only clears the flag, without requesting or removing anything', () => {
    const request = vi.fn();
    const values: boolean[] = [];

    toggleWithAccess('gogCheck', false, (value) => values.push(value), { request }, () => {});

    expect(request).not.toHaveBeenCalled();
    expect(values).toEqual([false]);
  });
});

describe('toggleToCompleteAfterGrant', () => {
  const NOW = new Date('2026-10-20T12:00:00.000Z');
  const ALL: ReadonlySet<AccessGroup> = new Set(['epicMobile', 'gog']);

  it('returns the requested toggle once all its groups are granted', () => {
    const pending = { toggle: 'gogCheck', requestedAt: '2026-10-20T11:59:00.000Z' };
    expect(toggleToCompleteAfterGrant(pending, ALL, NOW)).toBe('gogCheck');
  });

  it('returns null while one of its groups is still missing', () => {
    const pending = { toggle: 'epicIosCheck', requestedAt: '2026-10-20T11:58:00.000Z' };
    expect(toggleToCompleteAfterGrant(pending, new Set<AccessGroup>(['gog']), NOW)).toBeNull();
  });

  // A request stored by an earlier version for a store that is gone.
  it('ignores a pending request for a removed toggle', () => {
    expect(toggleToCompleteAfterGrant({ toggle: 'primeGamingCheck', requestedAt: '2026-10-20T11:59:00.000Z' }, ALL, NOW)).toBeNull();
  });

  // A prompt is answered within moments; an older request is more likely one
  // denied while the popup was closing, which a grant made some other way
  // (e.g. Firefox's add-on settings) must not revive.
  it('ignores a request too old to be what this grant answers', () => {
    const pending = { toggle: 'gogCheck', requestedAt: '2026-10-20T11:57:00.000Z' };
    expect(toggleToCompleteAfterGrant(pending, ALL, NOW)).toBeNull();
  });

  it('ignores anything that is not a pending request for a known toggle', () => {
    expect(toggleToCompleteAfterGrant(null, ALL, NOW)).toBeNull();
    expect(toggleToCompleteAfterGrant({ toggle: 'steamCheck', requestedAt: NOW.toISOString() }, ALL, NOW)).toBeNull();
    expect(toggleToCompleteAfterGrant({ toggle: 'gogCheck', requestedAt: 'not a date' }, ALL, NOW)).toBeNull();
  });
});

describe('withOptionalHostAccess', () => {
  const runtimeMatches = ['https://www.gog.com/*'];
  // What WXT generates: the config's hosts plus every runtime script's matches.
  const generated = {
    host_permissions: [...REQUIRED_HOSTS, ...runtimeMatches],
  };

  it('MV3: keeps only the required hosts and declares every other group origin as optional', () => {
    const result = withOptionalHostAccess(generated, 3, runtimeMatches);

    expect(result.host_permissions).toEqual(REQUIRED_HOSTS);
    expect(result.optional_host_permissions).toEqual(OPTIONAL_ORIGINS.filter((origin) => origin !== 'https://store.epicgames.com/*'));
    expect(result.optional_permissions).toBeUndefined();
  });

  // Confirmed live, Nov 2026: Chrome counts epic.content.ts's static match as
  // a granted host, but stops doing so for contains() once the same origin is
  // also declared optional.
  it('MV3: leaves the Epic store out of the optional hosts, where its content-script match grants it', () => {
    const result = withOptionalHostAccess(generated, 3, runtimeMatches);

    expect(result.optional_host_permissions).not.toContain('https://store.epicgames.com/*');
    expect(result.optional_host_permissions).toContain('https://egs-platform-service.store.epicgames.com/*');
  });

  // WXT strips optional_host_permissions while converting to MV2, after this
  // hook runs, so Firefox's optional origins must go in optional_permissions.
  it('MV2: declares the group origins in optional_permissions instead', () => {
    const result = withOptionalHostAccess({ ...generated, optional_permissions: ['notifications'] }, 2, runtimeMatches);

    expect(result.host_permissions).toEqual(REQUIRED_HOSTS);
    expect(result.optional_permissions).toEqual(['notifications', ...OPTIONAL_ORIGINS]);
    expect(result.optional_host_permissions).toBeUndefined();
  });

  // Firefox's content-script match grants the background nothing there, and
  // as a required host it would prompt every user on update.
  it('MV2: declares the Epic store and mobile hosts optional', () => {
    const result = withOptionalHostAccess(generated, 2, runtimeMatches);

    expect(result.optional_permissions).toEqual(expect.arrayContaining([
      'https://store.epicgames.com/*',
      'https://egs-platform-service.store.epicgames.com/*',
    ]));
    expect(result.host_permissions).toEqual(REQUIRED_HOSTS);
  });

  it('covers every origin of every group exactly once', () => {
    const everyOrigin = Object.values(ACCESS_GROUP_ORIGINS).flat();
    expect([...OPTIONAL_ORIGINS].sort()).toEqual([...new Set(everyOrigin)].sort());
  });

  it('does not mutate the manifest it is given', () => {
    const manifest = { host_permissions: [...generated.host_permissions] };

    withOptionalHostAccess(manifest, 3, runtimeMatches);

    expect(manifest.host_permissions).toEqual(generated.host_permissions);
  });
});
