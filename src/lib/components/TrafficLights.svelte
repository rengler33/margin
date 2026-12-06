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
       with LEFT in src-tauri/src/lights.rs. The lights are 14pt across and
       23pt apart on macOS 26 and later, which is what the room is for;
       before that they are 20pt apart, and the room is 6pt generous. */
    width: calc(var(--lights-inset, 21px) + 60px);
    height: 100%;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: 9px;
    padding-left: var(--lights-inset, 21px);
  }
  span {
    width: 14px;
    height: 14px;
    border-radius: 50%;
    box-shadow: inset 0 0 0 0.5px rgba(0, 0, 0, 0.15);
  }
</style>
