import { modeFromAgentModeId } from "../entities/agentSettings";
import {
  type AutoCompactDecision,
  autoCompactDecision,
  claimsTheTurn,
} from "../entities/autoCompact";
import { CLEAR_COMMAND, dedupeCommands } from "../entities/command";
import { leadingCommand } from "../entities/commandConfig";
import { sequenceSteps } from "../entities/commandSequence";
import { type Cost, costBetween } from "../entities/cost";
import {
  CREATE_EXTENSION_COMMAND,
  createExtensionPrompt,
} from "../entities/createExtensionGuide";
import { expandPromptCommand, findExtensionCommand } from "../entities/extension";
import { buildHandoff } from "../entities/handoff";
import {
  INSTALL_EXTENSION_COMMAND,
  installExtensionPrompt,
} from "../entities/installExtensionGuide";
import {
  AUTH_REQUIRED_CONTEXT,
  approvalMessage,
  assistantMessage,
  type ChatMessage,
  errorMessage,
  infoMessage,
  questionMessage,
  thoughtMessage,
  toolCallMessage,
  toolMessage,
  userMessage,
} from "../entities/message";
import { supportedEffort } from "../entities/modelCatalog";
import { tabLabel } from "../entities/project";
import {
  COMPACT_COMMAND,
  contextWindowFor,
  type ProviderId,
  providerById,
} from "../entities/provider";
import { delegatedSubagent, subagentExists } from "../entities/subagent";
import { estimateTokens } from "../entities/tokens";
import { isRunningToolStatus } from "../entities/toolRun";
import {
  UPDATE_EXTENSIONS_COMMAND,
  updateExtensionsPrompt,
} from "../entities/updateExtensionsGuide";
import type { AgentGateway, AgentTurnEvent } from "../ports/agentGateway";
import type { CheckpointPort } from "../ports/checkpointPort";
import type { NotificationPort } from "../ports/notificationPort";
import type { PersistedTranscript, TranscriptStore } from "../ports/transcriptStore";
import type { WorkspaceStore } from "../ports/workspacePort";
import { type TabState, tabById } from "../state/appState";
import type { Store } from "../state/store";
import { agentServers } from "./agentServers";
import type { ApplyCommandConfig } from "./applyCommandConfig";
import type { ListSubagents } from "./listSubagents";
import { persistWorkspace } from "./persistWorkspace";
import { declineParkedPlan } from "./planApproval";
import { reportedSave } from "./reportedSaves";
import type { RunExtensionCommand } from "./runExtensionCommand";
import { startNewChat } from "./startNewChat";

export type IdGenerator = () => string;

/**
 * Streamed text arrives at token rate, and every dispatch re-renders the
 * transcript. Deltas are buffered and flushed at most this often — one
 * render per frame-ish instead of one per token.
 */
const DELTA_FLUSH_MS = 33;

/**
 * A follow-up the agent starts on its own has no end to wait for: a stop
 * reason answers a prompt, and this cycle answers none. A stretch of
 * quiet this long is taken as the end of one — long enough to outlast
 * the gap between a tool call and its result, short enough that the
 * transcript is saved while the user is still around to see it.
 *
 * 2s was the first guess and it was too short. Driving the real ACP
 * adapter directly (a background `sleep`, then the follow-up it triggers)
 * put the gaps *inside* one cycle at 2.2s and 2.7s: the cycle opens by
 * reading the task's output file, and the model's think time between a
 * tool result and its next word clears 2s routinely. Every one of those
 * gaps settled the stretch early — three notifications, three transcript
 * saves and three busy flickers for one follow-up, with a queued prompt
 * free to drain into the middle of it. 8s clears the observed spread with
 * room to spare and still lands the transcript promptly.
 */
export const FOLLOWUP_SETTLE_MS = 8_000;

/**
 * How much of a running turn a crash may cost. A turn can go on for an
 * hour, and until it is saved the chat is nowhere but in memory.
 */
export const SAVE_EVERY_MS = 30_000;

interface DeltaBuffer {
  role: "assistant" | "thought";
  text: string;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * How long a stretch may stay open on the strength of an unfinished tool
 * call alone. The quiet window above reads silence as "the agent
 * stopped", which a long tool breaks — a build says nothing for minutes,
 * and its terminal output is polled client-side, so none of that traffic
 * gets anywhere near this timer.
 *
 * Bounded rather than open-ended because a stretch that never settles
 * also never drains the queue: a prompt typed behind it would wait
 * forever, and the Stop that frees the tab DISCARDS it. Fifteen minutes
 * outlasts any build worth watching and still fails safe.
 */
export const FOLLOWUP_TOOL_GRACE_MS = 15 * 60_000;

/** One agent-initiated stretch, open until the events stop coming. */
interface Followup {
  timer: ReturnType<typeof setTimeout>;
  /** Something the user would want to look at landed, not just usage. */
  notable: boolean;
  /**
   * Tool calls THIS stretch started that have not reported back. Scoped
   * to the stretch on purpose: a cancelled turn can leave an
   * `in_progress` row in the transcript for good, and reading the
   * transcript instead would let that stale row wedge every later
   * stretch.
   */
  openTools: Set<string>;
  /** When the last event arrived, which bounds the grace above. */
  lastEventAt: number;
}

/** The tool call an event opens or closes, when it says. */
function toolCallLifecycle(
  event: AgentTurnEvent,
): { id: string; running: boolean } | null {
  if (event.kind === "toolCall") {
    return { id: event.toolCallId, running: isRunningToolStatus(event.status) };
  }
  if (event.kind === "toolCallUpdate" && event.status !== undefined) {
    return { id: event.toolCallId, running: isRunningToolStatus(event.status) };
  }
  return null;
}

/**
 * Use case — send the user's prompt to the tab's selected agent and fold
 * the agent's event stream back into the conversation. The heart of the
 * app. After every completed turn the conversation is persisted to the
 * project's session history.
 */
export class SendPrompt {
  constructor(
    private readonly store: Store,
    private readonly agentGateway: AgentGateway,
    private readonly workspaceStore: WorkspaceStore,
    private readonly transcriptStore: TranscriptStore,
    private readonly notifications: NotificationPort,
    private readonly applyCommandConfig: ApplyCommandConfig,
    private readonly newId: IdGenerator,
    private readonly extensionCommands?: RunExtensionCommand,
    private readonly subagents?: ListSubagents,
    private readonly checkpoints?: CheckpointPort,
  ) {
    agentGateway.subscribeAgentInitiated((tabId, event) =>
      this.onAgentInitiated(tabId, event),
    );
  }

