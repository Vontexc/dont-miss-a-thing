import { describe, it, expect, beforeEach } from 'vitest';
import { fakeBrowser } from 'wxt/testing';
import { getStorageItem, setStorageItem } from '../hooks/useStorage';
import { RETIRED_STORE_KEYS, removeRetiredStoreData } from './retiredStores';

describe('removeRetiredStoreData', () => {
  beforeEach(() => {
    fakeBrowser.reset();
  });

  it('removes what earlier versions stored for IndieGala and Prime Gaming', async () => {
    await setStorageItem('indieGalaGames', [{ title: 'Leaper' }]);
    await setStorageItem('primeGamingCheck', true);
    await setStorageItem('primeGamingHealth', { ok: true });
    await setStorageItem('pendingRedemptions', [{ code: 'X' }]);

    await removeRetiredStoreData();

    for (const key of ['indieGalaGames', 'primeGamingCheck', 'primeGamingHealth', 'pendingRedemptions']) {
      expect(await getStorageItem(key), key).toBeNull();
    }
  });

  it('keeps every setting of Steam, Epic and GOG', async () => {
    await setStorageItem('steamCheck', false);
    await setStorageItem('epicGames', [{ title: 'Home' }]);
    await setStorageItem('gogCheck', true);

    await removeRetiredStoreData();

    expect(await getStorageItem('steamCheck')).toBe(false);
    expect(await getStorageItem('epicGames')).toEqual([{ title: 'Home' }]);
    expect(await getStorageItem('gogCheck')).toBe(true);
  });

  it('names only keys of the removed stores', () => {
    for (const key of RETIRED_STORE_KEYS) {
      expect(key).toMatch(/^(indieGala|primeGaming|pending(Redemptions|LegacyRedeemSubmissions))/);
    }
  });
});
