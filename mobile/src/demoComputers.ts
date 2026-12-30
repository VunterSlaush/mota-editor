import { BUILTIN_COMMANDS, CLEAR_COMMAND } from "../../src/core/entities/command";
import {
  approvalMessage,
  assistantMessage,
  infoMessage,
  linkMessage,
  questionMessage,
  toolCallMessage,
  userMessage,
} from "../../src/core/entities/message";
import { folderAround, newProject } from "../../src/core/entities/project";
import type {
  ComputerMessage,
  PhoneMessage,
  RemoteFolder,
} from "../../src/core/entities/remote";
import type { PhoneAlertPort } from "../../src/core/ports/phoneAlertPort";
import type { RemoteEvents, RemotePort } from "../../src/core/ports/remotePort";
import {
  type AppSettings,
  defaultSettings,
  projectDefaults,
  tabById,
} from "../../src/core/state/appState";
import { Store } from "../../src/core/state/store";
import { PhoneAlerts } from "../../src/core/usecases/phoneAlerts";
import { type PhoneActions, RunPhoneCommand } from "../../src/core/usecases/phoneCommand";
import { AnswerPhoneQuestion } from "../../src/core/usecases/phoneQuestion";
import { RemoteControl } from "../../src/core/usecases/remoteControl";
import type { CodeScanner, Computers, KnownComputer, ReadPart } from "./computers";
import { DEMO_FILES } from "./demoFiles";
import { preparePart } from "./page";
import type { LinkState } from "./phoneState";

const PHONE = { id: "demo", name: "This browser" };
const STREAM_MS = 60;
/** How often the real link reports on itself. */
const REPORT_MS = 2_000;

/**
 * Stands in for the computers in a plain browser, where there is no Rust.
 * Each code pairs the next of the two.
 */
export class DemoComputers implements Computers {
  private readonly desks = new Map<string, DemoDesk>();
  private onLink: (id: string, link: LinkState) => void = () => {};
  private onMessage: (id: string, message: ComputerMessage) => void = () => {};

  readonly isAPhone = true;

  constructor(readonly scanner: CodeScanner | null) {}

  async listen(
    onLink: (id: string, link: LinkState) => void,
    onMessage: (id: string, message: ComputerMessage) => void,
  ): Promise<void> {
    this.onLink = onLink;
    this.onMessage = onMessage;
  }

  async known(): Promise<readonly KnownComputer[]> {
    return [];
  }

  async pair(): Promise<KnownComputer> {
    await pause(800);
    const name = this.desks.size === 0 ? "Demo computer" : "Windows PC";
    const desk = new DemoDesk(
      name,
      (link) => this.onLink(name, link),
      (message) => this.onMessage(name, message),
    );
    this.desks.set(name, desk);
    return { id: name, name };
  }

  async follow(id: string): Promise<void> {
    this.desks.get(id)?.connect();
  }

  async say(id: string, message: PhoneMessage): Promise<void> {
    this.desks.get(id)?.hear(asSent(message));
  }

  async forget(id: string): Promise<void> {
    this.desks.get(id)?.disconnect();
    this.desks.delete(id);
  }

  async wake(): Promise<void> {
    await Promise.all([...this.desks.values()].map((desk) => desk.takeABreak()));
  }

  /** Without the files next to it: only the real app has an address for them. */
  async showPage(path: string, read: ReadPart): Promise<string> {
    const page = preparePart(path, await read(path));
    return URL.createObjectURL(new Blob([page], { type: "text/html" }));
  }
}

/** The camera, always on a code. */
export const demoScanner: CodeScanner = {
  scan: async () => "demo",
  cancel: async () => undefined,
};

/**
 * One computer. All that is made up is the agent: the tabs live in the
 * desktop app's own store, and pass through its own remote control on the
 * way here.
 */
