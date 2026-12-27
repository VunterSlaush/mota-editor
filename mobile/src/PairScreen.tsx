import { type FormEvent, useEffect, useState } from "react";
import type { CodeScanner } from "./computers";

const messageOf = (why: unknown): string =>
  why instanceof Error ? why.message : String(why);

interface Props {
  /** Null on a device without a camera to scan with. */
  readonly scanner: CodeScanner | null;
  /** Rejects with a sentence for the user. */
  readonly pair: (code: string) => Promise<void>;
  /** Null when there is no computer yet to go back to. */
  readonly onBack: (() => void) | null;
}

/** Adds a computer, by the code it shows. */
export function PairScreen({ scanner, pair, onBack }: Props) {
  const [step, setStep] = useState<"start" | "scanning" | "pairing">("start");
  const [problem, setProblem] = useState<string>();

  useEffect(() => {
    document.documentElement.classList.toggle("scanning", step === "scanning");
    return () => document.documentElement.classList.remove("scanning");
  }, [step]);

  const pairWith = async (codeFrom: () => Promise<string | null>) => {
    setProblem(undefined);
    try {
      const code = await codeFrom();
      if (code === null) return setStep("start");
      setStep("pairing");
      await pair(code);
      onBack?.();
    } catch (why) {
      setProblem(messageOf(why));
      setStep("start");
    }
  };

  if (step === "scanning" && scanner) {
    return (
      <main className="scan">
        <p>Point the camera at the code on your computer</p>
        <div className="scan-frame" />
        <button type="button" onClick={() => void scanner.cancel()}>
          Cancel
        </button>
      </main>
    );
  }
  if (step === "pairing") {
    return (
      <main className="pair">
        <h1>One more step</h1>
        <p>
          The other computer now asks whether to accept this one. Choose Accept there.
        </p>
        <span className="spinner" role="status" aria-label="Waiting for the computer" />
      </main>
    );
  }
  return (
    <main className="pair">
      <h1>{onBack ? "Add a computer" : "Mota Remote"}</h1>
      <p>
        On the computer you want to control, open Settings in Mota, then Remote control,
        and choose “Pair a device”.{" "}
        {scanner
          ? "Then scan the code here."
          : "Then choose “Copy code”, get the code to this computer, and paste it here."}
      </p>
      {scanner ? (
        <button
          type="button"
          className="primary"
          onClick={() => {
            setStep("scanning");
            void pairWith(() => scanner.scan());
          }}
        >
          Scan code
        </button>
      ) : (
        <PasteCode onCode={(code) => void pairWith(async () => code)} />
      )}
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
      {onBack && (
        <button type="button" className="quiet" onClick={onBack}>
          Cancel
        </button>
      )}
    </main>
  );
}

function PasteCode({ onCode }: { onCode: (code: string) => void }) {
  const [code, setCode] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onCode(code);
  };
  return (
    <form className="paste" onSubmit={submit}>
      <input
        aria-label="Pairing code"
        placeholder="mota-remote:…"
        autoComplete="off"
        spellCheck={false}
        value={code}
        onChange={(event) => setCode(event.target.value)}
      />
      <button type="submit" className="primary" disabled={!code.trim()}>
        Connect
      </button>
    </form>
  );
}
