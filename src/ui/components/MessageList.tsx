import {
  ArrowCounterClockwise,
  ArrowDown,
  ArrowUp,
  CaretDown,
  CaretUp,
  Check,
  CircleNotch,
  ClipboardText,
  Info,
  LockKey,
  Paperclip,
  SignIn,
  X,
} from "@phosphor-icons/react";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { PermissionPolicy } from "../../core/entities/agentSettings";
import { permissionOptionHint } from "../../core/entities/approval";
import { formatCost } from "../../core/entities/cost";
import { formatElapsed } from "../../core/entities/duration";
import {
  AUTH_REQUIRED_CONTEXT,
  type ChatMessage,
  type ToolCallState,
  type TurnMeta,
} from "../../core/entities/message";
import type { ModelCatalog } from "../../core/entities/modelCatalog";
import type { ProviderId } from "../../core/entities/provider";
import { runMentions } from "../../core/entities/textSearch";
import { formatTokens } from "../../core/entities/tokens";
import type { Row, RowStatus, RunSummary } from "../../core/entities/toolRun";
import { groupToolRuns, segmentQuietRuns } from "../../core/entities/toolRun";
import type { FreshSessionSpec } from "../../core/usecases/executePlanInFreshSession";
import { fileName } from "../fileName";
import { reveal, useFind } from "../useFind";
import { CommandText } from "./CommandText";
import { DisplayGuard } from "./DisplayGuard";
import { FindBar } from "./FindBar";
import { LinkCard } from "./LinkCard";
import { Markdown } from "./MarkdownLite";
import { PlanHandoff } from "./PlanHandoff";
import { QuestionCard } from "./QuestionCard";
import {
  type AgentDiff,
  type ReadTerminal,
  ToolCallContentView,
} from "./ToolCallContentView";

interface Props {
  messages: readonly ChatMessage[];
  /** True while a turn runs — drives the streaming caret. */
  busy: boolean;
  /** When the running turn started, for the elapsed counter. */
  turnStartedAt?: number;
  /** Session startup stage (installing|booting|creating|recovering). */
  sessionStage?: string;
  /** Re-send the last prompt; offered on the trailing error bubble.
   *  Stable identity — reaches memoized rows. */
  onRetry: () => void;
  /** Open the provider's login prompt; offered on a sign-in failure.
   *  Stable identity — reaches memoized rows. */
  onSignIn: () => void;
  /** Open a file the agent touched. Stable identity. */
  onOpenFile: (path: string) => void;
  /** Show an agent-reported diff in the diff modal. Stable identity. */
  onShowAgentDiff: (diff: AgentDiff) => void;
  /** Read an agent-owned terminal's output. Stable identity. */
  onReadTerminal: ReadTerminal;
  /** Lowercased slash-command names, for highlighting in user messages.
   *  Must be a stable identity — it reaches memoized rows. */
  commands: ReadonlySet<string>;
  /** When false, only the conversation itself shows: user + assistant
   *  messages, approvals, errors, and info notices — no tools or thoughts. */
  verbose: boolean;
  onRespondPermission: (requestId: string, optionId: string) => void;
  onAnswerQuestion: (requestId: string, answers: Record<string, string>) => void;
  /** Stable identity, like the two above. */
  onRespondLink: (requestId: string, action: "accept" | "decline") => void;
  /** Go back to before a prompt. Stable identity; absent while the tab
   *  has work in flight, which going back would pull the rug from. */
  onRewind?: (message: ChatMessage) => void;
  /** Take back a restore of the files. As above. */
  onUndoRestore?: (checkpoint: string) => void;
  onShowPlan: () => void;
  /** The tab's own settings, where a plan card's handoff pickers start. */
  provider: ProviderId;
  permission: PermissionPolicy;
  /** Every provider's models, not just this tab's: a plan may be handed
   *  to a vendor this tab has never run. Reducer-owned, so stable. */
  modelCatalogs?: Partial<Record<ProviderId, ModelCatalog>>;
  modelProblems?: Partial<Record<ProviderId, string>>;
  /** Probes a provider's models on demand. Stable identity. */
  discoverModels: (provider: ProviderId) => Promise<void>;
  /** Hand this plan to a fresh session. Stable identity. */
  onExecutePlanInFreshSession: (spec: FreshSessionSpec) => void;
  /** How many times finding was asked for; 0 while the find bar is closed. */
  findAsked: number;
  onCloseFind: () => void;
}

