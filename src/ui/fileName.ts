/** UI helper — the file name segment of a full path (any OS separator). */
export function fileName(path: string): string {
  const segments = path.split(/[\\/]/);
  return segments[segments.length - 1] || path;
}

/** The path without its file name — the gray VS-style suffix. */
export function parentDir(path: string): string {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return cut > 0 ? path.slice(0, cut) : "";
}

/** A path as the project's own file list has it, from one that may be
 *  written out in full, as agents do. */
export function within(folder: string, path: string): string {
  const inFull = path.startsWith(folder) && /^[\\/]/.test(path.slice(folder.length));
  return inFull ? path.slice(folder.length + 1) : path;
}
