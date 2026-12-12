import {useStorageValue} from "@/entrypoints/hooks/useStorage.ts";
import {runStatusLabel} from "@/entrypoints/utils/popupText.ts";
import AppLogo from "@/entrypoints/components/AppLogo.tsx";
import Icon from "@/entrypoints/components/Icon.tsx";
import LastCheckLine from "@/entrypoints/components/LastCheckLine.tsx";
import {ManualClaimBtn} from "@/entrypoints/components/ManualClaimBtn.tsx";
import {t, tPlural} from "@/entrypoints/utils/i18n.ts";
import {isListOnly, LIST_ONLY_KEY} from "@/entrypoints/utils/listOnly.ts";
import {CLAIM_PROGRESS_KEY, readClaimProgress} from "@/entrypoints/utils/claimProgress.ts";
import {isActive} from "@/entrypoints/utils/scheduling.ts";

interface PopupHeaderProps {
    // False until the popup's first storage read is back: the count stays
    // blank until then, rather than opening on "0".
    isReady: boolean;
    // Listed games the popup hasn't shown before, for the last-check line.
    newCount: number;
    onOpenSettings: () => void;
}

// The start screen's hero: how many games were claimed, whether auto-claim is
// on, when the stores were last checked, and the one main action.
function PopupHeader({isReady, newCount, onOpenSettings}: PopupHeaderProps) {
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
        <header className="hero">
            <div className="hero__bar">
                <AppLogo/>
                <h1 className="hero__name">Don't Miss a Thing</h1>
                <button type="button" className="icon-button" onClick={onOpenSettings}
                        aria-label={t("settingsTab")} title={t("settingsTab")}>
                    <Icon name="gear" size={18}/>
                </button>
            </div>

            <div className="hero__stats">
                <div className="hero__count">
                    <span className="hero__number">{isReady ? counter : " "}</span>
                    <span className="hero__label">{tPlural("heroClaimedLabel", counter)}</span>
                </div>
                <span className={`status-pill status-pill--${state}`} role="status">
                    <span className="status-pill__dot" aria-hidden="true"/>
                    {isClaiming ? runStatusLabel(listOnly, progress) : t(active ? "headerAutoOn" : "headerAutoOff")}
                </span>
            </div>

            <ManualClaimBtn/>
            <LastCheckLine newCount={newCount} className="hero__last-check"/>
        </header>
    );
}

export default PopupHeader;
