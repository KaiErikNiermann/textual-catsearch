<!--
  The search bar as a Svelte 5 component: `catsearch/ui`'s bar built into a `<div>` on mount,
  kept in step with its props, and destroyed on unmount. `bind:value` holds the text.
-->
<script lang="ts" generics="Row">
  import { onMount } from "svelte";

  import { Bound } from "../ui/frameworks.js";
  import type { BarProps, SearchBarProps } from "../ui/frameworks.js";

  let { value = $bindable(), onChange, onBar, ...options }: SearchBarProps<Row> = $props();
  let host: HTMLDivElement;
  let bound: Bound<Row> | undefined;

  /** The props as the bar takes them: reading this in an effect tracks every one. */
  const current = (): BarProps<Row> => ({
    ...options,
    value,
    onChange: (text: string) => {
      value = text;
      onChange?.(text);
    },
  });

  onMount(() => {
    const made = new Bound(host, current());
    bound = made;
    onBar?.(made.bar);
    return () => {
      bound = undefined;
      made.destroy();
      onBar?.(null);
    };
  });

  $effect(() => {
    const props = current();
    bound?.update(props);
  });
</script>

<div bind:this={host}></div>
