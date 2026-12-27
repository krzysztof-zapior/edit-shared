// Minimal stroke icon set (24×24 grid).
const paths: Record<string, string> = {
  play: "M7 4.5v15l12-7.5z",
  pause: "M7 5h3.5v14H7zM13.5 5H17v14h-3.5z",
  stepBack: "M17 5 9 12l8 7zM7 5v14",
  stepFwd: "M7 5l8 7-8 7zM17 5v14",
  toStart: "M19 5l-9 7 9 7zM6 5v14",
  toEnd: "M5 5l9 7-9 7zM18 5v14",
  import: "M12 3v12m0 0-4.5-4.5M12 15l4.5-4.5M4 17v3h16v-3",
  export: "M12 15V3m0 0L7.5 7.5M12 3l4.5 4.5M4 17v3h16v-3",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6",
  lock: "M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3",
  unlock: "M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 6.8-1.2",
  eye: "M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12zM12 9.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6z",
  eyeOff: "M3 3l18 18M10.6 5.6A9.7 9.7 0 0 1 12 5.5c6.4 0 10 6.5 10 6.5a17 17 0 0 1-3.2 3.9M6.6 6.6C3.9 8.3 2 12 2 12s3.6 6.5 10 6.5c1.6 0 3-.4 4.3-1",
  volume: "M4 9.5h3.5L12 5.5v13l-4.5-4H4zM15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11",
  mute: "M4 9.5h3.5L12 5.5v13l-4.5-4H4zM16 9.5l5 5M21 9.5l-5 5",
  blade: "M6 3.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM6 15.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM8 7.5 20 17M8 16.5 20 7",
  cursor: "M5 3.5 18.5 12 12 13.5 9 20z",
  trim: "M9 4v16M15 4v16M9 12H3m3-3-3 3 3 3M15 12h6m-3-3 3 3-3 3",
  markIn: "M8 4v16M8 4h6M8 20h6M13 12h7m-3-3 3 3-3 3",
  markOut: "M16 4v16M16 4h-6M16 20h-6M11 12H4m3-3-3 3 3 3",
  alignLeft: "M4 6h16M4 10h10M4 14h16M4 18h10",
  alignCenter: "M4 6h16M7 10h10M4 14h16M7 18h10",
  alignRight: "M4 6h16M10 10h10M4 14h16M10 18h10",
  text: "M5 5h14M12 5v14M9 19h6",
  note: "M5 4h14v12l-4 4H5zM15 20v-4h4M8 9h8M8 13h5",
  tag: "M3 12V4h8l9 9-8 8zM7.5 7.5h.01",
  help: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6M12 17h.01",
  magnet: "M5 4h4v8a3 3 0 0 0 6 0V4h4v8a7 7 0 0 1-14 0zM5 8h4M15 8h4",
  plus: "M12 5v14M5 12h14",
  undo: "M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11",
  redo: "M15 14l5-5-5-5M20 9H9.5a5.5 5.5 0 0 0 0 11H13",
  save: "M5 4h11l3 3v13H5zM8 4v5h7V4M8 20v-6h8v6",
  saveAs: "M12 20H5V4h11l3 3v5M8 4v5h7V4M18 15v6M15 18h6",
  folder: "M3 6.5h6.5l2 2H21V19H3z",
  folderAdd: "M3 6.5h6.5l2 2H21V19H3zM12 11v5M9.5 13.5h5",
  file: "M6 3h8.5L19 7.5V21H6zM14 3v5h5",
  settings:
    "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1-1.9 1.9-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V20h-2.7v-.2a1.6 1.6 0 0 0-1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1-1.9-1.9.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H4v-2.7h.2a1.6 1.6 0 0 0 1.5-1 1.6 1.6 0 0 0-.3-1.8l-.1-.1 1.9-1.9.1.1a1.6 1.6 0 0 0 1.8.3h.1a1.6 1.6 0 0 0 1-1.5V4h2.7v.2a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1 1.9 1.9-.1.1a1.6 1.6 0 0 0-.3 1.8v.1a1.6 1.6 0 0 0 1.5 1h.2v2.7h-.2a1.6 1.6 0 0 0-1.5 1z",
  film: "M4 4h16v16H4zM8 4v16M16 4v16M4 8h4M4 12h4M4 16h4M16 8h4M16 12h4M16 16h4",
  music: "M9 18V5l11-2v13M9 18a3 3 0 1 1-3-3 3 3 0 0 1 3 3zM20 16a3 3 0 1 1-3-3 3 3 0 0 1 3 3z",
  image: "M4 5h16v14H4zM4 16l5-5 4 4 2.5-2.5L20 17M15.5 8.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z",
  zoomIn: "M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM20 20l-4.8-4.8M10.5 7.5v6M7.5 10.5h6",
  zoomOut: "M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM20 20l-4.8-4.8M7.5 10.5h6",
  fit: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5",
  close: "M6 6l12 12M18 6 6 18",
  check: "M5 12.5 10 17.5 19 7",
  alert: "M12 4 2.5 20h19zM12 10v4.5M12 17.2v.3",
  search: "M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM20 20l-4.8-4.8",
  grid: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  list: "M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01",
  split: "M12 3v18M7 8l-3 4 3 4M17 8l3 4-3 4",
  sync: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1",
  ripple: "M9 6h6v12H9zM2 12h4M4.5 10 6 12l-1.5 2M22 12h-4M19.5 10 18 12l1.5 2",
  edit: "M4 6h16M4 12h10M4 18h16",
  media: "M3 5h8v6H3zM13 5h8v6h-8zM3 13h8v6H3zM13 13h8v6h-8z",
  color: "M12 3a9 9 0 1 0 0 18c1 0 1.6-.8 1.6-1.6 0-.5-.2-.8-.4-1.1-.3-.3-.4-.7-.4-1.1 0-.9.7-1.6 1.6-1.6H16a5 5 0 0 0 5-5c0-4.2-4-7.6-9-7.6zM7.5 12a1 1 0 1 0 0-.01M10 8a1 1 0 1 0 0-.01M14.5 8a1 1 0 1 0 0-.01",
  audio: "M4 14v6M8 9v11M12 4v16M16 11v9M20 7v13",
  deliver: "M3 12l18-8-7 18-2.5-7.5z",
  alLeft: "M4 3v18M8 7h12v4H8zM8 13h7v4H8z",
  alHCenter: "M12 3v18M6 7h12v4H6zM8.5 13h7v4h-7z",
  alRight: "M20 3v18M4 7h12v4H4zM9 13h7v4H9z",
  alTop: "M3 4h18M7 8v12h4V8zM13 8v7h4V8z",
  alVCenter: "M3 12h18M7 6v12h4V6zM13 8.5v7h4v-7z",
  alBottom: "M3 20h18M7 4v12h4V4zM13 9v7h4V9z",
  distH: "M4 3v18M20 3v18M10 7h4v10h-4z",
  distV: "M3 4h18M3 20h18M7 10h10v4H7z",
  present: "M3 4h18v12H3zM12 16v4M8 20h8M10.5 7.5l4 2.5-4 2.5z",
  layers: "M12 3 3 8l9 5 9-5zM3 12.5l9 5 9-5M3 16.5l9 5 9-5",
  shape: "M4 13h7v7H4zM17 3.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM13 20l4-7 4 7z",
  copy: "M8 8h12v12H8zM4 16V4h12",
  reveal: "M3 6.5h6.5l2 2H21V19H3zM12 16v-5m0 0-2 2m2-2 2 2",
};

export type IconName = keyof typeof paths;

export function Icon({ name, size = 16, className }: { name: IconName; size?: number; className?: string }) {
  const filled = name === "play" || name === "pause";
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={filled ? 0 : 1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
