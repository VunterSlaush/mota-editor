import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { AlertsScreen } from "./AlertsScreen";
import { ChatScreen } from "./ChatScreen";
import { type Draft, EMPTY_DRAFT } from "./Composer";
import type { Computers } from "./computers";
import { FolderScreen } from "./FolderScreen";
import { Fleet, type Followed } from "./fleet";
import { HomeScreen } from "./HomeScreen";
import { PairScreen } from "./PairScreen";
import { useVisibleHeight } from "./useVisibleHeight";

export function App({ computers }: { computers: Computers }) {
  useVisibleHeight();
  const fleet = useMemo(() => new Fleet(computers), [computers]);
  const followed = useSyncExternalStore(fleet.subscribe, fleet.all);
  const [isReady, setIsReady] = useState(false);
  const [isAdding, setIsAdding] = useState(false);
  /** The computer whose folders are looked through. */
  const [browsedId, setBrowsedId] = useState<string | null>(null);
  /** The computer whose notifications are set up. */
  const [alertsId, setAlertsId] = useState<string | null>(null);
  const open = followed.find(({ now }) => openTabOf(now));
  const isChatOpen = open !== undefined;
  // Half-written prompts, so that looking at another tab costs none.
  const drafts = useRef(new Map<string, Draft>());

  useEffect(() => {
    void fleet.start().finally(() => setIsReady(true));
    const onChange = () => {
      if (document.visibilityState === "visible") void fleet.wake();
      else fleet.putAway();
    };
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, [fleet]);

  // The folder it was looking for is in a tab now.
  useEffect(() => {
    if (isChatOpen) setBrowsedId(null);
  }, [isChatOpen]);

  if (!isReady) return null;
  if (isAdding || followed.length === 0) {
    return (
      <PairScreen
        scanner={computers.scanner}
        pair={(code) => fleet.pair(code)}
        onBack={followed.length > 0 ? () => setIsAdding(false) : null}
      />
    );
  }
  if (open) {
    return (
      <OpenChat
        followed={open}
        drafts={drafts.current}
        isOneOfMany={followed.length > 1}
      />
    );
  }
  const alerting = followed.find(({ follower }) => follower.id === alertsId);
  if (alerting) {
    return <AlertsScreen followed={alerting} onBack={() => setAlertsId(null)} />;
  }
  const browsed = followed.find(({ follower }) => follower.id === browsedId);
  if (browsed) {
    return <FolderScreen followed={browsed} onBack={() => setBrowsedId(null)} />;
  }
  return (
    <HomeScreen
      followed={followed}
      onAdd={() => setIsAdding(true)}
      onNewTab={setBrowsedId}
      onAlerts={setAlertsId}
      onForget={(id) => void fleet.forget(id)}
    />
  );
}

const openTabOf = ({ tabs, openTabId }: Followed["now"]) =>
  tabs?.find((tab) => tab.id === openTabId);

interface OpenChatProps {
  readonly followed: Followed;
  readonly drafts: Map<string, Draft>;
  /** Then it says which computer this is. */
  readonly isOneOfMany: boolean;
}

function OpenChat({ followed: { follower, now }, drafts, isOneOfMany }: OpenChatProps) {
  const tab = openTabOf(now);
  // Two computers can have the same project open, under the same id.
  const key = `${follower.id} ${tab?.id}`;
  const keepDraft = useCallback(
    (draft: Draft) => {
      drafts.set(key, draft);
    },
    [drafts, key],
  );
  if (!tab) return null;
  const canOpenFiles = now.accepts.includes("open") && now.accepts.includes("find");
  return (
    <ChatScreen
      key={key}
      tab={tab}
      link={now.link}
      isOneOfMany={isOneOfMany}
      chat={now.chat}
      sent={now.sent}
      library={canOpenFiles ? follower.library : null}
      takesFiles={now.accepts.includes("file")}
      listsCommands={now.accepts.includes("commands")}
      draft={drafts.get(key) ?? EMPTY_DRAFT}
      onDraft={keepDraft}
      ask={follower.ask}
      onRefusalRead={(id) => follower.refusalRead(id)}
      onBack={() => follower.openTab(null)}
    />
  );
}
