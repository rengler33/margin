/** Small presentation helpers shared across components. */

import type { AuthorKind, AuthorSummary, Platform } from "./types";

const DAY = 86_400_000;

function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const dateFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const dateYearFormat = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
});
const weekdayFormat = new Intl.DateTimeFormat(undefined, { weekday: "long" });

export const clockTime = (ms: number) => timeFormat.format(ms);

/** "4 min ago", "2 hr ago", "Yesterday", "Nov 28". */
export function relativeTime(ms: number, now = Date.now()): string {
  const diff = now - ms;
  if (diff < 45_000) return "just now";
  if (diff < 3_600_000) return `${Math.max(1, Math.round(diff / 60_000))} min ago`;
  if (startOfDay(ms) === startOfDay(now)) return `${Math.round(diff / 3_600_000)} hr ago`;
  return dayLabel(ms, now);
}

/** "Today", "Yesterday", "Monday", "Nov 28", "Nov 28, 2025". */
export function dayLabel(ms: number, now = Date.now()): string {
  const days = Math.round((startOfDay(now) - startOfDay(ms)) / DAY);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return weekdayFormat.format(ms);
  const sameYear = new Date(ms).getFullYear() === new Date(now).getFullYear();
  return (sameYear ? dateFormat : dateYearFormat).format(ms);
}

/** Two letters for a project's avatar: "example-api" → "AT". */
export function initials(name: string): string {
  const letters = name.replace(/[^\p{L}\p{N}]+/gu, "");
  return (letters.slice(0, 2) || "?").toUpperCase();
}

const AVATAR_COLORS = ["#1D1D1F", "#2F5D50", "#5B4B8A", "#7A4B2A", "#1F4E79", "#6B2D4F"];

/** A stable colour per project name. */
export function avatarColor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return AVATAR_COLORS[hash % AVATAR_COLORS.length];
}

/** How an author is named in the interface. Never guesses at "Claude". */
export function authorLabel(kind: AuthorKind, name: string | null): string {
  switch (kind) {
    case "user":
      return "You";
    case "ai":
      return name ?? "Claude";
    case "git":
      return name ? `Git · ${name}` : "Git";
    case "external":
      return "External";
  }
}

/** "External made 3 changes", "You and External made 5 changes". */
export function changeSummary(authors: AuthorSummary[], changes: number): string {
  const names = [...new Set(authors.map((a) => authorLabel(a.kind, a.name)))];
  const who =
    names.length === 0
      ? "Something"
      : names.length <= 2
        ? names.join(" and ")
        : `${names[0]} and ${names.length - 1} others`;
  return `${who} made ${plural(changes, "change")}`;
}

export function plural(n: number, noun: string): string {
  return `${n.toLocaleString()} ${noun}${n === 1 ? "" : "s"}`;
}

export const fileName = (relPath: string) => relPath.slice(relPath.lastIndexOf("/") + 1);
export const dirName = (relPath: string) =>
  relPath.includes("/") ? relPath.slice(0, relPath.lastIndexOf("/")) : "";

/** Resolve a relative link against the file it appears in. */
export function resolveRelative(fromRelPath: string, href: string): string {
  const path = decodeURIComponent(href.split("#")[0].split("?")[0]);
  const parts = path.startsWith("/") ? [] : dirName(fromRelPath).split("/").filter(Boolean);
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return parts.join("/");
}

/** Modifier glyphs for shortcut hints. */
export function shortcut(platform: Platform, keys: string): string {
  if (platform === "macos") return keys;
  return keys
    .replace("⇧⌘", "Ctrl+Shift+")
    .replace("⌥⌘", "Ctrl+Alt+")
    .replace("⌘", "Ctrl+");
}

/** "this Mac" on macOS, "this computer" elsewhere. */
export const thisMachine = (platform: Platform) =>
  platform === "macos" ? "this Mac" : "this computer";
