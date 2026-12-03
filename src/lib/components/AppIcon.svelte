<script lang="ts">
  let { size = 88 }: { size?: number } = $props();
</script>

<!-- The app icon from design/icon/app-icon.svg, without its canvas margin. -->
<svg aria-hidden="true" width={size} height={size} viewBox="0 0 88 88">
  <rect width="88" height="88" rx="20" fill="#1D1D1F" />
  <rect x="0.25" y="0.25" width="87.5" height="87.5" rx="19.75" fill="none" stroke="#FFFFFF" stroke-opacity="0.08" stroke-width="0.5" />
  <rect x="20" y="16" width="40" height="56" rx="5" fill="#FAFAF7" />
  <rect x="28" y="26" width="18" height="3" rx="1.5" fill="#1D1D1F" />
  <rect x="28" y="34" width="22" height="2" rx="1" fill="#C7C7CC" />
  <rect x="28" y="41" width="20" height="2" rx="1" fill="#C7C7CC" />
  <rect x="28" y="48" width="22" height="2" rx="1" fill="#C7C7CC" />
  <rect x="28" y="55" width="14" height="2" rx="1" fill="#C7C7CC" />
  <path d="M59 30h10a5 5 0 0 1 5 5v6a5 5 0 0 1-5 5H55a1 1 0 0 1-1-1V35a5 5 0 0 1 5-5z" fill="#E8822E" />
</svg>

<style>
  svg {
    display: block;
    flex-shrink: 0;
    filter: drop-shadow(0 10px 12px rgba(0, 0, 0, 0.18));
  }
</style>
