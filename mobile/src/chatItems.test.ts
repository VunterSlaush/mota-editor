import { describe, expect, it } from "vitest";
import type { RemoteMessage } from "../../src/core/entities/remote";
import { chatItems } from "./chatItems";

const message = (id: string, role: RemoteMessage["role"]): RemoteMessage => ({
  id,
  role,
  text: id,
});

describe("chatItems", () => {
  it("folds the steps between two things that were said", () => {
    const items = chatItems([
      message("ask", "user"),
      message("think", "thought"),
      message("run", "tool"),
      message("say", "assistant"),
      message("edit", "tool"),
    ]);
    expect(
      items.map((item) =>
        item.kind === "steps" ? item.steps.map((step) => step.id) : item.message.id,
      ),
    ).toEqual(["ask", ["think", "run"], "say", ["edit"]]);
  });

  it("never folds something that waits for an answer", () => {
    const items = chatItems([message("run", "tool"), message("may I?", "approval")]);
    expect(items.map((item) => item.kind)).toEqual(["steps", "message"]);
  });
});
