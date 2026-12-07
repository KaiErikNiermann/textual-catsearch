/** The example page: a media catalogue searched through the bar. */

import { Schema, enumField, flagField, numberField, outline, textField, toJson } from "../../src/index.ts";
import type { Query } from "../../src/index.ts";
import { SearchBar, highlighted } from "../../src/ui/index.ts";
import type { CompletionsMode, SearchBarOptions } from "../../src/ui/index.ts";
import { themeToggle } from "./theme.ts";
import "./styles/index.css";

interface Title {
  readonly name: string;
  readonly kind: "movie" | "tv" | "game";
  readonly year: number;
  readonly genres: readonly string[];
  readonly cast: readonly string[];
  readonly watched: boolean;
  readonly favourite: boolean;
}

function title(
  name: string,
  kind: Title["kind"],
  year: number,
  genres: readonly string[],
  cast: readonly string[] = [],
  flags: { readonly watched?: boolean; readonly favourite?: boolean } = {},
): Title {
  return { name, kind, year, genres, cast, watched: flags.watched ?? false, favourite: flags.favourite ?? false };
}

const TITLES: readonly Title[] = [
  title("Dune", "movie", 2021, ["sci-fi", "drama"], ["Timothée Chalamet", "Zendaya"], { watched: true }),
  title("Dune: Part Two", "movie", 2024, ["sci-fi", "drama"], ["Timothée Chalamet", "Zendaya", "Austin Butler"]),
  title("Arrival", "movie", 2016, ["sci-fi", "drama"], ["Amy Adams", "Jeremy Renner"], { watched: true, favourite: true }),
  title("Blade Runner 2049", "movie", 2017, ["sci-fi", "thriller"], ["Ryan Gosling", "Harrison Ford"], { watched: true }),
  title("Spirited Away", "movie", 2001, ["animation", "fantasy"], [], { watched: true, favourite: true }),
  title("Perfect Days", "movie", 2023, ["drama"], ["Kōji Yakusho"]),
  title("Past Lives", "movie", 2023, ["drama", "romance"], ["Greta Lee", "Teo Yoo"], { watched: true }),
  title("Amélie", "movie", 2001, ["comedy", "romance"], ["Audrey Tautou"], { watched: true }),
  title("Parasite", "movie", 2019, ["thriller", "drama"], ["Song Kang-ho"], { watched: true, favourite: true }),
  title("Everything Everywhere All at Once", "movie", 2022, ["sci-fi", "comedy"], ["Michelle Yeoh", "Ke Huy Quan"]),
  title("Severance", "tv", 2022, ["sci-fi", "thriller"], ["Adam Scott", "Britt Lower"], { watched: true, favourite: true }),
  title("Reacher", "tv", 2022, ["action", "crime"], ["Alan Ritchson"]),
  title("Andor", "tv", 2022, ["sci-fi", "drama"], ["Diego Luna"], { watched: true }),
  title("The Bear", "tv", 2022, ["comedy", "drama"], ["Jeremy Allen White", "Ayo Edebiri"]),
  title("Shōgun", "tv", 2024, ["drama", "history"], ["Hiroyuki Sanada", "Anna Sawai"], { watched: true }),
  title("Dark", "tv", 2017, ["sci-fi", "mystery"], ["Louis Hofmann"]),
  title("Fleabag", "tv", 2016, ["comedy", "drama"], ["Phoebe Waller-Bridge"], { watched: true, favourite: true }),
  title("Hades", "game", 2020, ["roguelike", "action"], [], { watched: true }),
  title("Outer Wilds", "game", 2019, ["sci-fi", "mystery"], [], { favourite: true }),
  title("Disco Elysium", "game", 2019, ["rpg", "mystery"], []),
  title("Celeste", "game", 2018, ["platformer"], [], { watched: true }),
  title("Elden Ring", "game", 2022, ["rpg", "action"], []),
];

const SCHEMA = new Schema<Title>(
  [
    textField({ name: "title", get: (t) => t.name, complete: false }),
    enumField({
      name: "kind",
      get: (t) => t.kind,
      choices: ["movie", "tv", "game"],
      normalize: (v) => (v === "film" ? "movie" : v),
      closed: true,
    }),
    numberField({ name: "year", get: (t) => t.year }),
    textField({ name: "genre", get: (t) => t.genres, aliases: ["tag"] }),
    textField({ name: "cast", get: (t) => t.cast, aliases: ["actor"] }),
    flagField({ name: "is", flags: { watched: (t) => t.watched, favourite: (t) => t.favourite } }),
  ],
  { bare: "title" },
);

