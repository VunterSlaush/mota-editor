import { describe, expect, it } from "vitest";
import { linkMessage } from "../entities/message";
import { newProject } from "../entities/project";
import { defaultSettings, projectDefaults } from "../state/appState";
import { Store } from "../state/store";
import { RespondLink } from "./respondLink";

function setup() {
  const store = new Store();
  store.dispatch({
    type: "tab/opened",
    project: newProject("t1", "/a", projectDefaults(defaultSettings)),
  });
  store.dispatch({
    type: "chat/messageAppended",
    tabId: "t1",
    message: linkMessage("Sign in to linear", {
      requestId: "7",
      elicitationId: "e1",
      url: "https://linear.app/oauth",
    }),
  });
  const gateway = {
    answers: [] as string[],
    gone: false,
    async respondLink(_tabId: string, requestId: string, action: string) {
      if (gateway.gone) throw new Error("No agent session.");
      gateway.answers.push(`${requestId}:${action}`);
    },
  };
  const outcome = () => store.getState().tabs[0].messages[0].link?.outcome;
  return { gateway, outcome, useCase: new RespondLink(store, gateway) };
}

describe("RespondLink", () => {
  it("tells the agent the page was opened, and says so on the card", async () => {
    const { gateway, outcome, useCase } = setup();
    await useCase.execute("t1", "7", "accept");

    expect(gateway.answers).toEqual(["7:accept"]);
    expect(outcome()).toBe("opened");
  });

  it("answers a link only once", async () => {
    const { gateway, outcome, useCase } = setup();
    await useCase.execute("t1", "7", "decline");
    await useCase.execute("t1", "7", "accept");

    expect(gateway.answers).toEqual(["7:decline"]);
    expect(outcome()).toBe("declined");
  });

  it("retires the card when there is no agent left to answer", async () => {
    const { gateway, outcome, useCase } = setup();
    gateway.gone = true;
    await useCase.execute("t1", "7", "accept");

    expect(outcome()).toBe("withdrawn");
  });
});
