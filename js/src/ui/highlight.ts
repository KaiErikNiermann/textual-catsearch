/** Marking a result: the parts of its text the query's words were found in. */

/**
 * `text` as nodes for an element, each span (from `Query.highlights`) in a `<mark>` with
 * `className`, the rest as plain text: `row.replaceChildren(...highlighted(t.name, spans))`.
 * Spans are expected sorted and apart, as `highlights` returns them; a span past the end of the
 * text is cut to it.
 *
 * @group Drawing
 */
export function highlighted(text: string, spans: readonly (readonly [number, number])[], className = "cs-match"): Node[] {
  const nodes: Node[] = [];
  let at = 0;
  for (const [start, end] of spans) {
    const from = Math.max(at, Math.min(start, text.length));
    const to = Math.min(end, text.length);
    if (to <= from) continue;
    if (from > at) nodes.push(document.createTextNode(text.slice(at, from)));
    const mark = document.createElement("mark");
    mark.className = className;
    mark.textContent = text.slice(from, to);
    nodes.push(mark);
    at = to;
  }
  if (at < text.length) nodes.push(document.createTextNode(text.slice(at)));
  return nodes;
}
