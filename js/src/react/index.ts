/**
 * `catsearch/react`: the search bar as a React component, and a query drawn as the bar draws it.
 *
 * ```ts
 * import { QueryPieces, SearchBar } from "catsearch/react";
 * import "catsearch/ui/style.css";
 *
 * const [text, setText] = useState("");
 * <SearchBar schema={schema} vocabulary={vocab} value={text} onChange={setText} onQuery={(q) => setRows(q.filter(all))} />
 * <QueryPieces text={saved} schema={schema} />
 * ```
 *
 * `SearchBar` builds `catsearch/ui`'s bar into a `<div>` and keeps it in step with its props;
 * `QueryPieces` renders the pieces as React elements, with the same class names, so the same
 * stylesheet draws them. React 18 or later.
 *
 * @module catsearch/react
 */

import { Fragment, createElement, useEffect, useRef } from "react";
import type { HTMLAttributes, ReactElement } from "react";

import { Bound, querySpans } from "../ui/frameworks.ts";
import type { QueryPiecesProps, SearchBarProps } from "../ui/frameworks.ts";
import type { Span } from "../ui/spans.ts";

/**
 * The search bar, built into a `<div>` on mount and destroyed on unmount.
 *
 * @group Components
 */
export function SearchBar<Row>(props: SearchBarProps<Row>): ReactElement {
  const host = useRef<HTMLDivElement>(null);
  const bound = useRef<Bound<Row> | null>(null);
  const latest = useRef(props);
  latest.current = props;
  useEffect(() => {
    if (host.current === null) return;
    const made = new Bound(host.current, latest.current);
    bound.current = made;
    latest.current.onBar?.(made.bar);
    return () => {
      bound.current = null;
      made.destroy();
      latest.current.onBar?.(null);
    };
  }, []);
  useEffect(() => {
    bound.current?.update(props);
  });
  return createElement("div", { ref: host });
}

/** The element that draws `span`. */
function drawn(span: Span): ReactElement {
  switch (span.kind) {
    case "text": {
      return createElement(Fragment, null, span.text);
    }
    case "span": {
      return createElement("span", { className: span.className }, span.text);
    }
    case "chip": {
      // React leaves an attribute whose value is `undefined` out.
      const attributes: HTMLAttributes<HTMLSpanElement> & { "data-excluded"?: string | undefined } = { className: span.className, "data-excluded": span.excluded ? "" : undefined };
      return createElement("span", attributes, ...span.children.map((child) => drawn(child)));
    }
  }
}

/**
 * A query drawn as the bar draws it when nobody is typing: terms as chips, its slips marked. For
 * a saved search, a history entry, or the query a link holds.
 *
 * @group Components
 */
export function QueryPieces<Row>(props: QueryPiecesProps<Row>): ReactElement {
  const pieces = querySpans(props.text, props.schema, props);
  return createElement("span", { className: props.className ?? "cs-pieces" }, ...pieces.map((span) => drawn(span)));
}

export type { BarProps, PiecesOptions, QueryPiecesProps, SearchBarProps } from "../ui/frameworks.ts";
