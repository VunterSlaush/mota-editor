/**
 * Entities layer — the folders whose contents the user vouches for
 * (ADR-0033). An agent starts as soon as a folder is open, and reads
 * settings from it that can name programs to run.
 *
 * A folder stands for itself alone. Vouching for a home folder must not
 * vouch for whatever is downloaded into it.
 */
export function isTrusted(trusted: readonly string[], path: string): boolean {
  return trusted.some((folder) => asComparable(folder) === asComparable(path));
}

export function withTrusted(trusted: readonly string[], path: string): readonly string[] {
  return isTrusted(trusted, path) ? trusted : [...trusted, path];
}

/**
 * Stricter than `samePath`: `Shop` and `shop` can be two folders anywhere
 * but on a Windows drive. Where they happen to be one, the price is being
 * asked a second time.
 */
function asComparable(path: string): string {
  const isOnADrive = /^[a-z]:/i.test(path);
  const written = isOnADrive ? path.replace(/\\/g, "/").toLowerCase() : path;
  return written.replace(/\/+$/, "");
}
