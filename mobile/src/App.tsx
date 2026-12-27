import { useEffect, useReducer, useRef, useState } from "react";
import type { Conversation, LinkState } from "./conversation";
import { emptyConversation, follow, undelivered } from "./conversation";
import type { RemoteComputer } from "./remoteComputer";
import { useVisibleHeight } from "./useVisibleHeight";

const messageOf = (why: unknown): string =>
  why instanceof Error ? why.message : String(why);

export function App({ computer }: { computer: RemoteComputer }) {
  useVisibleHeight();
  const [conversation, happened] = useReducer(follow, emptyConversation);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    computer
      .listen(
        (link) => happened({ type: "linkChanged", link }),
        (message) => happened({ type: "heard", message }),
      )
      .then(() => computer.resume())
      .then((name) => {
        if (name === null) return;
        happened({
          type: "linkChanged",
          link: { state: "connecting", computer: name },
        });
      })
      .finally(() => setReady(true));
    const onShown = () => {
      if (document.visibilityState === "visible") void computer.wake();
    };
    document.addEventListener("visibilitychange", onShown);
    return () => document.removeEventListener("visibilitychange", onShown);
  }, [computer]);

  const isOnline = conversation.link?.state === "online";
  useEffect(() => {
    if (!isOnline) return;
    for (const line of undelivered(conversation)) void computer.say(line.id, line.text);
  }, [isOnline]);

  if (!ready) return null;
  if (!conversation.link) return <PairScreen computer={computer} />;
  return (
    <ChatScreen
      conversation={conversation}
      link={conversation.link}
      onSay={(text) => {
        const id = crypto.randomUUID();
        happened({ type: "said", id, text });
        if (isOnline) void computer.say(id, text);
      }}
      onForget={() => {
        void computer.forget();
        happened({ type: "linkChanged", link: null });
      }}
    />
  );
}

function PairScreen({ computer }: { computer: RemoteComputer }) {
  const [step, setStep] = useState<"start" | "scanning" | "pairing">("start");
  const [problem, setProblem] = useState<string>();

  const pair = async () => {
    setProblem(undefined);
    setStep("scanning");
    try {
      const code = await computer.scanCode();
      if (code === null) return;
      setStep("pairing");
      await computer.pair(code);
    } catch (why) {
      setProblem(messageOf(why));
    } finally {
      setStep("start");
    }
  };

  useEffect(() => {
    document.documentElement.classList.toggle("scanning", step === "scanning");
    return () => document.documentElement.classList.remove("scanning");
  }, [step]);

  if (step === "scanning") {
    return (
      <main className="scan">
        <p>Point the camera at the code on your computer</p>
        <div className="scan-frame" />
        <button type="button" onClick={() => void computer.cancelScan()}>
          Cancel
        </button>
      </main>
    );
  }
  return (
    <main className="pair">
      <h1>Mota Remote</h1>
      <p>Show the pairing code on your computer, then scan it here.</p>
      <button
        type="button"
        className="primary"
        disabled={step === "pairing"}
        onClick={() => void pair()}
      >
        {step === "pairing" ? "Connecting…" : "Scan code"}
      </button>
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
    </main>
  );
}

interface ChatScreenProps {
  readonly conversation: Conversation;
  readonly link: LinkState;
  readonly onSay: (text: string) => void;
  readonly onForget: () => void;
}

function ChatScreen({ conversation, link, onSay, onForget }: ChatScreenProps) {
  const end = useRef<HTMLDivElement>(null);
  const lineCount = conversation.lines.length;
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [lineCount]);

  return (
    <main className="chat">
      <header>
        <span className={`dot ${link.state}`} />
        <div className="who">
          <strong>{link.computer}</strong>
          <small>{describe(link)}</small>
        </div>
        <button type="button" onClick={onForget}>
          Forget
        </button>
      </header>
      <p className="gauge">
        Live count {conversation.ticks} · reconnected {conversation.returns}×
      </p>
      <div className="lines">
        {conversation.lines.map((line) => (
          <p key={line.id} className={`line ${line.from}`}>
            {line.text}
            {!line.delivered && <small>Waiting for the computer…</small>}
          </p>
        ))}
        <div ref={end} />
      </div>
      <Composer onSay={onSay} />
    </main>
  );
}

function describe(link: LinkState): string {
  switch (link.state) {
    case "connecting":
      return "Connecting…";
    case "online":
      return [
        link.route === "relayed" ? "Through a relay" : "Direct",
        link.roundTripMs !== undefined && `${link.roundTripMs} ms`,
      ]
        .filter(Boolean)
        .join(" · ");
    default:
      return link.why;
  }
}

function Composer({ onSay }: { onSay: (text: string) => void }) {
  const [text, setText] = useState("");
  const box = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!box.current) return;
    box.current.style.height = "auto";
    box.current.style.height = `${box.current.scrollHeight}px`;
  }, [text]);

  const send = () => {
    const said = text.trim();
    if (!said) return;
    onSay(said);
    setText("");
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
        placeholder="Say something…"
        aria-label="Message"
        onChange={(event) => setText(event.target.value)}
      />
      <button type="submit" className="primary" disabled={!text.trim()}>
        Send
      </button>
    </form>
  );
}
