import GameCard from "@/entrypoints/components/GameCard.tsx";
import {useStorage, useStorageValue} from "@/entrypoints/hooks/useStorage.ts";
import {FreeGame} from "@/entrypoints/types/freeGame.ts";
import {Platforms} from "@/entrypoints/enums/platforms.ts";
import {useCardClaims} from "@/entrypoints/hooks/useCardClaims.ts";
import {NewGames} from "@/entrypoints/hooks/useNewGames.ts";
import {withoutEnded} from "@/entrypoints/utils/gameDates.ts";
import {t} from "@/entrypoints/utils/i18n.ts";
import {canOpenFromCard, isListOnly, LIST_ONLY_KEY} from "@/entrypoints/utils/listOnly.ts";
import Icon from "@/entrypoints/components/Icon.tsx";

interface GamesListProps {
    // From useCurrentGames, which the popup reads once.
    freeGames: FreeGame[];
    newGames: NewGames;
    // The stores whose tiles are on (see StoreTiles).
    visiblePlatforms: Platforms[];
}

// The free games, unclaimed first, as big cards; what comes next as a row
// to scroll sideways.
function GamesList({freeGames, newGames, visiblePlatforms}: GamesListProps) {
    const futureGames = withoutEnded(useStorageValue<FreeGame[]>("futureGames") ?? []);
    const [showFutureGames, setShowFutureGames] = useStorage<boolean>("showFutureGames", true);
    const isVisible = (game: FreeGame) => visiblePlatforms.includes(game.platform);
    // Stable: what's still to get first, what's on the account after.
    const filteredGames = freeGames.filter(isVisible).sort((a, b) => Number(a.claimed === true) - Number(b.claimed === true));
    const filteredFutureGames = futureGames.filter(isVisible);
    const canClaim = useCardClaims();
    const listOnly = isListOnly(useStorageValue<boolean>(LIST_ONLY_KEY));
    const canOpen = (game: FreeGame) => canOpenFromCard(game, listOnly);
    // A card's Claim waits while a run is going: the background ignores it then.
    const isClaiming = useStorageValue<boolean>("isClaiming") === true;

    if (freeGames.length === 0 && futureGames.length === 0) {
        return (
            <div className="empty-state">
                <Icon name="gift" size={28}/>
                <p>{t("gamesEmpty")}</p>
            </div>
        );
    }

    return (
        <>
            <section className="games-section" aria-labelledby="free-now-title">
                <h2 className="section-heading" id="free-now-title">
                    {t("freeNowTitle")}
                    <span className="section-heading__count">{filteredGames.length}</span>
                </h2>
                {filteredGames.length === 0
                    ? <p className="empty-state empty-state--small">{t("gamesFilterEmpty")}</p>
                    : (
                        <div className="game-list">
                            {filteredGames.map((game) => (
                                <GameCard game={game} isNew={newGames.isNew(game)} canOpen={canOpen(game)} canClaim={canClaim(game)}
                                          isRunning={isClaiming} key={`${game.platform}|${game.link}|${game.title}`}/>
                            ))}
                        </div>
                    )}
            </section>

            {filteredFutureGames.length > 0 && (
                <section className="games-section upcoming-section" aria-labelledby="upcoming-title">
                    <div className="section-row">
                        <h2 className="section-heading" id="upcoming-title">
                            {t("comingNextTitle", String(filteredFutureGames.length))}
                        </h2>
                        <button type="button" className="link-button" aria-expanded={showFutureGames}
                                onClick={() => setShowFutureGames(!showFutureGames)}>
                            {t(showFutureGames ? "comingNextHide" : "comingNextShow")}
                        </button>
                    </div>
                    {showFutureGames && (
                        <div className="upcoming-row">
                            {filteredFutureGames.map((game) => (
                                <GameCard game={game} compact isNew={newGames.isNew(game)}
                                          key={`${game.platform}|${game.link}|${game.title}`}/>
                            ))}
                        </div>
                    )}
                </section>
            )}
        </>
    );
}

export default GamesList;
