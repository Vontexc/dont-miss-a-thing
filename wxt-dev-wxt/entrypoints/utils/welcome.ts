import { setStorageItem } from "@/entrypoints/hooks/useStorage.ts";

// True from a fresh install until the welcome card is answered or the first
// claiming run has been.
export const WELCOME_PENDING_KEY = "welcomePending";

export async function markWelcomeDone(): Promise<void> {
  await setStorageItem(WELCOME_PENDING_KEY, false);
}