class DemoDesk {
  private readonly store = new Store();
  private events: RemoteEvents | null = null;
  private reports: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly name: string,
    private readonly onLink: (link: LinkState) => void,
    private readonly onMessage: (message: ComputerMessage) => void,
  ) {
    fillWithTabs(this.store);
    const port = this.port();
    const updateSettings = {
      execute: async (patch: Partial<AppSettings>) =>
        this.store.dispatch({ type: "settings/changed", patch }),
    };
    const alerts = new PhoneAlerts(
      this.store,
      DEMO_ALERTS,
      updateSettings,
      () => "mota-0123456789abcdef0123456789abcdef",
    );
    alerts.watch();
    const actions = { ...demoAgent(this.store), alerts };
    const commands = new RunPhoneCommand(this.store, actions, port);
    const lists = {
      files: { execute: async () => Object.keys(DEMO_FILES) },
      commands: { execute: async () => [...BUILTIN_COMMANDS.claude] },
    };
    const questions = new AnswerPhoneQuestion(this.store, lists, port);
    void new RemoteControl(this.store, port, commands, questions, {
      execute: async () => undefined,
    }).turnOn();
  }

  hear(message: PhoneMessage): void {
    this.events?.received(PHONE.id, message);
  }

  /** What coming back to the page plays: a short break in the connection. */
  async takeABreak(): Promise<void> {
    this.disconnect();
    this.onLink({ state: "connecting", computer: this.name });
    await pause(400);
    this.connect();
  }

  connect(): void {
    this.events?.connected(PHONE);
    this.report();
    this.reports = setInterval(() => this.report(), REPORT_MS);
  }

  private report(): void {
    const roundTripMs = 3 + Math.round(Math.random() * 4);
    this.onLink({
      state: "online",
      computer: this.name,
      route: "direct",
      roundTripMs,
    });
  }

  disconnect(): void {
    clearInterval(this.reports);
    this.events?.disconnected(PHONE.id);
  }

  private port(): RemotePort {
    return {
      start: async (events) => {
        this.events = events;
        return [PHONE];
      },
      stop: async () => undefined,
      showCode: async () => ({ picture: "", text: "", lifetimeMs: 0 }),
      hideCode: async () => undefined,
      accept: async () => undefined,
      decline: async () => undefined,
      forget: async () => undefined,
      send: async (_phoneId, message) => {
        await pause(5);
        this.onMessage(asSent(message));
      },
      saveFile: async (name) => {
        await pause(1_200);
        return `/tmp/${name}`;
      },
      readFile: async (path) => {
        await pause(300);
        const content = DEMO_FILES[path.replace("/work/shop/", "")];
        if (content === undefined) throw `${path} is not in this project.`;
        return btoa(String.fromCharCode(...new TextEncoder().encode(content)));
      },
      listFolder: async (path) => {
        await pause(150);
        return demoFolder(path ?? "/home/me");
      },
      createFolder: async (within, name) => {
        await pause(400);
        const path = `${within}/${name}`;
        if (DEMO_FOLDERS.includes(path)) throw `There is already a “${name}” here.`;
        DEMO_FOLDERS.push(path);
      },
    };
  }
}

const DEMO_FOLDERS = ["/home", "/home/me", "/work", "/work/shop", "/work/bakery"];

