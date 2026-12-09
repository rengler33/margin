/**
 * An in-memory backend for running the interface in a plain browser.
 *
 * It models just enough of margin-core (revisions, read markers, conflicts)
 * for the UI to behave as it does in the app, seeded with the project from
 * the design mockups. `window.__mock` lets tests play the part of an agent
 * writing to disk.
 */

import { frontmatterLines } from "./markdown/frontmatter";
import { sectionAt } from "./markdown/sections";
import type { Backend, Unlisten } from "./ipc";
import { diffItems, tokens } from "./review/linediff";
import { splitLines } from "./review/redline";
import { movedPath } from "./tree";
import type {
  AgentInfo,
  AgentState,
  AuthorKind,
  CommentChanges,
  CommitInfo,
  ExternalSession,
  FileDiff,
  FileDoc,
  FileEntry,
  GitStatus,
  Hunk,
  HunkRef,
  Platform,
  Point,
  PointInfo,
  ProjectState,
  RecentFile,
  RecentProject,
  RevisionInfo,
  RunInfo,
  SessionInfo,
  SessionScope,
  ThreadInfo,
  Timeline,
  TimelineEntry,
  TurnInfo,
} from "./types";

const AUTH_V1 = `# Auth Redesign

> Draft · Target: Q1 rollout

## Summary

We will replace long-lived session cookies with short-lived access tokens and a rotating refresh token. The goal is to cut session-hijack exposure without asking people to sign in more often.

## Goals

- Access tokens expire after **15 minutes**.
- Refresh tokens rotate on every use and are **revoked on reuse**.
- No change to the sign-in flow for existing users.

## Token refresh

The client refreshes silently when an API call returns \`401\` with \`token_expired\`. Refresh tokens are stored in an httpOnly cookie on the main domain.

## Open questions

- Do mobile clients share the refresh endpoint, or get their own?
`;

const AUTH_V2 = `# Auth Redesign

> Draft · Target: Q1 rollout

## Summary

We will replace long-lived session cookies with short-lived access tokens and a rotating refresh token. The goal is to cut session-hijack exposure without asking people to sign in more often.

## Goals

- Access tokens expire after **15 minutes**.
- Refresh tokens rotate on every use and are **revoked on reuse**.
- No change to the sign-in flow for existing users.

## Token refresh

The client refreshes silently when an API call returns \`401\` with \`token_expired\`. Refresh tokens are stored in an httpOnly cookie scoped to \`/auth\`, so ordinary page requests never carry them.

If two tabs refresh at once, the second request reuses the first response instead of rotating again.

## Open questions

- Do mobile clients share the refresh endpoint, or get their own?
- How long do we keep revoked token IDs?
`;

const ROLLOUT = `# Rollout plan

## Phases

1. Internal dogfood behind \`auth_v2\`
2. 5% of web traffic
3. Everyone, with the old cookie path kept for one release

## Checklist

- [x] Token service deployed to staging
- [x] Dashboards for refresh failures
- [ ] Load test the refresh endpoint
- [ ] Write the rollback runbook

## Risks

| Risk | Likelihood | Mitigation |
|------|:----------:|------------|
| Refresh storms after deploy | Medium | Jittered expiry, **per-client** backoff |
| Clock skew on mobile | Low | 60s leeway on \`exp\` |

\`\`\`ts
export function shouldRefresh(token: AccessToken, now = Date.now()): boolean {
  // Refresh a little early so requests in flight don't race the expiry.
  return token.expiresAt - now < 60_000;
}
\`\`\`

---

See [the auth spec](../specs/auth-redesign.md) for background.
`;

const FILES: Array<{
  path: string;
  content: string;
  unreadFrom?: string;
  git?: GitStatus;
  /** Commits from before the project was opened, oldest first. */
  earlier?: Array<{ summary: string; content: string }>;
}> = [
  { path: "specs/auth-redesign.md", content: AUTH_V2, unreadFrom: AUTH_V1, git: "modified" },
  { path: "specs/billing-v2.md", content: "# Billing v2\n\nInvoices split by workspace.\n" },
  { path: "specs/rate-limits.md", content: "# Rate limits\n\nPer-key token buckets.\n" },
  { path: "plans/rollout-plan.md", content: ROLLOUT, unreadFrom: "# Rollout plan\n", git: "modified" },
  { path: "plans/migration-tasks.md", content: "# Migration tasks\n\n- [ ] Backfill token families\n" },
  {
    path: "docs/architecture.md",
    content:
      "# Architecture\n\nEvery request goes through the gateway, which checks the token before anything else runs.\n\n```ts\nexport async function handle(request: Request) {\n  const session = await verify(request);\n  return route(session, request);\n}\n```\n\nA request without a valid token never reaches a handler. Use `verify` on its own in tests.\n\n```mermaid\nflowchart LR\n  Client -->|request| Gateway{Token valid?}\n  Gateway -->|yes| Handler[Route to handler]\n  Gateway -->|no| Reject([401])\n```\n\n- Tokens are checked once per request.\n- Handlers trust the session they are given.\n\n---\n\n## Limits\n\n> Keep handlers small.\n\n1. First\n2. Second\n\n| Name | Limit |\n| --- | --- |\n| free | 10 |\n\n    indented code\n\nSetext heading\n---\n\n- [ ] A task\n\n***\n\nLast paragraph of the file, with **bold** and a [link](https://example.com).\n",
  },
  { path: "docs/glossary.md", content: "# Glossary\n" },
  {
    // Nothing has changed since it was opened: its history is all commits.
    path: "README.md",
    content: "# example-api\n\nThe Example API service.\n\n## Running it\n\n`make dev`, then open port 8080.\n",
    earlier: [
      { summary: "Add a README", content: "# example-api\n" },
      { summary: "Say what the service is", content: "# example-api\n\nThe Example API service.\n" },
    ],
  },
  { path: "CLAUDE.md", content: "# Notes for Claude\n\nRun `make test` before committing.\n" },
];

