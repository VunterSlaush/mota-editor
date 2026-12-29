import { Paperclip, Plus, X } from "@phosphor-icons/react";
import {
  type ClipboardEvent,
  type KeyboardEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { type FileToSend, fileToSend } from "./fileToSend";
import type { SentCommand } from "./phoneState";
import type { Suggester, Suggestion } from "./suggester";
import { useSuggestions } from "./useSuggestions";

/** A file already on its way to the computer, by the id it was sent under. */
export interface DraftFile {
  readonly id: string;
  readonly name: string;
  readonly preview?: string;
}

/** A prompt that is not sent yet. */
export interface Draft {
  readonly text: string;
  readonly files: readonly DraftFile[];
}

export const EMPTY_DRAFT: Draft = { text: "", files: [] };

interface Props {
  readonly draft: Draft;
  readonly onDraft: (draft: Draft) => void;
  readonly onSend: (text: string, files: readonly string[]) => void;
  /** Sends a file ahead and names it. Null when the computer takes none. */
  readonly sendFile: ((file: FileToSend) => string) | null;
  /** Null when there is nothing to finish a word with. */
  readonly suggester: Suggester | null;
  readonly sent: readonly SentCommand[];
  /** The reason a file was refused needs no more showing. */
  readonly onRefusalRead: (id: string) => void;
}

export function Composer(props: Props) {
  const { onDraft, onSend, sendFile, suggester, sent, onRefusalRead } = props;
  const [draft, setDraft] = useState(props.draft);
  const [isChoosing, setIsChoosing] = useState(false);
  const [note, setNote] = useState("");
  const box = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const { text, files } = draft;
  const suggestions = useSuggestions(suggester, text);

  useEffect(() => {
    onDraft(draft);
  }, [draft, onDraft]);

  const attach = async (chosen: readonly File[]) => {
    if (!sendFile || chosen.length === 0) return;
    setIsChoosing(false);
    setNote("Reading…");
    try {
      for (const file of chosen) {
        const ready = await fileToSend(file);
        const { name, preview } = ready;
        const added = { id: sendFile(ready), name, preview };
        setDraft((now) => ({ ...now, files: [...now.files, added] }));
      }
      setNote("");
    } catch (why) {
      setNote(why instanceof Error ? why.message : String(why));
    }
  };
  const drop = (id: string) => {
    setDraft((now) => ({ ...now, files: now.files.filter((file) => file.id !== id) }));
    onRefusalRead(id);
  };
  const paste = async () => {
    const picture = await copiedPicture();
    if (picture) await attach([picture]);
    else setNote("There is no picture to paste. Copy one first.");
  };
  const takePasted = (event: ClipboardEvent) => {
    const pasted = [...event.clipboardData.files];
    if (!sendFile || pasted.length === 0) return;
    event.preventDefault();
    void attach(pasted);
  };

  const write = (words: string) => {
    setDraft((now) => ({ ...now, text: words }));
    box.current?.focus();
  };
  /** What the user would type to be offered something. */
  const begin = (sign: "/" | "@") => {
    setIsChoosing(false);
    write(text === "" || /\s$/.test(text) ? text + sign : `${text} ${sign}`);
  };

  const sendOnEnter = (event: KeyboardEvent) => {
    // Enter also picks a suggestion where a language is typed with them.
    const isEnter = event.key === "Enter" && !event.shiftKey;
    if (!isEnter || event.nativeEvent.isComposing || !hasRealKeyboard()) return;
    event.preventDefault();
    const [best] = suggestions;
    const isFinished = !best || best.text.trim() === text.trim();
    if (isFinished) send();
    else write(best.text);
  };

  const refusalOf = (id: string) => sent.find((one) => one.command.id === id)?.refused;
  const isEmpty = !text.trim() && files.length === 0;
  const isReady = !isEmpty && !files.some(({ id }) => refusalOf(id));
  const send = () => {
    if (!isReady) return;
    onSend(
      text.trim(),
      files.map(({ id }) => id),
    );
    setDraft(EMPTY_DRAFT);
    setNote("");
    // Tapping Send takes the focus, and the keyboard with it.
    box.current?.focus();
  };

  return (
    <form
      className="composer"
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      {files.length > 0 && (
        <ul className="files">
          {files.map((file) => (
            <Attached
              key={file.id}
              file={file}
              isOnItsWay={sent.some(({ command }) => command.id === file.id)}
              refused={refusalOf(file.id)}
              onDrop={() => drop(file.id)}
            />
          ))}
        </ul>
      )}
      {note && <p className="note">{note}</p>}
      {isChoosing && (
        <div className="attach">
          <button type="button" onClick={() => picker.current?.click()}>
            Photo or file
          </button>
          <button type="button" onClick={() => void paste()}>
            Paste picture
          </button>
          {suggester?.hasCommands && (
            <button type="button" onClick={() => begin("/")}>
              / Command
            </button>
          )}
          {suggester && (
            <button type="button" onClick={() => begin("@")}>
              @ Project file
            </button>
          )}
        </div>
      )}
      {suggestions.length > 0 && (
        <Suggestions suggestions={suggestions} onTake={({ text }) => write(text)} />
      )}
      <div className="composer__line">
        {sendFile && (
          <button
            type="button"
            className="round"
            aria-label="Attach"
            aria-expanded={isChoosing}
            onClick={() => {
              setIsChoosing(!isChoosing);
              setNote("");
            }}
          >
            {isChoosing ? <X /> : <Plus />}
          </button>
        )}
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          onChange={({ currentTarget }) => {
            void attach([...(currentTarget.files ?? [])]);
            // Or choosing the same file again would change nothing.
            currentTarget.value = "";
          }}
        />
        <textarea
          ref={box}
          rows={1}
          value={text}
          placeholder="Ask the agent…"
          aria-label="Prompt"
          onChange={({ target }) => setDraft((now) => ({ ...now, text: target.value }))}
          onPaste={takePasted}
          onKeyDown={sendOnEnter}
        />
        <button type="submit" className="primary" disabled={!isReady}>
          Send
        </button>
      </div>
    </form>
  );
}

interface SuggestionsProps {
  readonly suggestions: readonly Suggestion[];
  readonly onTake: (suggestion: Suggestion) => void;
}

function Suggestions({ suggestions, onTake }: SuggestionsProps) {
  return (
    <div className="suggestions">
      {suggestions.map((one) => (
        <button type="button" key={one.text} onClick={() => onTake(one)}>
          {one.name}
          <small>{one.about}</small>
        </button>
      ))}
    </div>
  );
}

interface AttachedProps {
  readonly file: DraftFile;
  readonly isOnItsWay: boolean;
  readonly refused: string | undefined;
  readonly onDrop: () => void;
}

function Attached({ file, isOnItsWay, refused, onDrop }: AttachedProps) {
  return (
    <li className={refused ? "file file--refused" : "file"}>
      {file.preview ? <img src={file.preview} alt="" /> : <Paperclip />}
      <span>
        {file.name}
        {(refused || isOnItsWay) && <small>{refused ?? "Sending…"}</small>}
      </span>
      <button type="button" aria-label={`Remove ${file.name}`} onClick={onDrop}>
        <X />
      </button>
    </li>
  );
}

/** A phone's has no other way to start a new line, and a Send button beside it. */
const hasRealKeyboard = () => matchMedia("(hover: hover) and (pointer: fine)").matches;

/** iOS never offers Paste in a text box for a picture, and asks the user
 *  before it hands one to a button. Null when there is none, or on a no. */
async function copiedPicture(): Promise<File | null> {
  const copied = await navigator.clipboard.read().catch(() => []);
  for (const item of copied) {
    const type = item.types.find((kind) => kind.startsWith("image/"));
    if (!type) continue;
    const ending = type.slice("image/".length);
    return new File([await item.getType(type)], `pasted.${ending}`, { type });
  }
  return null;
}
