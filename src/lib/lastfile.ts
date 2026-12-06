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
