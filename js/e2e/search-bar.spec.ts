/**
 * The example search bar (catsearch/ui with the page's features panel) does what its page says: field keys drawn as code chips, a key and its
 * completed value drawn as one chip, a dropdown that narrows as you type, Tab to take and walk on
 * a keyboard, a tap to take on a phone, and results that follow the query. Every assertion is
 * web-first (it retries), so nothing waits on a timer.
 */

import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

const TOTAL = 22;

function bar(page: Page): Locator {
  return page.getByRole("combobox", { name: "Search" });
}

function options(page: Page): Locator {
  return page.getByRole("listbox", { name: "Completions" }).getByRole("option");
}

/** The labels on offer, in order: each option's first span. */
function labels(page: Page): Locator {
  return options(page).locator(".cs-option-label");
}

function toggle(page: Page): Locator {
  return page.getByRole("button", { name: /Switch to (light|dark) theme/u });
}

function backgroundOf(el: Element): string {
  return getComputedStyle(el).backgroundColor;
}

async function background(page: Page): Promise<string> {
  return page.locator("body").evaluate((el) => getComputedStyle(el).backgroundColor);
}

async function typeQuery(page: Page, text: string): Promise<void> {
  await bar(page).click();
  await page.keyboard.type(text);
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#count")).toHaveText(`${TOTAL} of ${TOTAL}`);
});

