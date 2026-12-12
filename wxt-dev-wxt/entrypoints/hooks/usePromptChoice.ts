import {useCallback, useEffect, useState} from "react";
import {getStorageItem} from "@/entrypoints/hooks/useStorage.ts";
import {WELCOME_PENDING_KEY} from "@/entrypoints/utils/welcome.ts";

export type PromptChoice = "welcome" | null;

export interface PromptChoiceState {
    // undefined until storage has been read, so no card flashes in and out.
    choice: PromptChoice | undefined;
    // Hides the card after an answer without re-deciding.
    answered: () => void;
}

/** Decides once at popup load whether the welcome card shows (a fresh install). */
export function usePromptChoice(): PromptChoiceState {
    const [choice, setChoice] = useState<PromptChoice | undefined>(undefined);

    useEffect(() => {
        void getStorageItem<boolean>(WELCOME_PENDING_KEY)
            .then((pending) => setChoice(pending === true ? "welcome" : null))
            .catch(() => setChoice(null));
    }, []);

    const answered = useCallback(() => setChoice(null), []);
    return {choice, answered};
}
