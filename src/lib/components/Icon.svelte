<script lang="ts" module>
  // Line icons drawn on a 20px grid, lifted from the design mockups.
  const ICONS = {
    sidebar: '<rect x="2.5" y="3.5" width="15" height="13" rx="2.5"/><path d="M7.5 3.5v13"/>',
    inspector: '<rect x="2.5" y="3.5" width="15" height="13" rx="2.5"/><path d="M12.5 3.5v13"/>',
    file: '<path d="M5.5 2.5h6l3.5 3.5v11a1 1 0 0 1-1 1h-8.5a1 1 0 0 1-1-1v-13.5a1 1 0 0 1 1-1z"/><path d="M11.5 2.5v3.5h3.5"/>',
    folder:
      '<path d="M2.5 6a1.5 1.5 0 0 1 1.5-1.5h3.5l2 2h6.5a1.5 1.5 0 0 1 1.5 1.5v7a1.5 1.5 0 0 1-1.5 1.5h-12a1.5 1.5 0 0 1-1.5-1.5z"/>',
    // A folder in front of another: every folder, not only some.
    folders:
      '<path d="M5.5 6V5.5A1.5 1.5 0 0 1 7 4h2.5l1.5 1.5h6a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 1-1.5 1.5h-1.5"/><path d="M2.5 8.5A1.5 1.5 0 0 1 4 7h3l1.5 1.5h5.5a1.5 1.5 0 0 1 1.5 1.5v5a1.5 1.5 0 0 1-1.5 1.5H4a1.5 1.5 0 0 1-1.5-1.5z"/>',
    // Two chevrons closing on a line: put everything away.
    collapse: '<path d="M6.5 3.5l3.5 3.5 3.5-3.5M6.5 16.5l3.5-3.5 3.5 3.5M4 10h12"/>',
    search: '<circle cx="9" cy="9" r="5.5"/><path d="M13 13l4 4"/>',
    // The mark for an agent; filled, unlike the line icons.
    spark:
      '<path d="M10 1.9c.5 4.1 2.1 7 6.9 8.1-4.8 1.1-6.4 4-6.9 8.1-.5-4.1-2.1-7-6.9-8.1 4.8-1.1 6.4-4 6.9-8.1z" fill="currentColor" stroke="none"/>',
    "chevron-down": '<path d="M6 8l4 4 4-4"/>',
    "chevron-right": '<path d="M8 6l4 4-4 4"/>',
    back: '<path d="M12 5l-5 5 5 5"/>',
    forward: '<path d="M8 5l5 5-5 5"/>',
    "chevron-up": '<path d="M5 12.5l5-5 5 5"/>',
    updown: '<path d="M7 8l3-3 3 3M7 12l3 3 3-3"/>',
    branch:
      '<circle cx="6" cy="4.5" r="2"/><circle cx="6" cy="15.5" r="2"/><circle cx="14" cy="7" r="2"/><path d="M6 6.5v7M14 9c0 3-8 2-8 4.5"/>',
    changes: '<path d="M10 3v8M6 7h8M5 15.5h10"/>',
    check: '<path d="M4 10.5l4 4 8-9"/>',
    relink: '<path d="M10 4v8M6.5 8.5L10 12l3.5-3.5M4 15h12"/>',
    close: '<path d="M5.5 5.5l9 9M14.5 5.5l-9 9"/>',
    minus: '<path d="M5 10h10"/>',
    // Light, dark, and following the system: a circle half lit.
    sun: '<circle cx="10" cy="10" r="3.25"/><path d="M10 2.5v1.75M10 15.75v1.75M2.5 10h1.75M15.75 10h1.75M4.7 4.7l1.24 1.24M14.06 14.06l1.24 1.24M4.7 15.3l1.24-1.24M14.06 5.94l1.24-1.24"/>',
    moon: '<path d="M16 12.2A6.5 6.5 0 0 1 7.8 4a6.5 6.5 0 1 0 8.2 8.2z"/>',
    "light-dark":
      '<circle cx="10" cy="10" r="6.5"/><path d="M10 3.5a6.5 6.5 0 0 1 0 13z" fill="currentColor" stroke="none"/>',
    plus: '<path d="M10 5v10M5 10h10"/>',
    more: '<circle cx="4.5" cy="10" r="1" fill="currentColor"/><circle cx="10" cy="10" r="1" fill="currentColor"/><circle cx="15.5" cy="10" r="1" fill="currentColor"/>',
    send: '<path d="M10 16V4M5 9l5-5 5 5"/>',
    comment: '<path d="M3.5 5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v6.5a2 2 0 0 1-2 2h-5l-3.5 3v-3h-0.5a2 2 0 0 1-2-2z"/>',
    link: '<path d="M8.5 11.5a3.5 3.5 0 0 0 5 0l2.5-2.5a3.5 3.5 0 0 0-5-5l-1 1"/><path d="M11.5 8.5a3.5 3.5 0 0 0-5 0L4 11a3.5 3.5 0 0 0 5 5l1-1"/>',
    question: '<circle cx="10" cy="10" r="7.5"/><path d="M7.8 7.8a2.3 2.3 0 1 1 3.2 2.1c-.6.3-1 .8-1 1.4v.4"/><circle cx="10" cy="14.4" r="0.4" fill="currentColor"/>',
    pencil: '<path d="M13.5 3.5l3 3-9 9H4.5v-3z"/>',
    bookmark: '<path d="M5.5 2.5h9v15l-4.5-3-4.5 3z"/>',
    copy: '<rect x="6.5" y="3" width="10" height="12" rx="2"/><path d="M13.5 17h-8a2 2 0 0 1-2-2V6.5"/>',
    "arrow-right": '<path d="M4 10h12M12 6l4 4-4 4"/>',
    "arrow-up": '<path d="M5 12.5l5-5 5 5"/>',
    "arrow-down": '<path d="M5 7.5l5 5 5-5"/>',
    eye: '<path d="M1.5 10s3-5.5 8.5-5.5 8.5 5.5 8.5 5.5-3 5.5-8.5 5.5S1.5 10 1.5 10z"/><circle cx="10" cy="10" r="2.5"/>',
  } as const;

  export type IconName = keyof typeof ICONS;
</script>

<script lang="ts">
  let {
    name,
    size = 16,
    stroke = 1.5,
  }: { name: IconName; size?: number; stroke?: number } = $props();
</script>

<svg
  aria-hidden="true"
  width={size}
  height={size}
  viewBox="0 0 20 20"
  fill="none"
  stroke="currentColor"
  stroke-width={stroke}
  stroke-linecap="round"
  stroke-linejoin="round"
>
  <!-- eslint-disable-next-line svelte/no-at-html-tags — static, trusted markup -->
  {@html ICONS[name]}
</svg>

<style>
  svg {
    flex-shrink: 0;
    display: block;
  }
</style>