test.describe("everywhere", () => {
  test("draws a known field key as a monospace code chip and leaves the rest as text", async ({ page }) => {
    await typeQuery(page, "kind:movie nope:x dune");
    await expect(bar(page)).toHaveText("kind:movie nope:x dune");
    const chips = bar(page).locator(".cs-term-key");
    await expect(chips).toHaveText(["kind:"]);
    await expect(chips.first()).toHaveCSS("font-family", /mono/iu);
    // The key's value is complete, so key and value share one chip with its own background.
    const terms = bar(page).locator(".cs-term");
    await expect(terms).toHaveText(["kind:movie"]);
    const chipBackground = await terms.first().evaluate((el) => getComputedStyle(el).backgroundColor);
    const barBackground = await bar(page).evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(chipBackground).not.toBe(barBackground);
    await expect(page.locator(".cs-notice")).toHaveText("nope: not a field — searched as text");
  });

  test("names a closed field's choices for a value outside them, and marks the value", async ({ page }) => {
    await typeQuery(page, "kind:anime dune");
    await expect(page.locator(".cs-notice")).toHaveText("anime: not one of movie, tv, game");
    await expect(bar(page).locator(".cs-mark")).toHaveText(["anime"]);
    await bar(page).press("ControlOrMeta+a");
    await page.keyboard.type("kind:film dune");
    await expect(page.locator(".cs-notice")).toBeHidden();
  });

  test("draws keys reached through a path, negated keys and the OR operator", async ({ page }) => {
    await typeQuery(page, "(kind:tv OR -genre:drama)");
    await expect(bar(page).locator(".cs-term-key, .cs-key")).toHaveText(["kind:", "genre:"]);
    await expect(bar(page).locator(".cs-connective")).toHaveText(["OR"]);
  });

  test("draws an excluded clause as one chip, its sign inside; a sign before a bracket stays apart", async ({ page }) => {
    await typeQuery(page, "-is:watched !genre:drama -(kind:tv) ");
    const excluded = bar(page).locator(".cs-term[data-excluded]");
    await expect(excluded).toHaveText(["-is:watched", "!genre:drama"]);
    await expect(excluded.locator(".cs-term-sign")).toHaveText(["-", "!"]);
    await expect(bar(page).locator(".cs-term:not([data-excluded])")).toHaveText(["kind:tv"]);
    await expect(bar(page).locator(".cs-sign")).toHaveText(["-"]);
    expect(await excluded.first().evaluate(backgroundOf)).not.toBe(await bar(page).locator(".cs-term:not([data-excluded])").evaluate(backgroundOf));
  });

  test("the dropdown hangs right under the field, and under the line below it when that says something", async ({ page }) => {
    const gap = async (): Promise<number> => {
      const field = await bar(page).boundingBox();
      const list = await page.getByRole("listbox", { name: "Completions" }).boundingBox();
      return (list?.y ?? 0) - ((field?.y ?? 0) + (field?.height ?? 0));
    };
    const line = page.locator(".cs-chin");
    await typeQuery(page, "genre:");
    await expect(options(page).first()).toBeVisible();
    await expect(page.locator(".cs-notice")).toBeHidden();
    // Nothing to say: the list covers the empty line rather than leaving a hole above itself.
    expect(await gap()).toBeLessThan(8);
    await bar(page).press("ControlOrMeta+a");
    await page.keyboard.type("year:abc kind:");
    await expect(page.locator(".cs-notice")).toHaveText("year:abc: not a number");
    await expect(options(page).first()).toBeVisible();
    const lineBox = await line.boundingBox();
    const list = await page.getByRole("listbox", { name: "Completions" }).boundingBox();
    expect(list?.y ?? 0).toBeGreaterThanOrEqual((lineBox?.y ?? 0) + (lineBox?.height ?? 0));
  });

  test("centres the text of every chip and of the field on its capitals, where the engine can", async ({ page }) => {
    // An engine without trimming draws each on its line box, a pixel or so low: nothing to check.
    const trims = await page.evaluate(() => CSS.supports("text-box: trim-both cap alphabetic"));
    await typeQuery(page, "genre:sci-fi -is:watched kind:");
    // How far the capitals' middle sits from the box's middle: the text's line rect is the
    // font's content area, placed by its ascent; the cap height comes from the font itself.
    const offsets = await page.evaluate((trimmed) => {
      if (!trimmed) return [];
      const context = document.createElement("canvas").getContext("2d");
      if (context === null) return [];
      const offset = (box: Element, text: Element): number => {
        const style = getComputedStyle(text);
        context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        const m = context.measureText("H");
        const range = document.createRange();
        range.selectNodeContents(text);
        const line = range.getBoundingClientRect();
        const baseline = line.top + m.fontBoundingBoxAscent + (line.height - m.fontBoundingBoxAscent - m.fontBoundingBoxDescent) / 2;
        // Borders are even, so the border box's middle is the padding box's.
        const outer = box.getBoundingClientRect();
        return baseline - m.actualBoundingBoxAscent / 2 - (outer.top + outer.bottom) / 2;
      };
      const editor = document.querySelector(".cs-editor");
      const chips = [...document.querySelectorAll(".cs-term, .cs-key")];
      const first = chips[0];
      // A term's value is in the body font, which its trim follows; a key chip is all key.
      return [
        ...chips.map((chip) => offset(chip, chip.querySelector(".cs-value") ?? chip)),
        ...(editor === null || first === undefined ? [] : [offset(editor, first.querySelector(".cs-value") ?? first)]),
      ];
    }, trims);
    expect(offsets).toHaveLength(trims ? 4 : 0);
    for (const o of offsets) expect(Math.abs(o)).toBeLessThan(0.75);
  });

  test("attaches a value to its key once the clause is done, as one chip", async ({ page }) => {
    await typeQuery(page, "kind:mov");
    // Still being typed: the key is a chip, the value plain text after it.
    await expect(bar(page).locator(".cs-key")).toHaveText(["kind:"]);
    await expect(bar(page).locator(".cs-term")).toHaveCount(0);
    await page.keyboard.type("ie ");
    await expect(bar(page).locator(".cs-term")).toHaveText(["kind:movie"]);
    await expect(bar(page).locator(".cs-term .cs-term-key")).toHaveText(["kind:"]);
    // The caret stays after the space, so typing goes on outside the chip.
    await page.keyboard.type("dune");
    await expect(bar(page)).toHaveText("kind:movie dune");
    await expect(bar(page).locator(".cs-term")).toHaveText(["kind:movie"]);
  });

  test("keeps a value the parser rejects apart from its key", async ({ page }) => {
    await typeQuery(page, "year:abc ");
    await expect(bar(page).locator(".cs-key")).toHaveText(["year:"]);
    await expect(bar(page).locator(".cs-term")).toHaveCount(0);
  });

  test("attaches values inside groups, leaving the brackets and OR outside", async ({ page }) => {
    await typeQuery(page, "(kind:tv OR kind:game) ");
    await expect(bar(page).locator(".cs-term")).toHaveText(["kind:tv", "kind:game"]);
    await expect(bar(page).locator(".cs-connective")).toHaveText(["OR"]);
    await expect(bar(page)).toHaveText("(kind:tv OR kind:game) ");
  });

  test("leaving the bar attaches the clause last typed", async ({ page }) => {
    await typeQuery(page, "genre:drama");
    await expect(bar(page).locator(".cs-term")).toHaveCount(0);
    await page.locator(".title").click();
    await expect(bar(page).locator(".cs-term")).toHaveText(["genre:drama"]);
  });

  test("narrows the dropdown as you type", async ({ page }) => {
    await typeQuery(page, "k");
    await expect(labels(page)).toHaveText(["kind:"]);
    await page.keyboard.type("ind:");
    // Most used first: 10 movies, 7 shows, 5 games.
    await expect(labels(page)).toHaveText(["movie", "tv", "game"]);
    await page.keyboard.type("g");
    await expect(labels(page)).toHaveText(["game"]);
    await page.keyboard.type("zz");
    await expect(options(page)).toHaveCount(0);
    await expect(page.getByRole("listbox", { name: "Completions" })).toBeHidden();
  });

  test("marks where each result matched the words searched for, until switched off", async ({ page }) => {
    await typeQuery(page, "genre:myst out");
    await expect(page.locator(".result-name")).toHaveText(["Outer Wilds"]);
    await expect(page.locator(".result .cs-match")).toHaveText(["Out", "myst"]);
    await page.getByText("Features").click();
    await page.getByLabel("Matches").uncheck();
    await expect(page.locator(".result-name")).toHaveText(["Outer Wilds"]);
    await expect(page.locator(".result .cs-match")).toHaveCount(0);
  });

  test("the syntax tree panel starts closed, and open, follows the query", async ({ page }) => {
    const outline = page.getByLabel("Syntax tree outline");
    await expect(outline).toBeHidden();
    await typeQuery(page, "-kind:game");
    await page.getByText("Syntax tree").click();
    await expect(outline).toHaveText('and\n└─ term kind "game" negated');
    await page.keyboard.press("End");
    await bar(page).click();
    await page.keyboard.type(" year:>2020");
    await expect(outline).toHaveText('and\n├─ term kind "game" negated\n└─ term year ">2020" [2021, ∞)');
    await page.getByText("As JSON").click();
    await expect(page.getByLabel("Syntax tree as JSON")).toContainText('"field": "year"');
  });

  test("filters the results as you type", async ({ page }) => {
    await typeQuery(page, "kind:game");
    await expect(page.locator("#count")).toHaveText(`5 of ${TOTAL}`);
    await expect(page.locator(".result")).toHaveCount(5);
    await page.keyboard.type(" year:>2019");
    await expect(page.locator(".result-name")).toHaveText(["Hades", "Elden Ring"]);
  });

  test("an example query fills the bar and runs", async ({ page }) => {
    await page.getByRole("button", { name: "genre:sci-fi -is:watched" }).click();
    await expect(bar(page)).toHaveText("genre:sci-fi -is:watched");
    await expect(page.locator(".result-name")).toHaveText(["Dune: Part Two", "Everything Everywhere All at Once", "Dark", "Outer Wilds"]);
  });

  test("a pasted line break becomes a space", async ({ page }) => {
    await bar(page).click();
    // Firefox empties a script-built DataTransfer, so the event carries its data directly:
    // what is under test is the bar's handling of a paste, not the engine's clipboard.
    await bar(page).evaluate((el) => {
      const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: { getData: () => "kind:tv\ndark" } });
      el.dispatchEvent(event);
    });
    await expect(bar(page)).toHaveText("kind:tv dark");
    await expect(page.locator(".result-name")).toHaveText(["Dark"]);
  });

  test("the page never scrolls sideways, and the dropdown stays on screen", async ({ page }) => {
    await typeQuery(page, "cast:");
    await expect(options(page).first()).toBeVisible();
    const width = page.viewportSize()?.width ?? 0;
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const box = await page.getByRole("listbox", { name: "Completions" }).boundingBox();
    expect(box).not.toBeNull();
    expect((box?.x ?? -1) >= 0 && (box?.x ?? 0) + (box?.width ?? 0) <= width).toBe(true);
  });
  test("draws a comma list as one chip, the space after a comma included", async ({ page }) => {
    await typeQuery(page, 'genre:drama, comedy cast:"Zendaya", "Amy Adams" ');
    await expect(bar(page).locator(".cs-term")).toHaveText(["genre:drama, comedy", 'cast:"Zendaya", "Amy Adams"']);
    await expect(bar(page).locator(".cs-term").first().locator(".cs-value")).toHaveText(["drama", "comedy"]);
    await expect(page.locator(".result-name")).toHaveText(["Dune", "Dune: Part Two", "Arrival"]);
  });

  test("an all-of list offers the next value after +, draws one chip, and needs every value", async ({ page }) => {
    await typeQuery(page, "genre:drama+");
    // The genres on offer, less the one the list already holds.
    await expect(labels(page).first()).toBeVisible();
    await expect(labels(page).filter({ hasText: /^drama$/u })).toHaveCount(0);
    await page.keyboard.type("comedy ");
    await expect(bar(page).locator(".cs-term")).toHaveText(["genre:drama+comedy"]);
    await expect(bar(page).locator(".cs-term .cs-value")).toHaveText(["drama", "comedy"]);
    await expect(page.locator(".result-name")).toHaveText(["The Bear", "Fleabag"]);
  });

  test("a list still being typed is not flagged, and an empty item in one is named", async ({ page }) => {
    await typeQuery(page, "genre:drama, ");
    // Waiting for its next value: nothing marked, nothing said.
    await expect(bar(page).locator(".cs-mark")).toHaveCount(0);
    await expect(page.locator(".cs-notice")).toBeHidden();
    await page.keyboard.type("comedy,, thriller ");
    await expect(bar(page).locator(".cs-term")).toHaveCount(0);
    await expect(bar(page).locator(".cs-mark").first()).toBeVisible();
    await expect(page.locator(".cs-notice")).toContainText("an empty item in the list — left out");
  });

  test("offers a correction for a mistyped key and value, and a click takes it", async ({ page }) => {
    await typeQuery(page, "gnere:dramma ");
    const offer = page.locator(".cs-correction");
    await expect(offer).toBeVisible();
    await expect(offer.getByRole("button")).toHaveText("genre:drama");
    await expect(offer.locator(".cs-correction-change")).toHaveText(["genre", "drama"]);
    await offer.getByRole("button").click();
    await expect(bar(page)).toHaveText("genre:drama ");
    await expect(bar(page)).toBeFocused();
    await expect(offer).toBeHidden();
    await expect(bar(page).locator(".cs-term")).toHaveText(["genre:drama"]);
  });

  test("leaves the clause being typed alone, and offers nothing for what is right", async ({ page }) => {
    await typeQuery(page, "genre:dram");
    // A prefix of drama, at the caret: nothing to correct.
    await expect(page.locator(".cs-correction")).toBeHidden();
    await page.keyboard.type("a kind:tv OR ");
    await expect(page.locator(".cs-correction")).toBeHidden();
  });

  test("counted against the rows, a value that would find nothing is not offered; the key still is", async ({ page }) => {
    // Drama is no game's genre in the example, so `dramma` is left as typed.
    await page.getByText("Features").click(); // before typing: the open completions cover it
    await typeQuery(page, "kind:game gnere:dramma ");
    const offer = page.locator(".cs-correction");
    await expect(offer.getByRole("button")).toHaveText("kind:game genre:dramma");
    await expect(offer.locator(".cs-correction-change")).toHaveText(["genre"]);
    await bar(page).blur();
    await page.getByLabel("Counted against rows").uncheck();
    await expect(offer.getByRole("button")).toHaveText("kind:game genre:drama");
    await expect(offer.locator(".cs-correction-change")).toHaveText(["genre", "drama"]);
  });

  test("a switched-off did-you-mean offers nothing", async ({ page }) => {
    await page.getByText("Features").click();
    await page.getByLabel("Did you mean").uncheck();
    await typeQuery(page, "gnere:dramma ");
    await expect(page.locator(".cs-correction")).toBeHidden();
    await expect(page.locator(".cs-notice")).toContainText("gnere: not a field");
  });

  test("underlines what the parser found fault with once it is typed, and names it", async ({ page }) => {
    await typeQuery(page, "kind:");
    // An empty value at the caret is still being typed: not marked, not named.
    await expect(bar(page).locator(".cs-mark")).toHaveCount(0);
    await expect(page.locator(".cs-notice")).toBeHidden();
    await page.keyboard.type(" nope:x dune");
    await expect(bar(page).locator(".cs-mark")).toHaveText(["kind:", "nope"]);
    await expect(page.locator(".cs-notice")).toContainText("nope: not a field — searched as text");
  });

  test("a switched-off feature stops being drawn, and the text survives the switch", async ({ page }) => {
    // The panel first: once typing, the dropdown may cover it.
    await page.getByText("Features").click();
    await typeQuery(page, "kind:tv OR kind:game ");
    await page.getByLabel("Terms").uncheck();
    await expect(bar(page)).toHaveText("kind:tv OR kind:game ");
    await expect(bar(page).locator(".cs-term")).toHaveCount(0);
    await expect(bar(page).locator(".cs-key")).toHaveText(["kind:", "kind:"]);
    await page.getByLabel("Connectives").uncheck();
    await expect(bar(page).locator(".cs-connective")).toHaveCount(0);
  });
});

