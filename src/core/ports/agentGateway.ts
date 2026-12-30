import type { AgentMode, PermissionPolicy } from "../entities/agentSettings";
import type { Cost } from "../entities/cost";
import type { McpServerSpec } from "../entities/mcpServer";
import type { Question, ToolCallContent, ToolLocation } from "../entities/message";
import type { PlanLimit } from "../entities/planLimits";
import type { ProviderId } from "../entities/provider";
import type { SubagentPatch } from "../entities/subagentRun";
import type { SubtaskScope } from "../entities/subtask";

/**
 * Ports layer — boundary interface the use cases call to run an agent turn.
 * Implemented by an outer-layer adapter (Tauri/CLI today, direct HTTP APIs
 * tomorrow). The core never learns which one it is talking to.
 * Dependency Rule: this file is owned by the core; adapters depend on it.
 */

/** One choice offered by an agent's permission request. */
export interface PermissionOption {
  readonly optionId: string;
  readonly name: string;
  /** UI hint: allow_once | allow_always | reject_once | reject_always. */
  readonly kind: string;
}

/** Events an agent emits while working on one turn. */
export type AgentTurnEvent =
  | { kind: "session"; providerSessionId: string }
  /** Something costly but not wrong happened to the session — shown as an
   *  info row, so silent work (an agent restart re-sending the whole
   *  conversation) becomes visible where it is incurred. */
  | { kind: "notice"; message: string }
  | { kind: "assistant"; text: string }
  | { kind: "assistantDelta"; text: string }
  | { kind: "userDelta"; text: string }
  | { kind: "thoughtDelta"; text: string }
  | {
      kind: "plan";
      entries: readonly { content: string; priority: string; status: string }[];
    }
  /** `cost` is the session's running total, and is absent whenever the
   *  agent did not mention it — never a claim that it cost nothing. */
  | { kind: "usage"; used: number; size: number; cost?: Cost }
  /** What is left of the user's plan. Not about the tab it came through. */
  | { kind: "planLimits"; limits: readonly PlanLimit[] }
  /** The agent named the point just before the running turn's prompt as
   *  one to come back to, or took such a name back. */
  | { kind: "cursor"; cursorId: string; rewindable: boolean }
  /** The agent dropped the conversation from this cursor on. */
  | { kind: "rewound"; cursorId: string }
  | { kind: "subagent"; patch: SubagentPatch }
  | { kind: "subagentActivity"; sessionId: string; detail: string }
  | { kind: "tool"; name: string; detail: string }
  | {
      kind: "toolCall";
      toolCallId: string;
      toolKind: string;
      title: string;
      status: string;
    }
  | {
      kind: "toolCallUpdate";
      toolCallId: string;
      status?: string;
      title?: string;
      content?: readonly ToolCallContent[];
      locations?: readonly ToolLocation[];
    }
  | { kind: "modeChanged"; modeId: string }
  | { kind: "sessionStage"; stage: string }
  | { kind: "commands"; commands: readonly { name: string; description: string }[] }
  | {
      kind: "permission";
      requestId: string;
      title: string;
      options: readonly PermissionOption[];
      /** The full plan text when this request is a plan approval. */
      planMarkdown?: string;
      /** Where the agent saved the plan on disk, when it did. */
      planFilePath?: string;
      /** The tool call this request guards, when the agent named it. */
      toolCallId?: string;
      /** True when the agent is presenting its plan rather than asking
       *  about one tool call — a stopping point, not a speed bump. */
      isPlan?: boolean;
    }
  | {
      kind: "question";
      requestId: string;
      /** Shown above the questions; for a single question it IS the question. */
      message: string;
      questions: readonly Question[];
    }
  /** The agent wants a web page opened. Never open it unasked. */
  | {
      kind: "link";
      requestId: string;
      elicitationId: string;
      message: string;
      url: string;
    }
  | { kind: "linkCompleted"; elicitationId: string }
  | { kind: "linkWithdrawn"; requestId: string }
  | {
      kind: "error";
      message: string;
      /** Machine-readable tag ("agent-exited", ...). */
      context?: string;
      /** The agent process's last stderr lines, when relevant. */
      stderrTail?: string;
    }
  | {
      kind: "completed";
      result?: string;
      providerSessionId?: string;
      isError: boolean;
      /** ACP stopReason (end_turn|max_tokens|max_turn_requests|refusal|cancelled). */
      stopReason?: string;
    };

export interface AgentTurnRequest {
  readonly tabId: string;
  readonly provider: ProviderId;
  readonly projectPath: string;
  readonly prompt: string;
  readonly mode: AgentMode;
  readonly permission: PermissionPolicy;
  /** Model override; undefined = provider default. */
  readonly model?: string;
  /** Reasoning-effort override; undefined = provider default. */
  readonly effort?: string;
  /** Full paths of files attached to this prompt. */
  readonly attachments: readonly string[];
  /** Provider-side session to resume, when the provider supports it. */
  readonly resumeSessionId?: string;
  /** MCP servers to hand the agent when its session is created. */
  readonly mcpServers?: readonly McpServerSpec[];
  /** The tab's subtask scope; absent for a tab with full authority. */
  readonly subtask?: SubtaskScope;
  /**
   * Sub-agent this turn's slash command is handed off to; absent to run
   * it in the conversation as usual. The name only — how a provider
   * addresses one of its sub-agents is the adapter's business, not the
   * domain's.
   */
  readonly delegateTo?: string;
  /** Recent conversation to carry into that sub-agent. */
  readonly handoff?: string;
}