  /**
   * Whether a sub-agent by this name exists to hand the command to.
   *
   * The check has to happen here rather than after the fact: the
   * providers resolve a mention against their own agent list and drop a
   * miss SILENTLY, so a deleted or renamed definition produces no error
   * anywhere — just an ordinary, expensive inline run that looks like it
   * worked. Nothing to report means we cannot tell, and the delegation
   * goes ahead: the point of the check is to catch a name we KNOW is
   * wrong, not to add a second way for this to fail.
   */
  private async canDelegate(
    path: string,
    provider: ProviderId,
    agent: string,
  ): Promise<boolean> {
    if (!this.subagents) return true;
    const known = await this.subagents.forProvider(path, provider).catch(() => null);
    return known === null || subagentExists(known, agent);
  }

  async execute(
    tabId: string,
    prompt: string,
    attachments: readonly string[] = [],
  ): Promise<void> {
    const tab = tabById(this.store.getState(), tabId);
    const trimmed = effectiveText(prompt, attachments);
    if (!tab || trimmed === null) return;

    // Busy? Queue it — the prompt is delivered when the turn completes,
    // exactly like typing into Claude Code while it works.
    if (tab.busy) {
      this.store.dispatch({
        type: "chat/promptQueued",
        tabId,
        prompt: trimmed,
        attachments,
      });
      return;
    }

    // Parked on a plan? The message IS the answer to it. Turn the plan
    // down and stop the turn first, so this prompt starts a fresh one
    // instead of racing the turn still open on the agent's side.
    await declineParkedPlan(this.store, this.agentGateway, tabId);

    const command = leadingCommand(trimmed);

    // A command sequence is the user's own workflow under one name: step
    // one is sent now, the rest go to the FRONT of the queue and fire as
    // each turn completes. The token itself never reaches an agent.
    //
    // Placed here on both sides deliberately. After declining the plan,
    // because that reaches `stopTurn` and empties the queue these steps
    // are about to go into. Before `applyCommandConfig`, because the
    // sequence's own name starts no turn, and looking up a config for it
    // could respawn the session for a token nothing is ever sent under.
    const steps = command
      ? sequenceSteps(
          this.store.getState().settings.commandSequences,
          command,
          argumentsAfter(command, trimmed),
        )
      : [];
    if (steps.length > 0) {
      // Before the recursion, so it reads above step one — which is all
      // the transcript will otherwise show for a command nobody typed.
      this.store.dispatch({
        type: "chat/messageAppended",
        tabId,
        message: infoMessage(
          `Running ${command} — ${steps.length} step${steps.length === 1 ? "" : "s"}.`,
        ),
      });
      if (steps.length > 1) {
        this.store.dispatch({
          type: "chat/promptsQueuedNext",
          tabId,
          prompts: steps.slice(1).map((prompt) => ({ prompt, attachments: [] })),
        });
      }
      // Step one goes back through the front door: per-command settings,
      // sub-agent delegation and extension commands all keep working
      // inside a sequence because of this line. It is exactly one level
      // deep — `sequenceSteps` never returns a step naming a sequence.
      return this.execute(tabId, steps[0], attachments);
    }

    // A slash command may carry its own mode/permission/effort. Apply it
    // first, then read the tab back: the request below must describe the
    // tab as the command leaves it, not as it was when the user typed.
    await this.applyCommandConfig.execute(tabId, trimmed);
    const configured = tabById(this.store.getState(), tabId);
    if (!configured) return;

    const { provider, path, mode, permission, model } = configured.project;
    const effort =
      supportedEffort(
        this.store.getState().modelCatalogs?.[provider],
        model ?? "",
        configured.project.effort ?? "",
      ) || undefined;
    const descriptor = providerById(provider);
    const resumeSessionId = descriptor.supportsResume
      ? configured.project.providerSessions[provider]
      : undefined;

    // Stamp the prompt with the turn's settings (post-command-config, so
    // it reflects what the command switched the tab to). The outcome —
    // duration, token delta, stop reason — is patched on at completion.
    const sentAt = Date.now();

    // Mota's own, handled here and never sent on. The notice goes in
    // AFTER the reset for the same reason the auto-compact one does:
    // starting the new chat clears the messages, so anything said first
    // is wiped by the very action it was explaining.
    if (command === CLEAR_COMMAND) {
      await startNewChat(this.store, this.agentGateway, tabId);
      this.store.dispatch({
        type: "chat/messageAppended",
        tabId,
        message: infoMessage("New chat. The previous one is saved in History."),
      });
      // `chat/cleared` keeps the queue on purpose — clearing the screen
      // is not a decision to drop what was typed. But no completion is
      // coming to release it, so it drains here or not at all.
      this.drainQueue(tabId);
      return;
    }

    // A command an EXTENSION contributed never reaches the agent. The
    // typed form stays in the transcript either way; a prompt-template
    // command swaps the OUTGOING text, a programmatic one is routed to
    // the extension process instead of starting a turn at all.
    const extensionHit = command
      ? findExtensionCommand(this.store.getState().extensions, provider, command)
      : null;
    if (extensionHit && this.extensionCommands) {
      const args = argumentsAfter(command, trimmed);
      if (extensionHit.command.kind === "programmatic") {
        this.store.dispatch({
          type: "chat/messageAppended",
          tabId,
          message: userMessage(trimmed, attachments, {
            sentAt,
            mode,
            permission,
            ...(command ? { command } : {}),
          }),
        });
        await this.extensionCommands.execute(tabId, extensionHit, args);
        return;
      }
    }
    const commandArgs = argumentsAfter(command, trimmed);
    const outgoing =
      command === CREATE_EXTENSION_COMMAND
        ? createExtensionPrompt(commandArgs)
        : command === INSTALL_EXTENSION_COMMAND
          ? installExtensionPrompt(commandArgs)
          : command === UPDATE_EXTENSIONS_COMMAND
            ? updateExtensionsPrompt(commandArgs)
            : extensionHit?.command.kind === "prompt" && extensionHit.command.template
              ? expandPromptCommand(extensionHit.command.template, commandArgs)
              : trimmed;

    // A command can be configured to run in a sub-agent instead of here,
    // which is where the saving is: the child's tool output never enters
    // this conversation, so none of the turns after it pay to re-read it.
    // Checked last, because everything above either never reaches an
    // agent or has already rewritten what does.
    const delegateTo = extensionHit
      ? null
      : delegatedSubagent(
          this.store.getState().settings.commandConfigs,
          provider,
          command,
        );
    if (delegateTo && !(await this.canDelegate(path, provider, delegateTo))) {
      // Loud, and before anything is spent. A mention the provider
      // cannot resolve is dropped silently, so the command would have
      // run here anyway — at MORE than it costs today, since it would
      // also leave its output behind. Saying nothing is the one outcome
      // that turns this feature into a bill.
      this.store.dispatch({
        type: "chat/messageAppended",
        tabId,
        message: userMessage(trimmed, attachments, {
          sentAt,
          mode,
          permission,
          ...(command ? { command } : {}),
        }),
      });
      this.store.dispatch({
        type: "chat/messageAppended",
        tabId,
        message: errorMessage(
          `${command} is set to run in the “${delegateTo}” sub-agent, but there is no ` +
            `sub-agent by that name. Nothing was sent. Choose another in Settings → ` +
            `Commands, or add a definition for it.`,
        ),
      });
      this.drainQueue(tabId); // nothing was started, so nothing will drain it
      return;
    }

    const message = userMessage(trimmed, attachments, {
      sentAt,
      mode,
      permission,
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(command ? { command } : {}),
      ...(delegateTo ? { agent: delegateTo } : {}),
    });
    this.inflight.set(tabId, {
      messageId: message.id,
      sentAt,
      usedBefore: configured.usage?.used ?? 0,
      usedBeforeEstimated: configured.usage?.estimated === true,
      costBefore: configured.cost,
      costIsComparable: configured.cost !== undefined || startsAConversation(configured),
    });

    this.store.dispatch({ type: "chat/messageAppended", tabId, message });
    // Said out loud, because what was sent is not what was typed — and
    // because the child's whole report arrives as a tool row, which the
    // transcript hides while Verbose is off. Without this the turn would
    // look like it did nothing.
    if (delegateTo) {
      this.store.dispatch({
        type: "chat/messageAppended",
        tabId,
        message: infoMessage(
          `Running ${command} in the ${delegateTo} sub-agent — its work stays out of this conversation.`,
        ),
      });
    }
    // The clock comes from here, not the reducer, which stays pure.
    this.store.dispatch({ type: "chat/busyChanged", tabId, busy: true, at: sentAt });
    this.saveMidTurn(tabId);

    const turn = (this.generation.get(tabId) ?? 0) + 1;
    this.generation.set(tabId, turn);

    const request = {
      tabId,
      provider,
      projectPath: path,
      // A delegated turn sends the typed text: the adapter splits the
      // command from its arguments to build the hand-off, and every
      // rewrite above is on a path that is never delegated.
      prompt: delegateTo ? trimmed : outgoing,
      mode,
      permission,
      model,
      effort,
      attachments,
      resumeSessionId,
      mcpServers: agentServers(
        this.store.getState(),
        provider,
        configured.project.mcpOverrides,
      ),
      subtask: configured.project.subtask,
      ...(delegateTo
        ? {
            delegateTo,
            // Built from the conversation as it stands BEFORE this
            // prompt: the child needs what "this" refers to, and this
            // prompt is the one thing it is already being told.
            handoff: buildHandoff(configured.messages) || undefined,
          }
        : {}),
    };

    // Before the agent hears about it: from that moment on the files are
    // no longer what they were when this was typed.
    if (this.checkpoints) {
      await this.recordCheckpoint(tabId, message.id, path);
      if (!this.stillWanted(tabId, turn)) return;
    }

    let failure = await this.tryStart(tabId, request, turn);
    // The agent still had a turn open in a tab this app believes is
    // idle. That is a desync, not a busy agent — the composer would have
    // queued the prompt instead of sending it if we thought otherwise —
    // and left alone it makes the tab permanently unusable. Stopping the
    // stale turn and sending once more is what the user was asking for
    // anyway; it is said out loud because something was killed to do it.
    if (failure !== null && isStaleTurnFailure(failure)) {
      await this.agentGateway.cancelTurn(tabId).catch(() => undefined);
      this.store.dispatch({
        type: "chat/messageAppended",
        tabId,
        message: infoMessage(
          "This tab still had a turn open with the agent. Mota stopped it and sent your message.",
        ),
      });
      failure = await this.tryStart(tabId, request, turn);
    }
    if (failure === null) return;

    // A turn that never started has no outcome to stamp.
    this.inflight.delete(tabId);
    this.store.dispatch({
      type: "chat/messageAppended",
      tabId,
      message: errorMessage(describeFailure(descriptor.displayName, failure)),
    });
    this.store.dispatch({ type: "chat/busyChanged", tabId, busy: false });
    this.save(tabId);
    // Same reason: a failure is not a completion, so nothing downstream
    // will ever come back for what is still queued.
    this.drainQueue(tabId);
  }

