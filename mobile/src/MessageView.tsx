import { memo, useState } from "react";
import { permissionOptionHint } from "../../src/core/entities/approval";
import { checkLink, needsThisComputer } from "../../src/core/entities/linkCheck";
import type { ToolCallContent } from "../../src/core/entities/message";
import type { GuardedWork, RemoteMessage } from "../../src/core/entities/remote";
import { diffTexts } from "../../src/core/entities/textDiff";
import { LINK_OUTCOMES } from "../../src/ui/components/LinkCard";
import { Markdown } from "../../src/ui/components/MarkdownLite";
import { QuestionCard } from "../../src/ui/components/QuestionCard";
import { openExternalLink } from "../../src/ui/externalLink";
import { fileName } from "../../src/ui/fileName";
import { documentsIn } from "./chatItems";
import { FileButtons } from "./FilesScreen";
import type { Ask } from "./follower";
import { Words } from "./Words";

interface Props {
  readonly message: RemoteMessage;
  readonly tabId: string;
  /** Requests answered here, whose answer is on its way. */
  readonly answering: ReadonlySet<string>;
  readonly ask: Ask;
}

interface MessageProps extends Props {
  /** Null when the computer cannot be asked for files. */
  readonly onOpenFile: ((path: string) => void) | null;
}

export function MessageView(props: MessageProps) {
  const { message, tabId, answering, ask, onOpenFile } = props;
  switch (message.role) {
    case "user":
      return (
        <div className="line line--user">
          {message.text}
          {message.files && <small>{message.files.join(", ")}</small>}
        </div>
      );
    case "assistant":
      return <Words text={message.text} onOpenFile={onOpenFile} />;
    case "approval":
      return (
        <ApprovalCard message={message} tabId={tabId} answering={answering} ask={ask} />
      );
    case "question":
      return (
        <fieldset
          className="bare"
          disabled={answering.has(message.question?.requestId ?? "")}
        >
          <QuestionCard
            message={message}
            onAnswer={(requestId, answers) =>
              ask({ type: "reply", tabId, requestId, answers })
            }
          />
        </fieldset>
      );
    case "link":
      return <LinkCard message={message} tabId={tabId} answering={answering} ask={ask} />;
    case "error":
      return <div className="line line--error">{message.text}</div>;
    default:
      return <p className="note">{message.text}</p>;
  }
}

/** More than these would push the answer off the screen. */
const DOCUMENTS_SHOWN = 3;

interface StepsProps {
  readonly steps: readonly RemoteMessage[];
  readonly onOpenFile: ((path: string) => void) | null;
  readonly onAllFiles: () => void;
  /** What is searched for is in one of them. */
  readonly isFound: boolean;
}

/** What the agent did, in one line until it is opened, and what it made. */
export const Steps = memo(function Steps(props: StepsProps) {
  const { steps, onOpenFile, onAllFiles, isFound } = props;
  const [isOpen, setIsOpen] = useState(false);
  const last = steps[steps.length - 1];
  const documents = onOpenFile ? documentsIn(steps) : [];
  const unshown = documents.length - DOCUMENTS_SHOWN;
  return (
    <>
      <details
        className="steps"
        open={isOpen || isFound}
        onToggle={({ currentTarget }) => {
          // What a search opened, it closes again.
          if (!isFound) setIsOpen(currentTarget.open);
        }}
      >
        <summary>
          {steps.length === 1 ? "1 step" : `${steps.length} steps`}
          <span>{last.role === "thought" ? "Thinking" : last.text}</span>
        </summary>
        {steps.map((step) => (
          <p key={step.id} className={`step step--${step.toolStatus ?? step.role}`}>
            {step.text}
          </p>
        ))}
      </details>
      {onOpenFile && (
        <FileButtons paths={documents.slice(0, DOCUMENTS_SHOWN)} onOpen={onOpenFile} />
      )}
      {unshown > 0 && (
        <button type="button" className="quiet" onClick={onAllFiles}>
          {unshown === 1 ? "1 more file" : `${unshown} more files`}
        </button>
      )}
    </>
  );
});

