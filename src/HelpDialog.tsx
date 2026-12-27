// In-app help shared by both apps: topics on the left (searchable), the chosen one on the right.
import { useEffect, useRef, useState } from "react";
import { Icon } from "./Icon";

export type HelpBlock = { h: string } | { p: string } | { steps: string[] } | { list: string[] } | { tip: string } | { keys: [string, string][] };

export interface HelpTopic {
  id: string;
  title: string;
  blocks: HelpBlock[];
}

const normalize = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/ł/g, "l");

const blockText = (b: HelpBlock): string => ("h" in b ? b.h : "p" in b ? b.p : "tip" in b ? b.tip : "keys" in b ? b.keys.flat().join(" ") : ("steps" in b ? b.steps : b.list).join(" "));

/**
 * Whether a text has every searched word: longer ones anywhere, one or two letters (a key such
 * as I or O) only as a word of their own, or they would be found everywhere.
 */
const finds = (text: string, words: string[]) => {
  const hay = normalize(text);
  const tokens = new Set(hay.split(/[^\p{L}\p{N}]+/u));
  return words.every((w) => (w.length > 2 ? hay.includes(w) : tokens.has(w)));
};

function BlockView({ block, words }: { block: HelpBlock; words: string[] }) {
  const hit = (text: string) => (words.length && finds(text, words) ? "help-hit" : undefined);
  if ("h" in block) return <h2>{block.h}</h2>;
  if ("p" in block) return <p className={hit(block.p)}>{block.p}</p>;
  if ("tip" in block) return <p className={`help-tip ${hit(block.tip) ?? ""}`}>💡 {block.tip}</p>;
  if ("steps" in block)
    return (
      <ol className="help-steps">
        {block.steps.map((s, i) => (
          <li key={i} className={hit(s)}>{s}</li>
        ))}
      </ol>
    );
  if ("list" in block)
    return (
      <ul className="help-list">
        {block.list.map((s, i) => (
          <li key={i} className={hit(s)}>{s}</li>
        ))}
      </ul>
    );
  return (
    <table className="help-keys">
      <tbody>
        {block.keys.map(([k, v]) => (
          <tr key={k} className={hit(`${k} ${v}`)}>
            <td>
              <kbd>{k}</kbd>
            </td>
            <td>{v}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export interface HelpLabels {
  title: string;
  search: string;
  noMatches: string;
  close: string;
}

/** `current`: id of the topic shown; the dialog is not rendered at all while help is closed. */
export function HelpDialog({ topics, current, onSelect, onClose, labels }: { topics: HelpTopic[]; current: string; onSelect: (id: string) => void; onClose: () => void; labels: HelpLabels }) {
  const [query, setQuery] = useState("");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const words = normalize(query).split(/\s+/).filter(Boolean);
  const inTitle = (x: HelpTopic) => finds(x.title, words);
  const matches = (x: HelpTopic) => finds([x.title, ...x.blocks.map(blockText)].join(" "), words);
  // Topics about it first, then those that only mention it.
  const shown = words.length ? [...topics.filter(inTitle), ...topics.filter((x) => !inTitle(x) && matches(x))] : topics;
  const topic = shown.find((x) => x.id === current) ?? shown[0] ?? topics.find((x) => x.id === current) ?? topics[0];

  // The passage found is marked and scrolled to; another topic starts at its top.
  const body = useRef<HTMLElement>(null);
  const search = words.join(" ");
  useEffect(() => {
    const hit = body.current?.querySelector(".help-hit");
    if (hit) hit.scrollIntoView({ block: "center" });
    else if (body.current) body.current.scrollTop = 0;
  }, [topic.id, search]);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="help-dialog" role="dialog" aria-modal="true" aria-label={labels.title}>
        <aside className="help-nav">
          <div className="help-nav-head">
            <h2>{labels.title}</h2>
          </div>
          <div className="search">
            <Icon name="search" size={14} />
            <input autoFocus placeholder={labels.search} value={query} onChange={(e) => setQuery(e.target.value)} spellCheck={false} />
          </div>
          <nav>
            {shown.map((x) => (
              <button key={x.id} className={x.id === topic.id ? "active" : ""} onClick={() => onSelect(x.id)}>
                {x.title}
              </button>
            ))}
            {shown.length === 0 && <p className="hint">{labels.noMatches}</p>}
          </nav>
        </aside>
        <article className="help-body" ref={body}>
          <div className="help-body-head">
            <h1>{topic.title}</h1>
            <button className="icon-btn" onClick={onClose} aria-label={labels.close}>
              <Icon name="close" />
            </button>
          </div>
          {topic.blocks.map((b, i) => (
            <BlockView key={i} block={b} words={words} />
          ))}
        </article>
      </div>
    </div>
  );
}
