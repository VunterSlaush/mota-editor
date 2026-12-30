import { useState } from "react";
import type { AlertsWanted } from "../../src/core/entities/remote";
import { openExternalLink } from "../../src/ui/externalLink";
import type { Followed } from "./fleet";

const NTFY = /android/i.test(navigator.userAgent)
  ? "https://play.google.com/store/apps/details?id=io.heckel.ntfy"
  : "https://apps.apple.com/app/ntfy/id1625396347";

interface Props {
  readonly followed: Followed;
  readonly onBack: () => void;
}

/** Sets up what tells the user of a computer's agents while this app is
 *  closed: another app, which has to be shown where to listen. */
export function AlertsScreen({ followed: { follower, now }, onBack }: Props) {
  const { alertChannel, link, sent } = now;
  const [testId, setTestId] = useState<string | null>(null);
  const asked = sent.find(({ command }) => command.type === "alerts");
  const isWaiting = asked !== undefined && !asked.refused;
  const ask = (want: AlertsWanted) => {
    if (asked) follower.refusalRead(asked.command.id);
    const id = follower.ask({ type: "alerts", want });
    setTestId(want === "test" ? id : null);
  };
  return (
    <main>
      <header>
        <button type="button" className="back" aria-label="Back" onClick={onBack}>
          ‹
        </button>
        <div className="who">
          <strong>Notifications</strong>
          <small className="path">{link.computer}</small>
        </div>
      </header>
      <div className="tabs alerts">
        <p>
          Know when an agent on {link.computer} is waiting for you, finished or failed,
          also while this app is closed.
        </p>
        <p className="note">
          They come through ntfy, a free app by somebody else. It is only told that there
          is something, never the name of a project or what was said.
        </p>
        {alertChannel ? (
          <Steps
            channel={alertChannel}
            isWaiting={isWaiting}
            isTested={testId !== null && !asked}
            onTest={() => ask("test")}
          />
        ) : (
          <button
            type="button"
            className="primary"
            disabled={isWaiting}
            onClick={() => ask("on")}
          >
            Turn on
          </button>
        )}
        {asked?.refused && <p className="card__warning">{asked.refused}</p>}
        {isWaiting && link.state !== "online" && (
          <p className="note">Waiting for the computer…</p>
        )}
        {alertChannel && (
          <button
            type="button"
            className="quiet"
            disabled={isWaiting}
            onClick={() => ask("off")}
          >
            Turn off
          </button>
        )}
      </div>
    </main>
  );
}

interface StepsProps {
  readonly channel: string;
  readonly isWaiting: boolean;
  /** The computer has sent one off. */
  readonly isTested: boolean;
  readonly onTest: () => void;
}

function Steps({ channel, isWaiting, isTested, onTest }: StepsProps) {
  const [isCopied, setIsCopied] = useState(false);
  const copy = () =>
    navigator.clipboard.writeText(channel).then(
      () => setIsCopied(true),
      () => undefined, // it can still be selected
    );
  return (
    <ol className="how-to">
      <li>
        <p>Install ntfy, open it, and allow notifications.</p>
        <button type="button" onClick={() => openExternalLink(NTFY)}>
          Get ntfy
        </button>
      </li>
      <li>
        <p>In ntfy tap +, paste this as the topic name, and tap Subscribe.</p>
        <code className="channel">{channel}</code>
        <button type="button" onClick={() => void copy()}>
          {isCopied ? "Copied" : "Copy topic name"}
        </button>
        <p className="note">Keep it to yourself: whoever has it can listen too.</p>
      </li>
      <li>
        <p>See if it arrives.</p>
        <button type="button" className="primary" disabled={isWaiting} onClick={onTest}>
          {isWaiting ? "Sending…" : "Send a test"}
        </button>
        {isTested && <p className="note">Sent. It should be here in a few seconds.</p>}
      </li>
    </ol>
  );
}