test.describe("the theme toggle", () => {
  test("follows the system until a theme is picked", async ({ page }) => {
    await expect(page.locator("html")).not.toHaveAttribute("data-theme");
    await expect(toggle(page)).toHaveAccessibleName("Switch to dark theme");
    const light = await background(page);
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(toggle(page)).toHaveAccessibleName("Switch to light theme");
    await expect.poll(() => background(page)).not.toBe(light);
  });

  test("switches, flips its own glyph and name, and is remembered", async ({ page }) => {
    const light = await background(page);
    await toggle(page).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(toggle(page)).toHaveAccessibleName("Switch to light theme");
    await expect(toggle(page)).toHaveAttribute("title", "Switch to light theme");
    await expect.poll(() => background(page)).not.toBe(light);
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await toggle(page).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await expect.poll(() => background(page)).toBe(light);
  });

  test("a pick outranks the system", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await toggle(page).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await page.reload();
    await expect(toggle(page)).toHaveAccessibleName("Switch to dark theme");
  });

  test("a remembered theme applies before the page's scripts load, so nothing flashes", async ({ page }) => {
    await toggle(page).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    // With the module blocked, only the inline script in <head> can have set it.
    await page.route("**/assets/*.js", (route) => route.abort());
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  });

  test("sits beside the title without touching it, at any width", async ({ page }) => {
    const title = await page.getByRole("heading", { name: "Search the catalogue" }).boundingBox();
    const button = await toggle(page).boundingBox();
    expect(title !== null && button !== null).toBe(true);
    if (title === null || button === null) return;
    expect(title.x + title.width).toBeLessThanOrEqual(button.x);
    expect(button.x + button.width).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);
  });
});

