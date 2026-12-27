import type { LinkState } from "./phoneState";

interface Props {
  readonly link: LinkState;
  /** Begins with the computer's name, where nothing else says it. */
  readonly isNamed?: boolean;
}

/** How the computer is reached at this moment, in a few words. */
export function LinkLine({ link, isNamed = false }: Props) {
  return (
    <small className={`link-line link-line--${link.state}`}>
      <span className="dot" />
      <span>{isNamed ? `${link.computer} · ${describe(link)}` : describe(link)}</span>
    </small>
  );
}

function describe(link: LinkState): string {
  switch (link.state) {
    case "connecting":
      return "Connecting…";
    case "online":
      return [
        link.route === "relayed" ? "Through a relay" : "Direct",
        link.roundTripMs !== undefined && `${link.roundTripMs} ms`,
      ]
        .filter(Boolean)
        .join(" · ");
    default:
      return link.why;
  }
}
