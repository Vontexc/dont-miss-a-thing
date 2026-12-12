// The extension's mark, drawn inline so it stays sharp at any zoom: a gift
// with a notification dot, on the brand's night-blue tile. The PNGs in
// public/icon are rendered from the same drawing (tools/icons/icon.svg).
function AppLogo({size = 34}: {size?: number}) {
    return (
        <svg className="app-logo" width={size} height={size} viewBox="0 0 128 128" aria-hidden="true" focusable="false">
            <defs>
                <linearGradient id="logo-tile" x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0" stopColor="#2b2f6b"/>
                    <stop offset="1" stopColor="#12142b"/>
                </linearGradient>
                <linearGradient id="logo-gift" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0" stopColor="#ffd36b"/>
                    <stop offset="1" stopColor="#ffa41f"/>
                </linearGradient>
            </defs>
            <rect x="4" y="4" width="120" height="120" rx="28" fill="url(#logo-tile)"/>
            <rect x="26" y="52" width="76" height="20" rx="6" fill="url(#logo-gift)"/>
            <rect x="32" y="72" width="64" height="34" rx="6" fill="url(#logo-gift)"/>
            <rect x="58" y="52" width="12" height="54" fill="#12142b" opacity="0.55"/>
            <path d="M64 52c-6-14-22-20-27-11-4 7 6 11 27 11Zm0 0c6-14 22-20 27-11 4 7-6 11-27 11Z" fill="none"
                  stroke="#ffd36b" strokeWidth="7" strokeLinejoin="round"/>
            <circle cx="100" cy="28" r="14" fill="#ff5d73" stroke="#12142b" strokeWidth="5"/>
        </svg>
    );
}

export default AppLogo;
