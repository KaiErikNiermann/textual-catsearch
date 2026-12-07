<!-- The example page in Svelte: the bar bound to the page's text, the results, saved queries. -->
<script lang="ts">
  import { QueryPieces, SearchBar } from "../../src/svelte/index.ts";
  import { EXAMPLES, SCHEMA, TITLES } from "../search-bar/catalog.ts";
  import type { Title } from "../search-bar/catalog.ts";

  const vocabulary = SCHEMA.vocabulary(TITLES);
  let text = $state("");
  let mounted = $state(true);
  let ghost = $state(false);
  let shown: readonly Title[] = $state(TITLES);
</script>

<main class="page">
  <header class="intro">
    <h1 class="title">catsearch/svelte</h1>
    <p class="lede">The search bar bound to the page's text (<code>bind:value</code>), and saved queries drawn by <code>QueryPieces</code>.</p>
  </header>

  <div class="feature-options" role="group" aria-label="Bar">
    <label class="feature"><input type="checkbox" name="mounted" bind:checked={mounted} /> Mounted</label>
    <label class="feature"><input type="checkbox" name="ghost" bind:checked={ghost} /> Preview</label>
  </div>

  {#if mounted}
    <div id="search">
      <SearchBar schema={SCHEMA} {vocabulary} {ghost} placeholder="Search, or type a field…" bind:value={text} onQuery={(query) => (shown = query.filter(TITLES))} />
    </div>
  {/if}

  <label class="echo">Value <input id="value" class="echo-input" bind:value={text} /></label>

  <div class="status"><output id="count" class="count">{shown.length} of {TITLES.length}</output></div>

  <div class="examples" aria-label="Example queries">
    {#each EXAMPLES as example (example)}
      <button type="button" class="example" data-example={example} onclick={() => (text = example)}><QueryPieces text={example} schema={SCHEMA} /></button>
    {/each}
  </div>

  <ol id="results" class="results">
    {#each shown as title (title.name)}
      <li class="result">
        <span class="result-name">{title.name}</span>
        <span class="result-meta">{title.kind}</span>
        <span class="result-meta result-year">{title.year}</span>
        <span class="result-meta">{title.genres.join(" · ")}</span>
      </li>
    {/each}
  </ol>
</main>
