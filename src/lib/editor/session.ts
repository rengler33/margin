/**
 * Keeps one open document and its file on disk in step.
 *
 * The buffer autosaves — after a pause in typing, on blur and on ⌘S — because
 * the file on disk is what the agent reads. When the file changes underneath
 * (the agent wrote it, git checked it out) the change is merged into the
 * buffer rather than replacing it, so neither side's work is lost.
 */

import { Transaction } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

import type { FileDoc, RevisionInfo, SaveOutcome } from "../types";
import { fromRaw, rebase, serialize, type RawDoc } from "./rawdoc";
import { external } from "./setup";

/** Save this long after the last keystroke. */
export const IDLE_SAVE_MS = 1500;

export interface SessionHost {
  save(fileId: number, content: string, baseHash: string): Promise<SaveOutcome>;
  read(fileId: number): Promise<FileDoc>;
  /** The file on disk now matches `revision`. */
  onSynced?(doc: { hash: string; revision: RevisionInfo }): void;
  /** Disk content was merged into the buffer. */
  onMerged?(doc: FileDoc): void;
  onError?(message: string): void;
}

export class DocSession {
  /** The version of the file the buffer was last known to match. */
  private base: RawDoc;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private queue: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(
    private readonly view: EditorView,
    readonly fileId: number,
    doc: FileDoc,
    private readonly host: SessionHost,
  ) {
    this.base = fromRaw(doc.content, doc.hash);
  }

  /** Text to give the editor for a freshly read file. */
  static textOf(doc: FileDoc): string {
    return fromRaw(doc.content, doc.hash).text;
  }

  get dirty(): boolean {
    return this.view.state.doc.toString() !== this.base.text;
  }

  /** The user edited the buffer: save once they pause. */
  noteEdit() {
    this.schedule(IDLE_SAVE_MS);
  }

  private schedule(delay: number) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, delay);
  }

  /** Save now if there is anything to save. Resolves when it's on disk. */
  flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    return this.enqueue(() => this.save());
  }

  /** The file changed on disk: bring the buffer up to date. */
  refresh(): Promise<void> {
    return this.enqueue(async () => {
      const doc = await this.host.read(this.fileId);
      if (this.disposed || doc.hash === this.base.hash) return;
      this.merge(doc);
      this.host.onMerged?.(doc);
      if (this.dirty) this.schedule(IDLE_SAVE_MS);
    });
  }

  /** Stop saving. Call `flush()` first if pending edits should be kept. */
  dispose() {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  // Saves and refreshes run one at a time, in order, so each sees the result
  // of the one before it.
  private enqueue(task: () => Promise<void>): Promise<void> {
    const run = this.queue.then(async () => {
      if (this.disposed) return;
      try {
        await task();
      } catch (error) {
        this.host.onError?.(error instanceof Error ? error.message : String(error));
      }
    });
    this.queue = run;
    return run;
  }

  private async save() {
    // A conflict means the disk moved on: merge and try again. Bounded, in
    // case something keeps rewriting the file as fast as we save it.
    for (let attempt = 0; attempt < 4; attempt++) {
      const text = this.view.state.doc.toString();
      if (text === this.base.text) return;
      const content = serialize(this.base, text);
      const outcome = await this.host.save(this.fileId, content, this.base.hash);
      if (outcome.status === "saved") {
        this.base = fromRaw(content, outcome.hash);
        this.host.onSynced?.(outcome);
        // Typed during the round trip? That's the next save's job.
        if (!this.disposed && this.dirty && !this.timer) this.schedule(IDLE_SAVE_MS);
        return;
      }
      if (this.disposed) return;
      this.merge(outcome.disk);
      this.host.onMerged?.(outcome.disk);
    }
    throw new Error("The file keeps changing on disk; your edits are not saved yet.");
  }

  /** Fold the disk version into the buffer and adopt it as the new base. */
  private merge(doc: FileDoc) {
    const theirs = fromRaw(doc.content, doc.hash);
    const changes = rebase(this.base.text, this.view.state.doc.toString(), theirs.text);
    this.base = theirs;
    if (changes.empty) return;
    this.view.dispatch({
      changes,
      annotations: [external.of(true), Transaction.addToHistory.of(false)],
    });
  }
}