type MockRevision = RevisionInfo & { content: string };

interface MockFile {
  entry: FileEntry;
  content: string;
  revisions: MockRevision[];
  readRev: number | null;
  /** What the reader has seen, once individual changes have been kept. */
  readContent: string | null;
  earlier: Array<{ summary: string; content: string }>;
}

// A rough stand-in for the engine's diff, enough to exercise the review UI.

function lineHunks(oldText: string, newText: string): HunkRef[] {
  const hunks: HunkRef[] = [];
  for (const run of diffItems(splitLines(oldText), splitLines(newText))) {
    const last = hunks[hunks.length - 1];
    if (last && last.oldStart + last.oldLines === run.fromA && last.newStart + last.newLines === run.fromB) {
      last.oldLines += run.toA - run.fromA;
      last.newLines += run.toB - run.fromB;
    } else {
      hunks.push({
        oldStart: run.fromA,
        oldLines: run.toA - run.fromA,
        newStart: run.fromB,
        newLines: run.toB - run.fromB,
      });
    }
  }
  return hunks;
}

const sectionOf = (lines: string[], index: number): string | null =>
  sectionAt((i) => lines[i], Math.min(index, lines.length - 1), frontmatterLines(lines.join("\n")));

function describe(oldText: string, newText: string) {
  const oldLines = splitLines(oldText);
  const newLines = splitLines(newText);
  const words = (lines: string[]) => tokens(lines.join("\n")).filter((t) => t.trim());
  return lineHunks(oldText, newText).map((ref) => {
    const before = words(oldLines.slice(ref.oldStart, ref.oldStart + ref.oldLines));
    const after = words(newLines.slice(ref.newStart, ref.newStart + ref.newLines));
    const runs = diffItems(before, after);
    return {
      ...ref,
      wordsAdded: runs.reduce((n, r) => n + r.toB - r.fromB, 0),
      wordsRemoved: runs.reduce((n, r) => n + r.toA - r.fromA, 0),
      section: ref.newLines ? sectionOf(newLines, ref.newStart) : sectionOf(oldLines, ref.oldStart),
      oldText: oldLines.slice(ref.oldStart, ref.oldStart + ref.oldLines).join("\n"),
      newText: newLines.slice(ref.newStart, ref.newStart + ref.newLines).join("\n"),
    };
  });
}

function splice(lines: string[], start: number, count: number, replacement: string[]): string {
  const out = [...lines.slice(0, start), ...replacement, ...lines.slice(start + count)];
  return out.length ? out.join("\n") + "\n" : "";
}

/** Not a real hash; only needs to change when the content does. */
function hashOf(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0).toString(16).padStart(8, "0") + text.length.toString(16);
}

