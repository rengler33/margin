<script lang="ts">
  import { backend } from "../ipc";

  // The real traffic lights are drawn by macOS over the web content; this
  // only reserves their space. In a browser (design review, UI tests) it
  // draws stand-ins so the layout can be compared with the mockups.
  const mac = backend.platform === "macos";
</script>

{#if mac}
  <div class="lights" class:fake={backend.mock} aria-hidden="true" data-tauri-drag-region>
    {#if backend.mock}
      <span style:background="#FF5F57"></span>
      <span style:background="#FEBC2E"></span>
      <span style:background="#28C840"></span>
    {/if}
  </div>
{/if}

<style>
  .lights {
    /* How far in from the edge they sit depends on what they sit in: the
       floating sidebar starts a gap in from the window's edge. Must agree
       with traffic_light_position in src-tauri/src/windows.rs. */
    width: calc(var(--lights-inset, 22px) + 52px);
    height: 100%;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    padding-left: var(--lights-inset, 22px);
  }
  span {
    width: 12px;
    height: 12px;
    border-radius: 50%;
    box-shadow: inset 0 0 0 0.5px rgba(0, 0, 0, 0.15);
  }
</style>
