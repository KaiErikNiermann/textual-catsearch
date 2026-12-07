/**
 * A Discord-style search bar over a schema: field keys drawn as code chips while you type, a key
 * and its value drawn as one chip once the value is complete, completions in a dropdown or a
 * strip under the bar, an optional preview of the leading completion, and the parser's notices.
 *
 * Every feature has a switch and a default, and every look is a `--cs-*` custom property in
 * `catsearch/ui/style.css` (or a class name of your own, see {@link SearchBarClasses}).
 */

import { apply, suggest } from "../complete.ts";
import { correct } from "../correct.ts";
import { activeSpan } from "../lexer.ts";
import type { Correction } from "../correct.ts";
import { rstrip } from "../unicode.ts";
import { parse } from "../parser.ts";
import { describe, noticeOf } from "../query.ts";
import type { Diagnostic, Query } from "../query.ts";
import { Vocabulary } from "../schema.ts";
import type { Schema } from "../schema.ts";
import type { Suggestion } from "../complete.ts";
import { pinned, withTerm, without } from "../transform.ts";
import { term } from "../tree.ts";
import { paint, settled, typedValue } from "./paint.ts";
import type { Piece } from "./paint.ts";

/**
 * Where the completions are shown: a list under the bar, a one-line strip, or nowhere.
 *
 * @group Search bar
 */
export type CompletionsMode = "dropdown" | "strip" | "none";

/**
 * What the bar draws in the text. Each is a switch; all but `freeText` are on by default.
 *
 * @group Search bar
 */
export interface Highlight {
  /** A known field key (`kind:`) as a code chip while its value is being typed. */
  readonly keys?: boolean;
  /** A key and its finished value (`kind:movie`, `genre:drama, comedy`) as one chip. */
  readonly terms?: boolean;
  /** `OR` and `|`. */
  readonly connectives?: boolean;
  /** Group brackets and the `-`/`!` that negates. */
  readonly grouping?: boolean;
  /** Words searched as text. Off by default: they are most of what people type. */
  readonly freeText?: boolean;
  /** An underline under what the parser found fault with, once it is not still being typed. */
  readonly diagnostics?: boolean;
}

/**
 * The class names the bar puts on what it builds. Pass your own to style it without the stylesheet.
 *
 * @group Search bar
 */
export interface SearchBarClasses {
  readonly root: string;
  readonly field: string;
  readonly editor: string;
  readonly dropdown: string;
  readonly option: string;
  readonly optionLabel: string;
  readonly optionDetail: string;
  readonly chin: string;
  readonly strip: string;
  readonly counter: string;
  readonly notice: string;
  readonly key: string;
  readonly term: string;
  readonly termKey: string;
  readonly termSign: string;
  readonly value: string;
  readonly separator: string;
  readonly connective: string;
  readonly group: string;
  readonly sign: string;
  readonly free: string;
  readonly mark: string;
  readonly ghost: string;
  readonly correction: string;
  readonly correctionText: string;
  readonly correctionChange: string;
}

/**
 * The class names the bar uses unless given others: `cs-*`, which `catsearch/ui/style.css` styles.
 *
 * @group Search bar
 */
export const DEFAULT_CLASSES: SearchBarClasses = {
  root: "cs-bar",
  field: "cs-field",
  editor: "cs-editor",
  dropdown: "cs-dropdown",
  option: "cs-option",
  optionLabel: "cs-option-label",
  optionDetail: "cs-option-detail",
  chin: "cs-chin",
  strip: "cs-strip",
  counter: "cs-counter",
  notice: "cs-notice",
  key: "cs-key",
  term: "cs-term",
  termKey: "cs-term-key",
  termSign: "cs-term-sign",
  value: "cs-value",
  separator: "cs-separator",
  connective: "cs-connective",
  group: "cs-group",
  sign: "cs-sign",
  free: "cs-free",
  mark: "cs-mark",
  ghost: "cs-ghost",
  correction: "cs-correction",
  correctionText: "cs-correction-text",
  correctionChange: "cs-correction-change",
};

/**
 * What `new SearchBar(host, options)` takes; only `schema` is required.
 *
 * @group Search bar
 */
