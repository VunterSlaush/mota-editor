import { describe, expect, it } from "vitest";
import {
  approvalMessage,
  assistantMessage,
  type TurnMeta,
  userMessage,
} from "../entities/message";
import { newProject } from "../entities/project";
import type { AgentGateway } from "../ports/agentGateway";
import type {
  CheckpointPort,
  RestoreOutcome,
  RestorePreview,
} from "../ports/checkpointPort";
import { type Action, defaultSettings, projectDefaults } from "../state/appState";
import { Store } from "../state/store";
import { conversationRewind, Rewind, rewindScopes } from "./rewind";

class RecordingGateway implements AgentGateway {
  rewoundTo: string[] = [];
  ended: string[] = [];
  refusesRewind: string | null = null;
  /** Everything asked of the agent, in order. */
  log: string[] = [];

  async rewindSession({ cursorId }: { cursorId: string }): Promise<void> {
    if (this.refusesRewind) throw this.refusesRewind; // Tauri rejects with strings
    this.rewoundTo.push(cursorId);
    this.log.push("rewind");
  }
  async endSession(tabId: string): Promise<void> {
    this.ended.push(tabId);
  }
  async startTurn(): Promise<void> {}
  subscribeSessionEvents(): void {}
  subscribeAgentInitiated(): void {}
  async readTerminalOutput(): Promise<null> {
    return null;
  }
  async cancelTurn(): Promise<void> {
    this.log.push("cancel");
  }
  async respondPermission(_tab: string, _request: string, option: string): Promise<void> {
    this.log.push(`answer ${option}`);
  }
  async respondQuestion(): Promise<void> {}
  async respondLink(): Promise<void> {}
  async cancelSubagent(): Promise<void> {}
  async warmSession(): Promise<void> {}
  async listNativeSessions(): Promise<null> {
    return null;
  }
  async loadNativeSession(): Promise<{ replayed: boolean }> {
    return { replayed: true };
  }
}

class RecordingCheckpoints implements CheckpointPort {
  restored: Array<{ checkpoint: string; snapshot: string }> = [];
  outcome: RestoreOutcome = { undo: "undo1", written: 2, deleted: 1 };
  refuses: string | null = null;
  async create(): Promise<string | null> {
    return "cp";
  }
  async preview(): Promise<RestorePreview> {
    return { snapshot: "now", write: ["a.ts"], delete: [], kept: [] };
  }
  async restore(
    _path: string,
    checkpoint: string,
    snapshot: string,
  ): Promise<RestoreOutcome> {
    if (this.refuses) throw this.refuses;
    this.restored.push({ checkpoint, snapshot });
    return this.outcome;
  }
}

const DEFAULTS = projectDefaults(defaultSettings);
const META: TurnMeta = { sentAt: 1, mode: "agent", permission: "manual" };

/** Two turns: the session's first prompt, which never gets a cursor, and
 *  a second one with everything there is to go back by. */
function setup() {
  const store = new Store();
  const dispatch = (action: Action) => store.dispatch(action);
  dispatch({ type: "tab/opened", project: newProject("t1", "/a", DEFAULTS) });
  dispatch({
    type: "chat/sessionRecorded",
    tabId: "t1",
    provider: "claude",
    sessionId: "s1",
  });
  const first = userMessage("first", [], { ...META, checkpoint: "cp1" });
  const second = userMessage("second\nwith detail", ["/a/spec.md"], {
    ...META,
    checkpoint: "cp2",
    cursor: { id: "before-second", sessionId: "s1" },
  });
  for (const message of [
    first,
    assistantMessage("one"),
    second,
    assistantMessage("two"),
  ]) {
    dispatch({ type: "chat/messageAppended", tabId: "t1", message });
  }
  const gateway = new RecordingGateway();
  const checkpoints = new RecordingCheckpoints();
  const saved: string[] = [];
  const useCase = new Rewind(store, gateway, checkpoints, async (tabId) => {
    saved.push(tabId);
  });
  const tab = () => store.getState().tabs[0];
  const texts = () => tab().messages.map((m) => m.text);
  return {
    store,
    dispatch,
    gateway,
    checkpoints,
    saved,
    useCase,
    tab,
    texts,
    first,
    second,
  };
}

