<script lang="ts">
  let { size = 88 }: { size?: number } = $props();
</script>

<!-- The app icon from design/icon/app-icon.svg, without its canvas margin. -->
<svg aria-hidden="true" width={size} height={size} viewBox="0 0 88 88">
  <defs><linearGradient id="margin-ground" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FDFDFE"/><stop offset="1" stop-color="#DFE1E8"/></linearGradient></defs>
  <rect width="88" height="88" rx="20" fill="url(#margin-ground)"/>
  <rect x="0.25" y="0.25" width="87.5" height="87.5" rx="19.75" fill="none" stroke="#000000" stroke-opacity="0.1" stroke-width="0.5"/>
  <rect x="19" y="16.8" width="40" height="56" rx="5" fill="#000000" fill-opacity="0.1"/>
  <rect x="19" y="16" width="40" height="56" rx="5" fill="#FFFFFF"/>
  <rect x="27" y="26" width="18" height="3" rx="1.5" fill="#1D1D1F"/>
  <rect x="27" y="34" width="22" height="2" rx="1" fill="#C4C5CC"/>
  <rect x="27" y="41" width="20" height="2" rx="1" fill="#C4C5CC"/>
  <rect x="27" y="48" width="22" height="2" rx="1" fill="#C4C5CC"/>
  <rect x="27" y="55" width="14" height="2" rx="1" fill="#C4C5CC"/>
  <path d="M58 30h10a5 5 0 0 1 5 5v6a5 5 0 0 1-5 5H54a1 1 0 0 1-1-1V35a5 5 0 0 1 5-5z" fill="#FFCC00"/>
</svg>

<style>
  svg {
    display: block;
    flex-shrink: 0;
    filter: drop-shadow(0 10px 12px rgba(0, 0, 0, 0.18));
  }
</style>