// Desktop projects only (see playwright.config.ts): phones have no Tab key.
test.describe("with a keyboard", { tag: "@keyboard" }, () => {
  test("a key taken from the list waits for its value: neither marked nor named", async ({ page }) => {
    await typeQuery(page, "genr");
    await page.keyboard.press("Enter");
    await expect(bar(page)).toHaveText("genre:");
    await expect(labels(page).first()).toHaveText("drama");
    await expect(bar(page).locator(".cs-mark")).toHaveCount(0);
    await expect(page.locator(".cs-notice")).toBeHidden();
    // Left empty, it is a slip: marked and named, together.
    await page.locator(".title").click();
    await expect(bar(page).locator(".cs-mark")).toHaveText(["genre:"]);
    await expect(page.locator(".cs-notice")).toContainText("nothing to match on");
  });

  test("Tab takes the highlighted completion, Tab again walks, Shift+Tab walks back", async ({ page }) => {
    await typeQuery(page, "kind:");
    await expect(labels(page)).toHaveText(["movie", "tv", "game"]);
    await page.keyboard.press("Tab");
    await expect(bar(page)).toHaveText("kind:movie");
    // A taken value is complete: it attaches at once, with no space typed.
    await expect(bar(page).locator(".cs-term")).toHaveText(["kind:movie"]);
    await page.keyboard.press("Tab");
    await expect(bar(page)).toHaveText("kind:tv");
    await expect(options(page).nth(1)).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Shift+Tab");
    await expect(bar(page)).toHaveText("kind:movie");
    // Typing ends the walk, with the caret after what was filled in.
    await page.keyboard.type(" dune");
    await expect(bar(page)).toHaveText("kind:movie dune");
    await expect(page.locator(".result-name")).toHaveText(["Dune", "Dune: Part Two"]);
  });

  test("the arrows move the highlight, Enter takes it, Escape closes", async ({ page }) => {
    await typeQuery(page, "kind:");
    await page.keyboard.press("ArrowDown");
    await expect(options(page).nth(1)).toHaveAttribute("aria-selected", "true");
    await expect(bar(page)).toHaveAttribute("aria-activedescendant", /-dropdown-1$/u);
    await page.keyboard.press("Enter");
    await expect(bar(page)).toHaveText("kind:tv");
    await page.keyboard.type(" ");
    await expect(options(page).first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("listbox", { name: "Completions" })).toBeHidden();
    await expect(bar(page)).toHaveAttribute("aria-expanded", "false");
  });

  test("each member of a list completes against its field, spaces and all", async ({ page }) => {
    await typeQuery(page, "genre:dra + comedy ");
    await expect(bar(page).locator(".cs-term")).toHaveText(["genre:dra + comedy"]);
    // Back into the first member, after `dra`.
    for (let i = 0; i < "+ comedy ".length + 1; i++) await page.keyboard.press("ArrowLeft");
    await expect(labels(page)).toHaveText(["drama"]);
    await page.keyboard.press("Tab");
    await expect(bar(page)).toHaveText("genre:drama + comedy ");
    await expect(page.locator(".result-name")).toHaveText(["The Bear", "Fleabag"]);
  });

  test("with nothing typed at the caret, Tab takes the correction before every field name", async ({ page }) => {
    await typeQuery(page, "gnere:drama ");
    await expect(options(page).first()).toBeVisible(); // the field names are on offer
    await page.keyboard.press("Tab");
    await expect(bar(page)).toHaveText("genre:drama ");
    // Something typed: completing it comes first again.
    await page.keyboard.type("ki");
    await page.keyboard.press("Tab");
    await expect(bar(page)).toHaveText("genre:drama kind:");
  });

  test("in the strip, a correction takes the line before every field name", async ({ page }) => {
    await page.getByText("Features").click();
    await page.getByLabel("Strip").check();
    await typeQuery(page, "gnere:drama ");
    await expect(page.locator(".cs-correction").getByRole("button")).toHaveText("genre:drama");
    await expect(page.getByRole("listbox", { name: "Completions" })).toBeHidden();
    await page.keyboard.press("Tab");
    await expect(bar(page)).toHaveText("genre:drama ");
  });

  test("Tab takes a correction when there is nothing to complete", async ({ page }) => {
    await typeQuery(page, "cast:O.Connor ");
    await page.keyboard.press("Escape");
    await expect(page.locator(".cs-correction").getByRole("button")).toHaveText('cast:"O.Connor"');
    await page.keyboard.press("Tab");
    await expect(bar(page)).toHaveText('cast:"O.Connor" ');
    await expect(bar(page)).toBeFocused();
  });

  test("keeps the caret in place when the bar redraws its chips", async ({ page }) => {
    await typeQuery(page, "dune");
    await page.keyboard.press("Home");
    await page.keyboard.type("kind:movie ");
    await expect(bar(page)).toHaveText("kind:movie dune");
    await expect(bar(page).locator(".cs-term")).toHaveText(["kind:movie"]);
  });

  test("Enter with nothing on offer adds no line", async ({ page }) => {
    await typeQuery(page, "zzz");
    await expect(options(page)).toHaveCount(0);
    await page.keyboard.press("Enter");
    await expect(bar(page)).toHaveText("zzz");
    expect(await bar(page).evaluate((el) => el.querySelectorAll("br, div").length)).toBe(0);
  });
  test("the strip walks with Tab and counts where it is", async ({ page }) => {
    await page.getByText("Features").click();
    await page.getByLabel("Strip").check();
    await typeQuery(page, "kind:");
    const strip = page.getByRole("listbox", { name: "Completions" });
    await expect(strip).toHaveAttribute("aria-orientation", "horizontal");
    await expect(strip.getByRole("option")).toHaveText(["movie", "tv", "game"]);
    await expect(page.locator(".cs-counter")).toHaveText("1/3");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(bar(page)).toHaveText("kind:tv");
    await expect(page.locator(".cs-counter")).toHaveText("2/3");
    // Enter in the strip submits; it never takes an option.
    await page.keyboard.press("Enter");
    await expect(bar(page)).toHaveText("kind:tv");
  });

  test("End with the preview shown keeps the caret in the text, so typing goes on", async ({ page }) => {
    await page.getByText("Features").click();
    await page.getByLabel("Preview").check();
    await typeQuery(page, "is:wa");
    await expect(bar(page).locator(".cs-ghost")).toHaveAttribute("data-ghost", "tched");
    // Firefox put the caret inside the preview's uneditable tail, and what was typed was lost.
    await page.keyboard.press("End");
    await page.keyboard.type("t");
    await expect(bar(page)).toHaveText("is:wat");
    await expect(bar(page).locator(".cs-ghost")).toHaveAttribute("data-ghost", "ched");
  });

  test("the preview shows the rest of the value, filters by it, and a space takes it", async ({ page }) => {
    await page.getByText("Features").click();
    await page.getByLabel("Preview").check();
    await typeQuery(page, "is:wa");
    await expect(bar(page).locator(".cs-ghost")).toHaveAttribute("data-ghost", "tched");
    await expect(bar(page)).toHaveText("is:wa"); // the tail is not part of the text
    await expect(page.locator("#count")).toHaveText(`13 of ${TOTAL}`);
    await page.keyboard.type(" ");
    await expect(bar(page)).toHaveText("is:watched ");
    // An empty value previews nothing: `kind:` asks for no kind yet.
    await page.keyboard.type("kind:");
    await expect(bar(page).locator(".cs-ghost")).toHaveCount(0);
  });
});

