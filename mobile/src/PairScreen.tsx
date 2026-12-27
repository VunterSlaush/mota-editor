import { useEffect, useState } from "react";
import type { RemoteComputer } from "./remoteComputer";

const messageOf = (why: unknown): string =>
  why instanceof Error ? why.message : String(why);

export function PairScreen({ computer }: { computer: RemoteComputer }) {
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
  if (step === "pairing") {
    return (
      <main className="pair">
        <h1>One more step</h1>
        <p>Your computer now asks whether to accept this phone. Choose Accept there.</p>
        <span className="spinner" role="status" aria-label="Waiting for the computer" />
      </main>
    );
  }
  return (
    <main className="pair">
      <h1>Mota Remote</h1>
      <p>
        In Mota on your computer, open Settings, then Remote control, and choose “Pair a
        phone”. Then scan the code here.
      </p>
      <button type="button" className="primary" onClick={() => void pair()}>
        Scan code
      </button>
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
    </main>
  );
}
