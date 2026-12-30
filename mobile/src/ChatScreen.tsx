import { Files, MagnifyingGlass, NotePencil, PencilSimple } from "@phosphor-icons/react";
import { type ReactNode, useCallback, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { CLEAR_COMMAND } from "../../src/core/entities/command";
import type {
  RemoteChat,
  RemoteQueuedPrompt,
  RemoteTab,
} from "../../src/core/entities/remote";
import { matchOffsets } from "../../src/core/entities/textSearch";
import { DisplayGuard } from "../../src/ui/components/DisplayGuard";
import { useFind } from "../../src/ui/useFind";
import { Composer } from "./Composer";
import { Confirm } from "./Confirm";
import { chatItems, documentsIn } from "./chatItems";
import type { Drafts } from "./drafts";
import { FileScreen } from "./FileScreen";
import { FilesScreen } from "./FilesScreen";
import type { Ask } from "./follower";
import { LinkLine } from "./LinkLine";
import type { Library } from "./library";
import { MessageView, Steps } from "./MessageView";
import type { LinkState, SentCommand } from "./phoneState";
import { SearchBar } from "./SearchBar";
import { Suggester } from "./suggester";
import { tapClosesKeyboard } from "./tapClosesKeyboard";
import { useStickyEnd } from "./useStickyEnd";

interface Props {
  readonly tab: RemoteTab;
  readonly link: LinkState;
  /** There are other computers too, so it says which one this is. */
  readonly isOneOfMany: boolean;
  readonly chat: RemoteChat | null;
  /** To any tab. */
  readonly sent: readonly SentCommand[];
  readonly takesFiles: boolean;
  readonly listsCommands: boolean;
  /** Prompts that wait in the queue, to be edited. */
  readonly givesBack: boolean;
  /** Null when the computer cannot be asked for files. */
  readonly library: Library | null;
  readonly drafts: Drafts;
  readonly chatKey: string;
  readonly ask: Ask;
  readonly onRefusalRead: (id: string) => void;
  readonly onBack: () => void;
}

export function ChatScreen(props: Props) {
  const { tab, chat, library } = props;
  // One leads to another, and back goes to the one before.
  const [files, setFiles] = useState<readonly string[]>([]);
  const [isFinding, setIsFinding] = useState(false);
  const openFile = useCallback((path: string) => setFiles((now) => [...now, path]), []);
  const findFile = useCallback(() => setIsFinding(true), []);
  const made = useMemo(() => documentsIn(chat?.messages ?? []), [chat]);
  return (
    <>
      <Layer isCovered={isFinding || files.length > 0}>
        <Chat {...props} onOpenFile={library && openFile} onFindFile={findFile} />
      </Layer>
      {library && isFinding && (
        <Layer isCovered={files.length > 0}>
          <FilesScreen
            tabId={tab.id}
            library={library}
            made={made}
            onOpenFile={openFile}
            onBack={() => setIsFinding(false)}
          />
        </Layer>
      )}
      {library &&
        files.map((path, index) => (
          <Layer key={`${index} ${path}`} isCovered={index < files.length - 1}>
            <FileScreen
              path={path}
              tabId={tab.id}
              library={library}
              onOpenFile={openFile}
              onBack={() => setFiles(files.slice(0, index))}
            />
          </Layer>
        ))}
    </>
  );
}

/** What is covered stays as it was left, but out of reach of a finger, the
 *  keyboard and a screen reader. */
function Layer({ isCovered, children }: { isCovered: boolean; children: ReactNode }) {
  return <div {...(isCovered ? { inert: "" } : {})}>{children}</div>;
}

interface ChatProps extends Props {
  readonly onOpenFile: ((path: string) => void) | null;
  readonly onFindFile: () => void;
}

function Chat(props: ChatProps) {
  const { tab, link, chat, ask, library, drafts, chatKey } = props;
  const { onBack, onOpenFile, onFindFile } = props;
  const box = useRef<HTMLTextAreaElement>(null);
  // The same list until it changes: a new one moves the chat to its end.
  const sent = useMemo(
    () =>
      props.sent.filter(({ command }) => "tabId" in command && command.tabId === tab.id),
    [props.sent, tab.id],
  );
  const isStopping = sent.some(
    ({ command, refused }) => command.type === "stop" && !refused,
  );
  // Null while the chat is not searched.
  const [query, setQuery] = useState<string | null>(null);
  const isSearched = query !== null;
  const lines = useStickyEnd({ changes: [chat, sent], isSearched });
  const find = useFind(lines.listProps.ref, query ?? "");
  const suggester = useSuggester(props);
  const [isStartingOver, setIsStartingOver] = useState(false);
  // Not while the agent works: the computer would do it when that is done.
  const canStartOver = !tab.busy && Boolean(chat?.messages.length);
  const sendPrompt = (text: string, files: readonly string[] = []) => {
    lines.stickToEnd();
    ask({ type: "send", tabId: tab.id, text, ...(files.length ? { files } : {}) });
  };
  // Only while the computer can answer. Until it does, the prompt has left
  // the queue and is not in the text box.
  const canEditQueued = props.givesBack && link.state === "online";
  const editQueued = async (index: number, prompt: RemoteQueuedPrompt) => {
    // Not later: iOS brings up the keyboard only during a tap.
    box.current?.focus();
    const taken = await library?.takeBack(tab.id, index, prompt);
    if (taken) drafts.takeBack(chatKey, taken);
  };
  const isNowhere = Boolean(query?.trim()) && find.results.total === 0;
  return (
    <main className={isSearched ? "searched" : ""}>
      {isSearched ? (
        <SearchBar
          query={query}
          find={find}
          onQueryChange={setQuery}
          onClose={() => setQuery(null)}
        />
      ) : (
        <header data-color={tab.color}>
          <button
            type="button"
            className="back"
            aria-label="Back to tabs"
            onClick={onBack}
          >
            ‹
          </button>
          <div className="who">
            <strong>{tab.label}</strong>
            <LinkLine link={link} isNamed={props.isOneOfMany} />
          </div>
          {tab.busy && (
            <button
              type="button"
              className="danger"
              disabled={isStopping}
              onClick={() => ask({ type: "stop", tabId: tab.id })}
            >
              Stop
            </button>
          )}
          {canStartOver && (
            <button
              type="button"
              className="round"
              aria-label="New chat"
              aria-expanded={isStartingOver}
              onClick={() => setIsStartingOver(!isStartingOver)}
            >
              <NotePencil size={20} />
            </button>
          )}
          {Boolean(chat?.messages.length) && (
            <button
              type="button"
              className="round"
              aria-label="Find in this chat"
              // At once, while iOS still brings up the keyboard for the tap.
              onClick={() => flushSync(() => setQuery(""))}
            >
              <MagnifyingGlass size={20} />
            </button>
          )}
          {onOpenFile && (
            <button
              type="button"
              className="round"
              aria-label="Files"
              onClick={onFindFile}
            >
              <Files size={20} />
            </button>
          )}
        </header>
      )}
      {isNowhere && chat && chat.first > 0 && (
        <p className="note note--aside">
          Not in the newest {chat.messages.length} messages. The earlier ones are on your
          computer.
        </p>
      )}
      {canStartOver && isStartingOver && !isSearched && (
        <Confirm
          question="Start a new chat? This one stays in History on your computer."
          yes="New chat"
          look="primary"
          onCancel={() => setIsStartingOver(false)}
          onYes={() => {
            setIsStartingOver(false);
            sendPrompt(CLEAR_COMMAND);
          }}
        />
      )}
      <div className="lines" {...lines.listProps} {...tapClosesKeyboard}>
        <Messages
          tab={tab}
          chat={chat}
          sent={sent}
          ask={ask}
          query={query ?? ""}
          onOpenFile={onOpenFile}
          onFindFile={onFindFile}
        />
        {tab.status === "busy" && <p className="working">{tab.activity || "Working"}…</p>}
        {chat?.queued?.map((prompt, index) => (
          <Queued
            key={`${index} ${prompt.text}`}
            prompt={prompt}
            onEdit={canEditQueued ? () => editQueued(index, prompt) : null}
          />
        ))}
        {!chat?.queued && tab.queued > 0 && (
          <p className="note">
            {tab.queued === 1 ? "1 prompt is" : `${tab.queued} prompts are`} waiting for
            the agent to finish.
          </p>
        )}
        {sent.map((one) => (
          <Sent
            key={one.command.id}
            sent={one}
            onRead={() => props.onRefusalRead(one.command.id)}
          />
        ))}
      </div>
      <Composer
        drafts={drafts}
        chatKey={chatKey}
        box={box}
        onSend={sendPrompt}
        suggester={suggester}
        sendFile={
          props.takesFiles
            ? ({ name, data }) => ask({ type: "file", tabId: tab.id, name, data })
            : null
        }
        sent={sent}
        onRefusalRead={props.onRefusalRead}
      />
    </main>
  );
}

/** Null when the computer cannot be asked for files, or for anything. */
function useSuggester({ tab, library, listsCommands }: Props): Suggester | null {
  return useMemo(() => {
    if (!library) return null;
    const commands = listsCommands ? () => library.commands(tab.id) : null;
    return new Suggester({ commands, find: (text) => library.find(tab.id, text) });
  }, [tab.id, library, listsCommands]);
}

interface MessagesProps
  extends Pick<ChatProps, "tab" | "chat" | "sent" | "ask" | "onOpenFile" | "onFindFile"> {
  /** What is searched for in them. "" for nothing. */
  readonly query: string;
}

function Messages(props: MessagesProps) {
  const { tab, chat, sent, ask, query, onOpenFile, onFindFile } = props;
  if (!chat) return <p className="note">Loading…</p>;
  if (chat.messages.length === 0) return <p className="note">Nothing said here yet.</p>;
  const answering = new Set(
    sent.flatMap(({ command, refused }) =>
      "requestId" in command && !refused ? [command.requestId] : [],
    ),
  );
  return (
    <>
      {chat.first > 0 && <p className="note">Earlier messages are on your computer.</p>}
      {chatItems(chat.messages).map((item) =>
        item.kind === "steps" ? (
          <DisplayGuard key={item.id} what="This" subject={item.steps.at(-1)}>
            <Steps
              steps={item.steps}
              isFound={item.steps.some(
                ({ text }) => matchOffsets(text, query).length > 0,
              )}
              onOpenFile={onOpenFile}
              onAllFiles={onFindFile}
            />
          </DisplayGuard>
        ) : (
          <DisplayGuard key={item.message.id} what="This message" subject={item.message}>
            <MessageView
              message={item.message}
              tabId={tab.id}
              answering={answering}
              ask={ask}
              onOpenFile={onOpenFile}
            />
          </DisplayGuard>
        ),
      )}
    </>
  );
}

interface QueuedProps {
  readonly prompt: RemoteQueuedPrompt;
  /** Rejects with a sentence for the user. Null when it cannot be edited. */
  readonly onEdit: (() => Promise<void>) | null;
}

/** Sent when the agent is done, whichever end it was written on. */
function Queued({ prompt: { text, files }, onEdit }: QueuedProps) {
  const [isAsked, setIsAsked] = useState(false);
  const [problem, setProblem] = useState("");
  const edit = async () => {
    setIsAsked(true);
    setProblem("");
    try {
      await onEdit?.();
    } catch (why) {
      setProblem(why instanceof Error ? why.message : String(why));
    }
    setIsAsked(false);
  };
  return (
    <div className="line line--user line--queued">
      {text}
      {files && <small>{files.join(", ")}</small>}
      <div className="queued-foot">
        <small>{problem || "Queued"}</small>
        {onEdit && (
          <button
            type="button"
            className="quiet"
            aria-label="Edit queued prompt"
            disabled={isAsked}
            onClick={(event) => {
              // A tap on the chat closes the keyboard, and this opens it.
              event.stopPropagation();
              void edit();
            }}
          >
            <PencilSimple size={18} /> Edit
          </button>
        )}
      </div>
    </div>
  );
}

/** What was asked and is not settled. A prompt shows as itself, and a file
 *  with the prompt it is for. */
function Sent({ sent, onRead }: { sent: SentCommand; onRead: () => void }) {
  const { command, refused } = sent;
  if (command.type === "file" || (command.type !== "send" && !refused)) return null;
  return (
    <div className={command.type === "send" ? "line line--user" : "line line--error"}>
      {command.type === "send" && command.text}
      {command.type === "send" && command.files && (
        <small>
          {command.files.length === 1 ? "1 file" : `${command.files.length} files`}
        </small>
      )}
      {!refused && <small>Waiting for the computer…</small>}
      {refused && (
        <button type="button" className="refusal" onClick={onRead}>
          {refused} <u>OK</u>
        </button>
      )}
    </div>
  );
}