  /**
   * Remember the files as they are, so this prompt can be rewound to.
   * Never a reason not to send: a folder that cannot be snapshotted just
   * offers no way back, and the rewind dialog says so.
   */
  private async recordCheckpoint(
    tabId: string,
    messageId: string,
    projectPath: string,
  ): Promise<void> {
    const checkpoint = await this.checkpoints?.create(projectPath).catch(() => null);
    if (!checkpoint) return;
    this.store.dispatch({
      type: "chat/checkpointRecorded",
      tabId,
      messageId,
      checkpoint,
    });
  }

  /**
   * Whether the turn being prepared should still go out. Stop is live
   * from the moment the prompt is sent, and while the files are being
   * snapshotted the agent has no turn for it to land on — so a stop then
   * is found here, or not at all.
   */
  private stillWanted(tabId: string, turn: number): boolean {
    if (turn !== this.generation.get(tabId)) return false; // sent again since
    if (tabById(this.store.getState(), tabId)?.busy) return true;
    this.inflight.delete(tabId);
    return false;
  }

  /** Start the turn; the failure, or null when it went. */
  private async tryStart(
    tabId: string,
    request: Parameters<AgentGateway["startTurn"]>[0],
    turn: number,
  ): Promise<unknown> {
    try {
      await this.agentGateway.startTurn(request, (event) =>
        this.onEvent(tabId, event, turn),
      );
      return null;
    } catch (e) {
      return e;
    }
  }

