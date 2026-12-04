<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { EditorView } from "@codemirror/view";

  import { app, docInfo } from "../app.svelte";
  import { backend } from "../ipc";
  import { resolveRelative } from "../format";
  import { changesBetween, fromRaw } from "../editor/rawdoc";
  import { DocSession, type SessionHost } from "../editor/session";
  import { changedStarts, createState, setChanged, setMode } from "../editor/setup";
  import type { FileDoc } from "../types";

  let host = $state<HTMLDivElement>();
  let view: EditorView | undefined;
  /** Set once the editor exists, so effects wait for it. */
  let ready = $state(false);
  let session: DocSession | null = null;
  /** Bumped on every open so a slow load can't land on top of a newer one. */
  let generation = 0;
  let changeCursor = -1;
  const scrollMemory = new Map<number, number>();

  const sessionHost: SessionHost = {
    save: (id, content, baseHash) => backend.saveFile(id, content, baseHash),
    read: (id) => backend.readFile(id),
    onSynced({ revision }) {
      if (app.doc?.fileId === revision.fileId) app.doc = { ...app.doc, revision };
    },
    onMerged(doc) {
      if (app.doc?.fileId !== doc.fileId) return;
      app.doc = docInfo(doc);
      void markChanges(doc);
    },
    onError: (message) => app.fail(message),
  };

  function followLink(href: string) {
    if (/^(https?:|mailto:)/i.test(href)) {
      backend.openExternal(href).catch((e) => app.fail(e));
      return;
    }
    if (href.startsWith("#") || !app.doc || !app.project) return;
    const target = resolveRelative(app.doc.relPath, href);
    const file = app.project.files.find((f) => f.relPath === target);
    if (file) app.select(file.id);
    else app.fail(`${target} isn't a markdown file in this project`);
  }

  const stateFor = (text: string) =>
    createState({
      text,
      mode: app.mode,
      onEdit: () => session?.noteEdit(),
      onBlur: () => void session?.flush(),
      onLink: followLink,
    });

  async function open(id: number | null) {
    if (!view) return;
    const mine = ++generation;

    const previous = session;
    session = null;
    if (previous) {
      scrollMemory.set(previous.fileId, view.scrollDOM.scrollTop);
      await previous.flush();
      previous.dispose();
    }
    if (mine !== generation) return;

    if (id === null) {
      app.doc = null;
      app.loadError = null;
      view.setState(stateFor(""));
      return;
    }

    let doc: FileDoc;
    try {
      doc = await backend.readFile(id);
    } catch (e) {
      if (mine !== generation) return;
      app.doc = null;
      app.loadError = e instanceof Error ? e.message : String(e);
      view.setState(stateFor(""));
      return;
    }
    if (mine !== generation) return;

    view.setState(stateFor(DocSession.textOf(doc)));
    session = new DocSession(view, id, doc, sessionHost);
    app.doc = docInfo(doc);
    app.loadError = null;
    changeCursor = -1;

    const top = scrollMemory.get(id) ?? 0;
    requestAnimationFrame(() => {
      if (mine === generation && view) view.scrollDOM.scrollTop = top;
    });
    await markChanges(doc);
  }

  /** Put a bar beside every line that differs from the last-read version. */
  async function markChanges(doc: FileDoc) {
    const mine = generation;
    let ranges: Array<{ from: number; to: number }> = [];
    const unread = doc.unread;
    if (unread?.sinceRev != null) {
      try {
        // The read baseline, which includes any changes already kept.
        const seen = await backend.contentAt(doc.fileId, { type: "lastRead" });
        const before = fromRaw(seen, "").text;
        if (mine !== generation || !view) return;
        changesBetween(before, view.state.doc.toString()).iterChangedRanges(
          (_fromA, _toA, fromB, toB) => ranges.push({ from: fromB, to: toB }),
        );
      } catch {
        ranges = [];
      }
    }
    if (mine !== generation || !view) return;
    const kinds = new Set(unread?.authors.map((a) => a.kind));
    const author = kinds.size === 1 ? [...kinds][0] : "external";
    view.dispatch({ effects: setChanged.of({ ranges, author }) });
  }

  /** Save anything pending. Resolves once it is on disk. */
  export function flush(): Promise<void> {
    return session?.flush() ?? Promise.resolve();
  }

  /** The open file changed on disk. */
  export function refresh(): Promise<void> {
    return session?.refresh() ?? Promise.resolve();
  }

  /** Re-read what is unread about the open file, after a review changed it. */
  export async function reloadInfo() {
    const id = session?.fileId;
    if (id === undefined) return;
    const mine = generation;
    try {
      await session?.refresh();
      const doc = await backend.readFile(id);
      if (mine !== generation) return;
      app.doc = docInfo(doc);
      await markChanges(doc);
    } catch (e) {
      app.fail(e);
    }
  }

  /** Scroll to the next change since the read marker, wrapping at the end. */
  export function nextChange() {
    if (!view) return;
    const starts = changedStarts(view.state);
    if (!starts.length) return;
    changeCursor = (changeCursor + 1) % starts.length;
    view.dispatch({
      effects: EditorView.scrollIntoView(starts[changeCursor], { y: "start", yMargin: 96 }),
    });
  }

  export function clearChanges() {
    changeCursor = -1;
    view?.dispatch({ effects: setChanged.of({ ranges: [], author: "external" }) });
  }

  export function focus() {
    view?.focus();
  }

  onMount(() => {
    view = new EditorView({ parent: host!, state: stateFor("") });
    const scroller = view.scrollDOM;
    const onScroll = () => {
      const scrolled = scroller.scrollTop > 24;
      if (scrolled !== app.scrolled) app.scrolled = scrolled;
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    ready = true;
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      generation++;
      session?.dispose();
      view?.destroy();
      view = undefined;
    };
  });

  $effect(() => {
    const id = app.selectedId;
    if (ready) untrack(() => void open(id));
  });

  $effect(() => {
    const mode = app.mode;
    if (ready && view) setMode(view, mode);
  });

  const fonts = {
    serif: "var(--font-serif)",
    sans: "var(--font-ui)",
    mono: "var(--font-mono)",
  } as const;
</script>

<div
  class="md-editor"
  bind:this={host}
  style:--reading-font={fonts[app.reading.font]}
  style:--reading-size="{app.reading.size}px"
  style:--reading-width="{app.reading.width}px"
  style:--reading-leading={app.reading.lineHeight}
  style:--source-font={app.reading.sourceFont === "system"
    ? "var(--font-mono-system)"
    : "var(--font-mono)"}
  style:--source-size="{app.reading.sourceSize}px"
></div>
