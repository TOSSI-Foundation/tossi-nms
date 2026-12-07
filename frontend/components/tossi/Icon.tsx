// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import type { CSSProperties, ReactNode } from "react";

type P = { size?: number; stroke?: string; width?: number; style?: CSSProperties; className?: string };

function svg(path: ReactNode, sw = 1.7) {
  return function Ico({ size = 20, stroke = "currentColor", width, style, className }: P) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke={stroke}
        strokeWidth={width ?? sw}
        strokeLinecap="round"
        strokeLinejoin="round"
        style={style}
        className={className}
        aria-hidden
      >
        {path}
      </svg>
    );
  };
}

// Glyphs follow the TOSSI testbed icon set (24px grid, 1.7 stroke).
const Line = {
  menu: svg(<path d="M4 7h16M4 12h16M4 17h16" />),
  overview: svg(<><rect x="3.5" y="3.5" width="7" height="7" rx="1.6" /><rect x="13.5" y="3.5" width="7" height="7" rx="1.6" /><rect x="3.5" y="13.5" width="7" height="7" rx="1.6" /><rect x="13.5" y="13.5" width="7" height="7" rx="1.6" /></>),
  slices: svg(<><circle cx="12" cy="12" r="8.5" /><path d="M12 3.5V12l6.5 5.2" /><path d="M12 12L4.6 16.2" /></>),
  download: svg(<><path d="M12 4v11" /><path d="M7.5 10.5 12 15l4.5-4.5" /><path d="M5 19.5h14" /></>),
  deviceGroups: svg(<><path d="M4 7h10M18 7h2M4 12h4M12 12h8M4 17h12M20 17h0" /><circle cx="16" cy="7" r="2" /><circle cx="10" cy="12" r="2" /><circle cx="18" cy="17" r="2" /></>),
  subscribers: svg(<><rect x="6.5" y="3" width="11" height="18" rx="2.6" /><path d="M10.5 6h3M10.8 17.5h2.4" /><path d="M9.5 10.5h5v3.5h-5z" /></>),
  inventory: svg(<><path d="M12 10v10M8 20l4-10 4 10M6.5 8a7 7 0 0111 0M4 5.5a11 11 0 0116 0" /></>, 1.8),
  agents: svg(<><rect x="5" y="7" width="14" height="11" rx="3.2" /><path d="M12 7V4.5M9.5 12h.01M14.5 12h.01M9.5 15.2c1.5.9 3.5.9 5 0" /><path d="M3 11.5v3M21 11.5v3" /></>),
  incidents: svg(<><path d="M12 4l9 15.5H3z" /><path d="M12 10v4.2M12 17h.01" /></>),
  changes: svg(<><path d="M4 7.5h11.5M12.5 4l3.5 3.5-3.5 3.5" /><path d="M20 16.5H8.5M11.5 13L8 16.5l3.5 3.5" /></>),
  ask: svg(<><path d="M4 5.5h16v10H9l-5 4z" /><path d="M12 8.2l.9 1.9 1.9.9-1.9.9-.9 1.9-.9-1.9-1.9-.9 1.9-.9z" /></>),
  learned: svg(<><path d="M12 3.5a5.5 5.5 0 00-3.3 9.9c.5.4.8 1 .8 1.6V16h5v-1c0-.6.3-1.2.8-1.6A5.5 5.5 0 0012 3.5z" /><path d="M9.8 19h4.4M10.6 21.5h2.8" /></>),
  journal: svg(<><path d="M6 3.5h9l4 4V20a.5.5 0 01-.5.5h-12A.5.5 0 016 20z" /><path d="M9 11h7M9 14.5h7M9 18h4" /></>),
  servers: svg(<><rect x="4" y="4.5" width="16" height="6.5" rx="1.6" /><rect x="4" y="13" width="16" height="6.5" rx="1.6" /><path d="M7.5 7.75h.01M7.5 16.25h.01M11 7.75h5M11 16.25h5" /></>),
  kpis: svg(<><path d="M4 19.5h16" /><path d="M5 15l4.5-4.5 3.5 3 6-6.5" /><path d="M15.5 7h3.5v3.5" /></>),
  // radio signal bars: RAN KPIs
  signal: svg(<path d="M5 19.5V17M9.5 19.5v-5.5M14 19.5v-9M18.5 19.5V5" />, 2.2),
  // a run that loops (epochs) with a play mark: ML training runs
  trainRun: svg(<><path d="M19.5 12a7.5 7.5 0 11-7.5-7.5c2.1 0 4.1.8 5.6 2.3l1.9 1.9" /><path d="M19.5 4.2v4.5H15" /><path d="M10.4 9.4v5.2l4.2-2.6z" /></>),
  dataset: svg(<><ellipse cx="12" cy="6" rx="7" ry="2.6" /><path d="M5 6v12c0 1.4 3.1 2.6 7 2.6s7-1.2 7-2.6V6" /><path d="M5 12c0 1.4 3.1 2.6 7 2.6s7-1.2 7-2.6" /></>),
  evaluation: svg(<><path d="M9 4.5H7A1.5 1.5 0 005.5 6v13.5A1.5 1.5 0 007 21h10a1.5 1.5 0 001.5-1.5V6A1.5 1.5 0 0017 4.5h-2" /><rect x="9" y="3" width="6" height="3.2" rx="1" /><path d="M9 13.3l2.2 2.2 4-4.2" /></>),
  users: svg(<><circle cx="9" cy="8.5" r="3.2" /><path d="M3.5 19c.8-3 3-4.6 5.5-4.6s4.7 1.6 5.5 4.6" /><circle cx="17" cy="9.5" r="2.4" /><path d="M16 14.6c2 .1 3.6 1.4 4.3 3.9" /></>),
  audit: svg(<><path d="M12 3l7 3v5c0 4.2-2.9 7.6-7 9-4.1-1.4-7-4.8-7-9V6z" /><path d="M9 12l2 2 4-4.2" /></>),
  api: svg(<><path d="M8.5 7.5L4 12l4.5 4.5M15.5 7.5L20 12l-4.5 4.5M13.5 5l-3 14" /></>),
  docs: svg(<><path d="M5 4.5h5.5a2 2 0 012 2V20a1.6 1.6 0 00-1.6-1.6H5z" /><path d="M19 4.5h-4.5a2 2 0 00-2 2V20a1.6 1.6 0 011.6-1.6H19z" /></>),
  bug: svg(<><rect x="7.5" y="8" width="9" height="11.5" rx="4.5" /><path d="M9.5 8a2.5 2.5 0 015 0M12 12v7.5M4 11.5h3.5M16.5 11.5H20M4.5 17.5l3-1.5M19.5 17.5l-3-1.5M5 6.5l3 2M19 6.5l-3 2" /></>),
  logout: svg(<path d="M15 12H4M9 7l-5 5 5 5M14 4h4a2 2 0 012 2v12a2 2 0 01-2 2h-4" />, 1.9),
  bell: svg(<><path d="M6.5 10a5.5 5.5 0 0111 0c0 4 1.5 5.5 1.5 5.5H5S6.5 14 6.5 10z" /><path d="M10.2 18.5a2 2 0 003.6 0" /></>),
  sun: svg(<><circle cx="12" cy="12" r="4" /><path d="M12 2.5v2M12 19.5v2M4.6 4.6L6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4L6 18M18 6l1.4-1.4" /></>),
  moon: svg(<path d="M19.5 14.5A8 8 0 019.5 4.5a8 8 0 1010 10z" />),
  site: svg(<><path d="M12 21s-6.5-5.6-6.5-11A6.5 6.5 0 0112 3.5 6.5 6.5 0 0118.5 10c0 5.4-6.5 11-6.5 11z" /><circle cx="12" cy="10" r="2.4" /></>),
  chevronDown: svg(<path d="M6 9.5l6 6 6-6" />, 2),
  chevronRight: svg(<path d="M9 6l6 6-6 6" />, 2),
  chevronLeft: svg(<path d="M15 6l-6 6 6 6" />, 2),
  plus: svg(<path d="M12 5.5v13M5.5 12h13" />, 2.2),
  check: svg(<path d="M6 12.5l4 4 8-8.5" />, 2.4),
  x: svg(<path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />, 2),
  copy: svg(<><rect x="8.5" y="8.5" width="11" height="11" rx="2.2" /><path d="M15.5 8.5V6a1.5 1.5 0 00-1.5-1.5H6A1.5 1.5 0 004.5 6v8A1.5 1.5 0 006 15.5h2.5" /></>),
  clock: svg(<><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>),
  bolt: svg(<path d="M13 3L5 13.5h6L10 21l8-10.5h-6z" />),
  shield: svg(<><path d="M12 3l7 3v5c0 4.2-2.9 7.6-7 9-4.1-1.4-7-4.8-7-9V6z" /><path d="M9 12l2 2 4-4.2" /></>),
  cpu: svg(<><rect x="6.5" y="6.5" width="11" height="11" rx="2.4" /><path d="M9.5 3.5v2M14.5 3.5v2M9.5 18.5v2M14.5 18.5v2M3.5 9.5h2M3.5 14.5h2M18.5 9.5h2M18.5 14.5h2" /><circle cx="12" cy="12" r="2.2" /></>),
  core: svg(<><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z" /><path d="M4 7.5l8 4.5 8-4.5M12 12v9" /></>),
  radio: svg(<><path d="M12 10v10M8 20l4-10 4 10M6.5 8a7 7 0 0111 0M4 5.5a11 11 0 0116 0" /></>, 1.8),
  // a radio tower sending to both sides: TOSSI RAN (the radio network as a whole)
  tower: svg(<><path d="M12 9.6L8 20.5M12 9.6l4 10.9M9.4 16.6h5.2" /><circle cx="12" cy="7.6" r="1.7" /><path d="M8.6 4.6a4.9 4.9 0 000 6M15.4 4.6a4.9 4.9 0 010 6M6 2.6a8.3 8.3 0 000 10M18 2.6a8.3 8.3 0 010 10" /></>, 1.8),
  // a sector antenna on its mast: RAN cells
  cell: svg(<><path d="M12 11.5L5.2 5a9.6 9.6 0 0113.6 0z" /><path d="M12 11.5v9M8.5 20.5h7" /></>),
  // a handset with its signal: UEs
  phone: svg(<><rect x="5.5" y="3" width="10" height="18" rx="2.2" /><path d="M9.5 17.5h2" /><path d="M18.5 8a4 4 0 010 5M20.8 6a7 7 0 010 9" /></>),
  // several handsets: simulated UEs
  phones: svg(<><rect x="3.5" y="5" width="9" height="15" rx="2" /><path d="M15.5 5h2.5a2 2 0 012 2v11a2 2 0 01-2 2h-2.5" /><path d="M7 17h2" /></>),
  // a console window: log files and telemetry
  logs: svg(<><rect x="3.5" y="4.5" width="17" height="15" rx="2" /><path d="M7.5 9.5l3 2.5-3 2.5M12.5 15h4" /></>),
  coordinator: svg(<><circle cx="12" cy="12" r="3.2" /><circle cx="12" cy="12" r="8.4" /><path d="M12 3.6v3.2M12 17.2v3.2M3.6 12h3.2M17.2 12h3.2" /></>, 1.6),
  link: svg(<><path d="M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1" /><path d="M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1" /></>),
  topology: svg(<><rect x="3" y="3.5" width="6" height="5" rx="1.2" /><rect x="15" y="3.5" width="6" height="5" rx="1.2" /><rect x="9" y="15.5" width="6" height="5" rx="1.2" /><path d="M9 6h6M6 8.5v3.5h12V8.5M12 12v3.5" /></>),
  search: svg(<><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5" /></>, 1.9),
  send: svg(<><path d="M4 12l16-7.5L13.5 20l-2.5-6.5z" /><path d="M11 13.5l9-9" /></>),
  info: svg(<><circle cx="12" cy="12" r="9" /><path d="M12 7.5v5.5M12 16.2v.1" /></>, 1.9),
  spinner: svg(<><path d="M12 3v4M12 17v4M4.2 7.6l2.8 2.8M17 13.6l2.8 2.8M3 12h4M17 12h4M4.2 16.4l2.8-2.8M17 10.4l2.8-2.8" /></>, 1.9),
  play: svg(<path d="M7.5 5.5v13l11-6.5z" />),
  undo: svg(<><path d="M9 7.5L5 11.5l4 4" /><path d="M5 11.5h9.5a4.5 4.5 0 010 9H12" /></>),
  external: svg(<path d="M14 4h6v6M20 4l-8.5 8.5M18 14v5.5a.5.5 0 01-.5.5h-13a.5.5 0 01-.5-.5v-13a.5.5 0 01.5-.5H10" />, 1.9),
  dot: svg(<circle cx="12" cy="12" r="3" />),
  activity: svg(<path d="M3 12h4l2.5-6 5 12 2.5-6H21" />, 2),
  alert: svg(<path d="M12 8v5M12 16.5v.01" />),
  expand: svg(<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" />),
  shrink: svg(<path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5" />),
};

export type IconName = keyof typeof Line;

export const Icon = Line;