  private readonly deltas = new Map<string, DeltaBuffer>();

  /** The prompt each tab's running turn belongs to, so completion can
   *  patch it in O(1) — tab.turnStartedAt is already cleared by then. */
  private readonly inflight = new Map<
    string,
    {
      messageId: string;
      sentAt: number;
      usedBefore: number;
      usedBeforeEstimated: boolean;
      costBefore: Cost | undefined;
      /** False when the session's spending so far is unknown, so its next
       *  total cannot be blamed on this turn. */
      costIsComparable: boolean;
    }
  >();

  /**
   * Which turn a tab is on. A cancelled turn's `completed` can arrive
   * after the next one has started — declining a plan makes that the
   * normal case, not a rarity — and it would report the old turn's
   * outcome as the new one's, and mark a running tab idle.
   */
  private readonly generation = new Map<string, number>();

  /** Agent-initiated stretches, by tab. See `onAgentInitiated`. */
  private readonly followups = new Map<string, Followup>();

  private onEvent(tabId: string, event: AgentTurnEvent, turn: number): void {
    if (turn !== this.generation.get(tabId)) return; // a superseded turn's tail
    this.dispatchEvent(tabId, event);
    this.saveAsItGoes(tabId, event);
  }

  /** When each tab's chat was last written. */
  private readonly savedAt = new Map<string, number>();

  /** Now and then, and at once before a wait that can be long: for the
   *  user, or for whatever the agent does with the session it just got. */
  private saveAsItGoes(tabId: string, { kind }: AgentTurnEvent): void {
    const isWaiting = kind === "permission" || kind === "question" || kind === "session";
    const since = Date.now() - (this.savedAt.get(tabId) ?? 0);
    if (isWaiting || since >= SAVE_EVERY_MS) this.saveMidTurn(tabId);
  }

  /** A tab that may still turn out to be on an earlier transcript waits for
   *  the end of its turn: which one it is on takes the agent's word. */
  private saveMidTurn(tabId: string): void {
    const tab = tabById(this.store.getState(), tabId);
    if (tab && !tab.restoredHistorySessionId) this.save(tabId);
  }

  /** The chat first: the workspace names the transcript its tab is on. */
  private save(tabId: string): void {
    void this.saveTranscript(tabId);
    void persistWorkspace(this.store.getState(), this.workspaceStore);
  }

  /**
   * An event with no turn of ours in flight: the agent came back on its
   * own — a background task it was watching finished, or a wake-up it
   * scheduled fired. It folds into the conversation exactly like a
   * turn's own events, because to the reader it IS the agent talking.
   *
   * The tab goes busy for it — the agent really is working, and Stop has
   * to be reachable while it does — but nothing will ever announce the
   * end: a stop reason answers a prompt, and this cycle answers none. So
   * the flag comes down on quiet, in `settleFollowup`, rather than on a
   * completion that is never coming.
   */
  private onAgentInitiated(tabId: string, event: AgentTurnEvent): void {
    const tab = tabById(this.store.getState(), tabId);
    if (!tab) return;

    const open = this.followups.get(tabId);
    if (!open && !tab.busy) {
      this.store.dispatch({
        type: "chat/busyChanged",
        tabId,
        busy: true,
        at: Date.now(),
      });
    }
    this.dispatchEvent(tabId, event);
    // Only what is saved again when the agent goes quiet: anything else
    // would leave the chat on disk as one that was never finished.
    if (showsUpInTheChat(event)) this.saveAsItGoes(tabId, event);

    if (open) clearTimeout(open.timer);
    const openTools = open?.openTools ?? new Set<string>();
    const lifecycle = toolCallLifecycle(event);
    if (lifecycle?.running) openTools.add(lifecycle.id);
    else if (lifecycle) openTools.delete(lifecycle.id);

    this.followups.set(tabId, {
      notable: (open?.notable ?? false) || showsUpInTheChat(event),
      openTools,
      lastEventAt: Date.now(),
      timer: setTimeout(() => this.settleFollowup(tabId), FOLLOWUP_SETTLE_MS),
    });
  }

