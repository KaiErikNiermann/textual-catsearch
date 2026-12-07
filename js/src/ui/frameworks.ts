/**
 * What `catsearch/react` and `catsearch/svelte` share, so the two wrappers stay thin and agree:
 * a search bar driven by props ({@link Bound}), and the spans a query is drawn with
 * ({@link querySpans}). Not part of `catsearch/ui`'s exports.
 *
 * @module
 */

import { parse } from "../parser.ts";
import { Vocabulary } from "../schema.ts";
import type { Schema } from "../schema.ts";
import { paint, settled } from "./paint.ts";
import { DEFAULT_CLASSES, SearchBar } from "./search-bar.ts";
import type { Highlight, SearchBarClasses, SearchBarOptions } from "./search-bar.ts";
import { spans } from "./spans.ts";
import type { Span } from "./spans.ts";

/**
 * The search bar's options as props, with `value` as the text the parent holds, and `onChange`
 * hearing every change of the text.
 *
 * @group Components
 */
export interface BarProps<Row> extends Omit<SearchBarOptions<Row>, "value"> {
  /** The text. Applied whenever it changes; the bar's own edits are reported to `onChange`. */
  readonly value?: string | undefined;
  /** The text changed: typed, a completion taken, or a correction taken. */
  readonly onChange?: ((text: string) => void) | undefined;
}

/** The options a bar takes only when it is built, as one comparable string: a change rebuilds it. */
function builtFrom<Row>(props: BarProps<Row>): string {
  return JSON.stringify([
    props.placeholder,
    props.label,
    props.fields === undefined ? null : [...props.fields],
    props.limit,
    props.completions,
    props.ghost,
    props.implicitAccept,
    props.highlight,
    props.notices,
    props.corrections,
    props.classes,
  ]);
}

/**
 * A {@link SearchBar} in `host`, kept in step with props a framework hands it on each render.
 *
 * `vocabulary` and `rows` are swapped in when they change (by identity), `value` is set when it
 * changes (and only then, so a parent that has not caught up yet does not undo what was typed),
 * and any other option changing rebuilds the bar, keeping its text. The bar's own changes of the
 * text go to `onChange`, and set nothing back.
 */
export class Bound<Row> {
  readonly #host: HTMLElement;
  #props: BarProps<Row>;
  #bar: SearchBar<Row> | undefined;
  #built = "";
  /** The text the parent and the bar last agreed on. */
  #text = "";
  /** The last `value` given, so only a change of it is applied. */
  #given: string | undefined;
  readonly #observer = new MutationObserver(() => {
    this.#changed();
  });

  constructor(host: HTMLElement, props: BarProps<Row>) {
    this.#host = host;
    this.#props = props;
    this.#given = props.value;
    this.#build(props.value ?? "");
  }

  #build(text: string): void {
    const props = this.#props;
    this.#built = builtFrom(props);
    this.#text = text;
    const options: SearchBarOptions<Row> = {
      ...props,
      value: text,
      // Through `this.#props`, so a new callback in later props is the one called.
      onQuery: (query, source) => {
        this.#changed();
        this.#props.onQuery?.(query, source);
      },
      onSubmit: (query, source) => this.#props.onSubmit?.(query, source),
    };
    this.#bar = new SearchBar(this.#host, options);
    this.#observer.observe(this.#bar.editor, { childList: true, characterData: true, subtree: true });
  }

  /** Report the text if the bar changed it. */
  #changed(): void {
    const text = this.#bar?.text;
    if (text === undefined || text === this.#text) return;
    this.#text = text;
    this.#props.onChange?.(text);
  }

  #teardown(): void {
    this.#observer.disconnect();
    this.#bar?.destroy();
    this.#bar = undefined;
  }

  /** The bar, for what props do not cover: `focus()`, `pin()`, `query`. */
  get bar(): SearchBar<Row> {
    if (this.#bar === undefined) throw new Error("the search bar was destroyed");
    return this.#bar;
  }

  /** Apply the props of a new render. */
  update(props: BarProps<Row>): void {
    const old = this.#props;
    this.#props = props;
    const bar = this.bar;
    const given = props.value !== undefined && props.value !== this.#given;
    this.#given = props.value;
    if (props.schema !== old.schema || builtFrom(props) !== this.#built) {
      const text = given ? (props.value ?? "") : bar.text;
      this.#teardown();
      this.#build(text);
      return;
    }
    if (props.vocabulary !== old.vocabulary) bar.vocabulary = props.vocabulary ?? new Vocabulary();
    if (props.rows !== old.rows) bar.rows = props.rows ?? null;
    if (!given || props.value === this.#text) return;
    this.#text = props.value ?? "";
    bar.set(this.#text);
  }

  /** Remove the bar, its listeners and what it built. */
  destroy(): void {
    this.#teardown();
  }
}

/**
 * How `QueryPieces` draws: the class names and what is highlighted, as the bar takes them.
 *
 * @group Components
 */
export interface PiecesOptions {
  /** Replace any of the class names; the rest stay {@link DEFAULT_CLASSES}. */
  readonly classes?: Partial<SearchBarClasses> | undefined;
  /** What is drawn; `diagnostics` marks the query's slips, as the bar does once typing stops. */
  readonly highlight?: Highlight | undefined;
}

/**
 * What `<SearchBar>` takes: the bar's options as props (only `schema` is required), `value` and
 * `onChange` for the text, and `onBar` for the bar itself.
 *
 * `vocabulary` and `rows` are swapped in when they change (by identity: keep them stable), any
 * other option changing rebuilds the bar, keeping its text, and `value` is applied whenever it
 * changes; leave it out for a bar that keeps its own text.
 *
 * @group Components
 */
export interface SearchBarProps<Row> extends BarProps<Row> {
  /** Hears the bar when it is built, and `null` when it goes: for `focus()`, `pin()`. */
  readonly onBar?: ((bar: SearchBar<Row> | null) => void) | undefined;
}

/**
 * What `<QueryPieces>` takes: the text, the schema it is read with, and how it is drawn.
 *
 * @group Components
 */
export interface QueryPiecesProps<Row> extends PiecesOptions {
  readonly text: string;
  readonly schema: Schema<Row>;
  /** The class of the `<span>` around the pieces. Default `cs-pieces`, which `style.css` styles. */
  readonly className?: string | undefined;
}

/** The spans that draw `text` as the bar draws it when nobody is typing. */
export function querySpans<Row>(text: string, schema: Schema<Row>, options: PiecesOptions = {}): Span[] {
  const diagnostics = parse(text, schema).diagnostics;
  const marking = options.highlight?.diagnostics ?? true;
  const marks = marking ? settled(diagnostics, text.length + 1, text.length).map((d) => [d.start, d.end] as const) : [];
  return spans(paint(text, schema, { diagnostics, marks }), { ...DEFAULT_CLASSES, ...options.classes }, options.highlight);
}
