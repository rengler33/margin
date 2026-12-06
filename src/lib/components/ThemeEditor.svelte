<script lang="ts">
  // The window's colours, chosen the way OpenBoard's theme editor has them
  // chosen (see theme.ts): a field of dots with a handle per colour, preset
  // swatches, a wave for how strong the colours are and a dial for grain.
  import { app } from "../app.svelte";
  import { dismissable } from "../actions";
  import {
    addHandle,
    canKeep,
    colorAt,
    DEFAULT_THEME,
    FIRST_INTENSITY,
    handleAt,
    hexOf,
    hsbOf,
    keepLook,
    lookOf,
    moveHandle,
    pointOf,
    recolor,
    removeHandle,
    rgba,
    sameLook,
    SWATCHES,
    type Appearance,
    type HSB,
    type Look,
    type Theme,
  } from "../theme";
  import Icon from "./Icon.svelte";

  let { onClose }: { onClose: () => void } = $props();

  const FIELD = { width: 292, height: 210 };
  const MODES: Array<{ id: Appearance; icon: "light-dark" | "sun" | "moon"; label: string }> = [
    { id: "auto", icon: "light-dark", label: "Follow the system" },
    { id: "light", icon: "sun", label: "Light" },
    { id: "dark", icon: "moon", label: "Dark" },
  ];
  const NEUTRAL = SWATCHES.findIndex((p) => p.name === "Neutral");

  // The colours are kept as hue, saturation and brightness while the editor
  // is open: a grey written as hex forgets its hue, and turning the set
  // would then lose the spacing between them.
  let handles = $state<HSB[]>(app.theme.colors.map((c) => hsbOf(c)!));
  let selected = $state(0);
  let dragging = $state<number | null>(null);
  let page = $state(0);
  const theme = $derived(app.theme);
  const noColor = $derived(theme.intensity === 0);

  /** Show or keep `patch`. Colours chosen with the tint off turn it on. */
  function change(patch: Partial<Theme>, keep: boolean) {
    const next = { ...app.theme, ...patch };
    if (patch.colors && !next.intensity) next.intensity = FIRST_INTENSITY;
    if (keep) app.saveTheme(next);
    else app.previewTheme(next);
  }

  function setHandles(next: HSB[], keep: boolean) {
    handles = next;
    change({ colors: next.map(hexOf) }, keep);
  }

  // ── The field ──

  function dots(canvas: HTMLCanvasElement) {
    const scale = window.devicePixelRatio || 1;
    canvas.width = FIELD.width * scale;
    canvas.height = FIELD.height * scale;
    const context = canvas.getContext("2d");
    if (!context) return;
    context.scale(scale, scale);
    const step = 11;
    for (let y = step / 2; y < FIELD.height; y += step) {
      for (let x = step / 2; x < FIELD.width; x += step) {
        context.fillStyle = rgba(colorAt(x, y, FIELD), 0.55);
        context.beginPath();
        context.arc(x, y, 1, 0, Math.PI * 2);
        context.fill();
      }
    }
  }

  // Measured once a drag starts: measuring on every move would make the
  // browser restyle the window for the last move before it could answer.
  let fieldBox: DOMRect | null = null;
  const local = (event: PointerEvent, box: DOMRect) => ({ x: event.clientX - box.left, y: event.clientY - box.top });

  function grab(event: PointerEvent) {
    if (event.button !== 0) return;
    const field = event.currentTarget as HTMLElement;
    fieldBox = field.getBoundingClientRect();
    const at = local(event, fieldBox);
    dragging = handleAt(handles, at.x, at.y, FIELD) ?? selected;
    selected = dragging;
    field.setPointerCapture(event.pointerId);
    drag(event);
    event.preventDefault();
  }

  function drag(event: PointerEvent) {
    if (dragging === null || !fieldBox) return;
    const at = local(event, fieldBox);
    const to = colorAt(at.x, at.y, FIELD);
    setHandles(moveHandle(handles, dragging, to), false);
  }

  function drop() {
    if (dragging === null) return;
    dragging = null;
    setHandles(handles, true);
  }

  /** Arrows turn a handle round the field and move it in and out. */
  function nudge(event: KeyboardEvent, index: number) {
    const turn = { ArrowLeft: 1 / 72, ArrowRight: -1 / 72 }[event.key] ?? 0;
    const reach = { ArrowUp: 0.05, ArrowDown: -0.05 }[event.key] ?? 0;
    if (!turn && !reach) return;
    event.preventDefault();
    selected = index;
    const handle = handles[index];
    const to = { h: (((handle.h + turn) % 1) + 1) % 1, s: Math.min(1, Math.max(0, handle.s + reach)) };
    setHandles(moveHandle(handles, index, to), true);
  }

  function add() {
    setHandles(addHandle(handles), true);
    selected = handles.length - 1;
  }

  function remove() {
    setHandles(removeHandle(handles, selected), true);
    selected = Math.min(selected, handles.length - 1);
  }

  // ── Swatches ──

  function pick(hex: string) {
    setHandles(recolor(handles, hsbOf(hex)!), true);
  }

  // ── Saved ──

  const isDefault = $derived(noColor && theme.appearance === DEFAULT_THEME.appearance);
  const gradient = (colors: string[]) =>
    colors.length > 1 ? `linear-gradient(155deg, ${colors.join(", ")})` : colors[0];
  const saveNote = $derived(
    noColor
      ? "Choose some colours to save them"
      : app.looks.some((look) => sameLook(look, theme))
        ? "These colours are saved"
        : canKeep(app.looks, theme)
          ? "Save these colours, to come back to"
          : "Remove a saved set to save another",
  );

  /** Margin's own: no colour, grain or strength, following the system. */
  function reset() {
    handles = DEFAULT_THEME.colors.map((c) => hsbOf(c)!);
    selected = 0;
    app.saveTheme({ ...DEFAULT_THEME });
  }

  function choose(look: Look) {
    handles = look.colors.map((c) => hsbOf(c)!);
    selected = 0;
    change(lookOf(look), true);
  }

  function keep() {
    app.setLooks(keepLook(app.looks, theme));
  }

  function forget(index: number) {
    app.setLooks(app.looks.filter((_, i) => i !== index));
  }

  // ── Sliders ──

  /** A drag on a slider-like control: `valueAt` maps the pointer to 0–1. */
  function slide(
    event: PointerEvent,
    key: "intensity" | "grain",
    valueAt: (x: number, y: number, box: DOMRect) => number,
  ) {
    if (event.button !== 0) return;
    const element = event.currentTarget as HTMLElement;
    element.setPointerCapture(event.pointerId);
    element.focus();
    const box = element.getBoundingClientRect();
    const set = (e: PointerEvent, keep: boolean) => {
      change({ [key]: valueAt(e.clientX - box.left, e.clientY - box.top, box) }, keep);
    };
    set(event, false);
    const move = (e: PointerEvent) => set(e, false);
    const up = (e: PointerEvent) => {
      set(e, true);
      element.removeEventListener("pointermove", move);
      element.removeEventListener("pointerup", up);
      element.removeEventListener("pointercancel", up);
    };
    element.addEventListener("pointermove", move);
    element.addEventListener("pointerup", up);
    element.addEventListener("pointercancel", up);
    event.preventDefault();
  }

  function step(event: KeyboardEvent, key: "intensity" | "grain") {
    const by = { ArrowRight: 0.1, ArrowUp: 0.1, ArrowLeft: -0.1, ArrowDown: -0.1 }[event.key];
    if (by === undefined) return;
    event.preventDefault();
    change({ [key]: Math.round(Math.min(1, Math.max(0, app.theme[key] + by)) * 10) / 10 }, true);
  }

  const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

  // The wave: flat with no colour, taller the stronger the colours are.
  const WAVE = { height: 56, thumb: { width: 22, height: 50 } };
  let waveWidth = $state(196);
  const thumbX = $derived(
    (waveWidth - WAVE.thumb.width) * theme.intensity + WAVE.thumb.width / 2,
  );
  const wavePath = $derived.by(() => {
    const mid = WAVE.height / 2;
    const amplitude = 11 * theme.intensity;
    let path = `M12 ${mid}`;
    for (let x = 12; x <= waveWidth - 12; x += 1.5) {
      path += ` L${x.toFixed(1)} ${(mid + Math.sin(((x - 12) / 26) * 2 * Math.PI) * amplitude).toFixed(2)}`;
    }
    return path;
  });
  const intensityAt = (x: number, _y: number, box: DOMRect) =>
    clamp01((x - WAVE.thumb.width / 2) / Math.max(1, box.width - WAVE.thumb.width));

  // The dial: 24 dots round a knob, lit up to its pointer.
  const DIAL = { size: 76, dots: 24, sweep: 150 };
  const dialAngle = $derived((theme.grain * 2 - 1) * DIAL.sweep);
  const grainAt = (x: number, y: number) => {
    const degrees = (Math.atan2(x - DIAL.size / 2, DIAL.size / 2 - y) * 180) / Math.PI;
    return clamp01((Math.min(DIAL.sweep, Math.max(-DIAL.sweep, degrees)) / DIAL.sweep + 1) / 2);
  };

  const percent = (v: number) => `${Math.round(v * 100)}%`;
