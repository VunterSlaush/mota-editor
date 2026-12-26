import { type ChatMessage, filesRestoredMessage, infoMessage } from "../entities/message";
import { hasActiveRun } from "../entities/subagentRun";
import { samePath } from "../entities/worktree";
import type { AgentGateway } from "../ports/agentGateway";
import type {
  CheckpointPort,
  RestoreOutcome,
  RestorePreview,
} from "../ports/checkpointPort";
import { type TabState, tabById } from "../state/appState";
import type { Store } from "../state/store";
import { agentServers } from "./agentServers";
import { declineParkedPlan } from "./planApproval";
import { startNewChat } from "./startNewChat";

/** What the user chose to take back. */
export type RewindScope = "both" | "files" | "conversation";

/** How the conversation can go back; "none" when it is not in question,
 *  as when undoing a restore. */
export type ConversationRewind = "rewind" | "startOver" | "unavailable" | "none";

/** SendPrompt's save, narrowed to the one call this makes. */
export type SaveTranscript = (tabId: string) => Promise<void>;

/**
 * Use case — go back to just before a prompt: the project's files, the
 * conversation, or both.
 *
 * They are two different things kept in two different places. The files
 * are Mota's own snapshot and come back for any agent; the conversation
 * lives in the agent, and only the agent can forget part of it. So each
 * half may be unavailable on its own, and one can succeed when the other
 * does not — which is why nothing here reports a bare "failed".
 */
export class Rewind {
  constructor(
    private readonly store: Store,
    private readonly agentGateway: AgentGateway,
    private readonly checkpoints: CheckpointPort,
    private readonly saveTranscript: SaveTranscript,
  ) {}

  /** What restoring a checkpoint would change. Rejects with a reason fit
   *  to show when it no longer can. */
  async previewFiles(tabId: string, checkpoint: string): Promise<RestorePreview> {
    const tab = tabById(this.store.getState(), tabId);
    if (!tab) throw new Error("This tab is closed.");
    return this.checkpoints.preview(tab.project.path, checkpoint);
  }

  /**
   * Go back to before `messageId`. `snapshot` is the one the preview
   * came with, and is needed whenever the scope covers files.
   * Resolves with what went wrong, or null.
   *
   * Files first: they are the half that can be undone. If the agent then
   * refuses, the user still has their conversation and a way back.
   */
  async toPrompt(
    tabId: string,
    messageId: string,
    scope: RewindScope,
    snapshot?: string,
  ): Promise<string | null> {
    const tab = tabById(this.store.getState(), tabId);
    const prompt = tab?.messages.find((m) => m.id === messageId);
    if (!tab || !prompt) return "That message is no longer here.";
    const obstacle = this.obstacle(tab, scope !== "conversation");
    if (obstacle) return obstacle;

    let restored: ChatMessage | null = null;
    if (scope !== "conversation") {
      const checkpoint = prompt.turn?.checkpoint;
      if (!checkpoint || !snapshot) return "There is no checkpoint for this message.";
      try {
        restored = restoredMessage(
          await this.checkpoints.restore(tab.project.path, checkpoint, snapshot),
          `to before “${excerpt(prompt.text)}”`,
        );
      } catch (e) {
        return reasonOf(e);
      }
    }

    const problem =
      scope === "files" ? null : await this.conversationTo(tab, prompt).catch(reasonOf);
    // Said last, so that it is not itself part of what was taken back.
    if (restored) {
      this.store.dispatch({ type: "chat/messageAppended", tabId, message: restored });
    }
    this.save(tabId);
    if (!problem) return null;
    return restored
      ? `The files were restored, but the conversation was not: ${problem}`
      : problem;
  }

  /** Put the files back as a checkpoint has them, conversation untouched
   *  — which is how a restore is itself undone. */
  async filesTo(
    tabId: string,
    checkpoint: string,
    snapshot: string,
  ): Promise<string | null> {
    const tab = tabById(this.store.getState(), tabId);
    if (!tab) return "This tab is closed.";
    const obstacle = this.obstacle(tab, true);
    if (obstacle) return obstacle;
    try {
      const outcome = await this.checkpoints.restore(
        tab.project.path,
        checkpoint,
        snapshot,
      );
      this.store.dispatch({
        type: "chat/messageAppended",
        tabId,
        message: restoredMessage(outcome, "to how they were"),
      });
    } catch (e) {
      return reasonOf(e);
    }
    this.save(tabId);
    return null;
  }

