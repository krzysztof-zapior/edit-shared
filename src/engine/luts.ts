// Loads and caches .cube LUT files by path.
import { parseCube, type CubeLut } from "../model/grade";
import { bakeLook, isBuiltinLook } from "../model/looks";

const loaded = new Map<string, CubeLut>();
const failed = new Map<string, string>();
const pending = new Map<string, Promise<CubeLut>>();
const listeners = new Set<() => void>();

/** Reads a .cube file as text. The app supplies it (its own file access), once, at startup. */
let readText: (path: string) => Promise<string> = () => Promise.reject(new Error("No LUT reader set (see setLutReader)."));

export function setLutReader(fn: (path: string) => Promise<string>) {
  readText = fn;
}

/** Built-in looks are baked on first use and cached like files. */
function builtin(path: string): CubeLut | undefined {
  if (!isBuiltinLook(path)) return undefined;
  const lut = bakeLook(path);
  loaded.set(path, lut);
  return lut;
}

export function loadLut(path: string): Promise<CubeLut> {
  const ready = loaded.get(path) ?? builtin(path);
  if (ready) return Promise.resolve(ready);
  let p = pending.get(path);
  if (!p) {
    p = readText(path)
      .then(parseCube)
      .then(
        (lut) => {
          loaded.set(path, lut);
          pending.delete(path);
          listeners.forEach((l) => l());
          return lut;
        },
        (e) => {
          failed.set(path, String(e));
          pending.delete(path);
          listeners.forEach((l) => l());
          throw e;
        },
      );
    pending.set(path, p);
  }
  return p;
}

/** The LUT if it is ready; otherwise starts loading it and returns null. */
export function lutIfLoaded(path: string): CubeLut | null {
  const lut = loaded.get(path) ?? builtin(path);
  if (!lut && !failed.has(path)) void loadLut(path).catch(() => {});
  return lut ?? null;
}

export const lutError = (path: string) => failed.get(path);

/** Called whenever a LUT finishes loading (or fails), so views can redraw. */
export function onLutChange(fn: () => void) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}