// Info stays visible: cancellations, fallback notices, and stop-reason
// warnings are part of the conversation, not diagnostics.
const QUIET_ROLES = new Set(["tool", "thought"]);

/** How close to the bottom (px) still counts as "following the stream". */
const FOLLOW_THRESHOLD = 48;

/**
 * UI — renders the conversation. Follows the stream like Claude Code:
 * pinned to the bottom while new content arrives, but the moment the
 * user scrolls up to read, it stays put until they return to the bottom.
 */
export function MessageList({
  messages,
  busy,
  turnStartedAt,
  sessionStage,
  onRetry,
  onSignIn,
  onOpenFile,
  onShowAgentDiff,
  onReadTerminal,
  commands,
  verbose,
  onRespondPermission,
  onAnswerQuestion,
  onRespondLink,
  onRewind,
  onUndoRestore,
  onShowPlan,
  provider,
  permission,
  modelCatalogs,
  modelProblems,
  discoverModels,
  onExecutePlanInFreshSession,
  findAsked,
  onCloseFind,
}: Props) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const promptRef = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(true);
  const [promptScrolledAway, setPromptScrolledAway] = useState(false);
  // Runs opened by hand, by the id of their first message.
  const [openRuns, setOpenRuns] = useState<ReadonlySet<string>>(() => new Set());
  // Kept while the bar is closed, so that it opens on what was last sought.
  const [sought, setSought] = useState("");
  const query = findAsked > 0 ? sought : "";
  const searching = query !== "";
  const find = useFind(scrollerRef, query);
  /** The match to stay on once the bar is gone and the runs fold up. */
  const landing = useRef<Range | undefined>(undefined);
  const visible = useMemo(
    () => (verbose ? messages : messages.filter((m) => !QUIET_ROLES.has(m.role))),
    [messages, verbose],
  );
  // Message objects inside stay referentially stable, so the memoized
  // bubbles still bail; only the wrapper items are rebuilt.
  const items = useMemo(
    () => segmentQuietRuns(groupToolRuns(visible), busy),
    [visible, busy],
  );
  const last = visible[visible.length - 1];
  const askedMessage = lastUserMessage(visible);
  const contentKey = `${visible.length}:${last?.text.length ?? 0}`;

  /** True once the user's prompt has scrolled off the top of the list. */
  const syncPromptVisibility = useCallback(() => {
    const el = scrollerRef.current;
    const prompt = promptRef.current;
    if (!el || !prompt) {
      setPromptScrolledAway(false);
      return;
    }
    setPromptScrolledAway(
      prompt.getBoundingClientRect().bottom < el.getBoundingClientRect().top,
    );
  }, []);

  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (el && landing.current) reveal(el, landing.current);
    // Reading what was found is not following, wherever it was found.
    else if (el && following && !searching) el.scrollTop = el.scrollHeight;
    landing.current = undefined;
    syncPromptVisibility();
  }, [contentKey, following, searching, syncPromptVisibility]);

  // A new turn always re-pins: sending a message means "show me".
  useEffect(() => {
    if (busy) setFollowing(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy]);

  const onScroll = () => {
    const el = scrollerRef.current;
    if (!el) return;
    const nearBottom =
      el.scrollHeight - el.scrollTop - el.clientHeight < FOLLOW_THRESHOLD;
    setFollowing(nearBottom);
    syncPromptVisibility();
  };

  const toggleRun = (id: string) =>
    setOpenRuns((open) => {
      const next = new Set(open);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  /** Leaves the last match selected, in view, and its run unfolded. */
  const closeFind = () => {
    const match = find.current();
    if (match) {
      const run = match.startContainer.parentElement?.closest("[data-run]");
      const id = run?.getAttribute("data-run");
      if (id) setOpenRuns((open) => new Set(open).add(id));
      landing.current = match.cloneRange();
      const selection = getSelection();
      selection?.removeAllRanges();
      selection?.addRange(landing.current);
    }
    onCloseFind();
  };

  const scrollToPrompt = () => {
    promptRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  };

  const streamingId = busy && last?.role === "assistant" ? last.id : null;

  // One render path for every row, grouped or not: a collapsed run must
  // show, expanded, exactly what the transcript would have shown flat.
  const renderRow = (row: Row) => (
    <DisplayGuard key={row.message.id} what="This message" subject={row.message}>
      {drawRow(row)}
    </DisplayGuard>
  );
  const drawRow = ({ message: m, count, detail, status }: Row) =>
    m.role === "question" ? (
      <QuestionCard message={m} onAnswer={onAnswerQuestion} />
    ) : m.role === "link" ? (
      <LinkCard message={m} onRespond={onRespondLink} />
    ) : m.role === "approval" ? (
      <ApprovalCard
        message={m}
        guardedToolCall={findToolCall(messages, m.approval?.toolCallId)}
        onRespond={onRespondPermission}
        onShowPlan={onShowPlan}
        onOpenFile={onOpenFile}
        onShowAgentDiff={onShowAgentDiff}
        onReadTerminal={onReadTerminal}
        provider={provider}
        permission={permission}
        modelCatalogs={modelCatalogs}
        modelProblems={modelProblems}
        discoverModels={discoverModels}
        onExecutePlanInFreshSession={onExecutePlanInFreshSession}
      />
    ) : (
      <MessageBubble
        message={m}
        count={count}
        detail={detail}
        status={status}
        commands={commands}
        streaming={m.id === streamingId}
        onRetry={!busy && m.role === "error" && m.id === last?.id ? onRetry : undefined}
        onSignIn={onSignIn}
        onRewind={canGoBackTo(m) ? onRewind : undefined}
        onUndoRestore={m.undoCheckpoint ? onUndoRestore : undefined}
        onOpenFile={onOpenFile}
        onShowAgentDiff={onShowAgentDiff}
        onReadTerminal={onReadTerminal}
        innerRef={m.id === askedMessage?.id ? promptRef : undefined}
      />
    );

  return (
    <div className="message-list-wrap">
      {findAsked > 0 && (
        <FindBar
          label="Find in chat"
          query={sought}
          results={find.results}
          asked={findAsked}
          onQueryChange={setSought}
          onStep={find.step}
          onClose={closeFind}
        />
      )}
      {/* Not both: they are drawn in the same place. */}
      {askedMessage && promptScrolledAway && findAsked === 0 && (
        <PinnedPrompt
          message={askedMessage}
          commands={commands}
          onJump={scrollToPrompt}
        />
      )}
      <div className="message-list" ref={scrollerRef} onScroll={onScroll}>
        {items.map((item) =>
          item.kind === "row" ? (
            renderRow(item.row)
          ) : (
            <QuietRunGroup
              key={item.id}
              id={item.id}
              summary={item.summary}
              rows={item.rows}
              live={item.live}
              expanded={
                openRuns.has(item.id) || (searching && runMentions(item.rows, query))
              }
              onToggle={toggleRun}
              renderRow={renderRow}
            />
          ),
        )}
        {busy && <WorkingIndicator startedAt={turnStartedAt} stage={sessionStage} />}
        {!busy && sessionStage && (
          <div className="session-stage" aria-live="polite">
            <span className="working__dot" /> {stageLabel(sessionStage)}
          </div>
        )}
      </div>
      {!following && (
        <button
          type="button"
          className="jump-to-latest"
          onClick={() => setFollowing(true)}
          aria-label="Jump to latest"
        >
          <ArrowDown size={13} /> Latest
        </button>
      )}
    </div>
  );
}

/**
 * A collapsed run of quiet rows — the agent's process folded behind one
 * dim line ("Ran 3 commands, read 2 files") so the answers around it
 * keep the room. A live group is the run happening right now: its
 * counts tick up in place, a spinner marks it working, and the latest
 * activity shows beside the label so the app never looks stalled.
 * Expansion is the list's UI state, not message state: collapsing again
 * must not touch the transcript, and a search opens the runs it found
 * something in.
 */
function QuietRunGroup({
  id,
  summary,
  rows,
  live,
  expanded,
  onToggle,
  renderRow,
}: {
  id: string;
  summary: RunSummary;
  rows: readonly Row[];
  live: boolean;
  expanded: boolean;
  onToggle: (id: string) => void;
  renderRow: (row: Row) => React.ReactNode;
}) {
  const current = live && !expanded ? currentActivity(rows) : undefined;
  return (
    <div className="msg msg--quiet-group" data-run={id}>
      <button
        type="button"
        className="msg__group-summary"
        aria-expanded={expanded}
        onClick={() => onToggle(id)}
      >
        {live ? (
          <ToolStatusIcon status="running" />
        ) : (
          summary.status === "failed" && <ToolStatusIcon status="failed" />
        )}
        <span className="msg__group-label">{summary.label}</span>
        {current && <span className="msg__group-current">{current}</span>}
        {expanded ? <CaretUp size={12} /> : <CaretDown size={12} />}
      </button>
      {expanded && <div className="msg__group-body">{rows.map(renderRow)}</div>}
    </div>
  );
}

/** The last line of the run's newest row — what the agent is doing at
 *  this moment, for the collapsed live summary's ticker. */
function currentActivity(rows: readonly Row[]): string | undefined {
  const text = rows[rows.length - 1]?.message.text ?? "";
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  return lines[lines.length - 1];
}

/** The tool call an approval guards, by the id the agent attached. The
 *  message object is referentially stable, so the memoized card only
 *  re-renders when the call itself is updated. */
function findToolCall(
  messages: readonly ChatMessage[],
  toolCallId: string | undefined,
): ToolCallState | undefined {
  if (!toolCallId) return undefined;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const call = messages[i].toolCall;
    if (call?.toolCallId === toolCallId) return call;
  }
  return undefined;
}

/** Whether anything was saved to go back to when this was sent. */
function canGoBackTo(message: ChatMessage): boolean {
  return Boolean(message.turn?.checkpoint ?? message.turn?.cursor);
}

/** The most recent thing the user asked, whatever the agent has said since. */
function lastUserMessage(messages: readonly ChatMessage[]): ChatMessage | undefined {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === "user") return messages[i];
  }
  return undefined;
}

