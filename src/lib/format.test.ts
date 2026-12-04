import { describe, expect, it } from "vitest";
import { turnSummary } from "./format";
import type { TurnInfo } from "./types";

const turn = (patch: Partial<TurnInfo>): TurnInfo =>
  ({ baseline: false, authorKind: "user", revisions: 6, changes: 6, sections: [], ...patch }) as TurnInfo;

describe("turnSummary", () => {
  it("says which sections of the document a turn touched", () => {
    expect(turnSummary(turn({}))).toBe("6 edits");
    expect(turnSummary(turn({ sections: ["Goals"] }))).toBe("6 edits in “Goals”");
    expect(turnSummary(turn({ sections: ["AGENTS", "Goals"] }))).toBe("6 edits in “AGENTS” and “Goals”");
    // Not "and 2 others", which reads as two other files.
    expect(turnSummary(turn({ sections: ["AGENTS", "Goals", "Usage"] }))).toBe(
      "6 edits in “AGENTS” and 2 other sections",
    );
  });

  it("names the frontmatter as what it is", () => {
    expect(turnSummary(turn({ revisions: 1, sections: ["frontmatter"] }))).toBe("1 edit in the frontmatter");
    expect(turnSummary(turn({ authorKind: "external", sections: ["frontmatter", "Goals"] }))).toBe(
      "Changed outside Margin · the frontmatter and “Goals”",
    );
  });
});