describe("Rewind to a prompt", () => {
  it("takes back files and conversation, and offers the prompt again", async () => {
    const { useCase, gateway, checkpoints, saved, tab, texts, second } = setup();
    const problem = await useCase.toPrompt("t1", second.id, "both", "now");

    expect(problem).toBeNull();
    expect(checkpoints.restored).toEqual([{ checkpoint: "cp2", snapshot: "now" }]);
    expect(gateway.rewoundTo).toEqual(["before-second"]);
    expect(texts()).toEqual([
      "first",
      "one",
      "Files put back to before “second”. 2 files restored, 1 file removed.",
    ]);
    expect(tab().messages.at(-1)?.undoCheckpoint).toBe("undo1");
    expect(tab().draft).toBe("second\nwith detail");
    expect(tab().draftAttachments).toEqual(["/a/spec.md"]);
    expect(saved).toEqual(["t1"]);
  });

  it("leaves the conversation alone when only files were asked for", async () => {
    const { useCase, gateway, texts, tab, second } = setup();
    await useCase.toPrompt("t1", second.id, "files", "now");

    expect(gateway.rewoundTo).toEqual([]);
    expect(texts().slice(0, 4)).toEqual(["first", "one", "second\nwith detail", "two"]);
    expect(tab().draft ?? "").toBe("");
  });

  it("leaves the files alone when only the conversation was asked for", async () => {
    const { useCase, checkpoints, texts, second } = setup();
    await useCase.toPrompt("t1", second.id, "conversation");

    expect(checkpoints.restored).toEqual([]);
    expect(texts()).toEqual(["first", "one"]);
  });

  it("starts over when going back to before the first prompt", async () => {
    const { useCase, gateway, saved, tab, texts, first } = setup();
    await useCase.toPrompt("t1", first.id, "conversation");

    expect(gateway.ended).toEqual(["t1"]);
    expect(gateway.rewoundTo).toEqual([]);
    expect(texts()).toEqual(["New chat. The previous one is saved in History."]);
    expect(tab().draft).toBe("first");
    // Nothing has been said in the new chat, so History gets no entry.
    expect(saved).toEqual([]);
  });

  it("never overwrites what is being typed", async () => {
    const { useCase, dispatch, tab, second } = setup();
    dispatch({
      type: "chat/draftChanged",
      tabId: "t1",
      draft: "half a thought",
      attachments: [],
    });
    await useCase.toPrompt("t1", second.id, "conversation");

    expect(tab().draft).toBe("half a thought");
  });

  it("touches nothing at all when the files cannot be restored", async () => {
    const { useCase, gateway, checkpoints, texts, second } = setup();
    checkpoints.refuses = "The files changed while you were deciding.";
    const problem = await useCase.toPrompt("t1", second.id, "both", "now");

    expect(problem).toBe("The files changed while you were deciding.");
    expect(gateway.rewoundTo).toEqual([]);
    expect(texts()).toHaveLength(4);
  });

  it("still offers the undo when the agent refuses its half", async () => {
    const { useCase, gateway, tab, texts, second } = setup();
    gateway.refusesRewind = "That point is before the last compaction.";
    const problem = await useCase.toPrompt("t1", second.id, "both", "now");

    expect(problem).toBe(
      "The files were restored, but the conversation was not: That point is before the last compaction.",
    );
    expect(texts().slice(0, 4)).toEqual(["first", "one", "second\nwith detail", "two"]);
    expect(tab().messages.at(-1)?.undoCheckpoint).toBe("undo1");
  });

  it("says so when a restore stopped partway, and keeps the way back", async () => {
    const { useCase, checkpoints, tab, second } = setup();
    checkpoints.outcome = {
      undo: "undo1",
      written: 1,
      deleted: 0,
      problem: "Disk full.",
    };
    await useCase.toPrompt("t1", second.id, "files", "now");

    expect(tab().messages.at(-1)).toMatchObject({
      text: "Restoring the files stopped partway: Disk full.",
      undoCheckpoint: "undo1",
    });
  });

  it("turns down a plan still waiting for an answer before going back", async () => {
    const { useCase, dispatch, gateway, texts, second } = setup();
    dispatch({
      type: "chat/messageAppended",
      tabId: "t1",
      message: approvalMessage("Ready to code?", {
        requestId: "p1",
        isPlan: true,
        options: [
          { optionId: "acceptEdits", name: "Yes", kind: "allow_always" },
          { optionId: "plan", name: "No, keep planning", kind: "reject_once" },
        ],
      }),
    });
    expect(await useCase.toPrompt("t1", second.id, "conversation")).toBeNull();

    expect(gateway.log).toEqual(["answer plan", "cancel", "rewind"]);
    expect(texts()).toEqual(["first", "one"]);
  });

  it("waits for the tab to be quiet, helpers included", async () => {
    const { useCase, dispatch, checkpoints, second } = setup();
    dispatch({
      type: "subagent/updated",
      tabId: "t1",
      patch: { sessionId: "child", state: "running" },
      at: 1,
    });

    expect(await useCase.toPrompt("t1", second.id, "both", "now")).toBe(
      "This tab is still working. Stop it first.",
    );
    expect(checkpoints.restored).toEqual([]);
  });

  it("does not pull files from under another tab working in the folder", async () => {
    const { useCase, dispatch, checkpoints, gateway, second } = setup();
    dispatch({
      type: "tab/opened",
      project: newProject("t2", "/a", DEFAULTS, undefined, { access: "read-only" }),
    });
    dispatch({ type: "chat/busyChanged", tabId: "t2", busy: true, at: 1 });

    expect(await useCase.toPrompt("t1", second.id, "both", "now")).toBe(
      "Another tab is working in this folder. Stop it first.",
    );
    expect(checkpoints.restored).toEqual([]);
    // The conversation is this tab's own, so that half is still free.
    expect(await useCase.toPrompt("t1", second.id, "conversation")).toBeNull();
    expect(gateway.rewoundTo).toEqual(["before-second"]);
  });
});

