/**
 * Entities layer — what to know about an address before opening it.
 *
 * The link comes from an agent, and the page behind it may ask for a
 * password. The user decides, so they get the whole address, the part
 * that says whose page it is, and anything odd about it in plain words.
 */
export interface LinkCheck {
  /** The full address, in the spelling the browser will use. */
  readonly href: string;
  readonly host: string;
  readonly warnings: readonly string[];
}

/** Null for anything that is not a web address. */
export function checkLink(address: string): LinkCheck | null {
  const url = parseUrl(address);
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) return null;
  return { href: url.href, host: url.host, warnings: warningsFor(url) };
}

/**
 * True for a page that only opens on the computer the agent runs on: one it
 * serves itself, or a sign-in whose last step leads back to it.
 */
export function needsThisComputer(address: string): boolean {
  const url = parseUrl(address);
  if (!url) return false;
  const comesBackTo = parseUrl(url.searchParams.get("redirect_uri") ?? "");
  return [url, comesBackTo].some((page) => page && isThisComputer(page.hostname));
}

function warningsFor(url: URL): string[] {
  const warnings: string[] = [];
  // Parsing has already turned look-alike letters into their "xn--"
  // spelling, so one check covers a disguised name however it was sent.
  if (url.hostname.split(".").some((label) => label.startsWith("xn--"))) {
    warnings.push(
      "The site's name uses non-Latin characters, which can imitate another site.",
    );
  }
  if (url.username || url.password) {
    warnings.push(
      `Everything before “@” is not the site. This link goes to ${url.hostname}.`,
    );
  }
  if (url.protocol === "http:" && !isThisComputer(url.hostname)) {
    warnings.push("The connection is not encrypted.");
  }
  return warnings;
}

function isThisComputer(hostname: string): boolean {
  return hostname === "localhost" || hostname === "[::1]" || hostname.startsWith("127.");
}

function parseUrl(address: string): URL | null {
  try {
    return new URL(address);
  } catch {
    return null;
  }
}