/**
 * UI — the user's prompt, held at the top of the transcript once it has
 * scrolled away, so a long answer never leaves them wondering what they
 * asked. Click it to jump back to the message itself.
 */
function PinnedPrompt({
  message,
  commands,
  onJump,
}: {
  message: ChatMessage;
  commands: ReadonlySet<string>;
  onJump: () => void;
}) {
  return (
    <button
      type="button"
      className="pinned-prompt"
      title={message.text}
      aria-label="Jump to your message"
      onClick={onJump}
    >
      <span className="pinned-prompt__label">You asked</span>
      <span className="pinned-prompt__text">
        <CommandText text={message.text} commands={commands} />
      </span>
      <ArrowUp size={13} className="pinned-prompt__jump" />
    </button>
  );
}

/**
 * Claude-Code-style shimmer and elapsed clock, shown for the whole turn
 * — including while the reply streams — and gone the moment the agent
 * stops. A long silence should read as "still working", not "stuck".
 * The start time comes from the tab, not from this component's mount, so
 * switching away and back doesn't restart the count.
 */
function WorkingIndicator({ startedAt, stage }: { startedAt?: number; stage?: string }) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (startedAt === undefined) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [startedAt]);

  return (
    <div className="working" aria-live="polite">
      <span className="working__dot" />
      {stage ? stageLabel(stage) : "Working…"}
      {startedAt !== undefined && (
        <span className="working__elapsed">{formatElapsed(now - startedAt)}</span>
      )}
    </div>
  );
}

