import { ArrowSquareOut, LinkSimple, Warning } from "@phosphor-icons/react";
import { memo } from "react";
import { checkLink } from "../../core/entities/linkCheck";
import type { ChatMessage, LinkOutcome } from "../../core/entities/message";
import { openExternalLink } from "../externalLink";

interface Props {
  message: ChatMessage;
  /** Stable identity — this is a memoized transcript row. */
  onRespond: (requestId: string, action: "accept" | "decline") => void;
}

/**
 * UI — the agent asking the user to finish something in a browser.
 *
 * The address came from an agent and the page may ask for a password, so
 * the whole of it is shown, the site is named apart from the rest, and
 * nothing is fetched or opened before the click.
 */
export const LinkCard = memo(function LinkCard({ message, onRespond }: Props) {
  const { link } = message;
  if (!link) return null;
  const check = checkLink(link.url);

  return (
    <div className="approval">
      <div className="approval__title">
        <LinkSimple /> {message.text}
      </div>
      {check && (
        <div className="link-card__site">
          Opens <strong>{check.host}</strong>
        </div>
      )}
      <code className="link-card__address">{check?.href ?? link.url}</code>
      {check?.warnings.map((warning) => (
        <div className="link-card__warning" key={warning}>
          <Warning weight="bold" /> {warning}
        </div>
      ))}
      {!check && (
        <div className="link-card__warning">
          <Warning weight="bold" /> This is not a web address, so it cannot be opened.
        </div>
      )}
      {link.outcome === undefined ? (
        <div className="link-card__actions">
          {check && (
            <button
              type="button"
              className="link-card__open"
              onClick={() => {
                openExternalLink(check.href);
                onRespond(link.requestId, "accept");
              }}
            >
              <ArrowSquareOut /> Open in browser
            </button>
          )}
          <button
            type="button"
            className="link-card__decline"
            onClick={() => onRespond(link.requestId, "decline")}
          >
            Decline
          </button>
        </div>
      ) : (
        <div className="approval__status">{LINK_OUTCOMES[link.outcome]}</div>
      )}
    </div>
  );
});

export const LINK_OUTCOMES: Readonly<Record<LinkOutcome, string>> = {
  opened: "Opened in your browser. The agent is waiting for you to finish there.",
  declined: "You declined.",
  completed: "Done.",
  withdrawn: "The agent is no longer waiting for this.",
};