// Phone projects only: a tap is the phone's Tab.
test.describe("on a phone", { tag: "@touch" }, () => {
  test("tapping an option fills in the rest of the keyword, then its value", async ({ page }) => {
    await bar(page).tap();
    await page.keyboard.type("ge");
    await expect(labels(page)).toHaveText(["genre:"]);
    await options(page).first().tap();
    await expect(bar(page)).toHaveText("genre:");
    await expect(bar(page)).toBeFocused();
    await expect(labels(page).first()).toHaveText("drama");
    await options(page).filter({ hasText: "sci-fi" }).tap();
    await expect(bar(page)).toHaveText("genre:sci-fi");
    await expect(bar(page).locator(".cs-term")).toHaveText(["genre:sci-fi"]);
    await expect(page.locator("#count")).toHaveText(`9 of ${TOTAL}`);
  });

  test("every option is a full-size touch target", async ({ page }) => {
    await bar(page).tap();
    await page.keyboard.type("is:");
    await expect(options(page)).toHaveCount(2);
    // The shortest option, measured in one read so a redraw cannot land between the two.
    const shortest = (): Promise<number> =>
      page
        .getByRole("listbox", { name: "Completions" })
        .evaluate((list) => Math.min(...[...list.querySelectorAll("[role=option]")].map((o) => o.getBoundingClientRect().height)));
    await expect.poll(shortest).toBeGreaterThanOrEqual(44);
  });

  test("the theme toggle is a full-size touch target", async ({ page }) => {
    const box = await page.getByRole("button", { name: /Switch to/u }).boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
  });

  test("the bar's text is large enough that focusing it does not zoom the page", async ({ page }) => {
    await expect(bar(page)).toHaveCSS("font-size", "16px");
  });
});
