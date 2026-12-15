# UI gallery

A throwaway page that renders the component layer — atoms, `PanelFrame`, `DiffViewer` — in
both themes, so a CSS change can be looked at instead of only asserted. A test can tell you
a `data-kind` attribute is right; it cannot tell you the note band landed five pixels left of
the code it is about.

**Correction (P3-23).** This file used to say the renderer had no reachable dev server, and
that claim shaped seven steps of work. It was wrong: `vite` starts on this machine and the
`*-harness.html` pages in the app root render whole panels inside the real dock — the Git
panel included. Use those for anything that needs the app shell and real layout. This
gallery stays for what a harness cannot give you: one component, alone, with no dock, no
session and no provider tree around it.

It is not part of the app build: `tsc -b` only includes `src`, and `index.html` here is not
a Vite entry.

## Run

Bundle with esbuild (already a dependency), then screenshot with Chromium:

```sh
cd apps/workbench-renderer

../../node_modules/.bin/esbuild ui-gallery/entry.tsx \
  --bundle --jsx=automatic \
  --outfile=ui-gallery/.out/bundle.js \
  --loader:.css=css \
  '--define:import.meta.env.BASE_URL="/"'

chromium --headless --no-sandbox --disable-gpu --hide-scrollbars \
  --window-size=1360,880 \
  --screenshot=/tmp/gallery-light.png \
  "file://$PWD/ui-gallery/index.html#light"

# same command with #dark for the dark theme
```

`--define` is not optional once anything under `src/ui` imports `icons.tsx`: that module
reads `import.meta.env.BASE_URL` to build the app mark's URL, and esbuild does not fill in
Vite's `import.meta.env` — the bundle throws `Cannot read properties of undefined (reading
'BASE_URL')` and the page renders blank, with no clue why.

Open the page over `python3 -m http.server` rather than `file://` when something fails:
under `file://` every uncaught error is reported to `window.onerror` as `Script error.` with
no message and no line.

## Real panels

`panels.html` renders actual panels from `src/` against hand-written data, so a header
can be judged without running the app. It is a separate page on purpose: a panel needs
its own stylesheet (`src/agents/agents.css`), and loading every panel sheet into the
component page would make the atoms render under selectors they will never meet.

```sh
../../node_modules/.bin/esbuild ui-gallery/entry-panels.tsx \
  --bundle --jsx=automatic --outfile=ui-gallery/.out/panels.js \
  '--define:import.meta.env.BASE_URL="/"'

chromium --headless --no-sandbox --disable-gpu --hide-scrollbars \
  --window-size=1100,560 --screenshot=/tmp/panel.png \
  "file://$PWD/ui-gallery/panels.html#light"
```

A panel rendered "bare" - components without its `.css` - looks like one run-on line of
text, not like a broken layout. Import the sheet next to the component.

`.out/` is ignored. The page reads the theme from the URL hash and sets
`documentElement[data-theme]` — the tokens only switch on `:root`, so a nested
`[data-theme]` block does nothing.
