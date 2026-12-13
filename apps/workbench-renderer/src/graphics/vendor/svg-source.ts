/**
 * Tarness-local stand-in for the upstream omf vendor `svg-source` helper.
 *
 * The upstream monorepo ships this module through a git submodule that is not
 * part of the published tree, so the two helpers the renderer needs are
 * re-implemented here and pinned by `svg-source.d.ts` + the Vite alias.
 */

/** Tokens the figure palette exposes; bare `fill="fg"` style values are resolved too. */
const COLOR_ATTRIBUTES = ["fill", "stroke", "stop-color", "flood-color", "color"];

/**
 * Closes a partially streamed SVG document: drops the trailing incomplete tag,
 * then closes every element that is still open. Returns `null` when the
 * fragment is not (yet) an SVG root.
 */
export function closePartialSvg(source: string): string | null {
  const start = source.indexOf("<svg");
  if (start < 0) return null;
  const body = source.slice(start);
  const stack: string[] = [];
  let index = 0;
  let closed = false;
  const tag = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<[!?][^>]*>|<\/\s*([A-Za-z][^\s/>]*)[^>]*>|<([A-Za-z][^\s/>]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g;
  while (index < body.length) {
    tag.lastIndex = index;
    const match = tag.exec(body);
    if (!match) break;
    index = tag.lastIndex;
    if (match[1]) {
      const name = match[1].toLowerCase();
      const at = stack.lastIndexOf(name);
      if (at >= 0) stack.length = at;
      if (name === "svg" && stack.length === 0) closed = true;
    } else if (match[2]) {
      const name = match[2].toLowerCase();
      if (match[4] === "/" || ["path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "image", "use", "stop"].includes(name)) {
        if (name === "svg") closed = true;
      } else stack.push(name);
    }
  }
  if (!closed && stack.length === 0) return null;
  const head = body.slice(0, index);
  if (closed) return head;
  return head + stack.map(name => `</${name}>`).reverse().join("") + (stack[0] === "svg" ? "" : "</svg>");
}

/**
 * Resolves theme tokens to concrete colors so the SVG can be rasterised as an
 * image blob: `var(--fg)`, `var(--tarness-fg)` and bare `fill="fg"` all map to
 * the palette value. Unknown tokens are left untouched.
 */
export function prepareSvg(svg: string, palette: Readonly<Record<string, string>>): string {
  const resolve = (token: string): string | undefined => palette[token];
  return svg
    .replace(/var\(\s*--(?:tarness-|omp-)?([a-z0-9-]+)\s*\)/gi, (whole, name: string) => resolve(name) ?? whole)
    .replace(
      new RegExp(`(${COLOR_ATTRIBUTES.join("|")}\\s*=\\s*["'])([a-z0-9-]+)(["'])`, "gi"),
      (whole, open: string, name: string, close: string) => {
        const value = resolve(name);
        return value === undefined || value === "" ? whole : open + value + close;
      },
    );
}
