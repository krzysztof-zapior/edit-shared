# edit-shared

Code shared by **VideoEdit** (`../videoedit`) and **SlideEdit** (`../slideEdit`). The three
directories are expected to sit next to each other.

## What is here

| Path | What | Imported as |
|---|---|---|
| `src/engine/text.ts`, `shapes.ts`, `sketch.ts` | Drawing of texts, shapes and freehand sketches (Canvas 2D), with their animations | `edit-shared/engine/text` … |
| `src/model/types.ts` | `TextStyle`, `ShapeStyle`, `TextSpan`, `Easing` … | `edit-shared/model/types` |
| `src/model/easing.ts`, `keyframes.ts`, `textSpans.ts`, `sketch.ts` | Easing curves, keyframe evaluation, rich-text spans, sketch helpers | `edit-shared/model/…` |
| `src/model/project.ts`, `ops.ts`, `time.ts`, `animation.ts`, `transitions.ts`, `effects.ts`, `retime.ts`, `grade.ts`, `looks.ts` | The timeline model: project, tracks, clips and the operations on them, transitions, clip effects, speed ramps, colour grading | `edit-shared/model/project` … |
| `src/engine/compositor.ts`, `shaders.ts`, `luts.ts` | WebGL2 compositor that draws a project at a time `t` (preview and export alike), its shaders, the .cube LUT loader | `edit-shared/engine/compositor` … |
| `src/base.css` | The look both apps start from; each app adds its own stylesheet after it | `edit-shared/base.css` |
| `src/ContextMenu.tsx`, `FontPicker.tsx`, `Icon.tsx` | Right-click menu, font family field, icon set | `edit-shared/ContextMenu` … |
| `src/color.ts`, `id.ts`, `idle.ts` | Colour parsing, `uid()`, `whenIdle()` (`requestIdleCallback` with a WebKit fallback) | `edit-shared/color` … |
| `rust/src/fonts.rs` | `system_fonts` Tauri command (Windows registry / `fc-list`) | `edit_shared::fonts::system_fonts` |

The components bring no CSS beyond `base.css`.

**What the app supplies.** The shared code never reaches into an app. Where it needs something
from one, the app hands it over at startup: `setLutReader()` in `engine/luts.ts` takes the
function that reads a file as text (VideoEdit passes its backend's, in its own
`src/engine/luts.ts`).

**Per-app switches.** Where the apps want different behaviour from the same code, the module
exports an options object the app sets at startup. So far there is one:
`textOptions.wrapKeepsBoxWidth` in `engine/text.ts` – SlideEdit turns it on in its own
`src/engine/text.ts`, which re-exports the shared module (so SlideEdit code imports the text
engine through that file).

## How the apps use it

**TypeScript.** Each app depends on it as a local package:

```json
"dependencies": { "edit-shared": "file:../edit-shared" }
```

`npm install` links it into `node_modules/edit-shared`. It is TypeScript source, not a built
package, and the two tools reach it differently:

- **TypeScript** resolves it through that link and the `exports` in `package.json` here
  (`preserveSymlinks` in the app's `tsconfig.json` makes this code find `react` and
  `@tauri-apps/api` in the app's own `node_modules`). Modules under `src/engine` and `src/model`
  are exported by pattern; one directly under `src` needs its own entry in `exports`.
- **Vite** loads it from this directory as source, through an alias in the app's
  `vite.config.ts` (`edit-shared/x` → `../edit-shared/src/x`), with `resolve.dedupe` for the
  packages it imports. Not through `node_modules`: Vite serves what it finds there as a
  dependency, cached by the webview for a year, so edits here would not reach `tauri dev`.

**Rust.** Each app's `src-tauri/Cargo.toml` has

```toml
edit-shared = { path = "../../edit-shared/rust" }
```

and registers the commands by path in `tauri::generate_handler![…]`.

## Not shared yet

- `NumberField` / `ColorField` / `Toggle`: both apps have them, each with its own additions
  (VideoEdit: `disabled`, hints, typed values as one undo step; SlideEdit: arrow keys,
  select-on-focus, swatches). They reach into each app's own editor store for undo grouping.
- `ErrorBoundary` and the i18n setup differ only in wording, storage key and default language.
- SlideEdit still draws slides with its own Canvas 2D renderer; the plan is for it to turn a
  slide into a project and draw it with the compositor here.
- VideoEdit's frame decoding (WebCodecs), audio, media import and export are VideoEdit-only so far.

## License

[MIT](LICENSE) © 2026 Krzysztof Zapior
