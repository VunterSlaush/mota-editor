/**
 * Entities layer — files as something to look at, on a phone that has no
 * other app standing by to open them.
 */

/** How a file is shown. "other" is for another app to open. */
export type DocumentKind = "page" | "markdown" | "picture" | "text" | "other";

const PICTURES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  ico: "image/x-icon",
};

/** Not text, and not something a browser shows inside another page. */
const FOR_OTHER_APPS: Readonly<Record<string, string>> = {
  pdf: "application/pdf",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  key: "application/vnd.apple.keynote",
  mp4: "video/mp4",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  zip: "application/zip",
  gz: "application/gzip",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
};

const PARTS_OF_A_PAGE: Readonly<Record<string, string>> = {
  html: "text/html",
  htm: "text/html",
  css: "text/css",
  js: "text/javascript",
  mjs: "text/javascript",
  json: "application/json",
  txt: "text/plain",
};

const MADE_TO_BE_READ = ["pdf", "pptx", "docx", "xlsx", "key"];

export function documentKind(path: string): DocumentKind {
  const ending = endingOf(path);
  if (ending === "html" || ending === "htm") return "page";
  if (ending === "md" || ending === "markdown") return "markdown";
  if (ending in PICTURES) return "picture";
  return ending in FOR_OTHER_APPS ? "other" : "text";
}

/** Made to be looked at, unlike the code around it. */
export function isDocument(path: string): boolean {
  const kind = documentKind(path);
  return kind === "other" ? MADE_TO_BE_READ.includes(endingOf(path)) : kind !== "text";
}

export function mimeType(path: string): string {
  const ending = endingOf(path);
  const text = PARTS_OF_A_PAGE[ending];
  if (text) return `${text}; charset=utf-8`;
  return PICTURES[ending] ?? FOR_OTHER_APPS[ending] ?? "application/octet-stream";
}

/** Endings that a word with a dot in it can be trusted to be a file by. */
const TRUSTED_ENDING =
  /\.(html?|md|markdown|png|jpe?g|gif|webp|svg|pdf|pptx|docx|xlsx|tsx?|jsx?|mjs|cjs|css|scss|json|ya?ml|toml|rs|py|go|rb|java|kt|swift|c|h|cpp|cs|php|sh|sql|csv|txt|xml|vue|svelte)$/i;

/**
 * The file a piece of text names, when that is all it does: how an agent
 * writes `docs/slides.html`, or `main.ts:42`. Null for anything else.
 */
export function namesFile(text: string): string | null {
  const path = text.replace(/:\d+(:\d+)?$/, "").replace(/^\.\//, "");
  if (
    !TRUSTED_ENDING.test(path) ||
    /[\n\t"'`<>|=:*?]/.test(path.replace(/^[A-Z]:/, ""))
  ) {
    return null;
  }
  // "node build.js" is a command; "~/My files/deck.pptx" is not.
  const isPlainWord = !/\s/.test(path);
  return isPlainWord || /^(~|[A-Z]:)?[\\/]/.test(path) ? path : null;
}

function endingOf(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? "";
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}
