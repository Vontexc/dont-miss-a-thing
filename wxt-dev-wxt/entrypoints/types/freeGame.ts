import {Platforms} from "@/entrypoints/enums/platforms.ts";

export type FreeGame = {
    title: string;
    platform: Platforms;
    link: string;
    img: string;
    description?: string;
    startDate?: string;
    endDate?: string;
    future?: boolean;
    // Whether this account already has it (unset when not known): Steam's
    // ownership list for Steam, GOG's giveaway status for GOG, and a claim
    // tab's confirmation for Epic (see withEpicClaimStatus).
    claimed?: boolean;
    // Epic only: a claim tab found Epic's region gate on it, so this account
    // can't claim it (see EPIC_UNAVAILABLE_KEY).
    unavailable?: boolean;
    // Epic's mobile giveaways only: the platform this copy is for.
    mobilePlatform?: "android" | "ios";
}