export interface SearchBarOptions<Row> {
  /** The fields the query may name. */
  readonly schema: Schema<Row>;
  /** The values on offer, usually `schema.vocabulary(rows)`; settable later as `bar.vocabulary`. */
  readonly vocabulary?: Vocabulary;
  /** The text to start with. */
  readonly value?: string;
  /** The input's placeholder text. */
  readonly placeholder?: string;
  /** The bar's accessible name. Default "Search". */
  readonly label?: string;
  /** Which field names are offered (all of the schema's by default). Values are unaffected. */
  readonly fields?: Iterable<string>;
  /** How many completions to offer. Default 8. */
  readonly limit?: number;
  /** Default `"dropdown"`. */
  readonly completions?: CompletionsMode;
  /**
   * Preview the highlighted value completion as a dim tail after the caret, as the Textual bar
   * does, and let `onQuery` see the query with it (`is:u` filters as `is:upcoming`). Off by default.
   */
  readonly ghost?: boolean;
  /**
   * With `ghost`, a space at the end or leaving the bar takes the preview, so what was on screen
   * stays. Default true; off, leaving keeps what was typed.
   */
  readonly implicitAccept?: boolean;
  /** Default: everything but `freeText`. */
  readonly highlight?: Highlight;
  /**
   * A line under the bar naming the diagnostic under the caret, else what the parser noticed.
   * Default true. In strip mode the strip shares the line, as the Textual bar's hint line does.
   */
  readonly notices?: boolean;
  /**
   * "Did you mean …?" on the line under the bar: the query with its slips fixed (a near-miss key
   * or value, an unquoted reserved character, an empty item, an open quote …), its changes
   * marked. Clicking it, or Tab with no completion on offer, takes it. The clause being typed
   * is left alone until it is done. Default true.
   */
  readonly corrections?: boolean;
  /**
   * The rows the query searches, for "did you mean" to check its own offer against: of near
   * misses equally close, the one whose query keeps more rows is offered, and a value whose
   * query keeps none is not. Costs one parse and filter per candidate on each change, so give
   * it the rows on screen rather than a whole database. Settable later as `bar.rows`.
   */
  readonly rows?: readonly Row[];
  /** Replace any of the class names; the rest stay the defaults. */
  readonly classes?: Partial<SearchBarClasses>;
  /** What the bar means changed: `source` is the text (with the preview, if one is shown). */
  readonly onQuery?: (query: Query<Row>, source: string) => void;
  /** Enter, with no completion taken by it. */
  readonly onSubmit?: (query: Query<Row>, source: string) => void;
}

/** A run of Tab presses: the text before the first one, its completions, and which is taken. */
interface Walk {
  readonly base: string;
  readonly options: readonly Suggestion[];
  index: number;
}

const ON: Required<Highlight> = { keys: true, terms: true, connectives: true, grouping: true, freeText: false, diagnostics: true };

/** Each bar's element ids are its own, so two bars on one page do not share any. */
const ids = { next: 0 };

/** `aria-autocomplete`: a list of completions, an inline preview, both, or neither. */
function autocomplete(list: boolean, inline: boolean): string {
  if (list) return inline ? "both" : "list";
  return inline ? "inline" : "none";
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  el.className = className;
  return el;
}

/**
 * A Discord-style search bar, built into `host`: field keys drawn as chips while you type,
 * completions in a dropdown or a strip, an optional preview of the leading completion, and the
 * parser's notices. `onQuery` hears every change of the query.
 *
 * @group Search bar
 */
export class SearchBar<Row> {
  readonly #schema: Schema<Row>;
  readonly #classes: SearchBarClasses;
  readonly #draws: Required<Highlight>;
  readonly #mode: CompletionsMode;
  readonly #ghostOn: boolean;
  readonly #implicitAccept: boolean;
  readonly #noticesOn: boolean;
  readonly #correctionsOn: boolean;
  readonly #fields: readonly string[] | undefined;
  readonly #limit: number;
  readonly #onQuery: ((query: Query<Row>, source: string) => void) | undefined;
  readonly #onSubmit: ((query: Query<Row>, source: string) => void) | undefined;
  readonly #dropdown: HTMLUListElement;
  readonly #strip: HTMLUListElement;
  readonly #counter: HTMLElement;
  readonly #notice: HTMLElement;
  readonly #correctionLine: HTMLElement;
  readonly #correctionButton: HTMLButtonElement;
  #correction: Correction | null = null;
  readonly #chin: HTMLElement;
  readonly #id: string;
  readonly #abort = new AbortController();
  #vocabulary: Vocabulary;
  #rows: readonly Row[] | null;
  #options: readonly Suggestion[] = [];
  #active = 0;
  #walk: Walk | null = null;
  #composing = false;
  #ghost = "";
  /** The text and caret the open suggestions were made for. */
  #suggestedFor = "";
  #announced: string | null = null;
  readonly host: HTMLElement;
  /** The text field: a one-line `contenteditable` with the combobox role. */
  readonly editor: HTMLElement;

