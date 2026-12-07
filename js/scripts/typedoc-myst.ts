/**
 * A TypeDoc plugin that makes typedoc-plugin-markdown's links resolve under MyST (Sphinx).
 *
 * The markdown plugin names a member's anchor after its qualified name (`SearchBar.options` is
 * `#searchbaroptions`) and numbers repeats in the order it visits reflections, while MyST names a
 * heading's anchor after its text (`options`) in document order; the two agree only by chance. So
 * the plugin writes its own anchor on each heading (`useCustomAnchors`, `### Name {#id}`), and
 * this turns each into an explicit MyST target, `(ts-<page>-<id>)=`, and every link into a link to
 * that target. Targets are Sphinx labels, global to the site, hence the page in the name.
 *
 * Two smaller fixes to the pages on the way: the headings that only label a part of an entry
 * (`Returns`, `Parameters`, `Get Signature`) become bold text, so the page's contents list holds
 * the sections, exports and members and not some 400 labels; and a parameter with no default
 * shows an empty cell rather than `undefined` (no parameter in `src/` defaults to `undefined`).
 *
 * It also fails the run on an export with no `@group` tag naming one of `groupOrder`'s sections,
 * which would otherwise land quietly under a kind heading ("Functions") at the end of the page, and
 * on one whose comment is only that tag, which TypeDoc's `notDocumented` takes as documented.
 */

import path from "node:path";
import { Converter } from "typedoc";
import type { Context, DeclarationReflection, ReflectionGroup } from "typedoc";
import { MarkdownPageEvent } from "typedoc-plugin-markdown";
import type { MarkdownApplication } from "typedoc-plugin-markdown";

// `### Name {#id}`, as `customAnchorsFormat: "curlyBrace"` writes a heading.
const HEADING = /^(#{1,6} .*?) \{#([\w-]+)\}$/gmu;
// `](#id)` within the page, `](../catsearch.md#id)` to another one.
const LINK = /\]\(([\w./-]*)#([\w-]+)\)/gu;

/** The label prefix of a page: `catsearch/ui.md` is `ts-catsearch-ui`. */
function pageKey(url: string): string {
  return `ts-${url.replace(/\.md$/u, "").replaceAll("/", "-").toLowerCase()}`;
}

// `#### Returns`: a heading that labels part of an entry and has none under it. The kind headings
// that hold a class's members (`Methods`, `Accessors`) stay, or the members' h5 would follow an h3.
// Properties are a table (`*PropertiesFormat: "table"`), so their heading has none under it.
const LABEL =
  /^#{4,6} (Returns|Parameters|Type Parameters|Type Declaration|Properties|Extends|Constructors?|(?:Get|Set|Call|Index) Signature)$/gmu;
// A parameter table's header row.
const DEFAULTS_HEADER = /^\| Parameter \|.*\| Default value \|$/u;

/** Each heading anchor an explicit target, and links pointed at them. */
function withTargets(contents: string, url: string): string {
  const here = pageKey(url);
  return contents
    .replaceAll(HEADING, (_, heading: string, id: string) => `(${here}-${id})=\n${heading}`)
    .replaceAll(LINK, (_, file: string, id: string) => {
      const page = file === "" ? here : pageKey(path.posix.join(path.posix.dirname(url), file));
      return `](#${page}-${id})`;
    });
}

/** An empty default cell in place of `undefined`, in the rows of each parameter table. */
function blankDefaults(contents: string): string {
  let inTable = false;
  return contents
    .split("\n")
    .map((line) => {
      inTable = DEFAULTS_HEADER.test(line) || (inTable && line.startsWith("|"));
      return inTable && line.endsWith("| `undefined` |") ? `${line.slice(0, -"`undefined` |".length)}|` : line;
    })
    .join("\n");
}

/** The page's Markdown as MyST reads it: see the module comment. */
export function forMyst(contents: string, url: string): string {
  return blankDefaults(withTargets(contents, url).replaceAll(LABEL, "**$1**"));
}

/** Does the export, or its first signature, have a comment with text beyond its tags? */
function described(reflection: DeclarationReflection): boolean {
  const comment = reflection.comment ?? reflection.signatures?.[0]?.comment;
  return comment?.summary.some((part) => part.text.trim() !== "") ?? false;
}

/** Every export in `group` of `module` is described, and the group is a section `groupOrder` names. */
function checkGroup(app: MarkdownApplication, module: string, group: ReflectionGroup, sections: ReadonlySet<string>): void {
  // A name another entry point documents too (catsearch/svelte's props types are
  // catsearch/react's): TypeDoc links it to that description, and sorts it under "References".
  if (group.children.every((child) => child.isReference())) return;
  for (const child of group.children) {
    if (child.isDeclaration() && !described(child)) app.logger.error(`${module}: ${child.name} has no description`);
  }
  if (sections.has(group.title)) return;
  const names = group.children.map((child) => child.name).join(", ");
  app.logger.error(`${module}: ${names} in no section of groupOrder; tag with @group (got "${group.title}")`);
}

/** Every export of every module is described and sits in a section `groupOrder` names. */
function checkGroups(app: MarkdownApplication, context: Context): void {
  const sections = new Set(app.options.getValue("groupOrder"));
  const modules = context.project.children ?? [];
  for (const module of modules) {
    const groups = module.groups ?? [];
    for (const group of groups) checkGroup(app, module.name, group, sections);
  }
}

export function load(app: MarkdownApplication): void {
  // After TypeDoc's GroupPlugin (-100) has sorted the exports into groups.
  app.converter.on(Converter.EVENT_RESOLVE_END, (context) => {
    checkGroups(app, context);
  }, -200);
  app.renderer.on(MarkdownPageEvent.END, (page) => {
    page.contents = forMyst(page.contents, page.url);
  });
}
