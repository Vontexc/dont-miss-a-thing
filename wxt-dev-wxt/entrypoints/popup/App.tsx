import './App.css';
import {useEffect, useState} from "react";
import {markBadgeSeen} from "@/entrypoints/utils/runResult.ts";
import {useStorage} from "@/entrypoints/hooks/useStorage.ts";
import GamesList from "@/entrypoints/components/GamesList.tsx";
import Settings from "@/entrypoints/components/Settings.tsx";
import PopupHeader from "@/entrypoints/components/PopupHeader.tsx";
import StoreTiles, {ALL_PLATFORMS} from "@/entrypoints/components/StoreTiles.tsx";
import WelcomeCard from "@/entrypoints/components/WelcomeCard.tsx";
import SignInNotice from "@/entrypoints/components/SignInNotice.tsx";
import {usePromptChoice} from "@/entrypoints/hooks/usePromptChoice.ts";
import {useCurrentGames} from "@/entrypoints/hooks/useCurrentGames.ts";
import {useNewGames} from "@/entrypoints/hooks/useNewGames.ts";
import {usePreloadImages} from "@/entrypoints/hooks/usePreloadImages.ts";
import {cardImageUrl} from "@/entrypoints/utils/cardImage.ts";
import {Platforms} from "@/entrypoints/enums/platforms.ts";

type View = "home" | "settings";

// Two screens: the games first (what the popup is opened for), the settings
// behind the header's gear. Always opens on the games.
function App() {
    const [view, setView] = useState<View>("home");
    const {choice, answered} = usePromptChoice();
    // Read once, as the popup opens: what's new is decided then.
    const freeGames = useCurrentGames();
    const newGames = useNewGames(freeGames);
    usePreloadImages(freeGames.map((game) => cardImageUrl(game.img)));
    const [visiblePlatforms, setVisiblePlatforms] = useStorage<Platforms[]>("visiblePlatforms", ALL_PLATFORMS);

    // In an effect, not the render body: a throw here used to take the whole
    // popup down with it, and clearing the badge is a side effect either way.
    // The claims counted so far are seen now (see runResult.ts).
    useEffect(() => {
        markBadgeSeen().catch((e: unknown) => console.error("Clearing the badge failed:", e));
    }, []);

    // Picks up a GOG sign-in GOG can't report from its
    // own pages. Nothing listens during tests or an extension reload.
    useEffect(() => {
        browser.runtime.sendMessage({target: "background", action: "recheckLogins"}).catch(() => {});
    }, []);

    // A new screen starts at its top.
    useEffect(() => {
        document.getElementById("root")?.scrollTo({top: 0});
    }, [view]);

    if (view === "settings") {
        return (
            <div className="App App--settings">
                <Settings onBack={() => setView("home")}/>
            </div>
        );
    }

    return (
        <div className="App App--home">
            <PopupHeader isReady={choice !== undefined} newCount={newGames.count} onOpenSettings={() => setView("settings")}/>
            <main className="home">
                {choice === 'welcome' && <WelcomeCard onAnswered={answered}/>}
                <SignInNotice/>
                <StoreTiles games={freeGames} visiblePlatforms={visiblePlatforms} onChange={setVisiblePlatforms}
                            onOpenSettings={() => setView("settings")}/>
                <GamesList freeGames={freeGames} newGames={newGames} visiblePlatforms={visiblePlatforms}/>
            </main>
        </div>
    );
}

export default App;
