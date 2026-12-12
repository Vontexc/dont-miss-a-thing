import {Platforms} from "@/entrypoints/enums/platforms.ts";
import {FreeGame} from "@/entrypoints/types/freeGame.ts";
import {useStorageValue} from "@/entrypoints/hooks/useStorage.ts";
import {LOGIN_STATE_KEYS, LoginState} from "@/entrypoints/utils/loginState.ts";
import StoreBadge from "@/entrypoints/components/StoreBadge.tsx";
import {t, tPlural} from "@/entrypoints/utils/i18n.ts";

// The list's order, Epic first: it gives away the most.
export const ALL_PLATFORMS: Platforms[] = [Platforms.Epic, Platforms.Steam, Platforms.GOG];

// Each store's switch in the settings, on unless switched off.
const CHECK_KEYS: Record<Platforms, string> = {
    [Platforms.Epic]: "epicCheck",
    [Platforms.Steam]: "steamCheck",
    [Platforms.GOG]: "gogCheck",
};

const SHORT_NAMES: Record<Platforms, string> = {
    [Platforms.Epic]: "Epic",
    [Platforms.Steam]: "Steam",
    [Platforms.GOG]: "GOG",
};

interface StoreTilesProps {
    games: FreeGame[];
    visiblePlatforms: Platforms[];
    onChange: (platforms: Platforms[]) => void;
    onOpenSettings: () => void;
}

// One tile per store: its free games now, and whether it's on and signed in.
// A tile shows or hides the store's games; a switched-off store's tile leads
// to the settings, where it is switched on.
function StoreTiles({games, visiblePlatforms, onChange, onOpenSettings}: StoreTilesProps) {
    return (
        <div className="store-tiles" role="group" aria-label={t("storesLabel")}>
            {ALL_PLATFORMS.map((platform) => (
                <StoreTile key={platform} platform={platform}
                           count={games.filter((game) => game.platform === platform && !game.claimed).length}
                           isVisible={visiblePlatforms.includes(platform)}
                           onToggle={() => onChange(visiblePlatforms.includes(platform)
                               ? visiblePlatforms.filter((p) => p !== platform)
                               : [...visiblePlatforms, platform])}
                           onOpenSettings={onOpenSettings}/>
            ))}
        </div>
    );
}

interface StoreTileProps {
    platform: Platforms;
    count: number;
    isVisible: boolean;
    onToggle: () => void;
    onOpenSettings: () => void;
}

function StoreTile({platform, count, isVisible, onToggle, onOpenSettings}: StoreTileProps) {
    const isOn = useStorageValue<boolean>(CHECK_KEYS[platform]) !== false;
    const loginState = useStorageValue<LoginState>(LOGIN_STATE_KEYS[platform]);
    const isSignedOut = isOn && loginState === false;
    const status = !isOn ? t("storeTileOff") : isSignedOut ? t("storeTileSignedOut") : tPlural("storeTileCount", count);
    const classes = [
        "store-tile",
        `store-tile--${SHORT_NAMES[platform].toLowerCase()}`,
        !isOn && "is-off",
        isOn && !isVisible && "is-hidden",
        isSignedOut && "is-signed-out",
        isOn && count > 0 && "has-games",
    ].filter(Boolean).join(" ");

    return (
        <button type="button" className={classes}
                aria-pressed={isOn ? isVisible : undefined}
                title={t(isOn ? "storeTileFilterHint" : "storeTileOffHint", platform)}
                onClick={isOn ? onToggle : onOpenSettings}>
            <StoreBadge platform={platform}/>
            <span className="store-tile__name">{SHORT_NAMES[platform]}</span>
            <span className="store-tile__status">{status}</span>
        </button>
    );
}

export default StoreTiles;
