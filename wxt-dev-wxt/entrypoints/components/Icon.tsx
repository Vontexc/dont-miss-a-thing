// Small inline icons in the text colour, instead of emoji or text glyphs whose
// look differs per OS and font. Drawn on a 16 x 16 grid with round strokes.
const PATHS = {
    warning: "M8 2.5 14.5 13.5h-13ZM8 6.5v3.2M8 11.6v.1",
    close: "M4 4l8 8M12 4l-8 8",
    gear: "M8 5.6a2.4 2.4 0 1 0 0 4.8 2.4 2.4 0 0 0 0-4.8ZM8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M3.6 12.4l1.1-1.1M11.3 4.7l1.1-1.1",
    gift: "M2.5 6h11v2.5h-11ZM3.5 8.5v5h9v-5M8 6v7.5M8 6S6.8 2.8 5 3.2C3.6 3.5 4 6 8 6ZM8 6s1.2-3.2 3-2.8c1.4.3 1 2.8-3 2.8Z",
    copy: "M5.5 5.5h7v8h-7ZM3.5 10.5v-8h7",
    check: "M3 8.5l3.2 3L13 4.5",
    bolt: "M9 1.5 3.5 9H8l-1 5.5L12.5 7H8Z",
    clock: "M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11ZM8 5v3.2l2.2 1.4",
    external: "M9 2.5h4.5V7M13.5 2.5 7.5 8.5M11.5 9.5v4h-9v-9h4",
} as const;

export type IconName = keyof typeof PATHS;

interface IconProps {
    name: IconName;
    className?: string;
    size?: number;
}

function Icon({name, className, size = 12}: IconProps) {
    return (
        <svg className={className} width={size} height={size} viewBox="0 0 16 16" fill="none"
             stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round"
             aria-hidden="true" focusable="false">
            <path d={PATHS[name]}/>
        </svg>
    );
}

export default Icon;
