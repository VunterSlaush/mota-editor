import { useEffect, useState } from "react";
import { fileName, parentDir } from "../../src/ui/fileName";
import type { Library } from "./library";
import { tapClosesKeyboard } from "./tapClosesKeyboard";

/** Long enough not to search for every letter. */
const TYPING_PAUSE_MS = 150;

interface Props {
  readonly tabId: string;
  readonly library: Library;
  /** Documents the agent made in this chat, the newest first. */
  readonly made: readonly string[];
  readonly onOpenFile: (path: string) => void;
  readonly onBack: () => void;
}

/** Finds any file of the project, over the chat. */
export function FilesScreen({ tabId, library, made, onOpenFile, onBack }: Props) {
  const [text, setText] = useState("");
  const [found, setFound] = useState<readonly string[] | null>(null);
  useEffect(() => {
    let isWanted = true;
    const search = () =>
      library.find(tabId, text.trim()).then((paths) => isWanted && setFound(paths));
    const timer = setTimeout(search, text ? TYPING_PAUSE_MS : 0);
    return () => {
      isWanted = false;
      clearTimeout(timer);
    };
  }, [library, tabId, text]);

  const first = text ? [] : made;
  // The agent gives whole paths, and a search ones from the project's folder.
  const isFirst = (path: string) =>
    first.some((one) => one === path || one.replaceAll("\\", "/").endsWith(`/${path}`));
  const others = found?.filter((path) => !isFirst(path)) ?? [];
  return (
    <main className="viewer">
      <header>
        <button type="button" className="back" aria-label="Back" onClick={onBack}>
          ‹
        </button>
        <input
          type="search"
          aria-label="Find a file"
          placeholder="Find a file"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </header>
      <div className="tabs" {...tapClosesKeyboard}>
        {first.length > 0 && <p className="note">Made in this chat</p>}
        <FileButtons paths={first} onOpen={onOpenFile} />
        {first.length > 0 && others.length > 0 && <p className="note">In the project</p>}
        <FileButtons paths={others} onOpen={onOpenFile} />
        {!found && <p className="note">Looking…</p>}
        {found && first.length + others.length === 0 && (
          <p className="note">No file is called that.</p>
        )}
      </div>
    </main>
  );
}

export function FileButtons({
  paths,
  onOpen,
}: {
  paths: readonly string[];
  onOpen: (path: string) => void;
}) {
  return paths.map((path) => (
    <button type="button" key={path} className="tab" onClick={() => onOpen(path)}>
      <span className="tab__text">
        <strong>{fileName(path)}</strong>
        <small>{parentDir(path)}</small>
      </span>
      <span className="tab__open">›</span>
    </button>
  ));
}