  constructor(host: HTMLElement, options: SearchBarOptions<Row>) {
    this.host = host;
    this.#schema = options.schema;
    this.#vocabulary = options.vocabulary ?? new Vocabulary();
    this.#rows = options.rows ?? null;
    this.#classes = { ...DEFAULT_CLASSES, ...options.classes };
    this.#draws = { ...ON, ...options.highlight };
    this.#mode = options.completions ?? "dropdown";
    this.#ghostOn = options.ghost ?? false;
    this.#implicitAccept = options.implicitAccept ?? true;
    this.#noticesOn = options.notices ?? true;
    this.#correctionsOn = options.corrections ?? true;
    this.#fields = options.fields === undefined ? undefined : [...options.fields];
    this.#limit = options.limit ?? 8;
    this.#onQuery = options.onQuery;
    this.#onSubmit = options.onSubmit;
    ids.next += 1;
    this.#id = `cs-${ids.next}`;

    const c = this.#classes;
    host.classList.add(c.root);
    host.dataset["completions"] = this.#mode;
    const field = element("div", c.field);
    this.editor = element("div", c.editor);
    this.#dropdown = element("ul", c.dropdown);
    this.#chin = element("div", c.chin);
    this.#strip = element("ul", c.strip);
    this.#counter = element("span", c.counter);
    this.#notice = element("p", c.notice);
    this.#correctionLine = element("p", c.correction);
    this.#correctionButton = element("button", c.correctionText);
    this.#build(field, options);
    const chin = this.#mode === "strip" || this.#noticesOn || this.#correctionsOn;
    // The dropdown hangs from the field: right under it, or under the chin while the chin says
    // something (bar.css), so it never covers the line that says what is wrong or offers the fix.
    if (this.#mode === "dropdown") field.append(this.#dropdown);
    host.replaceChildren(field, ...(chin ? [this.#chin] : []));
    this.#listen();
    this.#draw(options.value ?? "", (options.value ?? "").length);
    this.#refresh(false);
  }

  #build(field: HTMLElement, options: SearchBarOptions<Row>): void {
    const editor = this.editor;
    editor.id = `${this.#id}-editor`;
    editor.role = "combobox";
    editor.ariaLabel = options.label ?? "Search";
    editor.ariaAutoComplete = autocomplete(this.#mode !== "none", this.#ghostOn);
    editor.ariaExpanded = "false";
    editor.ariaMultiLine = "false";
    editor.spellcheck = false;
    editor.tabIndex = 0;
    editor.enterKeyHint = "search";
    editor.setAttribute("autocapitalize", "off");
    editor.setAttribute("autocorrect", "off");
    if (options.placeholder !== undefined) editor.dataset["placeholder"] = options.placeholder;
    editor.contentEditable = "plaintext-only";
    // Engines before plaintext-only (Firefox before 136) get rich editing; pastes are taken by
    // hand in both, as plain text on one line, since a pasted newline would break the bar.
    if (editor.contentEditable !== "plaintext-only") editor.contentEditable = "true";
    for (const [list, orientation] of [
      [this.#dropdown, "vertical"],
      [this.#strip, "horizontal"],
    ] as const) {
      list.id = `${this.#id}-${list === this.#dropdown ? "dropdown" : "strip"}`;
      list.role = "listbox";
      list.ariaLabel = "Completions";
      list.ariaOrientation = orientation;
      list.hidden = true;
    }
    this.#notice.role = "status";
    this.#notice.hidden = true;
    this.#counter.ariaHidden = "true";
    this.#counter.hidden = true;
    if (this.#mode !== "none") editor.setAttribute("aria-controls", this.#list.id);
    field.append(editor);
    this.#correctionButton.type = "button";
    this.#correctionLine.hidden = true;
    this.#correctionLine.append("Did you mean ", this.#correctionButton, "?");
    this.#chin.append(...(this.#mode === "strip" ? [this.#strip, this.#counter] : []), this.#notice, this.#correctionLine);
  }

  get #list(): HTMLUListElement {
    return this.#mode === "strip" ? this.#strip : this.#dropdown;
  }

  #listen(): void {
    const signal = this.#abort.signal;
    const editor = this.editor;
    const on = <K extends keyof HTMLElementEventMap>(target: HTMLElement, type: K, handler: (event: HTMLElementEventMap[K]) => void): void => {
      target.addEventListener(type, handler, { signal });
    };
    on(editor, "input", () => {
      this.#walk = null;
      this.#refresh(!this.#composing);
    });
    // A phone keyboard composes whole words; redrawing mid-word would break the composition.
    on(editor, "compositionstart", () => (this.#composing = true));
    on(editor, "compositionend", () => {
      this.#composing = false;
      this.#refresh(true);
    });
    on(editor, "keydown", (event) => {
      this.#key(event);
    });
    on(editor, "focus", () => {
      this.#refresh(false);
    });
    // Leaving the bar accepts what is shown: the preview, and the clause last typed attaches.
    on(editor, "blur", () => {
      if (this.#ghost !== "" && this.#implicitAccept) this.#acceptGhost();
      this.#ghost = "";
      this.#close();
      if (!this.#composing) this.#draw(this.text, this.text.length);
      this.#announce();
    });
    on(editor, "paste", (event) => {
      event.preventDefault();
      this.#insert(event.clipboardData?.getData("text/plain") ?? "");
    });
    // One line: the query has no newlines, and Enter means "take this" or "submit".
    on(editor, "beforeinput", (event) => {
      if (event.inputType === "insertParagraph" || event.inputType === "insertLineBreak") event.preventDefault();
    });
    // As for the lists: the press keeps focus in the editor, the click takes the correction.
    on(this.#correctionButton, "pointerdown", (event) => {
      event.preventDefault();
    });
    on(this.#correctionButton, "click", () => {
      this.#takeCorrection();
    });
    for (const list of [this.#dropdown, this.#strip]) {
      // Mouse and touch alike: `pointerdown` with the default prevented keeps focus (and the
      // phone keyboard) in the editor, where `click` would blur it first.
      on(list, "pointerdown", (event) => {
        event.preventDefault();
      });
      on(list, "click", (event) => {
        const option = (event.target as Element).closest<HTMLElement>("[role=option]");
        const picked = this.#options.at(Number(option?.dataset["index"] ?? NaN));
        if (picked !== undefined) this.#take(picked);
      });
    }
    // The caret moved without an edit (a click, an arrow, Home): suggest for where it is now.
    // Only if it moved: the bar's own redraws put the caret back and fire this too, late, and
    // answering those would reset a highlight the arrows have just moved.
    document.addEventListener(
      "selectionchange",
      () => {
        if (document.activeElement !== editor || this.#composing || this.#walk !== null) return;
        if (this.#where() !== this.#suggestedFor) this.#suggest();
      },
      { signal },
    );
  }

  /** Plain text in at the caret, on one line, then handled as any edit. */
  #insert(pasted: string): void {
    const selection = document.getSelection();
    if (selection === null || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    range.deleteContents();
    const node = document.createTextNode(pasted.replaceAll(/\s+/gu, " "));
    range.insertNode(node);
    selection.setBaseAndExtent(node, node.length, node, node.length);
    this.editor.dispatchEvent(new Event("input", { bubbles: true }));
  }

  #key(event: KeyboardEvent): void {
    if ((this.#walk !== null && this.#walking(event)) || this.#commits(event)) return;
    if (event.key === "Tab" && !event.shiftKey && this.#correctionFirst()) {
      event.preventDefault();
      this.#takeCorrection();
      return;
    }
    // Closed, every other key keeps its default: Tab moves focus.
    if (this.#options.length === 0) return;
    switch (event.key) {
      case "Tab": {
        event.preventDefault();
        this.#step(event.shiftKey ? -1 : 1);
        break;
      }
      case "ArrowDown":
      case "ArrowUp": {
        // The strip runs sideways, where the arrows move the caret.
        if (this.#mode !== "dropdown") break;
        event.preventDefault();
        this.#highlight(this.#active + (event.key === "ArrowDown" ? 1 : -1));
        break;
      }
      case "Escape": {
        this.#close();
        break;
      }
      default: {
        break;
      }
    }
  }

  /** Space with a preview shown takes it; Enter takes the highlighted option or submits. */
  #commits(event: KeyboardEvent): boolean {
    if (event.key === " " && this.#ghost !== "" && this.#implicitAccept) {
      // A space ends the token, so it means "keep what I can see".
      event.preventDefault();
      this.#acceptGhost(" ");
      return true;
    }
    if (event.key !== "Enter") return false;
    event.preventDefault();
    const picked = this.#mode === "dropdown" ? this.#options.at(this.#active) : undefined;
    if (picked === undefined) this.#submit();
    else this.#take(picked);
    return true;
  }

  /** A key during a Tab walk: Tab (and in the dropdown the arrows) step, Enter keeps what is
   * filled in, Escape closes, and anything else ends the walk before it acts. True when used. */
  #walking(event: KeyboardEvent): boolean {
    const vertical = this.#mode === "dropdown" && (event.key === "ArrowDown" || event.key === "ArrowUp");
    if (vertical || event.key === "Tab") {
      event.preventDefault();
      this.#step(event.key === "ArrowUp" || (event.key === "Tab" && event.shiftKey) ? -1 : 1);
      return true;
    }
    if (event.key === "Enter" || event.key === "Escape") {
      event.preventDefault();
      this.#walk = null;
      if (event.key === "Enter") this.#suggest();
      else this.#close();
      return true;
    }
    if (event.key === "Shift") return true;
    this.#walk = null;
    return false;
  }

  /** Tab: take the highlighted completion, then walk the same list in place. */
  #step(direction: 1 | -1): void {
    if (this.#walk === null) {
      if (this.#options.length === 0) return;
      // The first Tab takes the highlighted option, the first Shift+Tab the one before it.
      this.#walk = { base: this.text, options: this.#options, index: this.#active - (direction === 1 ? 1 : 0) };
    }
    const walk = this.#walk;
    const n = walk.options.length;
    walk.index = (((walk.index + direction) % n) + n) % n;
    const picked = walk.options[walk.index];
    if (picked === undefined) return;
    this.#ghost = "";
    this.#draw(apply(walk.base, picked), picked.start + picked.insert.length);
    this.#announce();
    // The list stays the walk's own, highlighted where it stands, so the next Tab steps on.
    this.#render(walk.options, walk.index);
    // A sole completion has nowhere to walk: the next Tab moves on (`gen` -> `genre:` -> values).
    if (n === 1) this.#walk = null;
  }

  /** Fill `picked` in. Mid-walk, the walk's options are offsets into the text before it. */
  #take(picked: Suggestion): void {
    const base = this.#walk?.base ?? this.text;
    this.#walk = null;
    this.#ghost = "";
    this.#draw(apply(base, picked), picked.start + picked.insert.length);
    this.#suggest();
    this.#announce();
  }

  #acceptGhost(then = ""): void {
    const text = this.text + this.#ghost + then;
    this.#ghost = "";
    this.#draw(text, text.length);
    this.#suggest();
    this.#announce();
  }

  #submit(): void {
    this.#onSubmit?.(parse(this.source, this.#schema), this.source);
  }

  #refresh(redraw: boolean): void {
    this.#suggest();
    if (redraw) this.#draw(this.text, this.#caret(), true);
    this.#announce();
  }

  #announce(): void {
    const source = this.source;
    if (source === this.#announced) return;
    this.#announced = source;
    this.#onQuery?.(parse(source, this.#schema), source);
  }

  /** The text and caret, as one comparable key. */
  #where(): string {
    return `${this.#caret()}:${this.text}`;
  }

  #focused(): boolean {
    return document.activeElement === this.editor;
  }

  #suggest(): void {
    this.#suggestedFor = this.#where();
    const wanted = this.#focused() && (this.#mode !== "none" || this.#ghostOn);
    const options = wanted
      ? suggest(this.text, this.#caret(), this.#schema, this.#vocabulary, {
          limit: this.#limit,
          ...(this.#fields !== undefined && { fields: this.#fields }),
        })
      : [];
    this.#render(options, 0);
  }

  #close(): void {
    this.#render([], 0);
  }

  #highlight(index: number): void {
    const n = this.#options.length;
    if (n === 0) return;
    this.#render(this.#options, ((index % n) + n) % n);
  }

  /** The preview the highlighted option makes, when it only extends what was typed at the end. */
  #ghostFor(option: Suggestion | undefined): string {
    if (!this.#ghostOn || this.#walk !== null || option?.kind !== "value" || !this.#focused()) return "";
    const text = this.text;
    const caret = this.#caret();
    // Nothing typed of the value (`format:`, `genre:drama, `) asks for nothing yet.
    if (caret !== text.length || option.start === option.end || typedValue(text.slice(option.start, caret)) === "") return "";
    const candidate = apply(text, option);
    return candidate.length > text.length && candidate.startsWith(text) ? candidate.slice(text.length) : "";
  }

  #render(options: readonly Suggestion[], active: number): void {
    this.#options = options;
    this.#active = active;
    const ghost = this.#ghostFor(options[active]);
    if (ghost !== this.#ghost) {
      this.#ghost = ghost;
      this.#paintGhost();
    }
    if (this.#mode !== "none") this.#renderList(options, active);
    this.#paintNotice();
  }

  #renderList(options: readonly Suggestion[], active: number): void {
    const list = this.#list;
    const c = this.#classes;
    const items = options.map((option, i) => {
      const item = element("li", c.option);
      item.id = `${list.id}-${i}`;
      item.role = "option";
      item.dataset["index"] = String(i);
      item.dataset["kind"] = option.kind;
      item.ariaSelected = String(i === active);
      const label = element("span", c.optionLabel);
      label.textContent = option.label;
      if (this.#mode === "strip") {
        item.append(label);
        item.title = option.detail;
      } else {
        const detail = element("span", c.optionDetail);
        detail.textContent = option.detail;
        item.append(label, detail);
      }
      return item;
    });
    list.replaceChildren(...items);
    list.hidden = items.length === 0;
    this.editor.ariaExpanded = String(items.length > 0);
    // The attribute carries a value, which toggleAttribute cannot set.
    // eslint-disable-next-line unicorn/prefer-toggle-attribute
    if (items.length > 0) this.editor.setAttribute("aria-activedescendant", `${list.id}-${active}`);
    else this.editor.removeAttribute("aria-activedescendant");
    if (this.#mode !== "strip") {
      return;
    }

    this.#counter.hidden = items.length < 2;
    this.#counter.textContent = `${active + 1}/${items.length}`;
    items[active]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  /**
   * The line under the bar: a correction on offer, else the diagnostic under the caret, else the
   * parser's summary (which a correction keeps as its tooltip). The strip, when it has
   * candidates, takes the line instead, as the Textual hint line does.
   */
  #paintNotice(): void {
    this.#correction = this.#correctionsOn ? this.#offer() : null;
    // In the strip, as on the Textual hint line, a correction comes before every field name.
    const stripShown = this.#mode === "strip" && this.#options.length > 0 && !this.#correctionFirst();
    if (!stripShown && this.#mode === "strip") {
      this.#strip.hidden = true;
      this.#counter.hidden = true;
    }
    const shown = this.diagnostics;
    const caret = this.#caret();
    const here = shown.find((d) => d.start <= caret && caret <= d.end);
    const notice = here === undefined ? noticeOf(shown) : describe(here);
    const correcting = this.#correction !== null && !stripShown;
    this.#paintCorrection(correcting ? this.#correction : null, notice);
    const text = !stripShown && !correcting && this.#noticesOn ? notice : "";
    if (this.#notice.textContent !== text) this.#notice.textContent = text;
    this.#notice.hidden = text === "";
  }

  /** The correction for the text, less any change in the clause still being typed. */
  #offer(): Correction | null {
    return correct(this.text, this.#schema, this.#vocabulary, this.#focused() ? this.#caret() : null, this.#rows);
  }

  #paintCorrection(correction: Correction | null, notice: string): void {
    this.#correctionLine.hidden = correction === null;
    if (correction === null) return;
    const c = this.#classes;
    // Shown without trailing spaces, which would read as a gap before the `?`; taken whole.
    const shown = rstrip(correction.text);
    const parts: Node[] = [];
    let at = 0;
    for (const [start, end] of correction.spans) {
      const stop = Math.min(end, shown.length);
      if (stop <= start) continue; // a deletion, or trailing space: nothing to mark
      parts.push(document.createTextNode(shown.slice(at, start)));
      const mark = element("mark", c.correctionChange);
      mark.textContent = shown.slice(start, stop);
      parts.push(mark);
      at = stop;
    }
    parts.push(document.createTextNode(shown.slice(at)));
    this.#correctionButton.replaceChildren(...parts);
    this.#correctionButton.title = notice === "" ? "Tab to take it" : `${notice} · Tab to take it`;
  }

  /**
   * Does the correction come before the completions, for Tab? When nothing is typed at the
   * caret, where the completions are every field name and say less than "did you mean".
   */
  #correctionFirst(): boolean {
    if (this.#correction === null) return false;
    const [start, end] = activeSpan(this.text, this.#caret());
    return this.#options.length === 0 || start === end;
  }

  #takeCorrection(): void {
    const correction = this.#correction;
    if (correction === null) return;
    this.set(correction.text);
    this.focus();
  }

  #paintGhost(): void {
    this.editor.querySelector(`.${CSS.escape(this.#classes.ghost)}`)?.remove();
    if (this.#ghost === "") return;
    // The tail is drawn by `::after` from an attribute, so it is never part of the text: not
    // in `textContent`, not selectable, and the caret cannot land inside it.
    const tail = element("span", this.#classes.ghost);
    tail.dataset["ghost"] = this.#ghost;
    tail.contentEditable = "false";
    tail.ariaHidden = "true";
    this.editor.append(tail);
  }

  /** `diagnostics` less what is still being typed at `caret`; nobody types in a bar without focus. */
  #settled(diagnostics: readonly Diagnostic[], text: string, caret: number): Diagnostic[] {
    return settled(diagnostics, this.#focused() ? caret : text.length + 1, text.length, text);
  }

  /** Redraw the text as pieces and put the caret back at `caret`. `typing` says the caret is
   * where someone is typing, so the clause there stays open. */
  #draw(text: string, caret: number, typing = false): void {
    const query = parse(text, this.#schema);
    // Marked by the same rule as the line under the bar, so the two never disagree: a key just
    // taken from the list (`genre:`) waits for its value in both.
    const marks = this.#draws.diagnostics ? this.#settled(query.diagnostics, text, caret) : [];
    const pieces = paint(text, this.#schema, { diagnostics: query.diagnostics, editing: typing ? caret : null, marks: marks.map((d) => [d.start, d.end] as const) });
    this.editor.replaceChildren(...pieces.map((piece) => this.#node(piece)));
    this.#paintGhost();
    if (this.#focused()) this.#place(caret);
  }

  #node(piece: Piece): Node {
    const c = this.#classes;
    if (piece.kind === "term") {
      const sign = piece.text.slice(0, piece.sign);
      const key = piece.text.slice(piece.sign, piece.key);
      if (!this.#draws.terms) {
        // Drawn as it would be while typed: the sign, the key (if keys are drawn), then the value.
        const fragment = document.createDocumentFragment();
        const at = piece.start + piece.sign;
        fragment.append(
          this.#node({ kind: "sign", text: sign, start: piece.start, end: at, marked: false }),
          this.#node({ kind: "key", text: key, start: at, end: piece.start + piece.key, marked: false }),
          piece.text.slice(piece.key),
        );
        return fragment;
      }
      const span = element("span", c.term);
      // An excluded clause: its sign sits inside the chip, which draws as excluded.
      if (sign !== "") {
        span.dataset["excluded"] = "";
        const signSpan = element("span", c.termSign);
        signSpan.textContent = sign;
        span.append(signSpan);
      }
      const keySpan = element("span", c.termKey);
      keySpan.textContent = key;
      const parts = piece.values.map((part) => {
        const el = element("span", part.kind === "value" ? c.value : c.separator);
        el.textContent = part.text;
        return el;
      });
      span.append(keySpan, ...parts);
      return span;
    }
    const h = this.#draws;
    const classOf: Record<Exclude<Piece["kind"], "term">, string | null> = {
      plain: null,
      key: h.keys ? c.key : null,
      free: h.freeText ? c.free : null,
      connective: h.connectives ? c.connective : null,
      group: h.grouping ? c.group : null,
      sign: h.grouping ? c.sign : null,
    };
    const className = [classOf[piece.kind], piece.marked ? c.mark : null].filter((x) => x !== null).join(" ");
    if (piece.text === "") return document.createTextNode("");
    if (className === "") return document.createTextNode(piece.text);
    const span = element("span", className);
    span.textContent = piece.text;
    return span;
  }

  /** The caret as a UTF-16 offset into the text, the unit the library's offsets are in. */
  #caret(): number {
    const selection = document.getSelection();
    if (selection === null || selection.rangeCount === 0) return this.text.length;
    const range = selection.getRangeAt(0);
    if (!this.editor.contains(range.endContainer)) return this.text.length;
    const before = document.createRange();
    before.selectNodeContents(this.editor);
    before.setEnd(range.endContainer, range.endOffset);
    return before.toString().length;
  }

  #place(caret: number): void {
    const selection = document.getSelection();
    if (selection === null) return;
    const walker = document.createTreeWalker(this.editor, NodeFilter.SHOW_TEXT);
    let left = caret;
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const length = node.textContent?.length ?? 0;
      if (left <= length) {
        selection.setBaseAndExtent(node, left, node, left);
        return;
      }
      left -= length;
    }
    selection.selectAllChildren(this.editor);
    selection.collapseToEnd();
  }

  // --- the public surface -----------------------------------------------------------------

  /** The text as typed, without any preview. */
  get text(): string {
    return this.editor.textContent;
  }

  /** The text plus the preview it is showing: what the results should show. */
  get source(): string {
    return this.text + this.#ghost;
  }

  /** {@link source}, parsed. */
  get query(): Query<Row> {
    return parse(this.source, this.#schema);
  }

  /** What the bar marks: the parse's diagnostics, less what is still being typed. */
  get diagnostics(): Diagnostic[] {
    const text = this.text;
    return this.#settled(parse(text, this.#schema).diagnostics, text, this.#caret());
  }

  /** The completions on offer (or being walked by Tab), and which is highlighted. */
  get options(): readonly Suggestion[] {
    return this.#options;
  }

  /** The values on offer. */
  get vocabulary(): Vocabulary {
    return this.#vocabulary;
  }

  /** Swap the values on offer (the rows changed) and start the offer over. */
  set vocabulary(vocab: Vocabulary) {
    this.#vocabulary = vocab;
    this.#walk = null;
    this.#suggest();
  }

  /** The rows "did you mean" counts its offer against; `null` when it does not. */
  get rows(): readonly Row[] | null {
    return this.#rows;
  }

  /** Swap the rows "did you mean" counts against (`null` to stop counting) and offer again. */
  set rows(rows: readonly Row[] | null) {
    this.#rows = rows;
    this.#suggest();
  }

  /** Replace the whole text, as a tab or a link would, and put the caret at `caret`. */
  set(text: string, caret = text.length): void {
    this.#walk = null;
    this.#ghost = "";
    this.#draw(text, caret);
    this.#suggest();
    this.#announce();
  }

  /** The value the query pins `field` to: which category tab is lit. */
  pinned(field: string, among?: Iterable<string>): string | undefined {
    return pinned(this.query, field, among);
  }

  /** Rewrite the query so it pins `field` to `value`, every other clause intact: what a
   * category tab does. `among` limits which clauses count as the tab being replaced. */
  pin(field: string, value: string, among?: Iterable<string>): void {
    this.set(`${withTerm(this.query, term(field, { values: [value] }), among === undefined ? {} : { among })} `);
  }

  /** Rewrite the query so nothing pins `field` (the "all" tab), other clauses intact. */
  unpin(field: string, among?: Iterable<string>): void {
    const rewritten = without(this.query, field, among === undefined ? {} : { among });
    this.set(rewritten === "" ? "" : `${rewritten} `);
  }

  /** Put the keyboard focus in the bar. */
  focus(): void {
    this.editor.focus();
  }

  /** Remove the bar's listeners and what it built in the host. */
  destroy(): void {
    this.#abort.abort();
    this.host.replaceChildren();
    this.host.classList.remove(this.#classes.root);
    delete this.host.dataset["completions"];
  }
}