export interface AgentGateway {
  /** Start one agent turn; events arrive via the given callback. */
  startTurn(
    request: AgentTurnRequest,
    onEvent: (event: AgentTurnEvent) => void,
  ): Promise<void>;

  /**
   * Receive session-level events (startup stages, agent mode switches)
   * that arrive OUTSIDE a turn — e.g. while a session warms in the
   * background. At most one subscriber; events during a turn keep going
   * to the turn's own callback.
   *
   * What belongs to the session rather than to any turn — subagents,
   * links, a rewind — always comes here, turn or no turn: it must
   * survive a Stop, and must not make an idle tab look busy.
   */
  subscribeSessionEvents(onEvent: (tabId: string, event: AgentTurnEvent) => void): void;

  /**
   * Receive everything else that arrives for a tab with no turn of ours
   * in flight: a follow-up cycle the agent started on its own, because a
   * background task it was watching finished or a wake-up it scheduled
   * fired. The agent is answering nobody's prompt, so there is no turn
   * to attribute the work to — but it is still the agent talking, and it
   * belongs in the conversation. At most one subscriber.
   */
  subscribeAgentInitiated(onEvent: (tabId: string, event: AgentTurnEvent) => void): void;

  /** Cancel the in-flight turn for a tab, if any. */
  cancelTurn(tabId: string): Promise<void>;

  /** Answer a pending permission request with the chosen option. */
  respondPermission(tabId: string, requestId: string, optionId: string): Promise<void>;

  /**
   * Answer a pending agent question. Answers are keyed by form field; an
   * empty object means the user skipped.
   */
  respondQuestion(
    tabId: string,
    requestId: string,
    answers: Readonly<Record<string, string>>,
  ): Promise<void>;

  /** Say whether the user agreed to open the agent's link. */
  respondLink(
    tabId: string,
    requestId: string,
    action: "accept" | "decline",
  ): Promise<void>;

  /** Stop one subagent; the tab's own turn carries on. */
  cancelSubagent(tabId: string, sessionId: string): Promise<void>;

  /**
   * Drop the conversation from a cursor on, in the same session. Files
   * are untouched. Rejects when the agent will not — a cursor from
   * before the last compaction, most often.
   */
  rewindSession(request: {
    tabId: string;
    provider: ProviderId;
    projectPath: string;
    model?: string;
    effort?: string;
    mcpServers?: readonly McpServerSpec[];
    subtask?: SubtaskScope;
    cursorId: string;
  }): Promise<void>;

  /** Tear down the tab's agent session entirely (tab closed). */
  endSession(tabId: string): Promise<void>;

  /**
   * Captured output of a client-owned terminal (`terminal/create`d by
   * the agent). Null when the terminal (or session) no longer exists.
   * Polled by the UI while the command runs.
   */
  readTerminalOutput(
    tabId: string,
    terminalId: string,
  ): Promise<{ output: string; truncated: boolean; exited: boolean } | null>;

  /**
   * Pre-start the tab's agent session in the background so the first
   * message doesn't pay the handshake cost. Best-effort: failures are
   * silent (the real turn will surface them properly).
   */
  warmSession(
    tabId: string,
    provider: ProviderId,
    projectPath: string,
    model?: string,
    effort?: string,
    mcpServers?: readonly McpServerSpec[],
    subtask?: SubtaskScope,
  ): Promise<void>;

  /**
   * The agent's OWN saved sessions for this project (native history),
   * answered only by an ALREADY-live session. Null means "no live
   * session — didn't ask": listing must never boot an agent process,
   * so the History panel can serve itself from the local store.
   */
  listNativeSessions(
    tabId: string,
    provider: ProviderId,
    projectPath: string,
    model?: string,
    effort?: string,
    mcpServers?: readonly McpServerSpec[],
    subtask?: SubtaskScope,
  ): Promise<{ sessionId: string; title?: string; updatedAt?: string }[] | null>;

  /**
   * Truly resume one of the agent's saved sessions: the agent continues
   * WITH that context in memory. `replayed` says whether the
   * conversation streamed through `onEvent` — with `preferResume` the
   * agent may attach without a replay, and the caller paints the
   * conversation from its own transcript copy instead.
   */
  loadNativeSession(
    request: {
      tabId: string;
      provider: ProviderId;
      projectPath: string;
      model?: string;
      effort?: string;
      sessionId: string;
      mcpServers?: readonly McpServerSpec[];
      subtask?: SubtaskScope;
      /** Set only when a local transcript copy exists to paint from. */
      preferResume?: boolean;
    },
    onEvent: (event: AgentTurnEvent) => void,
  ): Promise<{ replayed: boolean }>;
}
