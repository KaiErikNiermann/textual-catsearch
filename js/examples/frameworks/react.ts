/** The React page: the same page as the Svelte one, the bar's text held in React state. */

import { createElement as h, useMemo, useState } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";

import { QueryPieces, SearchBar } from "../../src/react/index.ts";
import { EXAMPLES, SCHEMA, TITLES } from "../search-bar/catalog.ts";
import type { Title } from "../search-bar/catalog.ts";
import "./styles/index.css";

/** A checkbox in the options row. */
function option(name: string, label: string, checked: boolean, set: (on: boolean) => void): ReactElement {
  return h("label", { className: "feature" }, h("input", { type: "checkbox", name, checked, onChange: (event: { target: { checked: boolean } }) => { set(event.target.checked); } }), ` ${label}`);
}

const code = (text: string): ReactElement => h("code", null, text);
const lede = h("p", { className: "lede" }, "The search bar holding its text in React state (", code("value"), " and ", code("onChange"), "), and saved queries drawn by ", code("QueryPieces"), ".");
const intro = h("header", { className: "intro" }, h("h1", { className: "title" }, "catsearch/react"), lede);

function App(): ReactElement {
  const vocabulary = useMemo(() => SCHEMA.vocabulary(TITLES), []);
  const [text, setText] = useState("");
  const [mounted, setMounted] = useState(true);
  const [ghost, setGhost] = useState(false);
  const [shown, setShown] = useState<readonly Title[]>(TITLES);
  return h(
    "main",
    { className: "page" },
    intro,
    h("div", { className: "feature-options", role: "group", "aria-label": "Bar" }, option("mounted", "Mounted", mounted, setMounted), option("ghost", "Preview", ghost, setGhost)),
    mounted &&
      h(
        "div",
        { id: "search" },
        h(SearchBar<Title>, { schema: SCHEMA, vocabulary, ghost, placeholder: "Search, or type a field…", value: text, onChange: setText, onQuery: (query) => { setShown(query.filter(TITLES)); } }),
      ),
    h("label", { className: "echo" }, "Value ", h("input", { id: "value", className: "echo-input", value: text, onChange: (event: { target: { value: string } }) => { setText(event.target.value); } })),
    h("div", { className: "status" }, h("output", { id: "count", className: "count" }, `${shown.length} of ${TITLES.length}`)),
    h(
      "div",
      { className: "examples", "aria-label": "Example queries" },
      ...EXAMPLES.map((example) => h("button", { key: example, type: "button", className: "example", "data-example": example, onClick: () => { setText(example); } }, h(QueryPieces<Title>, { text: example, schema: SCHEMA }))),
    ),
    h(
      "ol",
      { id: "results", className: "results" },
      ...shown.map((title) =>
        h(
          "li",
          { key: title.name, className: "result" },
          h("span", { className: "result-name" }, title.name),
          h("span", { className: "result-meta" }, title.kind),
          h("span", { className: "result-meta result-year" }, String(title.year)),
          h("span", { className: "result-meta" }, title.genres.join(" · ")),
        ),
      ),
    ),
  );
}

const target = document.querySelector("#app");
if (target === null) throw new Error("no #app in the page");
createRoot(target).render(h(App));
