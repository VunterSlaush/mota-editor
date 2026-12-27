import { type MouseEvent, memo, useState } from "react";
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
import type { Ask } from "./App";

interface Props {
  readonly message: RemoteMessage;
  readonly tabId: string;
  /** Requests answered here, whose answer is on its way. */
  readonly answering: ReadonlySet<string>;
  readonly ask: Ask;
}

export function MessageView({ message, tabId, answering, ask }: Props) {
  switch (message.role) {
    case "user":
      return <div className="line line--user">{message.text}</div>;
    case "assistant":
      return <Said text={message.text} />;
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

/** The agent's words. Links in them open, except to the computer's own pages. */
const Said = memo(function Said({ text }: { text: string }) {
  const [isOutOfReach, setIsOutOfReach] = useState(false);
  const holdBack = (event: MouseEvent) => {
    const link = (event.target as Element).closest("a");
    if (!link) return;
    const isOnComputer = needsThisComputer(link.href);
    setIsOutOfReach(isOnComputer);
    if (!isOnComputer) return;
    event.preventDefault();
    event.stopPropagation();
  };
  return (
    <div className="said" onClickCapture={holdBack}>
      <Markdown text={text} />
      {isOutOfReach && <p className="note">That page only opens on your computer.</p>}
    </div>
  );
});

/** What the agent did, in one line until it is opened. */
export const Steps = memo(function Steps({ steps }: { steps: readonly RemoteMessage[] }) {
  const last = steps[steps.length - 1];
  return (
    <details className="steps">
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
