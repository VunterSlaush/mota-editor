import { describe, expect, it } from "vitest";
import {
  approvalMessage,
  assistantMessage,
  toolCallMessage,
  userMessage,
} from "../entities/message";
import { newProject } from "../entities/project";
import { defaultSettings, projectDefaults } from "../state/appState";
import { Store } from "../state/store";
import { chatChanges, LONGEST_TEXT, remoteMessage, remoteTabs } from "./remoteView";

function aTab() {
  const store = new Store();
  const project = newProject("t1", "/work/shop", projectDefaults(defaultSettings));
  store.dispatch({ type: "tab/opened", project });
  return store;
}

describe("remoteTabs", () => {
  it("lists a tab by the name and colour the user gave it", () => {
    const store = aTab();
    store.dispatch({ type: "tab/labelChanged", tabId: "t1", label: "Shop" });
    store.dispatch({ type: "tab/colorChanged", tabId: "t1", color: "teal" });
    expect(remoteTabs(store.getState().tabs)).toMatchObject([
      { id: "t1", label: "Shop", color: "teal", status: "idle", busy: false, queued: 0 },
    ]);
  });

  it("says when a turn can be stopped", () => {
    const store = aTab();
    store.dispatch({ type: "chat/busyChanged", tabId: "t1", busy: true, at: 1 });
    expect(remoteTabs(store.getState().tabs)).toMatchObject([
      { status: "busy", busy: true },
    ]);
  });

  it("never says where the project is on the disk", () => {
    expect(JSON.stringify(remoteTabs(aTab().getState().tabs))).not.toContain("/work");
  });
});

describe("remoteMessage", () => {
  it("leaves a tool's output on the computer", () => {
    const call = toolCallMessage("c1", "execute", "npm test", "completed");
    const content = [{ type: "text", text: "SECRET=1" }] as const;
    const message = { ...call, toolCall: { ...call.toolCall!, content } };
    expect(remoteMessage(message, [])).toEqual({
      id: call.id,
      role: "tool",
      text: "npm test",
      toolName: "execute",
      toolStatus: "completed",
    });
  });

  it("names the files of a prompt, and not where they are", () => {
    const prompt = userMessage("look", ["/Users/me/secret/a.png", "C:\\work\\b.pdf"]);
    expect(remoteMessage(prompt, [prompt])).toEqual({
      id: prompt.id,
      role: "user",
      text: "look",
      files: ["a.png", "b.pdf"],
    });
  });

  it("offers the documents a tool call made, once they are there", () => {
    const paths = ["/w/slides.html", "/w/style.css", "/w/notes.md"];
    const call = toolCallMessage("c1", "edit", "Write 3 files", "in_progress");
    const at = (status: string, toolKind = "edit") => {
      const toolCall = {
        ...call.toolCall!,
        status,
        toolKind,
        locations: paths.map((path) => ({ path })),
      };
      const message = { ...call, toolCall };
      return remoteMessage(message, [message]).documents;
    };
    expect(at("in_progress")).toBeUndefined();
    expect(at("completed")).toEqual(["/w/slides.html", "/w/notes.md"]);
    expect(at("completed", "read")).toBeUndefined();
  });

  it("offers every choice but the ones that stop all questions", () => {
    const card = approvalMessage("Run the plan?", {
      requestId: "r1",
      options: [
        { optionId: "exit-plan-default", name: "Yes", kind: "allow_once" },
        {
          optionId: "mota-plan-bypass:exit-plan-auto",
          name: "Bypass",
          kind: "allow_once",
        },
        { optionId: "reject", name: "No", kind: "reject_once" },
      ],
    });
    const options = remoteMessage(card, []).approval?.options.map((o) => o.optionId);
    expect(options).toEqual(["exit-plan-default", "reject"]);
  });

  describe("an approval that guards a tool call", () => {
    const call = toolCallMessage("c1", "edit", "Edit a.ts", "pending");
    const content = [{ type: "diff", path: "/work/shop/a.ts", newText: "b" }] as const;
    const filledIn = { ...call, toolCall: { ...call.toolCall!, content } };
    const waiting = approvalMessage("Edit a.ts", {
      requestId: "r1",
      toolCallId: "c1",
      options: [],
    });
    const work = { content, paths: [] };

    it("shows what would happen, for as long as it can be answered", () => {
      expect(remoteMessage(waiting, [filledIn, waiting]).guarded).toEqual(work);
      const answered = {
        ...waiting,
        approval: { ...waiting.approval!, resolvedOptionId: "allow" },
      };
      expect(remoteMessage(answered, [filledIn, answered]).guarded).toBeUndefined();
    });

    it("is sent again when that is filled in later", () => {
      const changes = chatChanges([call, waiting], [filledIn, waiting], 0);
      expect(changes).toEqual([
        { index: 1, message: remoteMessage(waiting, [filledIn, waiting]) },
      ]);
    });
  });

  it("cuts a text nobody would read on a phone, and says so", () => {
    const { text } = remoteMessage(assistantMessage("x".repeat(LONGEST_TEXT + 1)), []);
    expect(text.length).toBeLessThan(LONGEST_TEXT + 50);
    expect(text).toContain("The rest is on your computer.");
  });
});

describe("chatChanges", () => {
  const [ask, answer] = [userMessage("hello"), assistantMessage("Hi")];

  it("sends a chat that was never sent, from where it is asked to", () => {
    const changes = chatChanges([], [ask, answer], 1);
    expect(changes).toEqual([{ index: 1, message: remoteMessage(answer, []) }]);
  });

  it("sends only the new words of an answer being written", () => {
    const longer = { ...answer, text: "Hi there" };
    expect(chatChanges([ask, answer], [ask, longer], 0)).toEqual([
      { index: 1, more: " there" },
    ]);
  });

  it("sends a message again when more than its end is different", () => {
    const other = { ...answer, text: "Bye" };
    expect(chatChanges([ask, answer], [ask, other], 0)).toEqual([
      { index: 1, message: remoteMessage(other, []) },
    ]);
  });

  it("sends nothing for a change a phone does not show", () => {
    const stamped = { ...ask, turn: { sentAt: 1, mode: "agent", permission: "ask" } };
    expect(chatChanges([ask, answer], [stamped, answer], 0)).toEqual([]);
  });

  it("puts the note under a text that outgrows the limit once, not twice", () => {
    const long = { ...answer, text: "x".repeat(LONGEST_TEXT + 1) };
    const longer = { ...answer, text: "x".repeat(LONGEST_TEXT + 9) };
    expect(chatChanges([long], [longer], 0)).toEqual([]);
  });
});
