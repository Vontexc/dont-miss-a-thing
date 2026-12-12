import {useStorageValue} from "@/entrypoints/hooks/useStorage.ts";
import {claimedCountLabel, runStatusLabel} from "@/entrypoints/utils/popupText.ts";
import AppLogo from "@/entrypoints/components/AppLogo.tsx";
import {t} from "@/entrypoints/utils/i18n.ts";
import {isListOnly, LIST_ONLY_KEY} from "@/entrypoints/utils/listOnly.ts";
import {CLAIM_PROGRESS_KEY, readClaimProgress} from "@/entrypoints/utils/claimProgress.ts";
import {isActive} from "@/entrypoints/utils/scheduling.ts";

interface PopupHeaderProps {
    // False until the popup's first storage read is back: the count stays
    // blank until then, rather than opening on "0 games claimed".
    isReady: boolean;
}

function PopupHeader({isReady}: PopupHeaderProps) {
    // Read-only and live: claim tabs count up while the popup is open. Unset
    // until the first claim.
    const counter = useStorageValue<number>("counter") ?? 0;
    // Shared with background.ts: also true during an alarm-triggered run.
    const isClaiming = useStorageValue<boolean>("isClaiming") === true;
    // A list-only run claims nothing: "Checking…", as its button says.
    const listOnly = isListOnly(useStorageValue<boolean>(LIST_ONLY_KEY));
    const progress = readClaimProgress(useStorageValue<unknown>(CLAIM_PROGRESS_KEY));
    const active = isActive(useStorageValue<boolean>("active"));
    const state = isClaiming ? "running" : active ? "on" : "off";

    return (
        <header className="app-header">
            <AppLogo/>
            <div className="app-title">
                <h1>Don't Miss a Thing</h1>
                <p>{isReady && claimedCountLabel(counter)}</p>
            </div>
            <span className={`status-pill status-pill--${state}`} role="status">
                <span className="status-pill__dot" aria-hidden="true"/>
                {isClaiming ? runStatusLabel(listOnly, progress) : t(active ? "headerAutoOn" : "headerAutoOff")}
            </span>
        </header>
    );
}

export default PopupHeader;
