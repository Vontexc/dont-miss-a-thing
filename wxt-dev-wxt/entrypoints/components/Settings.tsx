import {setStorageItem, useStorage} from "@/entrypoints/hooks/useStorage.ts";
import AutoClaimSwitch from "@/entrypoints/components/AutoClaimSwitch.tsx";
import ListOnlySwitch from "@/entrypoints/components/ListOnlySwitch.tsx";
import FrequencySelect from "@/entrypoints/components/FrequencySelect.tsx";
import SteamSettings from "@/entrypoints/components/settings/SteamSettings.tsx";
import EpicSettings from "@/entrypoints/components/settings/EpicSettings.tsx";
import GogSettings from "@/entrypoints/components/settings/GogSettings.tsx";
import Footer from "@/entrypoints/components/Footer.tsx";
import Icon from "@/entrypoints/components/Icon.tsx";
import {ClaimFrequency} from "@/entrypoints/enums/claimFrequency.ts";
import {MessageRequest} from "@/entrypoints/types/messageRequest.ts";
import {t} from "@/entrypoints/utils/i18n.ts";

interface SettingsProps {
    onBack: () => void;
}

// The settings screen, behind the start screen's gear: when to check, which
// stores, and help.
function Settings({onBack}: SettingsProps) {
    const [claimFrequency, setClaimFrequency] = useStorage<ClaimFrequency>("claimFrequency", ClaimFrequency.DAILY);
    const [claimHour, setClaimHour] = useStorage<number | null>("claimHour", null);

    // Stored before the background is told, so it reschedules from the new
    // value rather than the one the popup hasn't written yet.
    async function handleFrequencyChange(frequency: ClaimFrequency) {
        setClaimFrequency(frequency);
        await setStorageItem("claimFrequency", frequency);
        sendMessage({action: "updateFrequency", target: "background"});
    }

    async function handleClaimHourChange(hour: number | null) {
        setClaimHour(hour);
        await setStorageItem("claimHour", hour);
        sendMessage({action: "updateFrequency", target: "background"});
    }

    function sendMessage(request: MessageRequest) {
        browser.runtime.sendMessage(request);
    }

    return (
        <>
            <header className="screen-bar">
                <button type="button" className="icon-button" onClick={onBack} aria-label={t("backButton")} title={t("backButton")}>
                    <Icon name="back" size={18}/>
                </button>
                <h1 className="screen-bar__title">{t("settingsTab")}</h1>
            </header>

            <main className="settings">
                <section className="settings-section" aria-labelledby="settings-auto">
                    <h2 className="section-heading" id="settings-auto"><Icon name="bolt" size={13}/>{t("settingsAutomationTitle")}</h2>
                    <div className="group">
                        <AutoClaimSwitch/>
                        <ListOnlySwitch/>
                        <FrequencySelect value={claimFrequency} onChange={handleFrequencyChange}
                                         claimHour={claimHour} onClaimHourChange={handleClaimHourChange}/>
                    </div>
                </section>

                <section className="settings-section" aria-labelledby="settings-stores">
                    <h2 className="section-heading" id="settings-stores"><Icon name="store" size={13}/>{t("storesLabel")}</h2>
                    <div className="store-cards">
                        <EpicSettings/>
                        <SteamSettings/>
                        <GogSettings/>
                    </div>
                </section>

                <section className="settings-section" aria-labelledby="settings-help">
                    <h2 className="section-heading" id="settings-help"><Icon name="help" size={13}/>{t("settingsHelpTitle")}</h2>
                    <Footer/>
                </section>
            </main>
        </>
    );
}

export default Settings;
