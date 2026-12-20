/* Hand-crafted minimal stroke icons matching Obsidian's Lucide style + Fluffy Purple Wool Logo */
const svgWrap = (inner: string, size = 16, strokeWidth = 1.8) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;

export const icons = {
  /** Cozy fluffy purple wool yarn ball emblem */
  logo: (size = 28) => `
    <svg width="${size}" height="${size}" viewBox="0 0 64 64" fill="none" aria-hidden="true">
      <defs>
        <radialGradient id="woolGrad" cx="38%" cy="32%" r="72%">
          <stop offset="0%" stop-color="#ded2ff"/>
          <stop offset="48%" stop-color="#9e82f8"/>
          <stop offset="100%" stop-color="#5d3fc4"/>
        </radialGradient>
        <radialGradient id="woolPuffHi" cx="35%" cy="30%" r="65%">
          <stop offset="0%" stop-color="#f2ecff" stop-opacity="0.72"/>
          <stop offset="100%" stop-color="#9e82f8" stop-opacity="0"/>
        </radialGradient>
      </defs>
      <!-- Scalloped fluffy wool cloud silhouette -->
      <path d="M32 7
        C37.5 7 41.2 10.6 43.2 13.8
        C47.5 13.2 52 16.4 52.6 21
        C56.2 23.6 57.6 28.8 55.6 33.4
        C57.6 38 55.6 43.8 51.4 46.2
        C50.2 50.8 45.8 54 41 53.6
        C38.6 57 34.4 58.6 30 57.4
        C25.6 58.6 21.4 56.8 19.2 53.2
        C14.4 53.4 10.2 50 9.4 45.4
        C5.6 42.6 4.4 37.2 6.6 32.8
        C4.8 28.2 6.6 22.8 10.8 20.4
        C12 15.8 16.6 12.8 21.2 13.6
        C23.4 9.8 27.6 7 32 7 Z"
        fill="url(#woolGrad)"/>
      <!-- Soft top-left plush highlight -->
      <ellipse cx="26" cy="22" rx="16" ry="13" fill="url(#woolPuffHi)"/>
      <!-- Cozy curved yarn strands -->
      <path d="M16 25 C22 18, 34 16, 44 21" stroke="rgba(255,255,255,0.55)" stroke-width="2.2" stroke-linecap="round" fill="none"/>
      <path d="M14 35 C23 28, 38 27, 49 33" stroke="rgba(255,255,255,0.42)" stroke-width="2.1" stroke-linecap="round" fill="none"/>
      <path d="M19 45 C27 39, 39 39, 46 44" stroke="rgba(255,255,255,0.34)" stroke-width="2.0" stroke-linecap="round" fill="none"/>
      <path d="M26 14 C19 25, 19 37, 24 49" stroke="rgba(70,44,145,0.28)" stroke-width="2.0" stroke-linecap="round" fill="none"/>
      <path d="M39 16 C44 26, 43 38, 37 50" stroke="rgba(70,44,145,0.25)" stroke-width="2.0" stroke-linecap="round" fill="none"/>
      <!-- Cute trailing yarn tail -->
      <path d="M47 47 C52 51, 56 49, 58 53 C59.5 56, 56 59, 53 58" stroke="#c7b6ff" stroke-width="2.8" stroke-linecap="round" fill="none"/>
    </svg>`,
  minimize: (s = 14) => svgWrap('<line x1="5" y1="12" x2="19" y2="12"/>', s, 1.7),
  maximize: (s = 13) => svgWrap('<rect x="5" y="5" width="14" height="14" rx="2"/>', s, 1.7),
  restore: (s = 13) =>
    svgWrap('<rect x="4" y="8" width="12" height="12" rx="1.8"/><path d="M8 8V5.5A1.5 1.5 0 0 1 9.5 4H18.5A1.5 1.5 0 0 1 20 5.5V14.5A1.5 1.5 0 0 1 18.5 16H16"/>', s, 1.6),
  close: (s = 14) => svgWrap('<line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/>', s, 1.8),
  sun: (s = 15) =>
    svgWrap('<circle cx="12" cy="12" r="4.2"/><path d="M12 2v2.4M12 19.6V22M4.93 4.93l1.7 1.7M17.37 17.37l1.7 1.7M2 12h2.4M19.6 12H22M4.93 19.07l1.7-1.7M17.37 6.63l1.7-1.7"/>', s),
  moon: (s = 15) => svgWrap('<path d="M20.5 14.5A8.5 8.5 0 1 1 9.5 3.5a6.8 6.8 0 0 0 11 11z"/>', s),
  folder: (s = 15) => svgWrap('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>', s),
  folderPlus: (s = 16) =>
    svgWrap('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><line x1="12" y1="10.5" x2="12" y2="15.5"/><line x1="9.5" y1="13" x2="14.5" y2="13"/>', s),
  vaultSwitch: (s = 15) => svgWrap('<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M9 4v16"/>', s),
  plus: (s = 15) => svgWrap('<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>', s),
  search: (s = 15) => svgWrap('<circle cx="11" cy="11" r="7"/><line x1="20" y1="20" x2="16.2" y2="16.2"/>', s),
  sliders: (s = 15) =>
    svgWrap('<line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/><circle cx="8.5" cy="6" r="2" fill="var(--bg-elevated-solid)"/><circle cx="15.5" cy="12" r="2" fill="var(--bg-elevated-solid)"/><circle cx="10.5" cy="18" r="2" fill="var(--bg-elevated-solid)"/>', s),
  crosshair: (s = 15) =>
    svgWrap('<circle cx="12" cy="12" r="7"/><line x1="12" y1="2" x2="12" y2="6"/><line x1="12" y1="18" x2="12" y2="22"/><line x1="2" y1="12" x2="6" y2="12"/><line x1="18" y1="12" x2="22" y2="12"/>', s),
  pin: (s = 14) =>
    svgWrap('<path d="M12 17v5"/><path d="M9 10.8V5h6v5.8l2.5 3.2H6.5L9 10.8z"/><line x1="7.5" y1="5" x2="16.5" y2="5"/>', s),
  move: (s = 14) =>
    svgWrap('<path d="M12 3v18M3 12h18M12 3l-2.5 2.5M12 3l2.5 2.5M12 21l-2.5-2.5M12 21l2.5-2.5M3 12l2.5-2.5M3 12l2.5 2.5M21 12l-2.5-2.5M21 12l-2.5 2.5"/>', s),
  scale: (s = 14) =>
    svgWrap('<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/>', s),
  unlink: (s = 14) =>
    svgWrap('<path d="M18.8 12.2l1.8-1.8a4 4 0 0 0-5.7-5.7l-1.8 1.8"/><path d="M5.2 11.8l-1.8 1.8a4 4 0 0 0 5.7 5.7l1.8-1.8"/><line x1="4" y1="4" x2="20" y2="20"/>', s),
  trash: (s = 14) =>
    svgWrap('<path d="M4 7h16M9 7V4.5A1.5 1.5 0 0 1 10.5 3h3A1.5 1.5 0 0 1 15 4.5V7M6.5 7l1 12.5a1.5 1.5 0 0 0 1.5 1.5h6a1.5 1.5 0 0 0 1.5-1.5l1-12.5"/>', s),
  edit: (s = 14) =>
    svgWrap('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>', s),
  eye: (s = 14) =>
    svgWrap('<path d="M2 12s3.8-7 10-7 10 7 10 7-3.8 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>', s),
  chevronRight: (s = 13) => svgWrap('<polyline points="9 6 15 12 9 18"/>', s),
  arrowLeft: (s = 14) => svgWrap('<line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/>', s),
  play: (s = 13) => svgWrap('<polygon points="7 5 19 12 7 19 7 5" fill="currentColor" stroke="none"/>', s),
  pause: (s = 13) => svgWrap('<rect x="6" y="5" width="4" height="14" rx="1" fill="currentColor" stroke="none"/><rect x="14" y="5" width="4" height="14" rx="1" fill="currentColor" stroke="none"/>', s),
  sparkles: (s = 15) =>
    svgWrap('<path d="M12 3l1.7 5.3L19 10l-5.3 1.7L12 17l-1.7-5.3L5 10l5.3-1.7z"/>', s),
  shapeSmall: (s = 14) => svgWrap('<circle cx="12" cy="12" r="4.5" fill="currentColor" stroke="none"/>', s),
  shapeLarge: (s = 14) => svgWrap('<circle cx="12" cy="12" r="8"/>', s, 1.9),
  shapeRect: (s = 14) => svgWrap('<rect x="3" y="6.5" width="18" height="11" rx="4.5"/>', s, 1.9),
  relay: (s = 14) => svgWrap('<polygon points="12 4 20 12 12 20 4 12"/>', s, 1.9),
  group: (s = 14) =>
    svgWrap('<rect x="3" y="3" width="18" height="18" rx="4"/><circle cx="9.5" cy="9.5" r="1.6" fill="currentColor" stroke="none"/><circle cx="15" cy="14.5" r="1.6" fill="currentColor" stroke="none"/><line x1="10.7" y1="10.7" x2="13.8" y2="13.4"/>', s, 1.7),
  world: (s = 14) =>
    svgWrap('<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3" fill="currentColor" stroke="none"/>', s, 1.6),
  keyboard: (s = 14) =>
    svgWrap('<rect x="2.5" y="5.5" width="19" height="13" rx="2"/><path d="M6.5 10h.01M10 10h.01M14 10h.01M17.5 10h.01M7.5 14h9"/>', s, 1.6),
  expand: (s = 14) => svgWrap('<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/>', s),
  rotate: (s = 14) => svgWrap('<path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/>', s, 1.8),
  chevronUp: (s = 13) => svgWrap('<polyline points="18 15 12 9 6 15"/>', s, 1.9),
  chevronDown: (s = 13) => svgWrap('<polyline points="6 9 12 15 18 9"/>', s, 1.9),
  replace: (s = 13) => svgWrap('<path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7"/>', s, 1.7),
  copy: (s = 14) =>
    svgWrap('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>', s, 1.7),
  scissors: (s = 14) =>
    svgWrap('<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><line x1="20" y1="4" x2="8.12" y2="15.88"/><line x1="14.47" y1="14.48" x2="20" y2="20"/><line x1="8.12" y1="8.12" x2="12" y2="12"/>', s, 1.7),
  link: (s = 14) =>
    svgWrap('<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>', s, 1.7),
  clipboard: (s = 14) =>
    svgWrap('<path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><rect x="8" y="2" width="8" height="4" rx="1"/>', s, 1.7),
  gitBranch: (s = 14) =>
    svgWrap('<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M6 21V9a9 9 0 0 0 9 9"/>', s, 1.7),
  boxSelect: (s = 14) =>
    svgWrap('<path d="M5 3a2 2 0 0 0-2 2M19 3a2 2 0 0 1 2 2M21 19a2 2 0 0 1-2 2M5 21a2 2 0 0 1-2-2M9 3h1M9 21h1M14 3h1M14 21h1M3 9v1M21 9v1M3 14v1M21 14v1"/>', s, 1.7),
  reset: (s = 14) =>
    svgWrap('<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>', s, 1.7),
  settings: (s = 15) =>
    svgWrap('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.77 1.02 1.41 1.1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>', s, 1.7),
};
