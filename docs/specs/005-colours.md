# Margin — Colours

> Status: Implemented · Last updated 2026-12-06

The window can take on colours you choose: the sidebar and the panel on the right are tinted with them, the document gets a light wash of them, and the window can be kept light or dark whatever the system's appearance. The editor for this, and the way the colours are put on the window, come from OpenBoard's theme editor (https://github.com/igorsyrbu/openboard, MIT): the same controls, the same presets and the same maths.

## Principles

- **Off until chosen.** With no colour, the window is as it was: neutral greys and the system's glass.
- **The text stays the text.** Colours go on the two side panels and, much more lightly, behind the document. Text, authors' colours and the accent don't change.
- **One theme for the app.** It is a preference, like the reading font, and every window wears it, Welcome included.

## Where

The round button beside **Aa**, at the foot of the panel, shows the colours and opens the editor above it. Escape or a click outside closes it. Every change is kept as it is made; a drag is kept when it ends.

## The editor

- **Appearance**: follow the system, light or dark. This sets the whole window's appearance, as System Settings would for Margin alone.
- **The colour field**: dots in every hue, round a centre; the angle is the hue and the distance from the centre the saturation. Each colour is a handle on it. The big handle is the first colour and turns them all, keeping their spacing; the small ones move alone. Arrow keys move the focused handle: left and right round the field, up and down away from and towards the centre.
- **− and +**: up to three colours. − takes out the selected colour, or the last when the big one is selected; one always stays.
- **Saved colours**: a row above the swatches. **Default** puts Margin's own look back: no colour, no grain, following the system. **Save** keeps the colours as they are now, with their strength and grain, and shows them in the row as a round swatch; up to five fit. Choosing one puts it back and leaves light or dark as it is. A saved set is removed with the × that shows over it on hover or focus, or with Delete. Save is off while there is no colour, when these colours are saved already, or when the row is full.
- **Swatches**: three pages, Vivid, Pastel and Neutral. A swatch moves the big handle to it and turns the others with it; a grey makes every colour that grey. The Neutral page starts with **No colour**, a dashed ring, which takes the colours off the window and keeps them for next time.
- **The wave**: how strongly the colours show, from none at the left to a solid sidebar at the right. The wave grows taller as it goes.
- **The dial**: grain over the side panels, from none to a fine noise.

Choosing a colour while there is none, from a swatch, the field or ±, turns the colours on at half strength. (OpenBoard does this for swatches only; here the field would otherwise move handles with nothing changing.)

## On the window

As OpenBoard paints its sidebar (`site/theme.js`):

- **The sidebar and the panel on the right**: a gradient of the colours at 155°, at `(0.25 + 0.55 × strength)` opacity (× 0.8 in dark), over a base of the sidebar's grey at `0.92 × strength`. At low strength the glass shows through; at full strength it is solid.
- **The document and the toolbar's bars**: mixed with the colours' average, `strength × 0.7 × 0.22` of it in light and `× 0.55 × 0.22` in dark: at most 15%.
- **Grain**: a fixed noise tile over both panels at `grain × 0.14` opacity in light (multiplied) and `× 0.08` in dark (added).

## Stored

One setting, `theme`, as JSON: `colors` (one to three `#RRGGBB`), `appearance` (`auto`, `light` or `dark`), `intensity` and `grain` (0 to 1). Anything missing or malformed reads as the default: no colour, following the system.

The saved sets are another, `looks`: a JSON list of `colors`, `intensity` and `grain`, oldest first. A set that is malformed or has no colour is left out when it is read.

## Not now

- A theme per project. OpenBoard's themes are per space; Margin has one window, so one theme.
- A custom colour typed in as hex.
