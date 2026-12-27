import { useState } from "react";
import { formatCost } from "../../src/core/entities/cost";
import type { RemoteTab } from "../../src/core/entities/remote";
import type { TabStatus } from "../../src/core/entities/tabStatus";
import { LinkLine } from "./LinkLine";
import type { LinkState } from "./phoneState";

interface Props {
  readonly link: LinkState;
  readonly tabs: readonly RemoteTab[] | null;
  readonly onOpen: (tabId: string) => void;
  readonly onForget: () => void;
}

export function TabsScreen({ link, tabs, onOpen, onForget }: Props) {
  return (
    <main>
      <header>
        <div className="who">
          <strong>{link.computer}</strong>
          <LinkLine link={link} />
        </div>
      </header>
      <div className="tabs">
        {tabs === null && link.state === "online" && <p className="note">Loading…</p>}
        {tabs?.length === 0 && <p className="note">No tabs are open on this computer.</p>}
        {tabs?.map((tab) => (
          <TabRow key={tab.id} tab={tab} onOpen={() => onOpen(tab.id)} />
        ))}
        <ForgetButton computer={link.computer} onForget={onForget} />
      </div>
    </main>
  );
}

function TabRow({ tab, onOpen }: { tab: RemoteTab; onOpen: () => void }) {
  const aside = [
    tab.branch,
    tab.queued > 0 && `${tab.queued} waiting`,
    tab.cost && formatCost(tab.cost),
  ];
  return (
    <button type="button" className="tab" data-color={tab.color} onClick={onOpen}>
      <span className={`status status--${tab.status}`} />
      <span className="tab__text">
        <strong>{tab.label}</strong>
        <span className={`tab__activity tab__activity--${tab.status}`}>
          {activityOf(tab)}
        </span>
        <small>{aside.filter(Boolean).join(" · ")}</small>
      </span>
      <span className="tab__open" aria-hidden="true">
        ›
      </span>
    </button>
  );
}

const STATUS_WORDS: Readonly<Record<TabStatus, string>> = {
  needsInput: "Waiting for you",
  error: "Failed",
  busy: "Working",
  done: "Finished",
  idle: "",
};

function activityOf(tab: RemoteTab): string {
  return [STATUS_WORDS[tab.status], tab.activity].filter(Boolean).join(": ");
}

/** Asked twice: undoing it means scanning a code at the computer. */
function ForgetButton({
  computer,
  onForget,
}: {
  computer: string;
  onForget: () => void;
}) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <button type="button" className="quiet" onClick={() => setAsking(true)}>
        Forget this computer
      </button>
    );
  }
  return (
    <div className="card">
      <p>Forget {computer}? To connect again you have to scan a new code there.</p>
      <div className="choices">
        <button type="button" onClick={() => setAsking(false)}>
          Cancel
        </button>
        <button type="button" className="danger" onClick={onForget}>
          Forget
        </button>
      </div>
    </div>
  );
}