function demoFolder(path: string): RemoteFolder {
  if (path === "/home/me") throw "Mota may not look in /home/me.";
  const inside = path === "/" ? "/" : `${path}/`;
  const isInside = (one: string) =>
    one.startsWith(inside) && !one.slice(inside.length).includes("/");
  return {
    path,
    ...(path === "/" ? {} : { parent: folderAround(path) ?? "/" }),
    folders: DEMO_FOLDERS.filter(isInside).map((one) => ({
      path: one,
      name: one.slice(inside.length),
    })),
    files: path === "/work" ? ["notes.txt"] : [],
  };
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
  const inHours = (hours: number) =>
    new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();
  store.dispatch({
    type: "planLimits/reported",
    provider: "claude",
    limits: [
      {
        label: "5-hour limit",
        usedPercent: 38,
        resetsAt: inHours(3),
        isGeneral: true,
      },
      { label: "Weekly limit", usedPercent: 19, resetsAt: inHours(70), isGeneral: true },
      { label: "Opus weekly", usedPercent: 81, resetsAt: inHours(70), isGeneral: false },
    ],
  });
  const say = (tabId: string, message: ReturnType<typeof userMessage>) =>
    store.dispatch({ type: "chat/messageAppended", tabId, message });

  say("shop", userMessage("Why does the build fail?"));
  say("shop", toolCallMessage("t1", "read", "Read package.json", "completed"));
  say("shop", toolCallMessage("t2", "execute", "npm run build", "failed"));
  say("shop", assistantMessage(EXAMPLE_ANSWER));
  say("shop", userMessage("Make me slides about it, and write down what you did."));
  const write = toolCallMessage("t4", "edit", "Write docs/slides.html", "completed");
  const locations = ["docs/slides.html", "docs/notes.md"].map((path) => ({
    path: `/work/shop/${path}`,
  }));
  say("shop", { ...write, toolCall: { ...write.toolCall!, locations } });
  say("shop", assistantMessage(MADE_SLIDES));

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
  store.dispatch({
    type: "chat/promptQueued",
    tabId: "website",
    prompt: "Then add a test for it, written on the computer.",
    attachments: ["/work/website/prices.csv"],
  });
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

const MADE_SLIDES = `The slides are in \`docs/slides.html\`, with [notes](docs/notes.md) and a \`docs/report.pdf\` to print. The fix is in \`src/price.ts:2\`; run \`npm run build\` to see it.`;

/** What would have gone to the phone is in the console. */
const DEMO_ALERTS: PhoneAlertPort = {
  send: async (_channel, alert) => {
    await pause(600);
    console.info(`alert: ${alert}`);
  },
  lastInputAt: () => 0,
};

/** Repeats what it is told, a word at a time. */
function demoAgent(store: Store): Omit<PhoneActions, "alerts"> {
  const isBusy = (tabId: string) =>
    store.getState().tabs.some((tab) => tab.project.id === tabId && tab.busy);
  const setBusy = (tabId: string, busy: boolean) =>
    store.dispatch({ type: "chat/busyChanged", tabId, busy, at: Date.now() });

  const reply = async (tabId: string, text: string) => {
    setBusy(tabId, true);
    await pause(600);
    const words = text.toLowerCase() === "long" ? "A long answer. ".repeat(80) : text;
    store.dispatch({
      type: "chat/messageAppended",
      tabId,
      message: assistantMessage("You said: "),
    });
    for (const word of words.split(" ")) {
      if (!isBusy(tabId)) return;
      store.dispatch({ type: "chat/assistantDelta", tabId, text: `${word} ` });
      await pause(STREAM_MS);
    }
    setBusy(tabId, false);
    await sendNext(tabId);
  };
  const send = async (tabId: string, prompt: string, attachments: readonly string[]) => {
    if (prompt === CLEAR_COMMAND) {
      store.dispatch({ type: "chat/cleared", tabId });
      const message = infoMessage("New chat. The previous one is saved in History.");
      store.dispatch({ type: "chat/messageAppended", tabId, message });
      return;
    }
    store.dispatch({
      type: "chat/messageAppended",
      tabId,
      message: userMessage(prompt, attachments),
    });
    await reply(tabId, prompt || "nothing");
  };
  const sendNext = async (tabId: string) => {
    const [next] = tabById(store.getState(), tabId)?.queued ?? [];
    if (!next) return;
    store.dispatch({ type: "chat/queueShifted", tabId });
    await send(tabId, next.prompt, next.attachments);
  };
  return {
    sendPrompt: {
      execute: async (tabId, prompt, attachments = []) => {
        if (!isBusy(tabId)) return send(tabId, prompt, attachments);
        store.dispatch({ type: "chat/promptQueued", tabId, prompt, attachments });
      },
      removeQueued: (tabId, index) =>
        store.dispatch({ type: "chat/queueRemoved", tabId, index }),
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
    openProject: {
      open: async (path) => {
        const project = newProject(path, path, projectDefaults(defaultSettings));
        store.dispatch({ type: "tab/opened", project });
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
