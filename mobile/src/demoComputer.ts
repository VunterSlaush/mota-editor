import {
  approvalMessage,
  assistantMessage,
  linkMessage,
  questionMessage,
  toolCallMessage,
  userMessage,
} from "../../src/core/entities/message";
import { newProject } from "../../src/core/entities/project";
import type { ComputerMessage, PhoneMessage } from "../../src/core/entities/remote";
import type { RemoteEvents, RemotePort } from "../../src/core/ports/remotePort";
import { defaultSettings, projectDefaults } from "../../src/core/state/appState";
import { Store } from "../../src/core/state/store";
import { type PhoneActions, RunPhoneCommand } from "../../src/core/usecases/phoneCommand";
import { RemoteControl } from "../../src/core/usecases/remoteControl";
import type { LinkState } from "./phoneState";
import type { RemoteComputer } from "./remoteComputer";

const PHONE = { id: "demo", name: "This browser" };
const STREAM_MS = 60;

/**
 * Stands in for a computer in a plain browser, where there is no Rust. All
 * that is made up is the agent: the tabs live in the desktop app's own
 * store, and pass through its own remote control on the way here.
 */
export class DemoComputer implements RemoteComputer {
  private readonly store = new Store();
  private events: RemoteEvents | null = null;
  private onLink: (link: LinkState) => void = () => {};
  private onMessage: (message: ComputerMessage) => void = () => {};

  constructor() {
    fillWithTabs(this.store);
    const commands = new RunPhoneCommand(this.store, demoAgent(this.store));
    void new RemoteControl(this.store, this.port(), commands, {
      execute: async () => undefined,
    }).turnOn();
  }

  async listen(
    onLink: (link: LinkState) => void,
    onMessage: (message: ComputerMessage) => void,
  ): Promise<void> {
    this.onLink = onLink;
    this.onMessage = onMessage;
  }

  async resume(): Promise<string | null> {
    return null;
  }

  async scanCode(): Promise<string | null> {
    return "demo";
  }

  async cancelScan(): Promise<void> {}

  async pair(): Promise<void> {
    await pause(800);
    this.connect();
  }

  async say(message: PhoneMessage): Promise<void> {
    this.events?.received(PHONE.id, asSent(message));
  }

  /** Coming back to the page plays a short break in the connection. */
  async wake(): Promise<void> {
    if (!this.events) return;
    this.events.disconnected(PHONE.id);
    this.onLink({ state: "connecting", computer: "Demo computer" });
    await pause(400);
    this.connect();
  }

  async forget(): Promise<void> {
    this.events?.disconnected(PHONE.id);
  }

  private connect(): void {
    this.onLink({
      state: "online",
      computer: "Demo computer",
      route: "direct",
      roundTripMs: 4,
    });
    this.events?.connected(PHONE);
  }

  private port(): RemotePort {
    return {
      start: async (events) => {
        this.events = events;
        return [];
      },
      stop: async () => undefined,
      showCode: async () => ({ picture: "", lifetimeMs: 0 }),
      hideCode: async () => undefined,
      accept: async () => undefined,
      decline: async () => undefined,
      forget: async () => undefined,
      send: async (_phoneId, message) => {
        await pause(5);
        this.onMessage(asSent(message));
      },
    };
  }
}

/** Through JSON and back, so that nothing works here only for being the
 *  same object at both ends. */
