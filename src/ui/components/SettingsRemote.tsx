import {
  ArrowsClockwise,
  Copy,
  Desktop,
  DeviceMobile,
  QrCode,
} from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import type { PairingCode } from "../../core/ports/remotePort";
import type { RemotePhone, RemoteState } from "../../core/state/appState";

/** What the section needs of remote control. */
export interface RemoteView {
  readonly state: RemoteState;
  readonly turnOn: () => void;
  readonly turnOff: () => void;
  readonly showCode: () => Promise<PairingCode>;
  readonly hideCode: () => void;
  readonly forget: (phoneId: string) => void;
  /** Rejects with the reason. */
  readonly openOtherComputers: () => Promise<void>;
}

/**
 * UI — remote control from a phone or another computer, both of which the
 * code calls a phone: turn it on, show a code, and see or remove who may
 * connect. The question a new one raises is asked by `App`, over whatever is
 * on screen. And the way to the other computers this one controls.
 */
export function SettingsRemote({ remote }: { remote: RemoteView }) {
  const { state } = remote;
  const isOff = state.status === "off";
  return (
    <div className="settings-section">
      <h2 className="settings-section__title">Remote control</h2>
      <p className="settings-section__hint">
        See the tabs of this computer in the Mota Remote app on your phone, or in Mota on
        another computer: open and create folders, read chats and files, send prompts,
        stop a turn, answer the agent. Whoever uses a paired device can make an agent run
        commands here, so pair only your own. It gets no terminal, no settings, and cannot
        lift a tab's permission level.
      </p>

      <div className="settings-field">
        <div className="settings-field__text">
          <span className="settings-field__label">Allow paired devices</span>
          <span className="settings-field__hint">
            {state.status === "starting"
              ? "Starting…"
              : "Works while Mota is open and this computer is awake."}
          </span>
        </div>
        <div className="settings-field__control">
          <label className="verbose-toggle">
            <input
              type="checkbox"
              role="switch"
              aria-checked={!isOff}
              aria-label="Allow paired devices"
              className="switch__input"
              checked={!isOff}
              disabled={state.status === "starting"}
              onChange={isOff ? remote.turnOn : remote.turnOff}
            />
            <span className="switch" aria-hidden="true" />
          </label>
        </div>
      </div>
      {state.problem && <p className="remote-problem">{state.problem}</p>}

      {state.status === "on" && (
        <>
          <Pairing remote={remote} />
          <h3 className="settings-section__subtitle">Paired devices</h3>
          {state.phones.length === 0 && (
            <p className="settings-section__hint">None yet.</p>
          )}
          {state.phones.map((phone) => (
            <PhoneRow
              key={phone.id}
              phone={phone}
              onForget={() => remote.forget(phone.id)}
            />
          ))}
        </>
      )}
      <OtherComputers onOpen={remote.openOtherComputers} />
    </div>
  );
}

function OtherComputers({ onOpen }: { onOpen: () => Promise<void> }) {
  const [problem, setProblem] = useState<string>();
  const open = () => {
    setProblem(undefined);
    onOpen().catch((failure) => setProblem(String(failure)));
  };
  return (
    <>
      <h3 className="settings-section__subtitle">Control another computer</h3>
      <p className="settings-section__hint">
        The other way round: follow and answer the tabs of your other computers from this
        one, in a window of its own.
      </p>
      <div className="settings-section__actions">
        <button type="button" className="tool-add" onClick={open}>
          <Desktop size={14} /> Open other computers
        </button>
      </div>
      {problem && <p className="remote-problem">{problem}</p>}
    </>
  );
}

function PhoneRow({ phone, onForget }: { phone: RemotePhone; onForget: () => void }) {
  return (
    <div className="extension-row">
      <div className="extension-row__main">
        <span className="extension-row__name">
          <DeviceMobile size={16} aria-hidden="true" />
          {phone.name || "Device"}
          <span
            className={`extension-row__status ${
              phone.connected ? "extension-row__status--running" : ""
            }`}
          >
            {phone.connected ? "Connected" : "Not connected"}
          </span>
        </span>
      </div>
      <div className="extension-row__actions">
        <button
          type="button"
          className="tool-add extension-row__action"
          title="It needs a new code to connect again"
          onClick={onForget}
        >
          Remove
        </button>
      </div>
    </div>
  );
}

type Shown =
  | { readonly kind: "nothing"; readonly note?: string }
  | { readonly kind: "loading" }
  | { readonly kind: "code"; readonly code: PairingCode };

/** The code, for as long as it can still be scanned. */
function Pairing({ remote }: { remote: RemoteView }) {
  const [shown, setShown] = useState<Shown>({ kind: "nothing" });
  const { showCode, hideCode } = remote;
  const isAsking = remote.state.asking.length > 0;

  // Somebody used it, so it works for nobody else.
  useEffect(() => {
    if (isAsking) setShown({ kind: "nothing" });
  }, [isAsking]);

  useEffect(() => {
    if (shown.kind !== "code") return;
    const runsOut = setTimeout(
      () => setShown({ kind: "nothing", note: "The code ran out. Get a new one." }),
      shown.code.lifetimeMs,
    );
    return () => clearTimeout(runsOut);
  }, [shown]);

  // Leaving the screen takes the code with it.
  useEffect(() => hideCode, [hideCode]);

  const load = () => {
    setShown({ kind: "loading" });
    showCode().then(
      (code) => setShown({ kind: "code", code }),
      (failure) => setShown({ kind: "nothing", note: String(failure) }),
    );
  };

  if (shown.kind === "code") {
    return (
      <div className="remote-code">
        <img
          className="remote-code__picture"
          src={shown.code.picture}
          alt="Pairing code"
        />
        <div className="remote-code__text">
          <span className="settings-field__label">Scan this with Mota Remote</span>
          <span className="settings-field__hint">
            On another computer, paste it instead: Settings, Remote control, Open other
            computers. The code works once, for five minutes, and this computer asks you
            before the device gets in.
          </span>
          <div className="settings-section__actions">
            <CopyCode text={shown.code.text} />
            <button type="button" className="tool-add" onClick={load}>
              <ArrowsClockwise size={14} /> New code
            </button>
          </div>
        </div>
      </div>
    );
  }
  return (
    <>
      <div className="settings-section__actions">
        <button
          type="button"
          className="tool-add"
          disabled={shown.kind === "loading"}
          onClick={load}
        >
          <QrCode size={14} />{" "}
          {shown.kind === "loading" ? "Getting a code…" : "Pair a device"}
        </button>
      </div>
      {shown.kind === "nothing" && shown.note && (
        <p className="settings-section__hint">{shown.note}</p>
      )}
    </>
  );
}

function CopyCode({ text }: { text: string }) {
  const [isCopied, setIsCopied] = useState(false);
  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => setIsCopied(true),
      () => undefined,
    );
  return (
    <button type="button" className="tool-add" onClick={() => void copy()}>
      <Copy size={14} /> {isCopied ? "Copied" : "Copy code"}
    </button>
  );
}
