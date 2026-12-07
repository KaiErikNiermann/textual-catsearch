<!--
  A query drawn as the bar draws it when nobody is typing: terms as chips, its slips marked, with
  the bar's class names, so the same stylesheet draws it. For a saved search or a history entry.
-->
<script lang="ts" generics="Row">
  import { querySpans } from "../ui/frameworks.js";
  import type { QueryPiecesProps } from "../ui/frameworks.js";
  import type { Span } from "../ui/spans.js";

  let { text, schema, className = "cs-pieces", ...options }: QueryPiecesProps<Row> = $props();
  const pieces = $derived(querySpans(text, schema, options));
</script>

<!-- No whitespace between the tags: it would be drawn as part of the query. -->
{#snippet drawn(span: Span)}{#if span.kind === "text"}{span.text}{:else if span.kind === "span"}<span class={span.className}>{span.text}</span>{:else}<span class={span.className} data-excluded={span.excluded ? "" : undefined}>{#each span.children as child, i (i)}{@render drawn(child)}{/each}</span>{/if}{/snippet}
<span class={className}>{#each pieces as span, i (i)}{@render drawn(span)}{/each}</span>
