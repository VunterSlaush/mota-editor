import { MOST_MATCHES, matchOffsets } from "../core/entities/textSearch";

/** What is drawn among the text without being part of what was said. */
const NOT_TEXT =
  "button, input, textarea, .working, .session-stage, [aria-hidden='true'], details:not([open])";

/** What starts on a line of its own: words do not run on across these. */
const BLOCK =
  "p, li, pre, h1, h2, h3, h4, h5, h6, td, th, blockquote, summary, div, code.msg__tool-detail";

/** Stands between two blocks. No keyboard types it, so no search spans it. */
const GAP = "\u0000";

/** UI — every place in the rows of `list` that shows the words, top to
 *  bottom. What is found is what is on the screen, however it is marked up:
 *  half of a match may well be in bold. Of too many, the newest. */
export function rangesOf(list: Element, query: string): Range[] {
  const rows: Range[][] = [];
  let found = 0;
  for (let row = list.lastElementChild; row; row = row.previousElementSibling) {
    const ranges = rangesInRow(row, query);
    rows.unshift(ranges);
    found += ranges.length;
    if (found >= MOST_MATCHES) break;
  }
  return rows.flat().slice(-MOST_MATCHES);
}

function rangesInRow(row: Element, query: string): Range[] {
  const pieces = textNodesOf(row);
  const starts: number[] = [];
  let text = "";
  pieces.forEach((piece, i) => {
    if (i > 0 && blockOf(piece) !== blockOf(pieces[i - 1])) text += GAP;
    starts.push(text.length);
    text += piece.data;
  });

  let i = 0;
  /** Offsets only ever go up, so the pieces are walked through once. */
  const pieceAt = (offset: number) => {
    while (i + 1 < starts.length && starts[i + 1] <= offset) i += 1;
    return { node: pieces[i], offset: offset - starts[i] };
  };
  return matchOffsets(text, query).map((offset) => {
    const range = document.createRange();
    const start = pieceAt(offset);
    const last = pieceAt(offset + query.length - 1);
    range.setStart(start.node, start.offset);
    range.setEnd(last.node, last.offset + 1);
    return range;
  });
}

function textNodesOf(row: Element): Text[] {
  const walker = document.createTreeWalker(
    row,
    NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
    (node) => {
      if (!(node instanceof Element)) return NodeFilter.FILTER_ACCEPT;
      return node.matches(NOT_TEXT) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
    },
  );
  if (row.matches(NOT_TEXT)) return [];
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  return nodes;
}

function blockOf(text: Text): Element | null {
  return text.parentElement?.closest(BLOCK) ?? null;
}