  /**
   * The agent has gone quiet again. Let the tab go idle, then save what
   * was said and get the user's eyes on it — a follow-up lands with
   * nobody watching by definition, which is the whole reason the agent
   * scheduled one.
   */
  private settleFollowup(tabId: string): void {
    const open = this.followups.get(tabId);
    if (!open) return;
    this.flushDeltas(tabId);
    // A turn of ours started in the meantime: it owns the busy flag now,
    // and its own completion does the telling, saving and draining.
    if (this.inflight.has(tabId)) {
      this.followups.delete(tabId);
      return;
    }

    // A tool this stretch started has not reported back, so the quiet is
    // the tool working, not the agent finishing. Settling here is what
    // marked a tab "done" — green, notification and all — while the
    // build it was waiting on still had minutes to run.
    if (
      open.openTools.size > 0 &&
      Date.now() - open.lastEventAt < FOLLOWUP_TOOL_GRACE_MS
    ) {
      this.followups.set(tabId, {
        ...open,
        timer: setTimeout(() => this.settleFollowup(tabId), FOLLOWUP_SETTLE_MS),
      });
      return;
    }

    this.followups.delete(tabId);
    this.store.dispatch({ type: "chat/busyChanged", tabId, busy: false });
    // Anything typed while the follow-up held the tab queued behind it,
    // and no completion is coming to release it.
    this.drainQueue(tabId);
    // A stretch of nothing but usage updates is not news.
    if (!open.notable) return;
    this.requestAttention(tabId);
    this.save(tabId);
  }

  private dispatchEvent(tabId: string, event: AgentTurnEvent): void {
    // Deltas coalesce; everything else flushes first so ordering holds
    // (a tool row must land after the text that preceded it).
    if (event.kind === "assistantDelta" || event.kind === "thoughtDelta") {
      const role = event.kind === "assistantDelta" ? "assistant" : "thought";
      this.bufferDelta(tabId, role, event.text);
      return;
    }
    this.flushDeltas(tabId);

    const tab = tabById(this.store.getState(), tabId);
    if (!tab) return;
    const provider = tab.project.provider;

    switch (event.kind) {
      case "notice":
        this.store.dispatch({
          type: "chat/messageAppended",
          tabId,
          message: infoMessage(event.message),
        });
        break;

      case "session":
        this.store.dispatch({
          type: "chat/sessionRecorded",
          tabId,
          provider,
          sessionId: event.providerSessionId,
        });
        break;

      case "assistant":
        this.store.dispatch({
          type: "chat/messageAppended",
          tabId,
          message: assistantMessage(event.text),
        });
        break;

      case "plan":
        this.store.dispatch({ type: "tab/planUpdated", tabId, plan: event.entries });
        break;

      case "usage":
        this.store.dispatch({
          type: "tab/usageUpdated",
          tabId,
          used: event.used,
          size: event.size,
          cost: event.cost,
        });
        break;

      case "cursor":
        this.recordCursor(tab, event.cursorId, event.rewindable);
        break;

      case "permission":
        if (event.planMarkdown) {
          this.store.dispatch({
            type: "tab/planMarkdownUpdated",
            tabId,
            markdown: event.planMarkdown,
            filePath: event.planFilePath,
          });
        }
        this.store.dispatch({
          type: "chat/messageAppended",
          tabId,
          message: approvalMessage(event.title, {
            requestId: event.requestId,
            options: event.options,
            planMarkdown: event.planMarkdown,
            toolCallId: event.toolCallId,
            isPlan: event.isPlan,
          }),
        });
        // A plan parks the turn. The agent is blocked on the user either
        // way, but only a plan is a place to say something back, so the
        // composer must be free rather than queueing behind a turn that
        // is going nowhere until it is answered.
        if (event.isPlan) {
          this.store.dispatch({ type: "chat/busyChanged", tabId, busy: false });
        }
        break;

      case "question":
        this.store.dispatch({
          type: "chat/messageAppended",
          tabId,
          message: questionMessage(event.message, event.requestId, event.questions),
        });
        // The agent is now blocked on a person, so get their eyes on it
        // even if they have wandered to another tab.
        this.requestAttention(tabId);
        break;

      case "commands":
        this.store.dispatch({
          type: "tab/commandsUpdated",
          tabId,
          commands: dedupeCommands(
            event.commands.map((c) => ({ ...c, source: "builtin" as const })),
          ),
        });
        break;

      case "tool":
        this.store.dispatch({
          type: "chat/messageAppended",
          tabId,
          message: toolMessage(event.name, event.detail),
        });
        break;

      case "toolCall":
        this.store.dispatch({
          type: "chat/messageAppended",
          tabId,
          message: toolCallMessage(
            event.toolCallId,
            event.toolKind,
            event.title,
            event.status,
          ),
        });
        break;

      case "toolCallUpdate":
        this.store.dispatch({
          type: "chat/toolCallUpdated",
          tabId,
          toolCallId: event.toolCallId,
          patch: {
            status: event.status,
            title: event.title,
            content: event.content,
            locations: event.locations,
          },
        });
        break;

      case "modeChanged": {
        // Keep the composer's picker honest when the agent switches its
        // own mode (e.g. leaving plan mode after an approved plan).
        const mapped = modeFromAgentModeId(event.modeId, tab.project.mode);
        if (mapped && mapped !== tab.project.mode) {
          this.store.dispatch({ type: "tab/modeChanged", tabId, mode: mapped });
        }
        break;
      }

      case "sessionStage":
        this.store.dispatch({
          type: "tab/sessionStageChanged",
          tabId,
          stage: event.stage === "ready" ? undefined : event.stage,
        });
        break;

      case "error":
        this.store.dispatch({
          type: "chat/messageAppended",
          tabId,
          message: errorMessage(event.message, {
            context: event.context,
            stderrTail: event.stderrTail,
          }),
        });
        this.store.dispatch({ type: "tab/sessionStageChanged", tabId, stage: undefined });
        break;

      case "completed": {
        if (event.providerSessionId) {
          this.store.dispatch({
            type: "chat/sessionRecorded",
            tabId,
            provider,
            sessionId: event.providerSessionId,
          });
        }
        if (event.isError && event.result) {
          // A login failure is tagged rather than left as prose: the
          // transcript offers Sign in beside it, which is the whole
          // difference between "go read this" and "fix it".
          const isAuthFailure = event.stopReason === "auth_required";
          this.store.dispatch({
            type: "chat/messageAppended",
            tabId,
            message: errorMessage(
              event.result,
              isAuthFailure ? { context: AUTH_REQUIRED_CONTEXT } : undefined,
            ),
          });
        }
        // A turn cut short by limits is not a success to pass off
        // silently — say so where the user will see it.
        if (
          event.stopReason === "max_tokens" ||
          event.stopReason === "max_turn_requests"
        ) {
          this.store.dispatch({
            type: "chat/messageAppended",
            tabId,
            message: infoMessage(
              event.stopReason === "max_tokens"
                ? "The reply was cut short: the agent hit its output-token limit."
                : "The turn stopped early: the agent hit its per-turn request limit.",
            ),
          });
        }
        this.store.dispatch({ type: "chat/approvalsCancelled", tabId });
        this.store.dispatch({ type: "chat/busyChanged", tabId, busy: false });
        this.store.dispatch({ type: "tab/sessionStageChanged", tabId, stage: undefined });
        // A cancel already has the user's full attention.
        if (event.stopReason !== "cancelled") this.requestAttention(tabId);
        this.estimateUsageIfUnreported(tabId);
        // After the estimate (so the delta has an endpoint) and before
        // the save (so the transcript carries the completed meta).
        this.completeTurnMeta(tabId, event.stopReason);
        this.save(tabId);
        // Asked before acted on: compacting and starting a new chat
        // both take the tab for themselves, and `execute` suspends at
        // its first await long before `busy` goes up. Draining anyway
        // would start a second, concurrent turn — and `isStaleTurnFailure`
        // would then cancel one of the two at random. The queue is not
        // stranded: that turn's own completion comes back here for it.
        const compaction = this.compactionDecision(tabId);
        this.applyAutoCompact(tabId, compaction);
        if (!claimsTheTurn(compaction)) this.drainQueue(tabId);
        break;
      }
    }
  }

