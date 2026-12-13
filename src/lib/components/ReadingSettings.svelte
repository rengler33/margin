<script lang="ts">
  import { app, DEFAULT_READING, READING_LIMITS } from "../app.svelte";
  import { dismissable } from "../actions";
  import type { ReadingFont, SourceFont } from "../types";
  import Icon from "./Icon.svelte";

  let { onClose }: { onClose: () => void } = $props();

  const FONTS: Array<{ id: ReadingFont; label: string; family: string }> = [
    { id: "serif", label: "Serif", family: "var(--font-serif)" },
    { id: "sans", label: "Sans", family: "var(--font-ui)" },
    { id: "mono", label: "Mono", family: "var(--font-mono)" },
  ];
  const SOURCE_FONTS: Array<{ id: SourceFont; label: string }> = [
    { id: "jetbrains", label: "JetBrains Mono" },
    { id: "system", label: "System" },
  ];

  const reading = $derived(app.reading);
  const isDefault = $derived(JSON.stringify(reading) === JSON.stringify(DEFAULT_READING));

  function step(key: "size" | "sourceSize", direction: 1 | -1) {
    const { min, max, step } = READING_LIMITS[key];
    const next = Math.min(max, Math.max(min, reading[key] + direction * step));
    app.setReading({ [key]: next });
  }
</script>

<div class="popover" role="dialog" aria-label="Reading settings" use:dismissable={onClose}>
  <div class="field">
    <span class="name">Font</span>
    <div class="segmented fill" role="radiogroup" aria-label="Reading font">
      {#each FONTS as font (font.id)}
        <button
          role="radio"
          aria-checked={reading.font === font.id}
          style:font-family={font.family}
          onclick={() => app.setReading({ font: font.id })}
        >
          {font.label}
        </button>
      {/each}
    </div>
  </div>

  <div class="field">
    <span class="name">Size</span>
    <div class="stepper">
      <button
        aria-label="Smaller text"
        disabled={reading.size <= READING_LIMITS.size.min}
        onclick={() => step("size", -1)}
      >
        <Icon name="minus" size={14} stroke={1.8} />
      </button>
      <output>{reading.size}</output>
      <button
        aria-label="Larger text"
        disabled={reading.size >= READING_LIMITS.size.max}
        onclick={() => step("size", 1)}
      >
        <Icon name="plus" size={14} stroke={1.8} />
      </button>
    </div>
  </div>

  <div class="field">
    <span class="name">Line width</span>
    <div class="segmented fill" role="radiogroup" aria-label="Line width">
      {#each READING_LIMITS.widths as width (width.value)}
        <button
          role="radio"
          aria-checked={reading.width === width.value}
          onclick={() => app.setReading({ width: width.value })}
        >
          {width.label}
        </button>
      {/each}
    </div>
  </div>

  <div class="field">
    <span class="name">Line height</span>
    <div class="segmented fill" role="radiogroup" aria-label="Line height">
      {#each READING_LIMITS.lineHeights as leading (leading.value)}
        <button
          role="radio"
          aria-checked={reading.lineHeight === leading.value}
          onclick={() => app.setReading({ lineHeight: leading.value })}
        >
          {leading.label}
        </button>
      {/each}
    </div>
  </div>

  <div class="field">
    <span class="name">Long lines of code</span>
    <div class="segmented fill" role="radiogroup" aria-label="Long lines of code">
      <button role="radio" aria-checked={reading.wrapCode} onclick={() => app.setReading({ wrapCode: true })}>
        Wrap
      </button>
      <button role="radio" aria-checked={!reading.wrapCode} onclick={() => app.setReading({ wrapCode: false })}>
        Scroll
      </button>
    </div>
  </div>

  <hr />

  <div class="field">
    <span class="name">Raw font</span>
    <div class="segmented fill" role="radiogroup" aria-label="Raw font">
      {#each SOURCE_FONTS as font (font.id)}
        <button
          role="radio"
          aria-checked={reading.sourceFont === font.id}
          onclick={() => app.setReading({ sourceFont: font.id })}
        >
          {font.label}
        </button>
      {/each}
    </div>
  </div>

  <div class="field">
    <span class="name">Raw size</span>
    <div class="stepper">
      <button
        aria-label="Smaller source text"
        disabled={reading.sourceSize <= READING_LIMITS.sourceSize.min}
        onclick={() => step("sourceSize", -1)}
      >
        <Icon name="minus" size={14} stroke={1.8} />
      </button>
      <output>{reading.sourceSize}</output>
      <button
        aria-label="Larger source text"
        disabled={reading.sourceSize >= READING_LIMITS.sourceSize.max}
        onclick={() => step("sourceSize", 1)}
      >
        <Icon name="plus" size={14} stroke={1.8} />
      </button>
    </div>
  </div>

  {#if !isDefault}
    <button class="reset" onclick={() => app.setReading({ ...DEFAULT_READING })}>
      Reset to defaults
    </button>
  {/if}
</div>

<style>
  .popover {
    position: absolute;
    /* Opens upward: its button sits at the foot of the panel. */
    bottom: calc(100% + 8px);
    right: -4px;
    z-index: 20;
    width: 300px;
    padding: 14px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    background: var(--bg-raised);
    border: 1px solid var(--border-strong);
    border-radius: 14px;
    box-shadow: var(--shadow-popover);
    transform-origin: bottom right;
    animation: pop 180ms var(--ease-out);
  }
  @keyframes pop {
    from {
      opacity: 0;
      transform: scale(0.96) translateY(4px);
    }
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .name {
    font-size: 11px;
    font-weight: 600;
    color: var(--text-2);
    letter-spacing: 0.02em;
  }
  .fill {
    display: flex;
  }
  .fill > button {
    flex: 1;
    height: 26px;
    padding: 0 6px;
  }

  .stepper {
    display: flex;
    align-items: center;
    align-self: flex-start;
    gap: 2px;
    padding: 2px;
    border-radius: 8px;
    background: var(--fill);
  }
  .stepper button {
    width: 34px;
    height: 26px;
    border-radius: 6px;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: background-color 120ms;
  }
  .stepper button:hover:not(:disabled) {
    background: var(--segment-on);
    box-shadow: var(--segment-shadow);
  }
  .stepper button:disabled {
    color: var(--text-4);
  }
  output {
    min-width: 40px;
    text-align: center;
    font-size: 12px;
    font-variant-numeric: tabular-nums;
  }

  hr {
    width: 100%;
    height: 1px;
    margin: 2px 0;
    border: 0;
    background: var(--border);
  }
  .reset {
    align-self: flex-start;
    height: 26px;
    padding: 0 8px;
    margin: -2px 0 -4px -8px;
    border-radius: 6px;
    font-size: 12px;
    font-weight: 500;
    color: var(--accent);
  }
  .reset:hover {
    background: var(--fill-hover);
  }
</style>
