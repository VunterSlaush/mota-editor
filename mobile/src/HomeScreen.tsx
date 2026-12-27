import { DotsThree, Plus } from "@phosphor-icons/react";
import { useState } from "react";
import { formatCost } from "../../src/core/entities/cost";
import type { RemoteTab } from "../../src/core/entities/remote";
import type { TabStatus } from "../../src/core/entities/tabStatus";
import type { Followed } from "./fleet";
import { LinkLine } from "./LinkLine";

interface Props {
  readonly followed: readonly Followed[];
  readonly onAdd: () => void;
  readonly onForget: (computerId: string) => void;
}

/** Every computer with its tabs. */
export function HomeScreen({ followed, onAdd, onForget }: Props) {
  return (
    <main>
      <header>
        <div className="who">
          <strong>{followed.length === 1 ? "Your computer" : "Your computers"}</strong>
        </div>
        <button
          type="button"
          className="round"
          aria-label="Add a computer"
          onClick={onAdd}
        >
          <Plus size={20} />
        </button>
      </header>
      <div className="tabs">
        {followed.map((one) => (
          <Computer
            key={one.follower.id}
            followed={one}
            onForget={() => onForget(one.follower.id)}
          />
        ))}
      </div>
    </main>
  );
}

function Computer({ followed, onForget }: { followed: Followed; onForget: () => void }) {
  const { follower, now } = followed;
  const { link, tabs } = now;
  const [isAsking, setIsAsking] = useState(false);
  return (
    <section className="computer">
      <div className="computer__name">
        <div className="who">
          <strong>{link.computer}</strong>
          <LinkLine link={link} />
        </div>
        <button
          type="button"
          className="round quiet"
          aria-label={`Forget ${link.computer}`}
          aria-expanded={isAsking}
          onClick={() => setIsAsking(!isAsking)}
        >
          <DotsThree size={24} weight="bold" />
        </button>
      </div>
      {isAsking && (
        <Forget
          computer={link.computer}
          onCancel={() => setIsAsking(false)}
          onForget={onForget}
        />
      )}
      {tabs === null && link.state === "online" && <p className="note">Loading…</p>}
      {tabs?.length === 0 && <p className="note">No tabs are open on this computer.</p>}
      {tabs?.map((tab) => (
        <TabRow key={tab.id} tab={tab} onOpen={() => follower.openTab(tab.id)} />
      ))}
    </section>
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

interface ForgetProps {
  readonly computer: string;
  readonly onCancel: () => void;
  readonly onForget: () => void;
}

/** Asked twice: undoing it means getting a new code at the computer. */
function Forget({ computer, onCancel, onForget }: ForgetProps) {
  return (
    <div className="card">
      <p>Forget {computer}? To connect again you need a new code from it.</p>
      <div className="choices">
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="danger" onClick={onForget}>
          Forget
        </button>
      </div>
    </div>
  );
}
