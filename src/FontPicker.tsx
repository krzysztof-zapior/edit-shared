import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

/** Common Windows fonts, shown until the installed ones are read, and when they can't be (outside the app). */
const COMMON = [
  "Segoe UI",
  "Segoe UI Black",
  "Arial",
  "Arial Black",
  "Bahnschrift",
  "Calibri",
  "Cambria",
  "Candara",
  "Comic Sans MS",
  "Consolas",
  "Constantia",
  "Corbel",
  "Courier New",
  "Franklin Gothic Medium",
  "Gabriola",
  "Georgia",
  "Impact",
  "Lucida Console",
  "Palatino Linotype",
  "Segoe Print",
  "Segoe Script",
  "Tahoma",
  "Times New Roman",
  "Trebuchet MS",
  "Verdana",
];

let installed: Promise<string[]> | null = null;
function fontList(): Promise<string[]> {
  // The `system_fonts` command lives in this package's Rust half (rust/src/fonts.rs).
  // Where the system gave a list, that is the list: adding COMMON to it would offer
  // Windows faces that are not installed (every one of them, on Linux).
  installed ??= invoke<string[]>("system_fonts")
    .catch(() => [] as string[])
    .then((list) => (list.length ? [...new Set(list)] : COMMON).sort((a, b) => a.localeCompare(b)));
  return installed;
}

/**
 * Font family field: the arrow (or a click) opens every installed font, each shown in
 * its own face; typing narrows the list, and any family name can be typed in.
 */
export function FontPicker({ value, onChange, label }: { value: string; onChange: (font: string) => void; label?: string }) {
  const [fonts, setFonts] = useState<string[]>(COMMON);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState<string | null>(null);
  const [hi, setHi] = useState(-1);
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    void fontList().then((f) => live && setFonts(f));
    return () => {
      live = false;
    };
  }, []);

  // Closes on a click anywhere else.
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) close();
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  });

  const shown = query ? fonts.filter((f) => f.toLowerCase().includes(query.toLowerCase())) : fonts;

  // The current font (or the highlighted one) is scrolled into view.
  useEffect(() => {
    if (!open || !list.current) return;
    const i = hi >= 0 ? hi : shown.indexOf(value);
    (list.current.children[i] as HTMLElement | undefined)?.scrollIntoView({ block: "nearest" });
  }, [open, hi, query]); // eslint-disable-line react-hooks/exhaustive-deps

  const close = () => {
    setOpen(false);
    setQuery(null);
    setHi(-1);
  };
  const pick = (f: string) => {
    onChange(f);
    close();
  };

  return (
    <div className="font-picker" ref={box}>
      <input
        aria-label={label}
        value={query ?? value}
        spellCheck={false}
        style={{ fontFamily: `"${value}"` }}
        onFocus={(e) => e.currentTarget.select()}
        onClick={() => setOpen(true)}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
          setHi(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setOpen(true);
            const cur = hi >= 0 ? hi : shown.indexOf(value);
            setHi(Math.max(0, Math.min(shown.length - 1, cur + (e.key === "ArrowDown" ? 1 : -1))));
          } else if (e.key === "Enter") {
            e.preventDefault();
            const f = hi >= 0 ? shown[hi] : query?.trim();
            if (f) pick(f);
            else close();
          } else if (e.key === "Escape") {
            e.stopPropagation();
            close();
          }
        }}
        onBlur={(e) => {
          // A typed family name that is not on the list still counts.
          if (!box.current?.contains(e.relatedTarget as Node) && query?.trim()) onChange(query.trim());
        }}
      />
      <button type="button" className="font-picker-arrow" tabIndex={-1} onClick={() => (open ? close() : setOpen(true))} aria-label={label}>
        ▾
      </button>
      {open && (
        <div className="font-picker-list" ref={list}>
          {shown.map((f, i) => (
            <button
              type="button"
              key={f}
              tabIndex={-1}
              className={`font-picker-item ${f === value ? "current" : ""} ${i === hi ? "hi" : ""}`}
              style={{ fontFamily: `"${f}"` }}
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => pick(f)}
            >
              {f}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
