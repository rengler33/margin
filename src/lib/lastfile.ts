/**
 * The file a project opens at: the one last shown in it. Kept in the web
 * view's storage, which every window of the app shares, so the Welcome
 * window can choose the file a project opens at by remembering it first.
 */

const key = (projectId: string) => `margin:last-file:${projectId}`;

export function rememberFile(projectId: string, relPath: string) {
  try {
    localStorage.setItem(key(projectId), relPath);
  } catch {
    // Remembering the last file is a nicety, not a requirement.
  }
}

export function rememberedFile(projectId: string): string | null {
  try {
    return localStorage.getItem(key(projectId));
  } catch {
    return null;
  }
}

/**
 * The file a project opens at, given the one last shown in it: that file,
 * if it is still there. A project that is one file opened on its own shows
 * that file. Otherwise none, and the reader chooses.
 */
export function fileToResume<F extends { relPath: string }>(
  project: { kind: "folder" | "file"; files: readonly F[] },
  remembered: string | null,
): F | null {
  if (project.kind === "file") return project.files[0] ?? null;
  return project.files.find((file) => file.relPath === remembered) ?? null;
}