function ApprovalCard({ message, tabId, answering, ask }: Props) {
  const { approval, guarded } = message;
  if (!approval) return null;
  const { requestId, options, planMarkdown, resolvedOptionId, cancelled } = approval;
  const isAnswered = Boolean(resolvedOptionId) || Boolean(cancelled);
  return (
    <div className={`card ${isAnswered ? "" : "card--waiting"}`}>
      <p className="card__title">{message.text}</p>
      {planMarkdown && (
        <details className="plan" open={!isAnswered}>
          <summary>The plan</summary>
          <Markdown text={planMarkdown} />
        </details>
      )}
      {guarded && <Guarded work={guarded} />}
      {isAnswered ? (
        <p className="note">{outcomeOf(message)}</p>
      ) : (
        <div className="options">
          {options.map((option) => (
            <button
              type="button"
              key={option.optionId}
              className={option.kind.startsWith("reject") ? "danger" : ""}
              disabled={answering.has(requestId)}
              onClick={() =>
                ask({ type: "approve", tabId, requestId, optionId: option.optionId })
              }
            >
              {option.name}
              <Hint optionId={option.optionId} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Hint({ optionId }: { optionId: string }) {
  const hint = permissionOptionHint(optionId);
  return hint ? <small>{hint}</small> : null;
}

function outcomeOf({ approval }: RemoteMessage): string {
  if (!approval?.resolvedOptionId) return "The turn ended before you answered.";
  const chosen = approval.options.find((o) => o.optionId === approval.resolvedOptionId);
  // One that a phone is not offered was not sent here either.
  return chosen ? `You chose: ${chosen.name}` : "Answered on your computer.";
}

/** What saying yes lets the agent do. */
function Guarded({ work }: { work: GuardedWork }) {
  return (
    <div className="guarded">
      {work.content.map((content, index) => (
        <GuardedContent key={index} content={content} />
      ))}
      {work.paths.map((path) => (
        <code key={path}>{path}</code>
      ))}
    </div>
  );
}

function GuardedContent({ content }: { content: ToolCallContent }) {
  if (content.type === "terminal") return null;
  if (content.type === "text") return <pre>{content.text}</pre>;
  const lines = diffTexts(content.oldText ?? "", content.newText).flatMap(
    (hunk) => hunk.lines,
  );
  return (
    <>
      <strong>{fileName(content.path)}</strong>
      <pre className="diff">
        {lines.map((line, index) => (
          <span key={index} className={`diff__${line.kind}`}>
            {line.text || " "}
          </span>
        ))}
      </pre>
    </>
  );
}

/** The agent asks for something to be done on a web page. */
function LinkCard({ message, tabId, answering, ask }: Props) {
  const { link } = message;
  if (!link) return null;
  const { requestId, url, outcome } = link;
  const check = checkLink(url);
  const answer = (action: "accept" | "decline") =>
    ask({ type: "link", tabId, requestId, action });
  return (
    <div className={`card ${outcome ? "" : "card--waiting"}`}>
      <p className="card__title">{message.text}</p>
      {check && (
        <p>
          Opens <strong>{check.host}</strong>
        </p>
      )}
      <code>{check?.href ?? url}</code>
      {check?.warnings.map((warning) => (
        <p key={warning} className="card__warning">
          {warning}
        </p>
      ))}
      {outcome ? (
        <p className="note">{LINK_OUTCOMES[outcome]}</p>
      ) : (
        <div className="options">
          {check && !needsThisComputer(url) ? (
            <button
              type="button"
              disabled={answering.has(requestId)}
              onClick={() => {
                // Answered first: opening the page puts this app to sleep.
                answer("accept");
                openExternalLink(check.href);
              }}
            >
              Open in browser
            </button>
          ) : (
            <p className="note">Open this on your computer, or decline it here.</p>
          )}
          <button
            type="button"
            className="danger"
            disabled={answering.has(requestId)}
            onClick={() => answer("decline")}
          >
            Decline
          </button>
        </div>
      )}
    </div>
  );
}