  /** Tie the agent's name for this point to the prompt it stands before. */
  private recordCursor(tab: TabState, cursorId: string, rewindable: boolean): void {
    const tabId = tab.project.id;
    if (!rewindable) {
      this.store.dispatch({ type: "chat/cursorWithdrawn", tabId, cursorId });
      return;
    }
    const messageId = this.inflight.get(tabId)?.messageId;
    const sessionId = tab.project.providerSessions[tab.project.provider];
    if (!messageId || !sessionId) return;
    // The first one stands: a turn can take in further messages, and
    // rewinding to this prompt means to before all of them.
    const prompt = tab.messages.find((m) => m.id === messageId);
    if (!prompt || prompt.turn?.cursor) return;
    this.store.dispatch({
      type: "chat/cursorRecorded",
      tabId,
      messageId,
      cursor: { id: cursorId, sessionId },
    });
  }

  private bufferDelta(tabId: string, role: "assistant" | "thought", text: string): void {
    const existing = this.deltas.get(tabId);
    if (existing && existing.role !== role) this.flushDeltas(tabId);
    const buffer = this.deltas.get(tabId);
    if (buffer) {
      buffer.text += text;
      return;
    }
    this.deltas.set(tabId, {
      role,
      text,
      timer: setTimeout(() => this.flushDeltas(tabId), DELTA_FLUSH_MS),
    });
  }

  private flushDeltas(tabId: string): void {
    const buffer = this.deltas.get(tabId);
    if (!buffer) return;
    this.deltas.delete(tabId);
    clearTimeout(buffer.timer);

    const tab = tabById(this.store.getState(), tabId);
    if (!tab) return;
    const last = tab.messages[tab.messages.length - 1];
    if (last?.role === buffer.role) {
      if (buffer.role === "assistant") {
        this.store.dispatch({ type: "chat/assistantDelta", tabId, text: buffer.text });
      } else {
        this.store.dispatch({ type: "chat/thoughtDelta", tabId, text: buffer.text });
      }
      return;
    }
    this.store.dispatch({
      type: "chat/messageAppended",
      tabId,
      message:
        buffer.role === "assistant"
          ? assistantMessage(buffer.text)
          : thoughtMessage(buffer.text),
    });
  }

