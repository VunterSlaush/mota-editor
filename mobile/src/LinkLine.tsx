import type { LinkState } from "./phoneState";

/** How the computer is reached at this moment, in a few words. */
export function LinkLine({ link }: { link: LinkState }) {
  return (
    <small className={`link-line link-line--${link.state}`}>
      <span className="dot" />
      {describe(link)}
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
