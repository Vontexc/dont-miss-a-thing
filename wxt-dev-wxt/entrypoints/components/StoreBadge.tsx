import {Platforms} from "@/entrypoints/enums/platforms.ts";

// A store's monogram in its colour, before its name in Settings and on game
// cards. Letters, not the stores' logos: those are their trademarks.
const MONOGRAMS: Record<Platforms, string> = {
    [Platforms.Steam]: "S",
    [Platforms.Epic]: "E",
    [Platforms.GOG]: "G",
};

const CLASS_NAMES: Record<Platforms, string> = {
    [Platforms.Steam]: "steam",
    [Platforms.Epic]: "epic",
    [Platforms.GOG]: "gog",
};

interface StoreBadgeProps {
    platform: Platforms;
    small?: boolean;
}

function StoreBadge({platform, small = false}: StoreBadgeProps) {
    return (
        <span className={`store-badge store-badge--${CLASS_NAMES[platform]}${small ? " store-badge--small" : ""}`} aria-hidden="true">
            {MONOGRAMS[platform]}
        </span>
    );
}

export default StoreBadge;