/** Human words for a session startup stage. */
function stageLabel(stage: string): string {
  switch (stage) {
    case "installing":
      return "Installing the agent adapter (first run)…";
    case "booting":
      return "Starting the agent…";
    case "creating":
      return "Creating the session…";
    case "recovering":
      return "Recovering the previous session…";
    default:
      return `${stage}…`;
  }
}

/** The agent asked for permission: title + one button per option.
 *  Memoized (like MessageBubble): while a turn streams, every delta
 *  re-renders the list, and settled rows must not re-render with it. */
const ApprovalCard = memo(function ApprovalCard({
  message,
  guardedToolCall,
  onRespond,
  onShowPlan,
  onOpenFile,
  onShowAgentDiff,
  onReadTerminal,
  provider,
  permission,
  modelCatalogs,
  modelProblems,
  discoverModels,
  onExecutePlanInFreshSession,
}: {
  message: ChatMessage;
  /** The tool call this request guards, when the agent named it — shown
   *  so the user approves what will actually run, not just a title. */
  guardedToolCall?: ToolCallState;
  onRespond: (requestId: string, optionId: string) => void;
  onShowPlan: () => void;
  onOpenFile: (path: string) => void;
  onShowAgentDiff: (diff: AgentDiff) => void;
  onReadTerminal: ReadTerminal;
  provider: ProviderId;
  permission: PermissionPolicy;
  modelCatalogs?: Partial<Record<ProviderId, ModelCatalog>>;
  modelProblems?: Partial<Record<ProviderId, string>>;
  discoverModels: (provider: ProviderId) => Promise<void>;
  onExecutePlanInFreshSession: (spec: FreshSessionSpec) => void;
}) {
  // Local to the card: handing this plan over is a decision about THIS
  // card, and it dies with it when the turn resolves or is cancelled.
  const [handingOff, setHandingOff] = useState(false);
  const approval = message.approval;
  if (!approval) return null;
  const answered = Boolean(approval.resolvedOptionId) || Boolean(approval.cancelled);
  const chosen = approval.options.find((o) => o.optionId === approval.resolvedOptionId);
  const preview =
    guardedToolCall &&
    (guardedToolCall.content.length > 0 || guardedToolCall.locations.length > 0);

  return (
    <div className="approval">
      <div className="approval__title">
        <LockKey /> {message.text}
      </div>
      {approval.planMarkdown && (
        <button type="button" className="approval__plan-link" onClick={onShowPlan}>
          <ClipboardText /> View the plan
        </button>
      )}
      {/* Force-shown while unanswered: what is being approved must be
          visible at the moment of the decision. */}
      {preview && !answered && guardedToolCall && (
        <ToolCallContentView
          toolCall={guardedToolCall}
          onOpenFile={onOpenFile}
          onShowDiff={onShowAgentDiff}
          onReadTerminal={onReadTerminal}
        />
      )}
      <div className="approval__options">
        {approval.options.map((option) => {
          const hint = permissionOptionHint(option.optionId);
          return (
            <button
              type="button"
              key={option.optionId}
              className={`approval__button ${
                option.kind.startsWith("reject") ? "approval__button--reject" : ""
              }`}
              // "Auto-accept edits here" and "hand this to another model"
              // are contradictory answers, so only one may be clickable.
              // The options stay visible either way: the card must still
              // show what the agent offered.
              disabled={answered || handingOff}
              onClick={() => onRespond(approval.requestId, option.optionId)}
            >
              <span className="approval__button-label">{option.name}</span>
              {hint && <span className="approval__button-hint">{hint}</span>}
            </button>
          );
        })}
      </div>
      {/* The agent has stopped here, so typing is a third answer — say so
          rather than leaving it to be discovered. */}
      {approval.isPlan && !answered && (
        <div className="approval__aside">
          Or just tell the agent what to change — sending a message turns this plan down.
        </div>
      )}
      {/* The plan is self-contained, so it is the one thing that can be
          handed to a different model without the conversation. Gated on
          the plan text for the same reason the "View the plan" link is:
          without it there is nothing to hand over. */}
      {approval.isPlan && approval.planMarkdown && !answered && (
        <div className="approval__handoff">
          <label className="approval__handoff-toggle">
            <input
              type="checkbox"
              checked={handingOff}
              onChange={(event) => setHandingOff(event.target.checked)}
            />
            Execute this plan in a fresh session
          </label>
          {handingOff && (
            <PlanHandoff
              provider={provider}
              permission={permission}
              modelCatalogs={modelCatalogs}
              modelProblems={modelProblems}
              discoverModels={discoverModels}
              onConfirm={onExecutePlanInFreshSession}
            />
          )}
        </div>
      )}
      {chosen && <div className="approval__status">You chose: {chosen.name}</div>}
      {approval.cancelled && !chosen && (
        <div className="approval__status">The turn ended before you answered.</div>
      )}
    </div>
  );
});