  /**
   * Get the user's eyes on a finished tab: flag it in the tab bar when
   * it isn't the active one, and raise an OS notification (the adapter
   * suppresses it when the user is demonstrably already watching).
   */
  private requestAttention(tabId: string): void {
    const state = this.store.getState();
    const tab = tabById(state, tabId);
    if (!tab) return;

    const tabActive = state.activeTabId === tabId;
    if (!tabActive) {
      this.store.dispatch({ type: "tab/attentionRequested", tabId });
    }
    void this.notifications
      .turnCompleted(
        // What the user calls the tab, which is the whole point of a
        // notification: which of my tasks just finished?
        tabLabel(tab.project),
        providerById(tab.project.provider).displayName,
        tabActive,
      )
      .catch(() => undefined); // notifications are best-effort
  }

  /** Drop a message the user queued and then thought better of. */
  removeQueued(tabId: string, index: number): void {
    this.store.dispatch({ type: "chat/queueRemoved", tabId, index });
  }

  /**
   * Re-send the last user prompt — the "Retry" on an error bubble. The
   * failed exchange stays in the transcript; retrying appends a fresh
   * attempt rather than rewriting history.
   */
  async retryLast(tabId: string): Promise<void> {
    const tab = tabById(this.store.getState(), tabId);
    if (!tab || tab.busy) return;
    const lastUser = [...tab.messages].reverse().find((m) => m.role === "user");
    if (!lastUser) return;
    await this.execute(tabId, lastUser.text, lastUser.attachments ?? []);
  }

  /**
   * Deliver the next queued prompt, if the tab is idle. When auto-compact
   * claimed the turn instead, the queue simply drains after that turn.
   */
  private drainQueue(tabId: string): void {
    const tab = tabById(this.store.getState(), tabId);
    if (!tab || tab.busy) return;
    const next = tab.queued[0];
    if (!next) return;
    this.store.dispatch({ type: "chat/queueShifted", tabId });
    void this.execute(tabId, next.prompt, next.attachments);
  }

  /**
   * When the agent never sent a `usage_update`, keep the context gauge
   * (and auto-compact's trigger) alive with a client-side estimate. A
   * real report — present and not itself an estimate — always wins.
   */
  private estimateUsageIfUnreported(tabId: string): void {
    const tab = tabById(this.store.getState(), tabId);
    if (!tab || (tab.usage && !tab.usage.estimated)) return;
    this.store.dispatch({
      type: "tab/usageUpdated",
      tabId,
      used: estimateTokens(tab.messages),
      size: contextWindowFor(tab.project.provider, tab.project.model),
      estimated: true,
    });
  }

  /** Compact now — the user was asked and chose to spend it. */
  async compactNow(tabId: string): Promise<void> {
    const tab = tabById(this.store.getState(), tabId);
    if (!tab) return;
    this.store.dispatch({ type: "tab/contextFullChanged", tabId, percent: undefined });
    await this.execute(tabId, COMPACT_COMMAND[tab.project.provider]);
  }

  /** Keep going as is. The question returns on the next turn if the
   *  context is still over the ceiling — it is not silenced for good. */
  dismissContextFull(tabId: string): void {
    this.store.dispatch({ type: "tab/contextFullChanged", tabId, percent: undefined });
  }

  /** What a nearly-full context window calls for, for the tab as it
   *  stands right now. The reasoning lives in `entities/autoCompact`. */
  private compactionDecision(tabId: string): AutoCompactDecision {
    const state = this.store.getState();
    const tab = tabById(state, tabId);
    return tab ? autoCompactDecision(tab, state.settings) : { action: "nothing" };
  }

  /** Carry out the decision above. */
  private applyAutoCompact(tabId: string, decision: AutoCompactDecision): void {
    switch (decision.action) {
      case "nothing":
        return;

      case "dismiss":
        this.store.dispatch({
          type: "tab/contextFullChanged",
          tabId,
          percent: undefined,
        });
        return;

      case "ask":
        this.store.dispatch({
          type: "tab/contextFullChanged",
          tabId,
          percent: decision.percent,
        });
        return;

      case "newChat":
        // Safe because the transcript was already saved above: this
        // clears the screen, but the conversation is in History either
        // way.
        //
        // The notice goes in AFTER the reset, not before — starting the
        // new chat clears the messages, so anything said first is wiped
        // by the very action it was explaining. A chat that emptied
        // itself with no reason given reads as a bug, not as the setting
        // the user chose.
        void startNewChat(this.store, this.agentGateway, tabId).then(() => {
          this.store.dispatch({
            type: "chat/messageAppended",
            tabId,
            message: infoMessage(
              `The previous chat filled its context (${decision.percent}%) and is saved in History. This one starts fresh.`,
            ),
          });
          // Here rather than at the call site: no turn is coming back
          // for the queue, and until the new session is up a drain would
          // send into the one being retired.
          this.drainQueue(tabId);
        });
        return;

      case "compact":
        this.store.dispatch({
          type: "chat/messageAppended",
          tabId,
          message: infoMessage(
            `Context ${decision.percent}% full — compacting the conversation automatically.`,
          ),
        });
        void this.execute(tabId, decision.command);
        return;
    }
  }