</script>

<div class="popover" role="dialog" aria-label="Colours" use:dismissable={onClose}>
  <div class="well">
    <div class="modes" role="radiogroup" aria-label="Appearance">
      {#each MODES as mode (mode.id)}
        <button
          role="radio"
          aria-checked={theme.appearance === mode.id}
          aria-label={mode.label}
          title={mode.label}
          onclick={() => change({ appearance: mode.id }, true)}
        >
          <Icon name={mode.icon} size={17} />
        </button>
      {/each}
    </div>

    <div
      class="field"
      class:dragging={dragging !== null}
      style:width="{FIELD.width}px"
      style:height="{FIELD.height}px"
      onpointerdown={grab}
      onpointermove={drag}
      onpointerup={drop}
      onpointercancel={drop}
      role="group"
      aria-label="Colour field"
    >
      <canvas use:dots style:width="{FIELD.width}px" style:height="{FIELD.height}px"></canvas>
      {#each handles as handle, index (index)}
        {@const at = pointOf(handle, FIELD)}
        <button
          class="handle"
          class:big={index === 0}
          class:selected={index === selected}
          style:left="{at.x}px"
          style:top="{at.y}px"
          style:background={hexOf(handle)}
          aria-label={index === 0 ? "Colour 1, turns them all" : `Colour ${index + 1}`}
          title={hexOf(handle)}
          onfocus={() => (selected = index)}
          onkeydown={(e) => nudge(e, index)}
        ></button>
      {/each}
    </div>

    <div class="count">
      <button
        aria-label="Remove the selected colour"
        title="Remove the selected colour"
        disabled={handles.length <= 1}
        onclick={remove}
      >
        <Icon name="minus" size={15} stroke={1.8} />
      </button>
      <button
        aria-label="Add a colour"
        title="Add a colour (up to three)"
        disabled={handles.length >= 3}
        onclick={add}
      >
        <Icon name="plus" size={15} stroke={1.8} />
      </button>
    </div>
  </div>

  <div class="swatches">
    <div class="saved" role="group" aria-label="Saved colours">
      <button
        class="text"
        aria-pressed={isDefault}
        title="Margin’s own look: no colour, following the system"
        onclick={reset}
      >
        Default
      </button>
      <div class="looks">
        {#each app.looks as look, index (index)}
          <span class="look">
            <button
              class="swatch"
              class:current={!noColor && sameLook(look, theme)}
              style:background={gradient(look.colors)}
              aria-label="Saved colours {index + 1}"
              title={look.colors.join(", ")}
              onclick={() => choose(look)}
              onkeydown={(e) => {
                if (e.key === "Backspace" || e.key === "Delete") {
                  e.preventDefault();
                  forget(index);
                }
              }}
            ></button>
            <button
              class="forget"
              aria-label="Remove saved colours {index + 1}"
              title="Remove"
              onclick={() => forget(index)}
            >
              <Icon name="close" size={8} stroke={2.2} />
            </button>
          </span>
        {:else}
          <span class="hint">No saved colours</span>
        {/each}
      </div>
      <button class="text" disabled={!canKeep(app.looks, theme)} title={saveNote} onclick={keep}>
        Save
      </button>
    </div>
    <div class="row">
      <button
        class="page"
        aria-label="Previous colours"
        disabled={page === 0}
        onclick={() => (page = Math.max(0, page - 1))}
      >
        <Icon name="back" size={14} stroke={1.8} />
      </button>
      <div class="presets">
        {#if page === NEUTRAL}
          <button
            class="swatch none"
            class:current={noColor}
            aria-label="No colour"
            title="No colour"
            onclick={() => change({ intensity: 0 }, true)}
          ></button>
        {/if}
        {#each SWATCHES[page].colors as hex (hex)}
          <button
            class="swatch"
            class:current={!noColor && hexOf(handles[0]) === hex}
            style:background={hex}
            aria-label={hex}
            title={hex}
            onclick={() => pick(hex)}
          ></button>
        {/each}
      </div>
      <button
        class="page"
        aria-label="More colours"
        disabled={page === SWATCHES.length - 1}
        onclick={() => (page = Math.min(SWATCHES.length - 1, page + 1))}
      >
        <Icon name="forward" size={14} stroke={1.8} />
      </button>
    </div>
    <div class="pages" aria-label="{SWATCHES[page].name} colours, page {page + 1} of {SWATCHES.length}">
      {#each SWATCHES as swatches, index (swatches.name)}
        <span class:on={index === page}></span>
      {/each}
    </div>
  </div>

  <div class="controls">
    <div
      class="wave"
      bind:clientWidth={waveWidth}
      role="slider"
      tabindex="0"
      aria-label="Colour strength"
      title="How strongly the colours show: none at the left, a solid sidebar at the right"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(theme.intensity * 100)}
      aria-valuetext={percent(theme.intensity)}
      onpointerdown={(e) => slide(e, "intensity", intensityAt)}
      onkeydown={(e) => step(e, "intensity")}
    >
      <svg width={waveWidth} height={WAVE.height} aria-hidden="true">
        <defs>
          <clipPath id="wave-lit"><rect x="0" y="0" width={thumbX} height={WAVE.height} /></clipPath>
        </defs>
        <rect class="track" x="0" y={(WAVE.height - 30) / 2} width={waveWidth} height="30" rx="15" />
        <path class="faint" d={wavePath} />
        <path class="lit" d={wavePath} clip-path="url(#wave-lit)" />
      </svg>
      <span
        class="thumb"
        style:left="{thumbX - WAVE.thumb.width / 2}px"
        style:top="{(WAVE.height - WAVE.thumb.height) / 2}px"
        style:width="{WAVE.thumb.width}px"
        style:height="{WAVE.thumb.height}px"
      ></span>
    </div>

    <div
      class="dial"
      role="slider"
      tabindex="0"
      aria-label="Grain"
      title="Grain"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(theme.grain * 100)}
      aria-valuetext={percent(theme.grain)}
      onpointerdown={(e) => slide(e, "grain", grainAt)}
      onkeydown={(e) => step(e, "grain")}
    >
      <svg width={DIAL.size} height={DIAL.size} viewBox="0 0 {DIAL.size} {DIAL.size}" aria-hidden="true">
        {#each { length: DIAL.dots } as _, index (index)}
          {@const angle = (index / DIAL.dots) * 360 - 180}
          <circle
            class="dot"
            class:lit={angle >= -DIAL.sweep && angle <= dialAngle}
            cx={DIAL.size / 2}
            cy="5"
            r="2"
            transform="rotate({angle} {DIAL.size / 2} {DIAL.size / 2})"
          />
        {/each}
        <circle class="knob" cx={DIAL.size / 2} cy={DIAL.size / 2} r={DIAL.size * 0.28 - 0.5} />
      </svg>
      <!-- Turned about the dial's centre, 36px below its own top. -->
      <span class="thumb pointer" style:transform="rotate({dialAngle}deg)"></span>
    </div>
  </div>
</div>

<style>
  .popover {
    position: absolute;
    /* Opens upward: its button sits at the foot of the panel. */
    bottom: calc(100% + 8px);
    right: -4px;
    z-index: 20;
    width: 320px;
    padding: 14px;
    display: flex;
    flex-direction: column;
    gap: 14px;
    background: var(--bg-raised);
    border: 1px solid var(--border-strong);
    border-radius: 14px;
    box-shadow: var(--shadow-popover);
    transform-origin: bottom right;
    animation: pop 180ms var(--ease-out);
    user-select: none;
    -webkit-user-select: none;
  }
  @keyframes pop {
    from {
      opacity: 0;
      transform: scale(0.96) translateY(4px);
    }
  }

  .well {
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: 12px 0 8px;
    border-radius: 14px;
    background: var(--fill-quiet);
  }
  .modes {
    display: flex;
    gap: 14px;
  }
  .modes button {
    width: 34px;
    height: 34px;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 7px;
    color: var(--text-2);
    box-shadow: inset 0 0 0 2px transparent;
    transition:
      color 120ms,
      box-shadow 120ms;
  }
  .modes button:hover {
    color: var(--text);
  }
  .modes button[aria-checked="true"] {
    color: var(--text);
    box-shadow: inset 0 0 0 2px var(--accent-fill);
  }

  .field {
    position: relative;
    touch-action: none;
    cursor: default;
  }
  .field canvas {
    position: absolute;
    inset: 0;
  }
  .handle {
    position: absolute;
    width: 30px;
    height: 30px;
    margin: -15px 0 0 -15px;
    border-radius: 50%;
    box-shadow:
      inset 0 0 0 3px #ffffff,
      0 1px 2px rgba(0, 0, 0, 0.3);
    transition: box-shadow 120ms;
  }
  .handle.big {
    width: 42px;
    height: 42px;
    margin: -21px 0 0 -21px;
  }
  .handle.selected {
    box-shadow:
      inset 0 0 0 5px #ffffff,
      0 1px 5px rgba(0, 0, 0, 0.3);
  }
  .field.dragging .handle {
    transition: none;
  }

  .count {
    display: flex;
    gap: 36px;
  }
  .count button {
    width: 24px;
    height: 24px;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 6px;
    color: var(--text-2);
  }
  .count button:hover:not(:disabled) {
    color: var(--text);
    background: var(--fill-hover);
  }
  .count button:disabled {
    color: var(--text-4);
  }

  .swatches {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
  }
  .saved {
    align-self: stretch;
    display: flex;
    align-items: center;
    gap: 8px;
    padding-bottom: 8px;
    margin-bottom: 2px;
    border-bottom: 1px solid var(--border);
  }
  .saved .text {
    height: 24px;
    padding: 0 10px;
    border-radius: 12px;
    font-size: 12px;
    color: var(--text-2);
    background: var(--fill-quiet);
    transition: background-color 120ms;
  }
  .saved .text:hover:not(:disabled) {
    color: var(--text);
    background: var(--fill);
  }
  .saved .text:disabled {
    color: var(--text-4);
  }
  .saved .text[aria-pressed="true"] {
    color: var(--text);
    box-shadow: inset 0 0 0 1.5px var(--text-2);
  }
  .looks {
    flex: 1;
    min-width: 0;
    display: flex;
    justify-content: center;
    gap: 8px;
  }
  .look {
    position: relative;
    display: flex;
  }
  .hint {
    font-size: 11px;
    color: var(--text-3);
  }
  /* Shown on the saved set the pointer is over, or the one focused. */
  .forget {
    position: absolute;
    top: -5px;
    right: -5px;
    width: 14px;
    height: 14px;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 50%;
    color: var(--text);
    background: var(--bg-raised);
    box-shadow:
      0 0 0 0.5px var(--border-strong),
      0 1px 2px rgba(0, 0, 0, 0.2);
    opacity: 0;
    transition: opacity 120ms;
  }
  .look:hover .forget,
  .look:focus-within .forget {
    opacity: 1;
  }
  .row {
    align-self: stretch;
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .presets {
    flex: 1;
    display: flex;
    justify-content: center;
    gap: 6px;
  }
  .page {
    width: 18px;
    height: 28px;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--text-2);
  }
  .page:disabled {
    color: var(--text-4);
  }
  .swatch {
    position: relative;
    width: 24px;
    height: 24px;
    flex-shrink: 0;
    border-radius: 50%;
    box-shadow: inset 0 0 0 1px var(--border-strong);
  }
  .swatch.none {
    background: none;
    box-shadow: none;
    border: 1.5px dashed var(--text-3);
  }
  .swatch.current::after {
    content: "";
    position: absolute;
    inset: -4px;
    border-radius: 50%;
    border: 2px solid var(--text);
    opacity: 0.8;
  }
  .swatch.none.current::after {
    inset: -5.5px;
  }
  .pages {
    display: flex;
    gap: 5px;
  }
  .pages span {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: var(--text-3);
    opacity: 0.4;
  }
  .pages span.on {
    background: var(--text-2);
    opacity: 1;
  }

  .controls {
    display: flex;
    align-items: center;
    gap: 18px;
  }
  .wave {
    position: relative;
    flex: 1;
    min-width: 0;
    height: 56px;
    touch-action: none;
    border-radius: 15px;
  }
  .wave svg,
  .dial svg {
    display: block;
    overflow: visible;
  }
  .track {
    fill: var(--fill);
  }
  .wave path {
    fill: none;
    stroke: var(--text);
    stroke-width: 3.5;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .wave .faint {
    opacity: 0.18;
  }
  .wave .lit {
    opacity: 0.65;
  }
  /* White in light and dark alike, lifted off the popover by its shadow. */
  .thumb {
    position: absolute;
    border-radius: 999px;
    background: #ffffff;
    box-shadow:
      0 0 0 0.5px rgba(0, 0, 0, 0.14),
      0 1px 3px rgba(0, 0, 0, 0.3);
    pointer-events: none;
  }
  .thumb.pointer {
    left: calc(50% - 3.5px);
    top: 2px;
    width: 7px;
    height: 16px;
    transform-origin: 3.5px 36px;
  }
  .dial {
    position: relative;
    width: 76px;
    height: 76px;
    flex-shrink: 0;
    border-radius: 50%;
    touch-action: none;
  }
  .dot {
    fill: var(--text-3);
    opacity: 0.4;
  }
  .dot.lit {
    fill: var(--text);
    opacity: 0.7;
  }
  .knob {
    fill: none;
    stroke: var(--text-3);
    stroke-opacity: 0.6;
  }
  .wave:focus-visible,
  .dial:focus-visible {
    outline: 2px solid var(--accent-fill);
    outline-offset: 2px;
  }
</style>
