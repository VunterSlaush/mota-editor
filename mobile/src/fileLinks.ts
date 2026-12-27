/**
 * The file on the computer that a link leads to, or null when it leads to
 * the web. `from` is the file the link stands in, if it is in one.
 */
export function linkedFile(href: string, from = ""): string | null {
  if (/^([a-z][a-z\d+.-]+:|\/\/|#|$)/i.test(href)) return null;
  const path = decoded(href.replace(/[?#].*$/, "").replace(/:\d+(:\d+)?$/, ""));
  if (!path) return null;
  return /^[~/\\]/.test(path) ? path : nextTo(from, path);
}

function nextTo(from: string, path: string): string {
  const parts = from.split("/").slice(0, -1);
  for (const part of path.split("/")) {
    if (part === "..") parts.pop();
    else if (part !== ".") parts.push(part);
  }
  return parts.join("/");
}

function decoded(text: string): string | null {
  try {
    return decodeURIComponent(text);
  } catch {
    return null;
  }
}