describe("Undoing a restore", () => {
  it("puts the files back and can itself be undone", async () => {
    const { useCase, checkpoints, tab, gateway } = setup();
    checkpoints.outcome = { undo: "undo2", written: 3, deleted: 0 };
    expect(await useCase.filesTo("t1", "undo1", "now")).toBeNull();

    expect(checkpoints.restored).toEqual([{ checkpoint: "undo1", snapshot: "now" }]);
    expect(gateway.rewoundTo).toEqual([]);
    expect(tab().messages.at(-1)).toMatchObject({
      text: "Files put back to how they were. 3 files restored.",
      undoCheckpoint: "undo2",
    });
  });
});

describe("rewindScopes", () => {
  it("offers only what there is to take back", () => {
    expect(rewindScopes(true, "rewind")).toEqual(["both", "conversation", "files"]);
    expect(rewindScopes(true, "unavailable")).toEqual(["files"]);
    expect(rewindScopes(true, "none")).toEqual(["files"]);
    expect(rewindScopes(false, "startOver")).toEqual(["conversation"]);
    expect(rewindScopes(false, "unavailable")).toEqual([]);
  });
});

describe("conversationRewind", () => {
  it("needs a cursor from the session the tab is on now", () => {
    const { tab, dispatch, second } = setup();
    expect(conversationRewind(tab(), second)).toBe("rewind");

    // The messages are still on screen, but nobody remembers them.
    dispatch({
      type: "chat/sessionRecorded",
      tabId: "t1",
      provider: "claude",
      sessionId: "s2",
    });
    expect(conversationRewind(tab(), second)).toBe("unavailable");
  });

  it("can always start over at the first prompt", () => {
    const { tab, first } = setup();
    expect(conversationRewind(tab(), first)).toBe("startOver");
  });
});
