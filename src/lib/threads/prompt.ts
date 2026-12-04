/** "Copy as prompt": a thread, phrased so it can be pasted to any agent. */

import type { ThreadKind } from "../types";

export const KIND_LABEL: Record<ThreadKind, string> = {
  question: "Question",
  changeRequest: "Change request",
  note: "Note",
};

export interface PromptInput {
  relPath: string;
  kind: ThreadKind;
  quote: string;
  /** One-based line range of the quote, when it can still be found. */
  lines: { from: number; to: number } | null;
  /** The user's messages, oldest first. */
  messages: string[];
}

export function threadPrompt({ relPath, kind, quote, lines, messages }: PromptInput): string {
  const where = lines
    ? lines.from === lines.to
      ? ` (line ${lines.from})`
      : ` (lines ${lines.from}–${lines.to})`
    : "";
  const quoted = quote
    .split("\n")
    .map((line) => `> ${line}`.trimEnd())
    .join("\n");
  const ask =
    kind === "question"
      ? "I have a question about this. Answer it; don't change the file unless I ask."
      : "Please make this change in the file.";
  const body = messages.length === 1 ? messages[0] : messages.map((m) => `- ${m}`).join("\n");
  return `In \`${relPath}\`${where}, about this text:\n\n${quoted}\n\n${ask}\n\n${body}\n`;
}
