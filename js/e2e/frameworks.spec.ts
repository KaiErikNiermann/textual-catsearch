/**
 * catsearch/svelte and catsearch/react on the same example page: typing filters, the page's
 * text and the bar's stay in step both ways, an option change rebuilds the bar around its text,
 * unmounting takes the bar's listeners, observers and nodes with it, and saved queries are drawn
 * by QueryPieces with the bar's look. Every assertion is web-first (it retries).
 */

import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import { parse } from "../src/index.ts";
import { SCHEMA, TITLES } from "../examples/search-bar/catalog.ts";

const TOTAL = TITLES.length;

/** What the count line should say for `query`: worked out from the catalogue, not by hand. */
function counted(query: string): string {
  return `${parse(query, SCHEMA).filter(TITLES).length} of ${TOTAL}`;
}
const BASE = "http://localhost:4174";

/**
 * Counts what is live in the page: event listeners (one taken off by `removeEventListener` or by
 * its `signal` aborting) and observing MutationObservers. Installed before any page script runs.
 */
/* eslint-disable @typescript-eslint/unbound-method, unicorn/consistent-function-scoping -- It runs in
   the page, so it is one function with its helpers inside; it keeps the prototypes' own methods
   to call them with `call`, which is the point of patching them. */
function countLive(): void {
  interface Entry {
    readonly target: EventTarget;
    readonly type: string;
    readonly listener: unknown;
    readonly capture: boolean;
  }
  const listeners: Entry[] = [];
  const observers = new Set<MutationObserver>();
  const captureOf = (options: unknown): boolean => (typeof options === "boolean" ? options : Boolean((options as { capture?: boolean } | undefined)?.capture));
  const drop = (target: EventTarget, type: string, listener: unknown, capture: boolean): void => {
    const at = listeners.findIndex((e) => e.target === target && e.type === type && e.listener === listener && e.capture === capture);
    if (at !== -1) listeners.splice(at, 1);
  };
  const add = EventTarget.prototype.addEventListener;
  const remove = EventTarget.prototype.removeEventListener;
  EventTarget.prototype.addEventListener = function (this: EventTarget, type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions): void {
    const capture = captureOf(options);
    const signal = typeof options === "object" ? options.signal : undefined;
    if (listener !== null && signal?.aborted !== true) {
      listeners.push({ target: this, type, listener, capture });
      // Through the unpatched method, so the counter's own listener is not counted.
      if (signal !== undefined) add.call(signal, "abort", () => { drop(this, type, listener, capture); }, { once: true });
    }
    add.call(this, type, listener, options);
  };
  EventTarget.prototype.removeEventListener = function (this: EventTarget, type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions): void {
    drop(this, type, listener, captureOf(options));
    remove.call(this, type, listener, options);
  };
  const observe = MutationObserver.prototype.observe;
  const disconnect = MutationObserver.prototype.disconnect;
  MutationObserver.prototype.observe = function (this: MutationObserver, ...args: Parameters<MutationObserver["observe"]>): void {
    observers.add(this);
    observe.apply(this, args);
  };
  MutationObserver.prototype.disconnect = function (this: MutationObserver): void {
    observers.delete(this);
    disconnect.call(this);
  };
  Object.assign(globalThis, { live: () => ({ listeners: listeners.length, observers: observers.size }) });
}
/* eslint-enable @typescript-eslint/unbound-method, unicorn/consistent-function-scoping */

interface Live {
  readonly listeners: number;
  readonly observers: number;
}

async function live(page: Page): Promise<Live> {
  return page.evaluate(() => (globalThis as unknown as { live: () => Live }).live());
}

function bar(page: Page): Locator {
  return page.getByRole("combobox", { name: "Search" });
}

function count(page: Page): Locator {
  return page.locator("#count");
}

