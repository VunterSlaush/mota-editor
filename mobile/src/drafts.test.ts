import { describe, expect, it } from "vitest";
import { type Draft, Drafts, EMPTY_DRAFT } from "./drafts";

const draft = (text: string, ...names: string[]): Draft => ({
  text,
  files: names.map((name) => ({ id: name, name })),
});

describe("Drafts", () => {
  it("keeps one for each chat", () => {
    const drafts = new Drafts();
    drafts.keep("shop", draft("half a thought"));
    expect(drafts.of("shop").text).toBe("half a thought");
    expect(drafts.of("website")).toBe(EMPTY_DRAFT);
  });

  it("puts a prompt that is taken back above what is kept", () => {
    const drafts = new Drafts();
    drafts.keep("shop", draft("half a thought", "b.png"));
    drafts.takeBack("shop", draft("test it", "a.csv"));
    expect(drafts.of("shop")).toEqual(
      draft("test it\n\nhalf a thought", "a.csv", "b.png"),
    );
  });

  it("leaves that to the text box while it is on screen", () => {
    const drafts = new Drafts();
    let now = draft("newer than what is kept");
    const close = drafts.show("shop", (change) => {
      now = change(now);
    });
    drafts.takeBack("shop", draft("test it"));
    expect(now.text).toBe("test it\n\nnewer than what is kept");
    expect(drafts.of("shop")).toBe(EMPTY_DRAFT);

    close();
    drafts.takeBack("shop", draft("and this"));
    expect(drafts.of("shop").text).toBe("and this");
  });
});
