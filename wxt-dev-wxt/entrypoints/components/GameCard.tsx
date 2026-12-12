import {useEffect, useId, useRef, useState} from "react";
import {FreeGame} from "@/entrypoints/types/freeGame.ts";
import {gameDateLabel, timeLeft} from "@/entrypoints/utils/popupText.ts";
import {t} from "@/entrypoints/utils/i18n.ts";
import {cardImageUrl} from "@/entrypoints/utils/cardImage.ts";
import StoreBadge from "@/entrypoints/components/StoreBadge.tsx";
import Icon from "@/entrypoints/components/Icon.tsx";

const FALLBACK_IMAGE = "/icon/128.png";

// The card-sized image first, then the store's own in case that is refused,
// then the extension's icon. Pulses while it loads.
function CardImage({img}: {img: string}) {
    const sources = img && img !== FALLBACK_IMAGE ? [...new Set([cardImageUrl(img), img]), FALLBACK_IMAGE] : [FALLBACK_IMAGE];
    const [attempt, setAttempt] = useState(0);
    const [isLoaded, setIsLoaded] = useState(false);
    const imageRef = useRef<HTMLImageElement>(null);
    const src = sources[Math.min(attempt, sources.length - 1)];
    const isFallback = src === FALLBACK_IMAGE;

    // A cached image can finish before its load listener is attached.
    useEffect(() => {
        const image = imageRef.current;
        if (image?.complete && image.naturalWidth > 0) setIsLoaded(true);
    }, [src]);

    const classes = ["game-image", isFallback && "is-fallback", !isLoaded && "is-loading"].filter(Boolean).join(" ");
    return (
        <img ref={imageRef} className={classes} src={src} alt="" decoding="async"
             onLoad={() => setIsLoaded(true)}
             onError={() => {
                 if (!isFallback) setAttempt(attempt + 1);
             }}/>
    );
}

interface GameCardProps {
    game: FreeGame;
    // Not shown in the popup before (see useNewGames).
    isNew?: boolean;
    // List-only mode: an "Open" link to the store's page (see canOpenFromCard)
    // and a "Claim" button for this game (see canClaimFromCard).
    canOpen?: boolean;
    canClaim?: boolean;
    // A run is going, which the background's claim waits out.
    isRunning?: boolean;
    // The small card of the "Coming next" row.
    compact?: boolean;
}

// A game as a picture with its title under it. The link and the Open and
// Claim buttons sit apart: a button inside the link would be invalid markup,
// and its click would open the page too.
function GameCard({game, isNew = false, canOpen = false, canClaim = false, isRunning = false, compact = false}: GameCardProps) {
    const titleId = useId();
    // The background claims in a tab of its own and never answers when it's
    // done, so the click is only shown as started. The card says "In
    // library" once the store's record does (the button goes then). A
    // message that never reached the background frees the button again.
    const [isStarted, setIsStarted] = useState(false);
    const left = timeLeft(game);
    const dateLabel = gameDateLabel(game);

    function claim() {
        setIsStarted(true);
        browser.runtime.sendMessage({target: "background", action: "claimListedGame", data: {platform: game.platform, link: game.link}})
            .catch((e: unknown) => {
                console.error("Asking to claim a game failed:", e);
                setIsStarted(false);
            });
    }

    const classes = ["game-card", compact && "game-card--compact", game.future && "future", game.claimed && "claimed"]
        .filter(Boolean).join(" ");

    return (
        <article className={classes} aria-labelledby={titleId}>
            <a className="game-link" href={game.link} target="_blank" rel="noopener noreferrer">
                <div className="game-media">
                    <CardImage key={game.img} img={game.img}/>
                    {isNew && <span className="game-new">{t("gameNewTag")}</span>}
                    {!compact && left && !game.claimed && (
                        <span className={`game-countdown${left.urgent ? " is-urgent" : ""}`}>
                            <Icon name="clock" size={11}/>{left.label}
                        </span>
                    )}
                    {game.claimed && <span className="game-owned" aria-hidden="true"><Icon name="check" size={12}/></span>}
                </div>
                <div className="game-body">
                    <p className="game-title" id={titleId}>{game.title}</p>
                    <p className="game-meta">
                        <StoreBadge platform={game.platform} small/>
                        {game.claimed
                            ? <span className="game-claimed">{t("gameInLibrary")}</span>
                            : <span>{dateLabel ?? game.platform}</span>}
                    </p>
                    {game.unavailable && !game.claimed && <p className="game-warning">{t("gameUnavailableRegion")}</p>}
                    {!compact && game.description && <p className="game-description">{game.description}</p>}
                </div>
            </a>
            {(canOpen || canClaim) && (
                <div className="game-actions">
                    {canOpen && (
                        <a className="btn btn-secondary game-action" href={game.link} target="_blank" rel="noopener noreferrer"
                           aria-describedby={titleId}>
                            <Icon name="external"/>{t("gameOpenButton")}
                        </a>
                    )}
                    {canClaim && (
                        <button type="button" className="btn btn-primary game-action" onClick={claim}
                                disabled={isStarted || isRunning} aria-describedby={titleId}>
                            <Icon name="gift"/>{t(isStarted ? "gameClaimStarted" : "gameClaimButton")}
                        </button>
                    )}
                </div>
            )}
        </article>
    );
}

export default GameCard;
