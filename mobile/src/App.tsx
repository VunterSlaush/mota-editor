import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { PhoneCommand } from "../../src/core/entities/remote";
import { ChatScreen } from "./ChatScreen";
import { PairScreen } from "./PairScreen";
import { follow, initialPhoneState, unanswered } from "./phoneState";
import type { RemoteComputer } from "./remoteComputer";
import { TabsScreen } from "./TabsScreen";
import { useVisibleHeight } from "./useVisibleHeight";

/** What a screen asks of the computer. The id is not its business. */
export type Ask = (command: WithoutId<PhoneCommand>) => void;
type WithoutId<T> = T extends unknown ? Omit<T, "id"> : never;

export function App({ computer }: { computer: RemoteComputer }) {
  useVisibleHeight();
  const [phone, happened] = useReducer(follow, initialPhoneState);
  const [ready, setReady] = useState(false);
  const [timesShown, setTimesShown] = useState(0);
  // Half-written prompts, so that looking at another tab costs none.
  const drafts = useRef(new Map<string, string>());
  const isOnline = phone.link?.state === "online";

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
      if (document.visibilityState !== "visible") return;
      // Asking for the chat again brings an answer, which is how a link that
      // died while the phone was asleep is told from one that is just quiet.
      void computer.wake().then(() => setTimesShown((times) => times + 1));
    };
    document.addEventListener("visibilitychange", onShown);
    return () => document.removeEventListener("visibilitychange", onShown);
  }, [computer]);

  // Each connection starts from nothing: the computer is told again which
  // chat is open here, and asked again for whatever it never answered.
  useEffect(() => {
    if (isOnline) void computer.say({ type: "watch", tabId: phone.openTabId });
  }, [computer, isOnline, phone.connection, phone.openTabId, timesShown]);
  // Once per connection, not on every new command.
  useEffect(() => {
    if (!isOnline) return;
    for (const command of unanswered(phone)) void computer.say(command);
  }, [computer, isOnline, phone.connection]);

  const ask: Ask = useCallback(
    (wanted) => {
      const command = { ...wanted, id: crypto.randomUUID() } as PhoneCommand;
      happened({ type: "asked", command });
      if (isOnline) void computer.say(command);
    },
    [computer, isOnline],
  );
  const openTab = useCallback(
    (tabId: string | null) => happened({ type: "tabOpened", tabId }),
    [],
  );
  const forget = () => {
    void computer.forget();
    drafts.current.clear();
    happened({ type: "linkChanged", link: null });
  };

  if (!ready) return null;
  if (!phone.link) return <PairScreen computer={computer} />;
  const tab = phone.tabs?.find((open) => open.id === phone.openTabId);
  if (!tab) {
    return (
      <TabsScreen
        link={phone.link}
        tabs={phone.tabs}
        onOpen={openTab}
        onForget={forget}
      />
    );
  }
  return (
    <ChatScreen
      key={tab.id}
      tab={tab}
      link={phone.link}
      chat={phone.chat}
      sent={phone.sent.filter(({ command }) => command.tabId === tab.id)}
      draft={drafts.current.get(tab.id) ?? ""}
      onDraft={(text) => drafts.current.set(tab.id, text)}
      ask={ask}
      onRefusalRead={(id) => happened({ type: "refusalRead", id })}
      onBack={() => openTab(null)}
    />
  );
}
