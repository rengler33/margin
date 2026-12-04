import { describe, expect, it } from "vitest";
import { threadPrompt } from "./prompt";

describe("threadPrompt", () => {
  it("gives the file, the lines, the quote and the request", () => {
    expect(
      threadPrompt({
        relPath: "specs/auth-redesign.md",
        kind: "changeRequest",
        quote: "rotate on every use and are **revoked on reuse**",
        lines: { from: 12, to: 12 },
        messages: ["Reuse should revoke the whole token family."],
      }),
    ).toBe(
      "In `specs/auth-redesign.md` (line 12), about this text:\n\n" +
        "> rotate on every use and are **revoked on reuse**\n\n" +
        "Please make this change in the file.\n\n" +
        "Reuse should revoke the whole token family.\n",
    );
  });

  it("quotes every line and lists a longer thread", () => {
    const prompt = threadPrompt({
      relPath: "a.md",
      kind: "question",
      quote: "first line\n\nthird line",
      lines: { from: 3, to: 5 },
      messages: ["Why?", "And when?"],
    });
    expect(prompt).toContain("(lines 3–5)");
    expect(prompt).toContain("> first line\n>\n> third line");
    expect(prompt).toContain("don't change the file unless I ask");
    expect(prompt).toContain("- Why?\n- And when?");
  });

  it("omits the line range for text that can no longer be found", () => {
    const prompt = threadPrompt({ relPath: "a.md", kind: "question", quote: "gone", lines: null, messages: ["?"] });
    expect(prompt.startsWith("In `a.md`, about this text:")).toBe(true);
  });
});