/** Spinner while a tool runs; check or cross once it settled. */
function ToolStatusIcon({ status }: { status: RowStatus }) {
  if (status === "running") {
    return <CircleNotch size={12} className="msg__tool-status msg__tool-status--spin" />;
  }
  if (status === "failed") {
    return (
      <X size={12} weight="bold" className="msg__tool-status msg__tool-status--failed" />
    );
  }
  return (
    <Check size={12} weight="bold" className="msg__tool-status msg__tool-status--done" />
  );
}

/** Memoized: message objects are referentially stable except the one
 *  still streaming, so each delta re-renders exactly one bubble instead
 *  of re-parsing the whole transcript's markdown. */
const MessageBubble = memo(function MessageBubble({
  message,
  count = 1,
  detail,
  status,
  commands,
  streaming,
  onRetry,
  onSignIn,
  onRewind,
  onUndoRestore,
  onOpenFile,
  onShowAgentDiff,
  onReadTerminal,
  innerRef,
}: {
  message: ChatMessage;
  /** How many tool runs this row stands for (see groupToolRuns). */
  count?: number;
  /** Newline-joined details of every run in the group (tool rows only). */
  detail?: string;
  /** Aggregate tool-call status; undefined for legacy rows (no icon). */
  status?: RowStatus;
  commands: ReadonlySet<string>;
  streaming: boolean;
  /** Set only on the trailing error bubble while idle: offer a retry. */
  onRetry?: () => void;
  /** Open the provider's login prompt (sign-in failures only). */
  onSignIn?: () => void;
  /** Set on prompts that can be gone back to, while idle. */
  onRewind?: (message: ChatMessage) => void;
  /** Set on rows about restored files, while idle. */
  onUndoRestore?: (checkpoint: string) => void;
  /** Open a file the agent touched (tool rows). */
  onOpenFile?: (path: string) => void;
  /** Show an agent-reported diff (tool rows). */
  onShowAgentDiff?: (diff: AgentDiff) => void;
  /** Read an agent-owned terminal's output (tool rows). */
  onReadTerminal?: ReadTerminal;
  /** Set on the message the PinnedPrompt tracks, so it can be measured. */
  innerRef?: React.Ref<HTMLDivElement>;
}) {
  // Expansion is per-row UI state, not message state: collapsing again
  // must not touch the transcript.
  const [expanded, setExpanded] = useState(false);
  // Separate from `expanded` (tool rows own that): the per-prompt
  // details panel on user bubbles.
  const [turnOpen, setTurnOpen] = useState(false);
  if (message.role === "tool") {
    const lines = (detail ?? message.text).split("\n");
    const call = message.toolCall;
    const expandable = Boolean(
      call && (call.content.length > 0 || call.locations.length > 0),
    );
    return (
      <div className={`msg msg--tool ${status ? `msg--tool-${status}` : ""}`}>
        <div className="msg__tool-row">
          {status && <ToolStatusIcon status={status} />}
          <span className="msg__tool-name">{message.toolName}</span>
          <span className="msg__tool-details">
            {lines.map((line) => (
              <code key={line} className="msg__tool-detail">
                {line}
              </code>
            ))}
          </span>
          {count > 1 && <span className="msg__tool-count">×{count}</span>}
          {expandable && (
            <button
              type="button"
              className="msg__tool-expand"
              aria-expanded={expanded}
              aria-label={expanded ? "Hide tool output" : "Show tool output"}
              onClick={() => setExpanded((open) => !open)}
            >
              {expanded ? <CaretUp size={12} /> : <CaretDown size={12} />}
            </button>
          )}
        </div>
        {expandable &&
          expanded &&
          call &&
          onOpenFile &&
          onShowAgentDiff &&
          onReadTerminal && (
            <ToolCallContentView
              toolCall={call}
              onOpenFile={onOpenFile}
              onShowDiff={onShowAgentDiff}
              onReadTerminal={onReadTerminal}
            />
          )}
      </div>
    );
  }
  if (message.role === "assistant") {
    return (
      <div className={`msg msg--assistant ${streaming ? "msg--streaming" : ""}`}>
        <Markdown text={message.text} />
        {streaming && <span className="stream-caret" aria-hidden="true" />}
      </div>
    );
  }
  if (message.role === "error") {
    // A sign-in failure is the one error with a known remedy, so it
    // shows the remedy instead of its own diagnostic tag.
    const needsSignIn = message.error?.context === AUTH_REQUIRED_CONTEXT;
    return (
      <div className="msg msg--error">
        {message.error?.context && !needsSignIn && (
          <div className="msg__error-context">{message.error.context}</div>
        )}
        <div className="msg__text">{message.text}</div>
        {message.error?.stderrTail && (
          <details className="msg__error-stderr">
            <summary>Agent output</summary>
            <pre>{message.error.stderrTail}</pre>
          </details>
        )}
        <div className="msg__error-actions">
          {needsSignIn && onSignIn && (
            <button type="button" className="msg__signin" onClick={onSignIn}>
              <SignIn size={13} />
              Sign in
            </button>
          )}
          {onRetry && (
            <button type="button" className="msg__retry" onClick={onRetry}>
              Retry
            </button>
          )}
        </div>
      </div>
    );
  }
  // The details icon appears only once the turn completed (durationMs
  // set) — while it runs, the WorkingIndicator already shows elapsed.
  const turn = message.role === "user" ? message.turn : undefined;
  const turnDone = turn?.durationMs !== undefined;
  const { undoCheckpoint } = message;
  return (
    <div
      className={`msg msg--${message.role} ${turnDone || onRewind ? "msg--has-turn" : ""}`}
      ref={innerRef}
    >
      <div className="msg__text">
        <CommandText text={message.text} commands={commands} />
        {onUndoRestore && undoCheckpoint && (
          <button
            type="button"
            className="msg__undo"
            onClick={() => onUndoRestore(undoCheckpoint)}
          >
            Undo
          </button>
        )}
      </div>
      {message.attachments && message.attachments.length > 0 && (
        <div className="msg__attachments">
          {message.attachments.map((path) => (
            <span key={path} className="msg__attachment" title={path}>
              <Paperclip size={12} /> {fileName(path)}
            </span>
          ))}
        </div>
      )}
      {onRewind && (
        <button
          type="button"
          className="msg__rewind"
          aria-label="Rewind to before this message"
          title="Rewind to before this message"
          onClick={() => onRewind(message)}
        >
          <ArrowCounterClockwise size={12} weight="bold" />
        </button>
      )}
      {turnDone && turn && (
        <>
          <button
            type="button"
            className="msg__turn-toggle"
            aria-expanded={turnOpen}
            aria-label={turnOpen ? "Hide turn details" : "Show turn details"}
            title="Turn details"
            onClick={() => setTurnOpen((open) => !open)}
          >
            <Info size={12} weight="bold" />
          </button>
          {turnOpen && <TurnDetails turn={turn} />}
        </>
      )}
    </div>
  );
});

/** The expanded per-prompt details. Pure display: every value is already
 *  on the message, so there are no timers and no store reads. */
function TurnDetails({ turn }: { turn: TurnMeta }) {
  return (
    <div className="msg__turn-details">
      {turn.command && <span className="msg__turn-cmd">{turn.command}</span>}
      <span>{new Date(turn.sentAt).toLocaleTimeString()}</span>
      {turn.durationMs !== undefined && <span>{formatElapsed(turn.durationMs)}</span>}
      {turn.tokens !== undefined && (
        <span>
          {turn.tokensEstimated ? "≈" : ""}
          {formatTokens(turn.tokens)} tokens
        </span>
      )}
      {turn.cost && <span>{formatCost(turn.cost)} at list price</span>}
      <span>model {turn.model ?? "default"}</span>
      <span>effort {turn.effort ?? "default"}</span>
      <span>{turn.mode}</span>
      <span>{turn.permission}</span>
      {turn.stopReason && <span>{turn.stopReason}</span>}
    </div>
  );
}