  /**
   * Stamp the turn's outcome onto the prompt that started it: duration,
   * the context-usage delta, and any abnormal stop reason. Exactly one
   * dispatch, replacing exactly one message object.
   */
  private completeTurnMeta(tabId: string, stopReason?: string): void {
    const entry = this.inflight.get(tabId);
    if (!entry) return;
    this.inflight.delete(tabId);

    const tab = tabById(this.store.getState(), tabId);
    const usage = tab?.usage;
    const cost = entry.costIsComparable
      ? costBetween(entry.costBefore, tab?.cost)
      : undefined;
    const delta = usage ? usage.used - entry.usedBefore : undefined;
    // A negative delta means compaction shrank the context mid-turn — a
    // token count would be noise, so only the duration is kept.
    const tokens = delta !== undefined && delta >= 0 ? delta : undefined;
    const estimated =
      tokens !== undefined && (entry.usedBeforeEstimated || usage?.estimated === true);

    this.store.dispatch({
      type: "chat/turnMetaCompleted",
      tabId,
      messageId: entry.messageId,
      patch: {
        durationMs: Date.now() - entry.sentAt,
        ...(tokens !== undefined ? { tokens } : {}),
        ...(estimated ? { tokensEstimated: true } : {}),
        ...(cost ? { cost } : {}),
        ...(stopReason && stopReason !== "end_turn" ? { stopReason } : {}),
      },
    });
  }

  /** Persist the conversation so it appears in the History panel. Done
   *  during and after every turn; public for what changes a transcript
   *  otherwise. */
  async saveTranscript(tabId: string): Promise<void> {
    const tab = tabById(this.store.getState(), tabId);
    if (!tab || tab.messages.length === 0) return;
    this.savedAt.set(tabId, Date.now());

    let sessionId = tab.historySessionId;
    let earlier: readonly ChatMessage[] = [];
    if (!sessionId) {
      // Only waited for when there is one to look at. Two saves in a row
      // would otherwise both find no id, and give the chat one each.
      const resumed = tab.restoredHistorySessionId
        ? await this.restoredTranscript(tab, tab.restoredHistorySessionId)
        : null;
      sessionId = resumed?.id ?? this.newId();
      earlier = resumed?.messages ?? [];
      this.store.dispatch({ type: "chat/historySessionAssigned", tabId, sessionId });
    }

    const messages = [...earlier, ...tab.messages];
    const firstUserMessage = messages.find((m) => m.role === "user");
    const saving = this.transcriptStore.save(tab.project.path, {
      id: sessionId,
      title: (firstUserMessage?.text ?? "Untitled").slice(0, 80),
      savedAt: Date.now(),
      provider: tab.project.provider,
      projectPath: tab.project.path,
      // Recorded by the "session" event earlier in this same turn, so
      // it is already in the tab by the time the save at its end runs.
      providerSessionId: tab.project.providerSessions[tab.project.provider],
      messages,
      plan: tab.plan.length > 0 ? tab.plan : undefined,
      planFilePath: tab.planFilePath, // path only — content read on reopen
      ...(tab.busy ? { unfinished: true } : {}),
    });
    await reportedSave(this.store, `the chat in “${tabLabel(tab.project)}”`, saving);
  }

  /**
   * The transcript a restored tab may rejoin: the one it was writing to
   * before the app was reloaded, IF the agent is still in that same
   * conversation. Null when there is nothing to rejoin — the caller then
   * starts a new one.
   *
   * The frontend forgets its chat on every reload while the backend
   * session lives on, which in development is several times an hour.
   * Without this the same conversation is cut into a fresh History entry
   * each time — the "every prompt becomes a history item" bug. The
   * session ids must MATCH: a genuine restart boots a new agent session,
   * and appending a different conversation to this transcript (or worse,
   * overwriting it with only the messages since the reload) would lose
   * the one it holds.
   */
  private async restoredTranscript(
    tab: TabState,
    claimedId: string,
  ): Promise<PersistedTranscript | null> {
    const live = tab.project.providerSessions[tab.project.provider];
    if (!live) return null;
    const stored = await this.transcriptStore
      .load(tab.project.path, claimedId)
      .catch(() => null);
    return stored?.providerSessionId === live ? stored : null;
  }
}

/**
 * The text to send: the trimmed prompt, a stand-in when only files were
 * attached, or null when there is nothing to send at all.
 */
function effectiveText(prompt: string, attachments: readonly string[]): string | null {
  const trimmed = prompt.trim();
  if (trimmed.length > 0) return trimmed;
  if (attachments.length > 0) return "Please review the attached files.";
  return null;
}

/**
 * Whether the next prompt is the first its agent session will see, which
 * makes the session's first reported total this turn's alone. A tab whose
 * screen is blank only because the app reloaded does not qualify: the
 * session behind it has spent already.
 */
function startsAConversation(tab: TabState): boolean {
  return (
    tab.restoredHistorySessionId === undefined &&
    !tab.messages.some((m) => m.role === "user")
  );
}

/** What the user typed after the leading command, if anything. */
function argumentsAfter(command: string | null, prompt: string): string {
  return prompt.slice(command?.length ?? 0).trim();
}

/**
 * Whether this event is something the user would want to be told about.
 * Usage and session bookkeeping are not: a follow-up that only reported
 * a token count is not worth a notification and a tab-bar dot.
 */
function showsUpInTheChat(event: AgentTurnEvent): boolean {
  switch (event.kind) {
    case "assistant":
    case "assistantDelta":
    case "thoughtDelta":
    case "tool":
    case "toolCall":
    case "permission":
    case "question":
    case "error":
      return true;
    default:
      return false;
  }
}

/**
 * Whether a start failed because the backend still holds a turn for this
 * tab. Matched on the backend's words because the failure crosses the
 * boundary as a message and nothing else — the phrase is the contract,
 * and this test is what keeps the two ends honest about it.
 */
export function isStaleTurnFailure(e: unknown): boolean {
  const message = e instanceof Error ? e.message : String(e);
  return message.includes("turn is already running");
}

function describeFailure(providerName: string, e: unknown): string {
  const detail = e instanceof Error ? e.message : String(e);
  return `Could not start ${providerName}: ${detail}. Is its CLI installed and on your PATH?`;
}
