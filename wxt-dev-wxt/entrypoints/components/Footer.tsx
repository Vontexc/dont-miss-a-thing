import {t} from "@/entrypoints/utils/i18n.ts";
import {useCopyFeedback} from "@/entrypoints/hooks/useCopyFeedback.ts";
import Icon from "@/entrypoints/components/Icon.tsx";

// The project this one is built on; GPL-3.0 asks for the source to be named.
const UPSTREAM_URL = "https://github.com/spin311/epic-free-games-claim";

function Footer() {
    const copied = useCopyFeedback();
    return (
        <div className="help-links">
            <button type="button" className="link-button" onClick={copied.copy}>
                <Icon name={copied.state === "copied" ? "check" : "copy"}/>
                {copied.label}
            </button>
            <a href={UPSTREAM_URL} target="_blank" rel="noopener noreferrer" title={t("footerBasedOnTooltip")}>
                <Icon name="external"/>
                {t("footerBasedOn")}
            </a>
        </div>
    );
}

export default Footer;