  /**
   * Why now is not the time, or null. Files belong to the folder rather
   * than to the tab, and two tabs can be open on one folder: putting
   * them back under a neighbour's running turn would pull the rug from
   * under it.
   */
  private obstacle(tab: TabState, files: boolean): string | null {
    if (isRunning(tab)) return "This tab is still working. Stop it first.";
    const { path } = tab.project;
    const neighbour = this.store
      .getState()
      .tabs.some((other) => samePath(other.project.path, path) && isRunning(other));
    return files && neighbour
      ? "Another tab is working in this folder. Stop it first."
      : null;
  }

  /** A chat nobody has said anything in is not one for History. */
  private save(tabId: string): void {
    const messages = tabById(this.store.getState(), tabId)?.messages ?? [];
    if (messages.some((m) => m.role === "user")) void this.saveTranscript(tabId);
  }

  private async conversationTo(tab: TabState, prompt: ChatMessage): Promise<null> {
    const tabId = tab.project.id;
    const way = conversationRewind(tab, prompt);
    if (way === "unavailable") throw new Error("this agent cannot go back to it.");
    // A tab parked on a plan looks idle while the agent still has its turn
    // open. Going back is an answer to the plan, as typing over it is.
    await declineParkedPlan(this.store, this.agentGateway, tabId);
    if (way === "startOver") {
      await startNewChat(this.store, this.agentGateway, tabId);
      this.store.dispatch({
        type: "chat/messageAppended",
        tabId,
        message: infoMessage("New chat. The previous one is saved in History."),
      });
    } else {
      const { provider, path, model, effort, mcpOverrides, subtask } = tab.project;
      await this.agentGateway.rewindSession({
        tabId,
        provider,
        projectPath: path,
        model,
        effort,
        mcpServers: agentServers(this.store.getState(), provider, mcpOverrides),
        subtask,
        cursorId: prompt.turn?.cursor?.id ?? "",
      });
      this.store.dispatch({ type: "chat/rewound", tabId, messageId: prompt.id });
    }
    this.offerPromptAgain(tabId, prompt);
    return null;
  }

  /** Back in the composer to be reworded, which is the usual reason to
   *  have gone back — unless something is already being written there. */
  private offerPromptAgain(tabId: string, prompt: ChatMessage): void {
    const draft = tabById(this.store.getState(), tabId)?.draft ?? "";
    if (draft.trim() !== "") return;
    this.store.dispatch({
      type: "chat/draftChanged",
      tabId,
      draft: prompt.text,
      attachments: prompt.attachments ?? [],
    });
  }
}

/**
 * How the conversation can get back to before `prompt`.
 *
 * `rewind` needs a name the agent gave that point, in the session this
 * tab is on now: after a failed recovery or a change of provider the old
 * messages are still on screen, but nobody remembers them. The first
 * prompt never gets a name and needs none — before it there was nothing,
 * so a new chat is the same place.
 */
export function conversationRewind(
  tab: TabState,
  prompt: ChatMessage,
): Exclude<ConversationRewind, "none"> {
  const cursor = prompt.turn?.cursor;
  const session = tab.project.providerSessions[tab.project.provider];
  if (cursor && cursor.sessionId === session) return "rewind";
  const first = tab.messages.find((m) => m.role === "user");
  return first === prompt ? "startOver" : "unavailable";
}

/** The choices worth offering, the likeliest first. Empty when there is
 *  nothing to go back to. */
export function rewindScopes(
  filesDiffer: boolean,
  conversation: ConversationRewind,
): readonly RewindScope[] {
  const conversationCan = conversation === "rewind" || conversation === "startOver";
  if (filesDiffer && conversationCan) return ["both", "conversation", "files"];
  if (filesDiffer) return ["files"];
  return conversationCan ? ["conversation"] : [];
}

/** Whether going back must wait. Helpers count: they can outlast the turn
 *  that sent them. */
export function isRunning(tab: TabState): boolean {
  return tab.busy || hasActiveRun(tab.subagents);
}

function restoredMessage(outcome: RestoreOutcome, to: string): ChatMessage {
  const counts = [
    count(outcome.written, "restored"),
    count(outcome.deleted, "removed"),
  ].filter(Boolean);
  const summary = counts.length > 0 ? ` ${counts.join(", ")}.` : "";
  const text = outcome.problem
    ? `Restoring the files stopped partway: ${outcome.problem}`
    : `Files put back ${to}.${summary}`;
  return filesRestoredMessage(text, outcome.undo);
}

function count(files: number, verb: string): string {
  return files > 0 ? `${files} ${files === 1 ? "file" : "files"} ${verb}` : "";
}

function excerpt(text: string): string {
  const line = text.split("\n", 1)[0].trim();
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}

function reasonOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
