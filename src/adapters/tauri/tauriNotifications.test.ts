import { describe, expect, it } from "vitest";
import { showable } from "./tauriNotifications";

describe("showable", () => {
  it("leaves an ordinary text alone", () => {
    expect(showable("Run npm test — ¿sí?")).toBe("Run npm test — ¿sí?");
  });

  it("puts a space where a control character was", () => {
    expect(showable("printf '\u001b[31mred'\r\n\tdone")).toBe("printf ' [31mred' done");
  });

  it("cuts a long one, and never through the middle of an emoji", () => {
    const cut = showable("👍".repeat(5_000));
    expect(cut).toBe(`${"👍".repeat(240)}…`);
  });
});