export function mockBackend(): Backend {
  const params = new URLSearchParams(location.search);
  const listeners = new Map<string, Set<(payload: never) => void>>();
  const emit = (event: string, payload: unknown) => {
    for (const handler of listeners.get(event) ?? []) handler(payload as never);
  };

  let nextRev = 1;
  const minutesAgo = (m: number) => Date.now() - m * 60_000;
  const files = new Map<number, MockFile>();
  const settings: Record<string, string> = {};

  const addRevision = (
    file: MockFile,
    content: string,
    kind: AuthorKind,
    at: number,
    baseline = false,
    name: string | null = null,
  ) => {
    const previous = file.revisions[file.revisions.length - 1];
    // Each of an agent's runs is a turn of its own.
    const continues = previous && previous.authorKind === kind && !previous.baseline && kind !== "ai";
    const revision = {
      id: nextRev++,
      fileId: file.entry.id,
      parentId: previous?.id ?? null,
      turnId: continues ? previous.turnId : nextRev,
      blobHash: hashOf(content),
      authorKind: kind,
      authorName: name,
      createdAt: at,
      gitCommit: null,
      aiAssisted: false,
      baseline,
      content,
    };
    file.revisions.push(revision);
    file.content = content;
    file.entry.lastAuthorKind = kind;
    file.entry.lastAuthorName = name;
    file.entry.lastChangedAt = at;
    return revision;
  };

  FILES.forEach((seed, index) => {
    const file: MockFile = {
      entry: {
        id: index + 1,
        relPath: seed.path,
        unread: false,
        openThreads: 0,
        gitStatus: seed.git ?? null,
        lastAuthorKind: "external",
        lastAuthorName: null,
        lastChangedAt: 0,
      },
      content: "",
      revisions: [],
      readRev: null,
      readContent: null,
      earlier: seed.earlier ?? [],
    };
    if (seed.unreadFrom && seed.path.endsWith("auth-redesign.md")) {
      // Three turns since the last read: someone else, you, someone else.
      file.readRev = addRevision(file, seed.unreadFrom, "external", minutesAgo(180), true).id;
      const question = "- How long do we keep revoked token IDs?\n";
      addRevision(file, seed.unreadFrom + question, "external", minutesAgo(11));
      addRevision(file, (seed.unreadFrom + question).replace("existing users", "current users"), "user", minutesAgo(9));
      addRevision(file, seed.content.replace("existing users", "current users"), "external", minutesAgo(4));
    } else if (seed.unreadFrom) {
      file.readRev = addRevision(file, seed.unreadFrom, "external", minutesAgo(180), true).id;
      addRevision(file, seed.content, "external", minutesAgo(4));
    } else {
      file.readRev = addRevision(file, seed.content, "external", minutesAgo(600 + index), true).id;
    }
    files.set(file.entry.id, file);
  });

  const readText = (file: MockFile): string | null =>
    file.readContent ?? file.revisions.find((r) => r.id === file.readRev)?.content ?? null;
  const isUnread = (file: MockFile) => readText(file) !== file.content;

  // Threads, seeded with the conversation from the mockups.
  let nextThread = 1;
  let nextComment = 1;
  const threads: ThreadInfo[] = [];
  const seedThread = (path: string, kind: ThreadInfo["kind"], quote: string, bodies: string[], status: ThreadInfo["status"] = "open") => {
    const file = [...files.values()].find((f) => f.entry.relPath === path)!;
    const at = file.content.indexOf(quote);
    threads.push({
      id: nextThread++,
      fileId: file.entry.id,
      kind,
      status,
      quote,
      prefix: file.content.slice(Math.max(0, at - 32), at),
      suffix: file.content.slice(at + quote.length, at + quote.length + 32),
      offsetHint: at,
      createdRev: file.revisions[file.revisions.length - 1].id,
      createdAt: minutesAgo(20),
      comments: bodies.map((body, i) => ({
        id: nextComment++,
        authorKind: "user",
        authorName: null,
        body,
        createdAt: minutesAgo(20 - i),
        changes: null,
      })),
    });
  };
  seedThread("specs/auth-redesign.md", "question", "stored in an httpOnly cookie scoped to `/auth`", [
    "Why scope it to /auth instead of the whole domain?",
  ]);
  seedThread("specs/auth-redesign.md", "changeRequest", "**15 minutes**", ["Make the expiry configurable per client."]);
  seedThread("specs/auth-redesign.md", "note", "No change to the sign-in flow", ["Double-check this with support."], "resolved");
  seedThread("specs/billing-v2.md", "question", "Invoices split by workspace", ["Per workspace or per seat?"]);
  const openThreads = (fileId: number) =>
    threads.filter((t) => t.fileId === fileId && t.status === "open").length;
  const thread = (id: number) => {
    const found = threads.find((t) => t.id === id);
    if (!found) throw new Error(`unknown thread ${id}`);
    return found;
  };
  const info = ({ content: _content, ...revision }: MockRevision): RevisionInfo => revision;

  /** A file's commits, newest first, each with the file before and after.
   * For a file with earlier commits, all were made before it was first seen,
   * the newest just before, as it was then. Otherwise the one commit was
   * made just after it was first seen, as in the mockups. */
  const commitsOf = (file: MockFile): Array<CommitInfo & { content: string; before: string }> => {
    const first = file.revisions[0];
    const history = [
      ...file.earlier.map((commit, i) => ({
        ...commit,
        id: `${(i + 11).toString(16)}7c40e9d15a82f36b0c4d7e1a9f2853b6c0d4e`.padEnd(40, "0"),
        at: first.createdAt - (file.earlier.length - i) * 3_600_000,
      })),
      {
        summary: file.earlier.length ? "Explain how to run it" : "Draft auth redesign spec",
        content: first.content,
        id: "a3f91c2d0b6e4f5a8c7d9e1f2a3b4c5d6e7f8091",
        at: first.createdAt + (file.earlier.length ? -60_000 : 60_000),
      },
    ];
    return history
      .map((commit, i) => ({
        ...commit,
        author: "You",
        aiAssisted: false,
        before: history[i - 1]?.content ?? "",
      }))
      .reverse();
  };

  const resolve = (file: MockFile, point: Point): { info: PointInfo; content: string; chain: number | null } => {
    const at = (revision: MockRevision | undefined, content: string) => ({
      info: { point, at: revision?.createdAt ?? null, revision: revision ? info(revision) : null, commit: null },
      content,
      chain: revision?.id ?? 0,
    });
    switch (point.type) {
      case "now":
        return at(file.revisions[file.revisions.length - 1], file.content);
      case "lastRead":
        return at(file.revisions.find((r) => r.id === file.readRev), readText(file) ?? "");
      case "revision": {
        const revision = file.revisions.find((r) => r.id === point.id);
        if (!revision) throw new Error(`unknown revision id ${point.id}`);
        return at(revision, revision.content);
      }
      case "commit":
      case "beforeCommit": {
        const found = commitsOf(file).find((c) => c.id === point.id);
        if (!found) throw new Error(`unknown commit ${point.id}`);
        const { content, before, ...commit } = found;
        return {
          info: { point, at: commit.at, revision: null, commit },
          content: point.type === "commit" ? content : before,
          chain: null,
        };
      }
    }
  };

  const diffOf = (file: MockFile, from: Point, to: Point): FileDiff => {
    const a = resolve(file, from);
    const b = resolve(file, to);
    const between =
      a.chain !== null && b.chain !== null && b.chain > a.chain
        ? file.revisions.filter((r) => r.id > a.chain! && r.id <= b.chain!)
        : [];
    const hunks: Hunk[] = describe(a.content, b.content).map(({ oldText, newText, ...hunk }) => {
      // Whoever first wrote the new lines (or first dropped the old ones).
      const author = between.find((r) =>
        newText ? r.content.includes(newText) : !r.content.includes(oldText),
      );
      return {
        ...hunk,
        author: author
          ? {
              kind: author.authorKind,
              name: author.authorName,
              revisionId: author.id,
              turnId: author.turnId,
              at: author.createdAt,
            }
          : null,
      };
    });
    return {
      fileId: file.entry.id,
      relPath: file.entry.relPath,
      from: a.info,
      to: b.info,
      old: a.content,
      new: b.content,
      hunks,
      stats: {
        changes: hunks.length,
        wordsAdded: hunks.reduce((n, h) => n + h.wordsAdded, 0),
        wordsRemoved: hunks.reduce((n, h) => n + h.wordsRemoved, 0),
      },
      canKeep: from.type === "lastRead" && to.type === "now" && a.info.revision !== null,
      canRevert: to.type === "now",
    };
  };

  const findHunk = (diff: FileDiff, ref: HunkRef) => {
    const hunk = diff.hunks.find(
      (h) =>
        h.oldStart === ref.oldStart &&
        h.oldLines === ref.oldLines &&
        h.newStart === ref.newStart &&
        h.newLines === ref.newLines,
    );
    if (!hunk) throw new Error("The file has changed since this comparison was made. Review it again.");
    return hunk;
  };

  const turnsOf = (file: MockFile): TurnInfo[] => {
    const turns: TurnInfo[] = [];
    for (const revision of [...file.revisions].reverse()) {
      const last = turns[turns.length - 1];
      if (last && last.id === revision.turnId) {
        last.startedAt = revision.createdAt;
        last.parentRev = revision.parentId;
        last.revisions++;
        continue;
      }
      turns.push({
        id: revision.turnId,
        fileId: file.entry.id,
        relPath: file.entry.relPath,
        authorKind: revision.authorKind,
        authorName: revision.authorName,
        startedAt: revision.createdAt,
        endedAt: revision.createdAt,
        parentRev: revision.parentId,
        lastRev: revision.id,
        revisions: 1,
        baseline: revision.baseline,
        gitCommit: null,
        aiAssisted: false,
        changes: 0,
        wordsAdded: 0,
        wordsRemoved: 0,
        sections: [],
      });
    }
    for (const turn of turns) {
      const before = file.revisions.find((r) => r.id === turn.parentRev)?.content ?? "";
      const after = file.revisions.find((r) => r.id === turn.lastRev)!.content;
      const hunks = describe(before, after);
      turn.changes = hunks.length;
      turn.wordsAdded = hunks.reduce((n, h) => n + h.wordsAdded, 0);
      turn.wordsRemoved = hunks.reduce((n, h) => n + h.wordsRemoved, 0);
      turn.sections = [...new Set(hunks.map((h) => h.section).filter((s): s is string => !!s))];
    }
    return turns;
  };

  // Folders with no markdown in them, as a code project has.
  const bareFolders = new Set(["scripts", "src", "src/api", "src/api/handlers", "src/auth", "src/db", "tests"]);
  // The files that aren't markdown, as a code project has.
  let otherFiles = [
    ".gitignore",
    "package.json",
    "tsconfig.json",
    "docs/rollout-budget.xlsx",
    "docs/token-flow.png",
    "scripts/deploy.sh",
    "specs/auth-threat-model.pdf",
    "src/index.ts",
    "src/api/handlers/login.ts",
    "src/api/handlers/refresh.ts",
    "src/api/router.ts",
    "src/auth/session.ts",
    "src/auth/tokens.ts",
    "src/db/schema.sql",
    "tests/auth.test.ts",
  ];
  const folders = (): string[] => {
    const all = new Set(bareFolders);
    const paths = [...otherFiles, ...[...files.values()].map((file) => file.entry.relPath)];
    for (const path of paths) {
      const parts = path.split("/").slice(0, -1);
      parts.forEach((_, i) => all.add(parts.slice(0, i + 1).join("/")));
    }
    return [...all].sort();
  };

  /** As the engine checks the name of a new file or folder. */
  const newPath = (folder: string, name: string): string => {
    const trimmed = name.trim();
    if (!trimmed) throw new Error("Give it a name.");
    if (trimmed === "." || trimmed === ".." || /[/\\]/.test(trimmed)) {
      throw new Error(`“${trimmed}” can't be a name: it has to be one name, with no slashes.`);
    }
    if (folder && !folders().includes(folder)) throw new Error(`${folder} doesn't exist`);
    return folder ? `${folder}/${trimmed}` : trimmed;
  };
  const taken = (path: string) =>
    folders().some((f) => f.toLowerCase() === path.toLowerCase()) ||
    otherFiles.some((f) => f.toLowerCase() === path.toLowerCase()) ||
    [...files.values()].some((f) => f.entry.relPath.toLowerCase() === path.toLowerCase());

  /** As the engine moves a file or folder: `apply` moves what is at `from`
   * to the path it is given. */
  const move = (from: string, into: string, apply: (to: string) => void): string => {
    if (into && !folders().includes(into)) throw new Error(`${into} doesn't exist`);
    const name = from.slice(from.lastIndexOf("/") + 1);
    const to = into ? `${into}/${name}` : name;
    if (to === from) return to;
    if (taken(to)) {
      const place = into ? `in “${into}”` : "at the top of the project";
      throw new Error(`There is already a “${name}” ${place}.`);
    }
    apply(to);
    emit("project:updated", state());
    return to;
  };

  const state = (): ProjectState => ({
    id: "mock",
    name: "example-api",
    path: "/Users/you/code/example-api",
    displayPath: "~/code/example-api",
    kind: "folder",
    files: [...files.values()]
      .map((f) => ({ ...f.entry, unread: isUnread(f), openThreads: openThreads(f.entry.id) }))
      .sort((a, b) => a.relPath.localeCompare(b.relPath)),
    folders: folders(),
    otherFiles: [...otherFiles].sort(),
    git: {
      branch: "main",
      head: "a3f91c2",
      uncommitted: [...files.values()].filter((f) => f.entry.gitStatus).length,
    },
    revisionCount: 409 + nextRev,
  });

  const docOf = (file: MockFile): FileDoc => {
    const revision = info(file.revisions[file.revisions.length - 1]);
    const read = file.revisions.find((r) => r.id === file.readRev);
    const since = file.revisions.filter((r) => !read || r.id > read.id);
    const pending = describe(readText(file) ?? "", file.content);
    return {
      fileId: file.entry.id,
      relPath: file.entry.relPath,
      content: file.content,
      hash: hashOf(file.content),
      revision,
      unread: isUnread(file)
        ? {
            sinceRev: read?.id ?? null,
            sinceAt: read?.createdAt ?? null,
            changes: pending.length,
            wordsAdded: pending.reduce((n, h) => n + h.wordsAdded, 0),
            wordsRemoved: pending.reduce((n, h) => n + h.wordsRemoved, 0),
            authors: [...new Set(since.map((r) => r.authorKind))].map((kind) => ({
              kind,
              name: since.find((r) => r.authorKind === kind)?.authorName ?? null,
              turns: new Set(since.filter((r) => r.authorKind === kind).map((r) => r.turnId)).size,
            })),
          }
        : null,
    };
  };

  const get = (id: number) => {
    const file = files.get(id);
    if (!file) throw new Error(`unknown file id ${id}`);
    return file;
  };

  let recents: RecentProject[] = [
    { id: "mock", name: "example-api", path: "/Users/you/code/example-api", displayPath: "~/code/example-api", kind: "folder", markdownFiles: 14, unread: 2, lastOpenedAt: Date.now(), missing: false },
    { id: "b", name: "billing-service", path: "/Users/you/code/billing-service", displayPath: "~/code/billing-service", kind: "folder", markdownFiles: 6, unread: 0, lastOpenedAt: Date.now() - 86_400_000, missing: false },
    { id: "d", name: "docs-site", path: "/Users/you/code/docs-site", displayPath: "~/code/docs-site", kind: "folder", markdownFiles: 38, unread: 0, lastOpenedAt: Date.now() - 5 * 86_400_000, missing: false },
    { id: "n", name: "design-notes", path: "/Users/you/notes/design-notes", displayPath: "~/notes/design-notes", kind: "folder", markdownFiles: 21, unread: 0, lastOpenedAt: Date.now() - 12 * 86_400_000, missing: false },
    { id: "o", name: "old-prototype", path: "/Users/you/code/old-prototype", displayPath: "~/code/old-prototype", kind: "folder", markdownFiles: 3, unread: 0, lastOpenedAt: Date.now() - 52 * 86_400_000, missing: true },
  ];

  const day = 86_400_000;
  const inMock = (relPath: string, at: number, unread = false): RecentFile => ({
    name: relPath.split("/").pop() ?? relPath,
    path: `/Users/you/code/example-api/${relPath}`,
    displayFolder: `~/code/example-api${relPath.includes("/") ? `/${relPath.slice(0, relPath.lastIndexOf("/"))}` : ""}`,
    projectId: "mock",
    projectPath: "/Users/you/code/example-api",
    projectKind: "folder",
    relPath,
    at,
    unread,
    missing: false,
  });
  const alone = (path: string, at: number, missing = false): RecentFile => ({
    name: path.split("/").pop() ?? path,
    path,
    displayFolder: path.slice(0, path.lastIndexOf("/")).replace("/Users/you", "~"),
    projectId: `file:${path}`,
    projectPath: path,
    projectKind: "file",
    relPath: path.split("/").pop() ?? path,
    at,
    unread: false,
    missing,
  });
  let recentFiles: RecentFile[] = [
    inMock("specs/auth-redesign.md", Date.now() - 600_000, true),
    alone("/Users/you/Desktop/standup-notes.md", Date.now() - 3_600_000),
    inMock("plans/rollout-plan.md", Date.now() - day),
    { ...inMock("pricing.md", Date.now() - 2 * day), path: "/Users/you/code/billing-service/pricing.md", displayFolder: "~/code/billing-service", projectId: "b", projectPath: "/Users/you/code/billing-service" },
    alone("/Users/you/Documents/old-ideas.md", Date.now() - 30 * day, true),
  ];

  const goto = (view: string) => {
    const url = new URL(location.href);
    url.searchParams.set("view", view);
    location.href = url.toString();
  };

  /** Stand in for an agent (or anything else) writing the file on disk. */
  const externalWrite = (path: string, content: string) => {
    const file = [...files.values()].find((f) => f.entry.relPath === path);
    if (!file) throw new Error(`no such file ${path}`);
    const revision = addRevision(file, content, "external", Date.now());
    const { content: _content, ...info } = revision;
    emit("file:changed", {
      fileId: file.entry.id,
      relPath: path,
      kind: { type: "modified" },
      revision: info,
    });
    emit("project:updated", state());
  };
  // `emit` stands in for the menu bar and the sidebar's right-click menu,
  // which a browser doesn't have: `emit("menu", "new-file")`,
  // `emit("tree:new", { kind: "folder", folder: "plans" })`, `emit("tree:trash", 3)`.
  Object.assign(window, { __mock: { externalWrite, files, state, emit } });

  // An agent, as the Threads tab sees one. A run plays out on timers: it
  // reads, edits the file if a change was asked for, and replies.
  // `?agent=missing` is Claude Code not being installed.
  const claude: AgentInfo = {
    id: "claude-code",
    name: "Claude",
    installed: params.get("agent") !== "missing",
    installHint: "Install Claude Code from claude.com/claude-code, then run claude in a terminal once to sign in.",
    canFork: true,
  };
  const NO_SESSION: SessionInfo = {
    started: false,
    conversations: 0,
    updatedAt: null,
    startsFromCopy: false,
  };
  const STEP_MS = 900;
  let session: SessionInfo = { ...NO_SESSION };
  let nextRun = 1;
  const runs: RunInfo[] = [];
  let step: ReturnType<typeof setTimeout> | null = null;
  // `?sessions=none` is a project the agent hasn't been used in; `=many`,
  // one it has been used in a lot.
  const here = (id: string, title: string, minutes: number, messages: number): ExternalSession => ({
    id,
    title,
    lastUsedAt: minutesAgo(minutes),
    messages,
    folder: null,
  });
  const theirSessions: Record<SessionScope, ExternalSession[]> = {
    project:
      params.get("sessions") === "none"
        ? []
        : params.get("sessions") === "many"
          ? Array.from({ length: 14 }, (_, i) => here(`s-${i}`, `Review the rollout plan, part ${i + 1}`, 200 + i * 1500, 8 + i))
          : [
              here("s-auth", "Draft the auth redesign spec with refresh-token rotation", 226, 48),
              { ...here("s-tests", "Fix the flaky rate-limit tests", 1520, 12), folder: "~/code/example-api/tests" },
              here("s-billing", "Plan the billing v2 migration", 4500, 96),
            ],
    elsewhere: [
      { ...here("o-invoices", "Why do invoices round down in the monthly export?", 95, 22), folder: "~/code/billing-service" },
      { ...here("o-nav", "Rewrite the docs navigation", 2980, 64), folder: "~/code/docs-site" },
      { ...here("o-notes", "Summarise last week’s design notes", 9200, 7), folder: "~/notes/design-notes" },
    ],
  };
  const active = (run: RunInfo) => run.status === "queued" || run.status === "running";

  const agentState = (): AgentState => {
    // What is waiting or working, and each thread's last run.
    const latest = new Map<number, number>();
    for (const run of runs) for (const id of run.threadIds) latest.set(id, run.id);
    return structuredClone({
      agent: claude,
      agents: [claude],
      defaultAgent: claude.id,
      session,
      runs: runs.filter((run) => active(run) || run.threadIds.some((id) => latest.get(id) === run.id)),
    });
  };
  const announce = () => emit("agent:updated", agentState());

  const finish = (run: RunInfo, status: RunInfo["status"], error: string | null = null) => {
    run.status = status;
    run.error = error;
    run.progress = null;
    run.endedAt = Date.now();
    announce();
    startNext();
  };

  const startNext = () => {
    if (runs.some((run) => run.status === "running")) return;
    const run = runs.find((r) => r.status === "queued");
    if (!run) return;
    run.status = "running";
    run.startedAt = Date.now();
    if (!claude.installed) {
      finish(run, "failed", `Claude isn’t installed. ${claude.installHint}`);
      return;
    }
    const sent = run.threadIds.map(thread).filter((t) => t.status === "open");
    if (!sent.length) {
      finish(run, "failed", "The thread is no longer open.");
      return;
    }
    session = {
      ...session,
      started: true,
      startsFromCopy: false,
      conversations: session.conversations + 1,
      updatedAt: Date.now(),
    };
    const file = get(sent[0].fileId);
    const name = file.entry.relPath.slice(file.entry.relPath.lastIndexOf("/") + 1);
    let changes: CommentChanges | null = null;

    const edit = () => {
      const asked = sent.filter((t) => t.kind === "changeRequest" && file.content.includes(t.quote));
      if (!asked.length) return;
      const before = file.revisions[file.revisions.length - 1].id;
      const content = asked.reduce((text, t) => text.replace(t.quote, `${t.quote} by default`), file.content);
      const revision = addRevision(file, content, "ai", Date.now(), false, claude.name);
      changes = { count: asked.length, fromRev: before, toRev: revision.id };
      emit("file:changed", {
        fileId: file.entry.id,
        relPath: file.entry.relPath,
        kind: { type: "modified" },
        revision: info(revision),
      });
      emit("project:updated", state());
    };
    const reply = () => {
      for (const t of sent) {
        const changed = changes !== null && t.kind === "changeRequest";
        t.comments.push({
          id: nextComment++,
          authorKind: "ai",
          authorName: claude.name,
          body: changed
            ? "Done. It now reads as a default, and I left the rest of the section as it was."
            : "It follows from the goal stated above it. Nothing else in the file depends on it, so it can stay as written.",
          createdAt: Date.now(),
          changes,
        });
      }
      emit("store:changed", null);
      emit("project:updated", state());
    };

    const script: Array<[string, () => void]> = [
      ["Reading the thread", () => {}],
      [`Reading ${name}`, () => {}],
    ];
    if (sent.some((t) => t.kind === "changeRequest")) script.push([`Editing ${name}`, edit]);
    script.push(["Replying", reply]);
    const play = (at: number) => {
      const [progress, action] = script[at];
      run.progress = progress;
      announce();
      step = setTimeout(() => {
        action();
        if (at + 1 < script.length) play(at + 1);
        else finish(run, "done");
      }, STEP_MS);
    };
    play(0);
  };

  /** The session can't be changed under a run, as in the engine. */
  const changeSession = (change: () => void) => {
    if (runs.some(active)) throw new Error("Wait for Claude to finish, or stop it, first");
    change();
    announce();
  };

  return {
    view: params.get("view") === "welcome" ? "welcome" : "main",
    platform: (params.get("platform") as Platform) ?? "macos",
    mock: true,

    recentProjects: async () => (params.has("empty") ? [] : recents),
    recentFiles: async () => (params.has("empty") ? [] : recentFiles),
    openProject: async () => {
      goto("main");
      return state();
    },
    pickProjectFolder: async () => {
      goto("main");
      return state();
    },
    pickSingleFile: async () => {
      goto("main");
      return state();
    },
    currentProject: async () => state(),
    closeProject: async () => goto("welcome"),
    relinkProject: async () => false,
    forgetProject: async () => {},
    removeRecentProject: async (id) => {
      recents = recents.filter((p) => p.id !== id);
      recentFiles = recentFiles.filter((f) => f.projectId !== id);
    },
    removeRecentFile: async (path) => {
      const gone = recentFiles.find((f) => f.path === path);
      recentFiles = recentFiles.filter((f) => f.path !== path);
      // Opened on its own, it is that project's entry too.
      if (gone?.projectKind === "file") recents = recents.filter((p) => p.id !== gone.projectId);
    },

    createFile: async (folder, name) => {
      let path = newPath(folder, name);
      if (!/\.(md|markdown)$/i.test(path)) path += ".md";
      const called = path.slice(path.lastIndexOf("/") + 1);
      if (taken(path)) throw new Error(`There is already a “${called}” here.`);
      const id = Math.max(0, ...files.keys()) + 1;
      const file: MockFile = {
        entry: {
          id,
          relPath: path,
          unread: false,
          openThreads: 0,
          gitStatus: "untracked",
          lastAuthorKind: "user",
          lastAuthorName: null,
          lastChangedAt: 0,
        },
        content: "",
        revisions: [],
        readRev: null,
        readContent: null,
        earlier: [],
      };
      file.readRev = addRevision(file, "", "user", Date.now()).id;
      files.set(id, file);
      emit("project:updated", state());
      return id;
    },
    createFolder: async (folder, name) => {
      const path = newPath(folder, name);
      if (taken(path)) throw new Error(`There is already a “${name.trim()}” here.`);
      bareFolders.add(path);
      emit("project:updated", state());
      return path;
    },
    moveFile: async (fileId, into) => {
      const file = get(fileId);
      const from = file.entry.relPath;
      return move(from, into, (to) => {
        file.entry = { ...file.entry, relPath: to };
      });
    },
    trashFile: async (fileId) => {
      const path = get(fileId).entry.relPath;
      files.delete(fileId);
      // Its folder is still there, though it may hold no markdown now.
      const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
      if (folder) bareFolders.add(folder);
      emit("project:updated", state());
    },
    moveFolder: async (path, into) => {
      if (into === path || into.startsWith(`${path}/`)) {
        throw new Error(`“${path.slice(path.lastIndexOf("/") + 1)}” can't go inside itself.`);
      }
      if (!folders().includes(path)) throw new Error(`${path} doesn't exist`);
      return move(path, into, (to) => {
        for (const file of files.values()) {
          const moved = movedPath(file.entry.relPath, path, to);
          if (moved) file.entry = { ...file.entry, relPath: moved };
        }
        for (const folder of [...bareFolders]) {
          const moved = movedPath(folder, path, to);
          if (moved) {
            bareFolders.delete(folder);
            bareFolders.add(moved);
          }
        }
        otherFiles = otherFiles.map((file) => movedPath(file, path, to) ?? file);
      });
    },

    readFile: async (fileId) => docOf(get(fileId)),
    saveFile: async (fileId, content, baseHash) => {
      const file = get(fileId);
      const diskHash = hashOf(file.content);
      if (diskHash !== baseHash && diskHash !== hashOf(content)) {
        return { status: "conflict", disk: docOf(file) };
      }
      if (content !== file.content) {
        const wasRead = !isUnread(file);
        const revision = addRevision(file, content, "user", Date.now());
        if (wasRead) {
          file.readRev = revision.id;
          file.readContent = null;
        }
        file.entry.gitStatus ??= "modified";
      }
      emit("project:updated", state());
      const doc = docOf(file);
      return { status: "saved", hash: doc.hash, revision: doc.revision };
    },
    markRead: async (fileId) => {
      const file = get(fileId);
      file.readRev = file.revisions[file.revisions.length - 1].id;
      file.readContent = null;
      emit("project:updated", state());
    },

    fileTimeline: async (fileId): Promise<Timeline> => {
      const file = get(fileId);
      const entries: TimelineEntry[] = turnsOf(file).map((turn) => ({ type: "turn", ...turn }));
      // The commits go below the baseline, but for one made after it.
      const commits = commitsOf(file);
      const [newest, ...older] = commits.map(
        ({ content: _content, before: _before, ...commit }): TimelineEntry => ({ type: "commit", ...commit }),
      );
      if (newest.type === "commit" && newest.at > file.revisions[0].createdAt) {
        entries.splice(Math.max(0, entries.length - 1), 0, newest);
      } else {
        entries.push(newest);
      }
      entries.push(...older);
      // As the engine: the commit listed just before the file as first seen,
      // if the file was exactly as committed there.
      const seen = entries.findIndex((e) => e.type === "turn" && e.baseline);
      const below = entries[seen + 1];
      const same =
        seen !== -1 &&
        below?.type === "commit" &&
        commits.find((c) => c.id === below.id)?.content === file.revisions[0].content;
      return {
        entries,
        readRev: file.readRev,
        currentRev: file.revisions[file.revisions.length - 1].id,
        revisionCount: file.revisions.length,
        baselineCommit: same ? below.id : null,
      };
    },
    projectTimeline: async (limit, query) => {
      const q = query?.trim().toLowerCase();
      return [...files.values()]
        .flatMap(turnsOf)
        .filter((turn) => {
          if (!q) return true;
          const file = get(turn.fileId);
          const before = file.revisions.find((r) => r.id === turn.parentRev)?.content ?? "";
          const after = file.revisions.find((r) => r.id === turn.lastRev)!.content;
          return describe(before, after).some((h) => (h.oldText + "\n" + h.newText).toLowerCase().includes(q));
        })
        .sort((a, b) => b.endedAt - a.endedAt)
        .slice(0, limit);
    },
    projectCommits: async () => [
      { id: "a3f91c2d0b6e4f5a8c7d9e1f2a3b4c5d6e7f8091", author: "You", at: minutesAgo(175), summary: "Draft auth redesign spec", aiAssisted: false },
      { id: "7c02e4b19a3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f", author: "You", at: minutesAgo(60 * 26), summary: "Add auth spec skeleton", aiAssisted: false },
    ],
    contentAt: async (fileId, point) => resolve(get(fileId), point).content,
    fileDiff: async (fileId, from, to) => diffOf(get(fileId), from, to),
    keepChange: async (fileId, ref) => {
      const file = get(fileId);
      const diff = diffOf(file, { type: "lastRead" }, { type: "now" });
      const hunk = findHunk(diff, ref);
      const newLines = splitLines(diff.new).slice(hunk.newStart, hunk.newStart + hunk.newLines);
      const seen = splice(splitLines(diff.old), hunk.oldStart, hunk.oldLines, newLines);
      if (lineHunks(seen, file.content).length) {
        file.readContent = seen;
      } else {
        file.readRev = file.revisions[file.revisions.length - 1].id;
        file.readContent = null;
      }
      emit("project:updated", state());
      return diffOf(file, { type: "lastRead" }, { type: "now" });
    },
    revertChange: async (fileId, from, ref) => {
      const file = get(fileId);
      const diff = diffOf(file, from, { type: "now" });
      const hunk = findHunk(diff, ref);
      const oldLines = splitLines(diff.old).slice(hunk.oldStart, hunk.oldStart + hunk.oldLines);
      const revision = addRevision(
        file,
        splice(splitLines(diff.new), hunk.newStart, hunk.newLines, oldLines),
        "user",
        Date.now(),
      );
      emit("file:changed", {
        fileId,
        relPath: file.entry.relPath,
        kind: { type: "modified" },
        revision: info(revision),
      });
      emit("project:updated", state());
      return diffOf(file, from, { type: "now" });
    },
    restoreVersion: async (fileId, point) => {
      const file = get(fileId);
      const revision = addRevision(file, resolve(file, point).content, "user", Date.now());
      emit("file:changed", {
        fileId,
        relPath: file.entry.relPath,
        kind: { type: "modified" },
        revision: info(revision),
      });
      emit("project:updated", state());
      return docOf(file);
    },

    listThreads: async (fileId) =>
      threads
        .filter((t) => t.fileId === fileId)
        .sort((a, b) => a.offsetHint - b.offsetHint)
        .map((t) => structuredClone(t)),
    createThread: async (fileId, draft) => {
      const file = get(fileId);
      const { body, ...selector } = draft;
      const created: ThreadInfo = {
        ...selector,
        id: nextThread++,
        fileId,
        status: "open",
        createdRev: file.revisions[file.revisions.length - 1].id,
        createdAt: Date.now(),
        comments: [
          { id: nextComment++, authorKind: "user", authorName: null, body: body.trim(), createdAt: Date.now(), changes: null },
        ],
      };
      threads.push(created);
      emit("project:updated", state());
      return structuredClone(created);
    },
    replyThread: async (threadId, body) => {
      const t = thread(threadId);
      t.comments.push({
        id: nextComment++,
        authorKind: "user",
        authorName: null,
        body: body.trim(),
        createdAt: Date.now(),
        changes: null,
      });
      t.status = "open";
      emit("project:updated", state());
      return structuredClone(t);
    },
    setThreadStatus: async (threadId, status) => {
      const t = thread(threadId);
      t.status = status;
      emit("project:updated", state());
      return structuredClone(t);
    },
    deleteThread: async (threadId) => {
      threads.splice(threads.indexOf(thread(threadId)), 1);
      emit("project:updated", state());
    },
    rememberAnchors: async (_fileId, found) => {
      for (const [id, offset] of found) thread(id).offsetHint = offset;
    },

    agentState: async () => agentState(),
    sendThreads: async (threadIds) => {
      const ids = [...new Set(threadIds)].sort((a, b) => a - b);
      if (!ids.length) throw new Error("There are no open threads to send");
      if (ids.map(thread).some((t) => t.kind === "note")) throw new Error("Notes are private and are never sent");
      if (runs.some((run) => active(run) && run.threadIds.some((id) => ids.includes(id)))) {
        throw new Error("Claude already has this thread");
      }
      const run: RunInfo = {
        id: nextRun++,
        agent: claude.id,
        threadIds: ids,
        status: "queued",
        progress: null,
        error: null,
        queuedAt: Date.now(),
        startedAt: null,
        endedAt: null,
      };
      runs.push(run);
      const queued = structuredClone(run);
      announce();
      startNext();
      return queued;
    },
    stopRun: async (runId) => {
      const run = runs.find((r) => r.id === runId);
      if (!run || !active(run)) return;
      if (run.status === "running" && step) clearTimeout(step);
      finish(run, "stopped");
    },
    newAgentSession: async () => changeSession(() => (session = { ...NO_SESSION })),
    agentSessions: async (scope) => structuredClone(theirSessions[scope]),
    startFromSession: async (sessionId) => {
      const all = [...theirSessions.project, ...theirSessions.elsewhere];
      if (!all.some((s) => s.id === sessionId)) throw new Error("That session is gone");
      changeSession(() => (session = { ...NO_SESSION, startsFromCopy: true, updatedAt: Date.now() }));
    },
    setProjectAgent: async (agent) => {
      if (agent !== claude.id) throw new Error(`Margin doesn't know an agent called ${agent}`);
    },
    setDefaultAgent: async (agent) => {
      if (agent !== claude.id) throw new Error(`Margin doesn't know an agent called ${agent}`);
    },

    getSettings: async () => ({ ...settings }),
    setSetting: async (key, value) => {
      settings[key] = value;
      emit("settings:changed", [key, value]);
    },

    on: async (event, handler) => {
      const set = listeners.get(event) ?? new Set();
      listeners.set(event, set);
      set.add(handler as (payload: never) => void);
      return (() => set.delete(handler as (payload: never) => void)) as Unlisten;
    },
    onDrop: async () => () => {},
    onCloseRequested: async () => () => {},
    openExternal: async (url) => {
      window.open(url, "_blank", "noopener");
    },
    // A browser has no application to hand a file to.
    openOtherFile: async (path) => {
      if (!otherFiles.includes(path)) throw new Error(`${path} doesn't exist`);
      console.info(`open ${path}`);
    },
    // A native menu; a browser has none to show.
    treeMenu: async () => {},
    reportError: (message) => console.error(message),
    assetUrl: () => null,
  };
}