const asSent = <T>(message: T): T => JSON.parse(JSON.stringify(message));

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function fillWithTabs(store: Store): void {
  const names = ["shop", "website", "a-project-with-quite-a-long-name-in-it", "notes"];
  for (const name of names) {
    const project = newProject(name, `/work/${name}`, projectDefaults(defaultSettings));
    store.dispatch({ type: "tab/opened", project });
  }
  store.dispatch({ type: "tab/colorChanged", tabId: "shop", color: "teal" });
  const say = (tabId: string, message: ReturnType<typeof userMessage>) =>
    store.dispatch({ type: "chat/messageAppended", tabId, message });

  say("shop", userMessage("Why does the build fail?"));
  say("shop", toolCallMessage("t1", "read", "Read package.json", "completed"));
  say("shop", toolCallMessage("t2", "execute", "npm run build", "failed"));
  say("shop", assistantMessage(EXAMPLE_ANSWER));

  const edit = toolCallMessage("t3", "edit", "Edit src/price.ts", "pending");
  const diff = {
    type: "diff",
    path: "/work/website/src/price.ts",
    oldText: "const vat = 0.2;\nexport const price = net * vat;\n",
    newText: "const vat = 0.2;\nexport const price = net * (1 + vat);\n",
  } as const;
  say("website", userMessage("The prices are wrong."));
  say("website", { ...edit, toolCall: { ...edit.toolCall!, content: [diff] } });
  store.dispatch({ type: "chat/busyChanged", tabId: "website", busy: true, at: 1 });
  say(
    "website",
    approvalMessage("Edit src/price.ts", {
      requestId: "r1",
      toolCallId: "t3",
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "allow-always", name: "Always allow edits", kind: "allow_always" },
        { optionId: "reject", name: "Reject", kind: "reject_once" },
      ],
    }),
  );

  say(
    "a-project-with-quite-a-long-name-in-it",
    questionMessage("Which database should I use?", "q1", [
      {
        field: "db",
        text: "Which database should I use?",
        multiSelect: false,
        customField: "db_other",
        options: [
          { value: "sqlite", label: "SQLite", description: "One file, no server." },
          { value: "postgres", label: "Postgres", description: "Needs a server." },
        ],
      },
    ]),
  );
  say(
    "notes",
    linkMessage("Sign in to the calendar server", {
      requestId: "l1",
      elicitationId: "e1",
      url: "https://calendar.example.com/authorize?client=mota",
    }),
  );
  const backToTheComputer = encodeURIComponent("http://localhost:3118/callback");
  say(
    "notes",
    linkMessage("Sign in to the issue tracker", {
      requestId: "l2",
      elicitationId: "e2",
      url: `https://issues.example.com/authorize?redirect_uri=${backToTheComputer}`,
    }),
  );
}

const EXAMPLE_ANSWER = `The build fails because **\`vite\` is missing**.

1. Install it: \`npm install -D vite\`
2. Run the build again

\`\`\`sh
npm install --save-dev vite && npm run build -- --mode production --logLevel info
\`\`\`

| File | Problem |
|---|---|
| package.json | no \`vite\` |

See [the guide](https://vite.dev/guide/), then open [the shop](http://localhost:4173).`;

/** Repeats what it is told, a word at a time. */
function demoAgent(store: Store): PhoneActions {
  const isBusy = (tabId: string) =>
    store.getState().tabs.some((tab) => tab.project.id === tabId && tab.busy);
  const setBusy = (tabId: string, busy: boolean) =>
    store.dispatch({ type: "chat/busyChanged", tabId, busy, at: Date.now() });

  const reply = async (tabId: string, text: string) => {
    setBusy(tabId, true);
    await pause(600);
    const words = text.toLowerCase() === "long" ? "A long answer. ".repeat(80) : text;
    for (const word of `You said: ${words}`.split(" ")) {
      if (!isBusy(tabId)) return;
      store.dispatch({ type: "chat/assistantDelta", tabId, text: `${word} ` });
      await pause(STREAM_MS);
    }
    setBusy(tabId, false);
  };
  return {
    sendPrompt: {
      execute: async (tabId, prompt) => {
        if (isBusy(tabId)) {
          store.dispatch({ type: "chat/promptQueued", tabId, prompt, attachments: [] });
          return;
        }
        store.dispatch({
          type: "chat/messageAppended",
          tabId,
          message: userMessage(prompt),
        });
        await reply(tabId, prompt);
      },
    },
    cancelTurn: { execute: async (tabId) => setBusy(tabId, false) },
    respondPermission: {
      execute: async (tabId, requestId, optionId) => {
        store.dispatch({ type: "chat/approvalResolved", tabId, requestId, optionId });
        await reply(tabId, optionId);
      },
    },
    respondQuestion: {
      execute: async (tabId, requestId, answers) => {
        store.dispatch({ type: "chat/questionAnswered", tabId, requestId, answers });
        await reply(tabId, Object.values(answers).join(", ") || "nothing");
      },
    },
    respondLink: {
      execute: async (tabId, requestId, action) =>
        store.dispatch({
          type: "chat/linkAnswered",
          tabId,
          requestId,
          outcome: action === "accept" ? "opened" : "declined",
        }),
    },
  };
}
