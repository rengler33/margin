/**
 * An in-memory backend for running the interface in a plain browser.
 *
 * It models just enough of margin-core (revisions, read markers, conflicts)
 * for the UI to behave as it does in the app, seeded with the project from
 * the design mockups. `window.__mock` lets tests play the part of an agent
 * writing to disk.
 */

import type { Backend, Unlisten } from "./ipc";
import type {
  AuthorKind,
  FileDoc,
  FileEntry,
  GitStatus,
  Platform,
  ProjectState,
  RecentProject,
  RevisionInfo,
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
  threads?: number;
}> = [
  { path: "specs/auth-redesign.md", content: AUTH_V2, unreadFrom: AUTH_V1, git: "modified", threads: 2 },
  { path: "specs/billing-v2.md", content: "# Billing v2\n\nInvoices split by workspace.\n", threads: 1 },
  { path: "specs/rate-limits.md", content: "# Rate limits\n\nPer-key token buckets.\n" },
  { path: "plans/rollout-plan.md", content: ROLLOUT, unreadFrom: "# Rollout plan\n", git: "modified" },
  { path: "plans/migration-tasks.md", content: "# Migration tasks\n\n- [ ] Backfill token families\n" },
  { path: "docs/architecture.md", content: "# Architecture\n" },
  { path: "docs/glossary.md", content: "# Glossary\n" },
  { path: "README.md", content: "# example-api\n\nThe Example API service.\n" },
  { path: "CLAUDE.md", content: "# Notes for Claude\n\nRun `make test` before committing.\n" },
];

interface MockFile {
  entry: FileEntry;
  content: string;
  revisions: Array<RevisionInfo & { content: string }>;
  readRev: number | null;
}

/** Not a real hash; only needs to change when the content does. */
function hashOf(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0).toString(16).padStart(8, "0") + text.length.toString(16);
}

const wordCount = (s: string) => s.split(/\s+/).filter(Boolean).length;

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

  const addRevision = (file: MockFile, content: string, kind: AuthorKind, at: number, baseline = false) => {
    const previous = file.revisions[file.revisions.length - 1];
    const revision = {
      id: nextRev++,
      fileId: file.entry.id,
      parentId: previous?.id ?? null,
      turnId: previous && previous.authorKind === kind && !previous.baseline ? previous.turnId : nextRev,
      blobHash: hashOf(content),
      authorKind: kind,
      authorName: null,
      createdAt: at,
      gitCommit: null,
      aiAssisted: false,
      baseline,
      content,
    };
    file.revisions.push(revision);
    file.content = content;
    file.entry.lastAuthorKind = kind;
    file.entry.lastChangedAt = at;
    return revision;
  };

  FILES.forEach((seed, index) => {
    const file: MockFile = {
      entry: {
        id: index + 1,
        relPath: seed.path,
        unread: false,
        openThreads: seed.threads ?? 0,
        gitStatus: seed.git ?? null,
        lastAuthorKind: "external",
        lastAuthorName: null,
        lastChangedAt: 0,
      },
      content: "",
      revisions: [],
      readRev: null,
    };
    if (seed.unreadFrom) {
      file.readRev = addRevision(file, seed.unreadFrom, "external", minutesAgo(180), true).id;
      addRevision(file, seed.content, "external", minutesAgo(4));
    } else {
      file.readRev = addRevision(file, seed.content, "external", minutesAgo(600 + index), true).id;
    }
    files.set(file.entry.id, file);
  });

  const isUnread = (file: MockFile) => {
    const read = file.revisions.find((r) => r.id === file.readRev);
    return !read || read.content !== file.content;
  };

  const state = (): ProjectState => ({
    id: "mock",
    name: "example-api",
    path: "/Users/you/code/example-api",
    displayPath: "~/code/example-api",
    kind: "folder",
    files: [...files.values()]
      .map((f) => ({ ...f.entry, unread: isUnread(f) }))
      .sort((a, b) => a.relPath.localeCompare(b.relPath)),
    git: {
      branch: "main",
      head: "a3f91c2",
      uncommitted: [...files.values()].filter((f) => f.entry.gitStatus).length,
    },
    revisionCount: 409 + nextRev,
  });

  const docOf = (file: MockFile): FileDoc => {
    const { content: _content, ...revision } = file.revisions[file.revisions.length - 1];
    const read = file.revisions.find((r) => r.id === file.readRev);
    const since = file.revisions.filter((r) => !read || r.id > read.id);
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
            changes: Math.max(1, since.length + 1),
            wordsAdded: Math.max(0, wordCount(file.content) - wordCount(read?.content ?? "")),
            wordsRemoved: 0,
            authors: [...new Set(since.map((r) => r.authorKind))].map((kind) => ({
              kind,
              name: null,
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

  const recents: RecentProject[] = [
    { id: "mock", name: "example-api", path: "/Users/you/code/example-api", displayPath: "~/code/example-api", kind: "folder", markdownFiles: 14, unread: 2, lastOpenedAt: Date.now(), missing: false },
    { id: "b", name: "billing-service", path: "/Users/you/code/billing-service", displayPath: "~/code/billing-service", kind: "folder", markdownFiles: 6, unread: 0, lastOpenedAt: Date.now() - 86_400_000, missing: false },
    { id: "d", name: "docs-site", path: "/Users/you/code/docs-site", displayPath: "~/code/docs-site", kind: "folder", markdownFiles: 38, unread: 0, lastOpenedAt: Date.now() - 5 * 86_400_000, missing: false },
    { id: "o", name: "old-prototype", path: "/Users/you/code/old-prototype", displayPath: "~/code/old-prototype", kind: "folder", markdownFiles: 3, unread: 0, lastOpenedAt: Date.now() - 52 * 86_400_000, missing: true },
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
  Object.assign(window, { __mock: { externalWrite, files, state } });

  return {
    view: params.get("view") === "welcome" ? "welcome" : "main",
    platform: (params.get("platform") as Platform) ?? "macos",
    mock: true,

    recentProjects: async () => (params.has("empty") ? [] : recents),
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
        if (wasRead) file.readRev = revision.id;
        file.entry.gitStatus ??= "modified";
      }
      emit("project:updated", state());
      const doc = docOf(file);
      return { status: "saved", hash: doc.hash, revision: doc.revision };
    },
    markRead: async (fileId) => {
      const file = get(fileId);
      file.readRev = file.revisions[file.revisions.length - 1].id;
      emit("project:updated", state());
    },
    fileHistory: async (fileId) =>
      get(fileId)
        .revisions.map(({ content: _content, ...revision }) => revision)
        .reverse(),
    revisionContent: async (revId) => {
      for (const file of files.values()) {
        const revision = file.revisions.find((r) => r.id === revId);
        if (revision) return revision.content;
      }
      throw new Error(`unknown revision id ${revId}`);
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
    reportError: (message) => console.error(message),
  };
}
