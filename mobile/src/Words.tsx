import { type MouseEvent, memo, useEffect, useRef, useState } from "react";
import { namesFile } from "../../src/core/entities/document";
import { needsThisComputer } from "../../src/core/entities/linkCheck";
import { Markdown } from "../../src/ui/components/MarkdownLite";
import { linkedFile } from "./fileLinks";

interface Props {
  readonly text: string;
  /** The file the text is from, if it is from one. */
  readonly from?: string;
  /** Null when the computer cannot be asked for files. */
  readonly onOpenFile: ((path: string) => void) | null;
}

/** Something the agent wrote. Links in it open, except to the computer's own
 *  pages, and so do the files it names. */
export const Words = memo(function Words({ text, from, onOpenFile }: Props) {
  const [isOutOfReach, setIsOutOfReach] = useState(false);
  const words = useRef<HTMLDivElement>(null);
  const canOpen = onOpenFile !== null;

  // Marked afterwards, so that the desktop's renderer need not know of it.
  useEffect(() => {
    if (!canOpen || text === "") return;
    for (const code of words.current?.querySelectorAll("code") ?? []) {
      const isFile =
        !code.closest("pre, a") && namesFile(code.textContent ?? "") !== null;
      code.classList.toggle("names-file", isFile);
    }
  }, [text, canOpen]);

  const follow = (event: MouseEvent) => {
    const target = event.target as Element;
    const link = target.closest("a");
    const isOnComputer = link !== null && needsThisComputer(link.href);
    const file = link
      ? linkedFile(link.getAttribute("href") ?? "", from)
      : namesFile(target.closest(".names-file")?.textContent ?? "");
    setIsOutOfReach(isOnComputer && !file);
    if (!file && !isOnComputer) return;
    event.preventDefault();
    event.stopPropagation();
    if (file) onOpenFile?.(file);
  };
  return (
    <div className="said" ref={words} onClickCapture={follow}>
      <Markdown text={text} />
      {isOutOfReach && <p className="note">That page only opens on your computer.</p>}
    </div>
  );
});