for (const framework of ["svelte", "react"] as const) {
  test.describe(framework, () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript(countLive);
      await page.goto(`${BASE}/${framework}.html`);
      await expect(page.getByRole("heading", { name: `catsearch/${framework}` })).toBeVisible();
      await expect(count(page)).toHaveText(`${TOTAL} of ${TOTAL}`);
    });

    test("typing filters the results", async ({ page }) => {
      await bar(page).click();
      await page.keyboard.type("kind:game ");
      await expect(count(page)).toHaveText(counted("kind:game"));
      await expect(page.locator("#results li")).toHaveCount(parse("kind:game", SCHEMA).filter(TITLES).length);
      await expect(bar(page).locator(".cs-term")).toHaveText(["kind:game"]);
    });

    test("the page's text follows the bar, and the bar the page's", async ({ page }) => {
      const value = page.locator("#value");
      await bar(page).click();
      await page.keyboard.type("kind:tv");
      await expect(value).toHaveValue("kind:tv");
      await expect(count(page)).toHaveText(counted("kind:tv"));

      await value.fill("kind:movie year:>2020");
      await expect(bar(page)).toHaveText("kind:movie year:>2020");
      await expect(count(page)).toHaveText(counted("kind:movie year:>2020"));

      // Typing on in the bar after the page set it: the page's text does not pull it back.
      await bar(page).click();
      await page.keyboard.press("End");
      await page.keyboard.type(" dune");
      await expect(bar(page)).toHaveText("kind:movie year:>2020 dune");
      await expect(value).toHaveValue("kind:movie year:>2020 dune");
      await expect(count(page)).toHaveText(counted("kind:movie year:>2020 dune"));

      await page.locator("[data-example='genre:sci-fi -is:watched']").click();
      await expect(bar(page)).toHaveText("genre:sci-fi -is:watched");
      await expect(value).toHaveValue("genre:sci-fi -is:watched");
      await expect(count(page)).toHaveText(counted("genre:sci-fi -is:watched"));
    });

    test("an option changed rebuilds the bar around its text", async ({ page }) => {
      await bar(page).click();
      await page.keyboard.type("kind:mo");
      await page.getByRole("checkbox", { name: "Preview" }).check();
      await expect(bar(page)).toHaveText("kind:mo");
      await expect(page.locator("#value")).toHaveValue("kind:mo");
      await expect(page.locator(".cs-bar")).toHaveCount(1);
      // The rebuilt bar previews the rest of the value, and the query filters as it.
      await bar(page).click();
      await page.keyboard.press("End");
      await page.keyboard.type("v");
      await expect(bar(page).locator(".cs-ghost")).toHaveAttribute("data-ghost", "ie");
      await expect(count(page)).toHaveText(counted("kind:movie"));
    });

    test("unmounting takes the bar's listeners, observers and nodes with it", async ({ page }) => {
      const mounted = page.getByRole("checkbox", { name: "Mounted" });
      const withBar = await live(page);
      await mounted.uncheck();
      await expect(page.locator(".cs-bar")).toHaveCount(0);
      await expect(page.locator("[id^='cs-']")).toHaveCount(0);
      const without = await live(page);
      expect(without.listeners).toBeLessThan(withBar.listeners);
      expect(without.observers).toBe(withBar.observers - 1);

      // Mounted and unmounted again: the same counts each time, so nothing piles up.
      await mounted.check();
      await expect(bar(page)).toBeVisible();
      expect(await live(page)).toEqual(withBar);
      await mounted.uncheck();
      await expect(page.locator(".cs-bar")).toHaveCount(0);
      expect(await live(page)).toEqual(without);
    });

    test("draws saved queries as the bar draws them", async ({ page }) => {
      const pieces = page.locator(".examples .cs-pieces");
      await expect(pieces).toHaveCount(4);
      await expect(pieces.nth(1).locator(".cs-term")).toHaveText(["genre:sci-fi", "-is:watched"]);
      await expect(pieces.nth(1).locator(".cs-term[data-excluded]")).toHaveText(["-is:watched"]);
      await expect(pieces.nth(2).locator(".cs-connective")).toHaveText(["OR"]);
      // style.css applies outside the bar: the chip has its own background.
      const chip = await pieces.first().locator(".cs-term").first().evaluate((el) => getComputedStyle(el).backgroundColor);
      expect(chip).not.toBe("rgba(0, 0, 0, 0)");
    });
  });
}
