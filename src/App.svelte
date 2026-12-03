<script lang="ts">
  import { backend } from "./lib/ipc";
  import MainWindow from "./lib/components/MainWindow.svelte";
  import Welcome from "./lib/components/Welcome.svelte";
</script>

{#if backend.view === "welcome"}
  <Welcome />
{:else}
  <MainWindow />
{/if}
