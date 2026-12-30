import { Bell, CaretDown, DotsThree, Plus, QrCode, Trash } from "@phosphor-icons/react";
import { useState } from "react";
import { formatCost } from "../../src/core/entities/cost";
import type { RemoteTab } from "../../src/core/entities/remote";
import type { TabStatus } from "../../src/core/entities/tabStatus";
import { Confirm } from "./Confirm";
import type { Followed } from "./fleet";
import { foldedIn, keepFolded, summaryOf, toggled } from "./folded";
import { LinkLine } from "./LinkLine";
import { PlanLeft } from "./PlanLeft";
import type { PhoneState } from "./phoneState";
import { TooOld } from "./TooOld";

interface Props {
  readonly followed: readonly Followed[];
  readonly onAdd: () => void;
  readonly onNewTab: (computerId: string) => void;
  readonly onAlerts: (computerId: string) => void;
  readonly onForget: (computerId: string) => void;
}

/** Every computer with its tabs. */
export function HomeScreen(props: Props) {
  const { followed, onAdd, onNewTab, onAlerts, onForget } = props;
  const [folded, setFolded] = useState(() => foldedIn(localStorage));
  const fold = (id: string) => {
    const next = toggled(folded, id);
    setFolded(next);
    keepFolded(localStorage, next);
  };
  return (
    <main>
      <header>
        <strong>{followed.length === 1 ? "Your computer" : "Your computers"}</strong>
      </header>
      <div className="tabs">
        {followed.map(({ follower, now }) => (
          <Computer
            key={follower.id}
            now={now}
            isFolded={folded.has(follower.id)}
            onFold={() => fold(follower.id)}
            onOpen={(tabId) => follower.openTab(tabId)}
            onNewTab={() => onNewTab(follower.id)}
            onAlerts={() => onAlerts(follower.id)}
            onForget={() => onForget(follower.id)}
          />
        ))}
        <button type="button" className="quiet add-computer" onClick={onAdd}>
          <QrCode size={20} /> Add a computer
        </button>
      </div>
    </main>
  );
}

interface ComputerProps {
  readonly now: PhoneState;
  readonly isFolded: boolean;
  readonly onFold: () => void;
  readonly onOpen: (tabId: string) => void;
  readonly onNewTab: () => void;
  readonly onAlerts: () => void;
  readonly onForget: () => void;
}

/** What it says when a computer cannot do it yet. */
const NEWER_THINGS = {
  openProject: "open tabs from here",
  alerts: "send notifications",
} as const;
type NewerThing = keyof typeof NEWER_THINGS;

function Computer(props: ComputerProps) {
  const { now, isFolded, onFold, onOpen, onNewTab, onAlerts, onForget } = props;
  const { computer, state } = now.link;
  const [shown, setShown] = useState<"menu" | "forget" | NewerThing | null>(null);
  const isHeardOf = state === "online" && now.tabs !== null;
  const close = () => setShown(null);
  const goTo = (thing: NewerThing, go: () => void) =>
    now.accepts.includes(thing) ? go() : setShown(thing);
  return (
    <section className={`computer computer--${state}`}>
      <div className="computer__name">
        <button
          type="button"
          className="computer__fold"
          aria-expanded={!isFolded}
          onClick={onFold}
        >
          <CaretDown size={16} weight="bold" />
          <span className="who">
            <strong>{computer}</strong>
            {isFolded ? <FoldedLine now={now} /> : <LinkLine link={now.link} />}
          </span>
        </button>
        <button
          type="button"
          className="round quiet"
          aria-label={`New tab on ${computer}`}
          disabled={!isHeardOf}
          onClick={() => goTo("openProject", onNewTab)}
        >
          <Plus size={22} weight="bold" />
        </button>
        <button
          type="button"
          className="round quiet"
          aria-label={`More for ${computer}`}
          aria-expanded={shown !== null}
          onClick={() => setShown(shown === null ? "menu" : null)}
        >
          <DotsThree size={26} weight="bold" />
        </button>
      </div>
      {shown === "menu" && (
        <div className="menu">
          <button
            type="button"
            disabled={!isHeardOf}
            onClick={() => goTo("alerts", onAlerts)}
          >
            <Bell size={20} /> Notifications
            {now.alertChannel && <small>On</small>}
          </button>
          <button type="button" onClick={() => setShown("forget")}>
            <Trash size={20} /> Forget this computer
          </button>
        </div>
      )}
      {shown === "forget" && (
        <Confirm
          question={`Forget ${computer}? To connect again you need a new code from it.`}
          yes="Forget"
          look="danger"
          onCancel={close}
          onYes={onForget}
        />
      )}
      {(shown === "openProject" || shown === "alerts") && (
        <TooOld computer={computer} to={NEWER_THINGS[shown]} onRead={close} />
      )}
      {!isFolded && isHeardOf && <PlanLeft planLimits={now.planLimits} />}
      {!isFolded && <Tabs now={now} onOpen={onOpen} />}
    </section>
  );
}

/** What its tabs would say, unless there is trouble with the computer itself. */
function FoldedLine({ now: { link, tabs } }: Pick<ComputerProps, "now">) {
  if (link.state !== "online" || tabs === null) return <LinkLine link={link} />;
  const waits = tabs.some((tab) => tab.status === "needsInput");
  return (
    <small className={`link-line link-line--${waits ? "waiting" : "online"}`}>
      <span className="dot" />
      <span>{summaryOf(tabs)}</span>
    </small>
  );
}

function Tabs({ now: { link, tabs }, onOpen }: Pick<ComputerProps, "now" | "onOpen">) {
  if (tabs === null) {
    return link.state === "online" ? <p className="note">Loading…</p> : null;
  }
  if (tabs.length === 0) {
    return <p className="note">No tabs are open. Tap + to open a folder.</p>;
  }
  return tabs.map((tab) => (
    <TabRow key={tab.id} tab={tab} onOpen={() => onOpen(tab.id)} />
  ));
}

function TabRow({ tab, onOpen }: { tab: RemoteTab; onOpen: () => void }) {
  const aside = [
    tab.branch,
    tab.queued > 0 && `${tab.queued} queued`,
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
