import {useEffect, useRef, useState} from "react";
import {t} from "@/entrypoints/utils/i18n.ts";
import {copyDiagnostics, ReportContext} from "@/entrypoints/utils/problemReport.ts";

type CopyState = "idle" | "copied" | "failed";
const FEEDBACK_MS = 3000;

// "Copy diagnostics", then for a few seconds whether the copy went through.
export function useCopyFeedback(context?: ReportContext) {
    const [state, setState] = useState<CopyState>("idle");
    const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
    useEffect(() => () => clearTimeout(timer.current), []);

    const copy = () => {
        void copyDiagnostics(context).then((ok) => {
            setState(ok ? "copied" : "failed");
            clearTimeout(timer.current);
            timer.current = setTimeout(() => setState("idle"), FEEDBACK_MS);
        });
    };
    const label = state === "copied" ? t("diagnosticsCopied") : state === "failed" ? t("diagnosticsCopyFailed") : t("copyDiagnostics");
    return {state, copy, label};
}
