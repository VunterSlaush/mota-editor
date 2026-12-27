import { type UIEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RemoteChat, RemoteTab } from "../../src/core/entities/remote";
import type { Ask } from "./App";
import { chatItems } from "./chatItems";
import { LinkLine } from "./LinkLine";
import { MessageView, Steps } from "./MessageView";
import type { LinkState, SentCommand } from "./phoneState";

/** Closer to the end than this counts as being there. */
const NEAR_THE_END = 80;

interface Props {
  readonly tab: RemoteTab;
  readonly link: LinkState;
  readonly chat: RemoteChat | null;
  readonly sent: readonly SentCommand[];
  readonly draft: string;
  readonly onDraft: (text: string) => void;
  readonly ask: Ask;
  readonly onRefusalRead: (id: string) => void;
  readonly onBack: () => void;
}

export function ChatScreen(props: Props) {
  const { tab, link, chat, sent, ask, onBack } = props;
  const isStopping = sent.some(
    ({ command, refused }) => command.type === "stop" && !refused,
  );
  const lines = useStickyEnd([chat, sent]);
  return (
    <main>
      <header data-color={tab.color}>
        <button type="button" className="back" aria-label="Back to tabs" onClick={onBack}>
          ‹
        </button>
        <div className="who">
          <strong>{tab.label}</strong>
          <LinkLine link={link} />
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
      </header>
      <div className="lines" ref={lines.ref} onScroll={lines.onScroll}>
        <Messages tab={tab} chat={chat} sent={sent} ask={ask} />
        {sent.map((one) => (
          <Sent
            key={one.command.id}
            sent={one}
            onRead={() => props.onRefusalRead(one.command.id)}
          />
        ))}
        {tab.status === "busy" && <p className="working">{tab.activity || "Working"}…</p>}
        {tab.queued > 0 && (
          <p className="note">
            {tab.queued === 1 ? "1 prompt is" : `${tab.queued} prompts are`} waiting for
            the agent to finish.
          </p>
        )}
      </div>
      <Composer
        draft={props.draft}
        onDraft={props.onDraft}
        onSend={(text) => {
          lines.stickToEnd();
          ask({ type: "send", tabId: tab.id, text });
        }}
      />
    </main>
  );
}

function Messages({
  tab,
  chat,
  sent,
  ask,
}: Pick<Props, "tab" | "chat" | "sent" | "ask">) {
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
          <Steps key={item.id} steps={item.steps} />
        ) : (
          <MessageView
            key={item.message.id}
            message={item.message}
            tabId={tab.id}
            answering={answering}
            ask={ask}
          />
        ),
      )}
    </>
  );
}

/** What was asked and is not settled. A prompt shows as itself. */
function Sent({ sent, onRead }: { sent: SentCommand; onRead: () => void }) {
  const { command, refused } = sent;
  if (command.type !== "send" && !refused) return null;
  return (
    <div className={command.type === "send" ? "line line--user" : "line line--error"}>
      {command.type === "send" && command.text}
      {!refused && <small>Waiting for the computer…</small>}
      {refused && (
        <button type="button" className="refusal" onClick={onRead}>
          {refused} <u>OK</u>
        </button>
      )}
    </div>
  );
}

/** Follows the end of the chat, unless the reader has scrolled away. */
function useStickyEnd(changes: readonly unknown[]) {
  const ref = useRef<HTMLDivElement>(null);
  const isAtEnd = useRef(true);
  // The caller says what makes the list longer.
  useLayoutEffect(() => {
    if (isAtEnd.current && ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, changes);
  return {
    ref,
    stickToEnd: () => {
      isAtEnd.current = true;
    },
    onScroll: ({ currentTarget: list }: UIEvent<HTMLDivElement>) => {
      const below = list.scrollHeight - list.scrollTop - list.clientHeight;
      isAtEnd.current = below < NEAR_THE_END;
    },
  };
}

interface ComposerProps {
  readonly draft: string;
  readonly onDraft: (text: string) => void;
  readonly onSend: (text: string) => void;
}

function Composer({ draft, onDraft, onSend }: ComposerProps) {
  const [text, setText] = useState(draft);
  const box = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!box.current) return;
    box.current.style.height = "auto";
    const { offsetHeight, clientHeight, scrollHeight } = box.current;
    const borders = offsetHeight - clientHeight;
    box.current.style.height = `${scrollHeight + borders}px`;
  }, [text]);

  const change = (next: string) => {
    setText(next);
    onDraft(next);
  };
  const send = () => {
    const prompt = text.trim();
    if (!prompt) return;
    onSend(prompt);
    change("");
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
      <textarea
        ref={box}
        rows={1}
        value={text}
        placeholder="Ask the agent…"
        aria-label="Prompt"
        onChange={(event) => change(event.target.value)}
      />
      <button type="submit" className="primary" disabled={!text.trim()}>
        Send
      </button>
    </form>
  );
}
