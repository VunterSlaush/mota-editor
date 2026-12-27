import { documentKind, mimeType } from "../../src/core/entities/document";

/**
 * Pages an agent made, prepared to be shown in a frame (ADR-0030).
 */

/** What a page tells the frame around it. */
export interface PageNews {
  /** How wide it wants to be. */
  readonly width?: number;
  /** It listens to the keyboard, as slides do, which a phone has none of. */
  readonly takesKeys?: true;
  /** The user tapped a link to somewhere else. */
  readonly link?: string;
}

/** A page made for a computer says nothing about phones. This is the width
 *  that phone browsers lay such a page out at, before shrinking it. */
const DESKTOP_WIDTH = 980;

/** Shrunk any further, nothing on it could be read. */
const WIDEST = 3000;

/** The app's own addresses are not for a page, whatever its scripts try. */
const RULES =
  "default-src page: http://page.localhost blob: https: data: 'unsafe-inline' 'unsafe-eval'";

/** Runs in the page, before anything of its own. */
const SCRIPT = `(() => {
  const listen = EventTarget.prototype.addEventListener;
  const tell = (news) => parent.postMessage(news, "*");
  EventTarget.prototype.addEventListener = function (type, ...rest) {
    const isWhole = !this || [window, document, document.body].includes(this);
    if (isWhole && /^key(down|up|press)$/.test(type)) tell({ takesKeys: true });
    return listen.call(this ?? window, type, ...rest);
  };
  const measure = () => {
    if (window.onkeydown || document.onkeydown) tell({ takesKeys: true });
    const isForPhones = document.querySelector("meta[name=viewport]");
    const { scrollWidth } = document.documentElement;
    tell({ width: Math.max(scrollWidth, isForPhones ? 0 : ${DESKTOP_WIDTH}) });
  };
  listen.call(window, "load", measure);
  listen.call(window, "resize", measure);
  listen.call(window, "click", (event) => {
    const href = event.target.closest?.("a[href]")?.href;
    const isElsewhere = /^(https?|mailto):/.test(href) && !href.startsWith(location.origin + "/");
    if (!isElsewhere || event.defaultPrevented) return;
    event.preventDefault();
    tell({ link: href });
  });
  listen.call(window, "message", ({ source, data }) => {
    if (source !== parent || !data?.key) return;
    const { key, keyCode } = data;
    for (const type of ["keydown", "keyup"]) {
      const press = { key, code: key, keyCode, which: keyCode, bubbles: true, cancelable: true };
      (document.body ?? document).dispatchEvent(new KeyboardEvent(type, press));
    }
  });
  // Kept from a page in a sandbox, and many break without them.
  for (const name of ["localStorage", "sessionStorage"]) {
    const kept = new Map();
    const value = {
      getItem: (key) => kept.get(String(key)) ?? null,
      setItem: (key, item) => void kept.set(String(key), String(item)),
      removeItem: (key) => void kept.delete(String(key)),
      clear: () => kept.clear(),
      key: (index) => [...kept.keys()][index] ?? null,
      get length() { return kept.size; },
    };
    Object.defineProperty(window, name, { value });
  }
})();`;

const OURS = `<meta http-equiv="Content-Security-Policy" content="${RULES}"><script>${SCRIPT}</script>`;

export function inFrame(html: string): string {
  const before =
    /^[\s\S]*?<head(\s[^>]*)?>/i.exec(html) ??
    /^[\s\S]*?<html(\s[^>]*)?>/i.exec(html) ??
    /^\s*<!doctype[^>]*>/i.exec(html);
  const at = before?.[0].length ?? 0;
  return html.slice(0, at) + OURS + html.slice(at);
}

/** What the computer keeps besides pages, a page has no business with. */
export function isPartOfPage(path: string): boolean {
  return mimeType(path) !== "application/octet-stream";
}

/** Also for a page that another one leads to. */
export function preparePart(path: string, bytes: Uint8Array): Uint8Array {
  if (documentKind(path) !== "page") return bytes;
  return new TextEncoder().encode(inFrame(new TextDecoder().decode(bytes)));
}

/** What a page said, which can be anything: the page is not ours. */
export function pageNews(said: unknown): PageNews {
  if (typeof said !== "object" || said === null) return {};
  const { width, takesKeys, link } = said as Record<string, unknown>;
  return {
    ...(typeof width === "number" && width > 0 ? { width: Math.min(width, WIDEST) } : {}),
    ...(takesKeys === true ? { takesKeys } : {}),
    ...(typeof link === "string" ? { link } : {}),
  };
}

/** Turns the path of a page into an address and back, for it and for the
 *  parts it asks for by an address relative to its own. */
export class PagePaths {
  readonly address: string;
  private readonly root: string;

  constructor(
    /** Different for each page shown, so that none is mistaken for another. */
    private readonly number: number,
    path: string,
  ) {
    const parts = path.split(/[\\/]/);
    this.root = parts[0] === "" ? "/" : "";
    const encoded = parts.filter(Boolean).map(encodeURIComponent);
    this.address = [number, ...encoded].join("/");
  }

  /** Null for an address that is not this page's. */
  pathAt(address: string): string | null {
    const start = `/${this.number}/`;
    if (!address.startsWith(start)) return null;
    try {
      return this.root + decodeURIComponent(address.slice(start.length));
    } catch {
      return null;
    }
  }
}