function element(id: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(`#${id}`);
  if (found === null) throw new Error(`no #${id} in the page`);
  return found;
}

const results = element("results");
const count = element("count");
const inspect = element("inspect");
const tree = element("tree");
const treeJson = element("tree-json");

/** The syntax tree panel, drawn only while it is open: closed, it costs nothing per keystroke. */
const drawTree = (query: Query<Title>): void => {
  if (!(inspect instanceof HTMLDetailsElement) || !inspect.open) return;
  tree.textContent = outline(query.expr);
  treeJson.textContent = JSON.stringify(toJson(query.expr), undefined, 2);
};

/** The query last shown, for the syntax tree panel to draw when it opens. */
const latest: { query: Query<Title> | undefined } = { query: undefined };

/** A cell of a result row: its text, and the parts the query found marked when that is on. */
function cell(className: string, nodes: readonly (Node | string)[]): HTMLSpanElement {
  const span = document.createElement("span");
  span.className = className;
  span.append(...nodes);
  return span;
}

function show(query: Query<Title>): void {
  latest.query = query;
  drawTree(query);
  const kept = query.filter(TITLES);
  count.textContent = `${kept.length} of ${TITLES.length}`;
  const marks = new FormData(element("features") as HTMLFormElement).has("matches");
  const marked = (field: string, text: string): (Node | string)[] => (marks ? highlighted(text, query.highlights(field, text)) : [text]);
  results.replaceChildren(
    ...kept.map((t) => {
      const row = document.createElement("li");
      row.className = "result";
      // One cell per column, so every row's kind, year and genres start at the same edge. A
      // no-break space keeps each dot with the genre before it when the column wraps.
      const genres = t.genres.flatMap((g, i) => [...(i > 0 ? ["\u{A0}· "] : []), ...marked("genre", g)]);
      row.append(
        cell("result-name", marked("title", t.name)),
        cell("result-meta", [t.kind]),
        cell("result-meta result-year", [String(t.year)]),
        cell("result-meta", genres),
      );
      return row;
    }),
  );
}

inspect.addEventListener("toggle", () => {
  if (latest.query !== undefined) drawTree(latest.query);
});

const toggle = element("theme");
if (toggle instanceof HTMLButtonElement) themeToggle(toggle);

const host = element("search");
const features = element("features");
const VOCABULARY = SCHEMA.vocabulary(TITLES);
const COMPLETIONS: readonly CompletionsMode[] = ["dropdown", "strip", "none"];

/** The bar's options as the features panel has them. */
function chosen(value: string): SearchBarOptions<Title> {
  const form = new FormData(features as HTMLFormElement);
  const on = (name: string): boolean => form.has(name);
  const completions = COMPLETIONS.find((mode) => mode === form.get("completions")) ?? "dropdown";
  return {
    schema: SCHEMA,
    vocabulary: VOCABULARY,
    value,
    placeholder: "Search, or type a field…",
    completions,
    ghost: on("ghost"),
    notices: on("notices"),
    corrections: on("corrections"),
    // "Did you mean" checks its offer against the titles: of two values as near, the one that
    // finds something is offered, and one that would find nothing is not.
    ...(on("counted") && { rows: TITLES }),
    highlight: {
      keys: on("keys"),
      terms: on("terms"),
      connectives: on("connectives"),
      grouping: on("grouping"),
      freeText: on("freeText"),
      diagnostics: on("diagnostics"),
    },
    onQuery: show,
  };
}

/** The bar on the page; a feature switched builds it again around the same text. */
const current = { bar: new SearchBar(host, chosen("")) };

features.addEventListener("change", (event) => {
  // The rows can be swapped on the bar as it stands; every other feature builds it again.
  if (event.target instanceof HTMLInputElement && event.target.name === "counted") {
    current.bar.rows = event.target.checked ? TITLES : null;
    return;
  }
  const text = current.bar.text;
  current.bar.destroy();
  current.bar = new SearchBar(host, chosen(text));
});

for (const button of document.querySelectorAll<HTMLButtonElement>("[data-example]")) {
  button.addEventListener("click", () => {
    current.bar.focus();
    current.bar.set(button.dataset["example"] ?? "");
  });
}
