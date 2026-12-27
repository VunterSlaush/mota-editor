import { describe, expect, it } from "vitest";
import { EndFollower } from "./endFollower";

const atTheEnd = { top: 500, below: 0 };

describe("EndFollower", () => {
  it("follows the end from the start", () => {
    expect(new EndFollower().mayMove).toBe(true);
  });

  it("leaves the list alone from the touch until it has come to rest", () => {
    const end = new EndFollower();
    end.touched();
    expect(end.mayMove).toBe(false);
    end.scrolled({ top: 540, below: -40 }); // pulled past the end
    expect(end.mayMove).toBe(false);
    end.rested();
    expect(end.mayMove).toBe(true);
  });

  it("stops following a reader who scrolled up", () => {
    const end = new EndFollower();
    end.scrolled(atTheEnd);
    end.scrolled({ top: 300, below: 200 });
    expect(end.mayMove).toBe(false);
  });

  it("forgives a small movement", () => {
    const end = new EndFollower();
    end.scrolled(atTheEnd);
    end.scrolled({ top: 470, below: 30 });
    expect(end.mayMove).toBe(true);
  });

  it("does not take text that arrived under the finger for scrolling up", () => {
    const end = new EndFollower();
    end.scrolled(atTheEnd);
    end.touched();
    end.scrolled({ top: 510, below: 190 });
    end.rested();
    expect(end.mayMove).toBe(true);
  });

  it("follows again once the reader is back at the end, or sends something", () => {
    const end = new EndFollower();
    end.scrolled(atTheEnd);
    end.scrolled({ top: 100, below: 400 });
    end.scrolled({ top: 300, below: 200 });
    expect(end.mayMove).toBe(false);
    end.scrolled(atTheEnd);
    expect(end.mayMove).toBe(true);

    end.scrolled({ top: 100, below: 400 });
    end.follow();
    expect(end.mayMove).toBe(true);
  });
});
