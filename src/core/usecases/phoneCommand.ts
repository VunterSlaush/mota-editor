import { commandConfigKey, leadingCommand } from "../entities/commandConfig";
import { sequenceSteps } from "../entities/commandSequence";
import { pendingApproval, pendingLink, pendingQuestion } from "../entities/message";
import {
  type AlertsWanted,
  type PhoneCommand,
  takenBackFileId,
} from "../entities/remote";
import type { RemotePort } from "../ports/remotePort";
import {
  type AppSettings,
  type TabState,
  tabById,
  trustsFolder,
} from "../state/appState";
import type { Store } from "../state/store";
import type { CancelTurn } from "./cancelTurn";
import type { OpenProject } from "./openProject";
import type { PhoneAlerts } from "./phoneAlerts";
import { optionsForPhone, remoteQueue } from "./remoteView";
import type { RespondLink } from "./respondLink";
import type { RespondPermission, RespondQuestion } from "./respondPermission";
import type { SendPrompt } from "./sendPrompt";

/** What a phone can set in motion: the use cases the screen drives. */
export interface PhoneActions {
  readonly sendPrompt: Pick<SendPrompt, "execute" | "removeQueued">;
  readonly cancelTurn: Pick<CancelTurn, "execute">;
  readonly respondPermission: Pick<RespondPermission, "execute">;
  readonly respondQuestion: Pick<RespondQuestion, "execute">;
  readonly respondLink: Pick<RespondLink, "execute">;
  readonly openProject: Pick<OpenProject, "open">;
  readonly alerts: Pick<PhoneAlerts, "turnOn" | "turnOff" | "test">;
}

type FileCommand = Extract<PhoneCommand, { type: "file" }>;
type OpenCommand = Extract<PhoneCommand, { type: "openProject" }>;
/** Those about a tab that is open, as the rest of them are. */
type TabCommand = Exclude<Extract<PhoneCommand, { tabId: string }>, FileCommand>;
type UnqueueCommand = Extract<PhoneCommand, { type: "unqueue" }>;
/** Those that are done by the time they are answered. */
type PromptCommand = Exclude<TabCommand, { type: "send" }>;

const TAB_CLOSED = "That tab is closed on your computer.";
const NO_LONGER_WAITING = "This was already answered, or the agent moved on.";
const NO_LONGER_QUEUED = "This prompt is no longer waiting. It may have just been sent.";
const TOO_LONG = "This prompt is too long for the phone. Edit it on your computer.";
const ONLY_ON_THE_COMPUTER = "This can only be chosen on your computer.";
const CHANGES_PERMISSION =
  "This command changes what the tab may do without asking. Run it on your computer.";
const NOT_SAVED = "The file could not be saved on your computer.";
const FILE_MISSING = "A file did not reach your computer. Attach it again.";
const NOT_TRUSTED =
  "Mota has to ask first whether you trust this folder. Open it on your computer, or update Mota Remote.";
const NOT_OPENED = "The folder could not be opened on your computer.";
const FAILED = "The agent did not get it. Look at the tab on your computer.";

/**
 * Use case — carry out what a phone asked for, or say why not.
 *
 * The use cases behind it ignore what makes no sense, because a screen
 * cannot offer it. A phone can: what it shows is a moment old. So the state
 * is asked first, and the phone gets an answer either way.
 */
export class RunPhoneCommand {
  /** The path each file is getting, by what the phone calls it. A prompt can
   *  arrive before the file it names is written. */
  private readonly files = new Map<string, Promise<string>>();

  constructor(
    private readonly store: Store,
    private readonly actions: PhoneActions,
    private readonly port: Pick<RemotePort, "saveFile" | "listFolder" | "createFolder">,
  ) {}

  /** Resolves to the reason it was refused, or undefined for none. */
  async execute(command: PhoneCommand): Promise<string | undefined> {
    switch (command.type) {
      case "file":
        return this.keep(command);
      case "openProject":
        return this.open(command);
      case "createFolder":
        return reasonOf(this.port.createFolder(command.within, command.name));
      case "alerts":
        return reasonOf(this.setAlerts(command.want));
      default:
        return this.executeInTab(command);
    }
  }

  private setAlerts(want: AlertsWanted): Promise<void> {
    const { alerts } = this.actions;
    if (want === "test") return alerts.test();
    return want === "on" ? alerts.turnOn() : alerts.turnOff();
  }

  private async executeInTab(command: TabCommand): Promise<string | undefined> {
    const files = command.type === "send" ? await this.pathsOf(command.files) : [];
    if (!files) return FILE_MISSING;
    const { tabs, settings } = this.store.getState();
    const tab = tabs.find((open) => open.project.id === command.tabId);
    if (!tab) return TAB_CLOSED;
    const refusal = refusalOf(command, tab, settings);
    if (refusal) return refusal;
    if (command.type === "send") {
      // Not waited for: starting an agent takes seconds, and how it goes is
      // said in the chat, which the phone is looking at.
      void this.actions.sendPrompt
        .execute(command.tabId, command.text, files)
        .catch(() => undefined);
      return undefined;
    }
    return this.carryOut(command).then(
      () => undefined,
      () => FAILED,
    );
  }

  /** Looked into first: a tab on a folder that is gone helps nobody. */
  private async open({ path, trusted }: OpenCommand): Promise<string | undefined> {
    const problem = await reasonOf(this.port.listFolder(path));
    if (problem) return problem;
    if (!trusted && !trustsFolder(this.store.getState(), path)) return NOT_TRUSTED;
    return this.actions.openProject.open(path).then(
      () => undefined,
      () => NOT_OPENED,
    );
  }

  private keep({ id, name, data }: FileCommand): Promise<string | undefined> {
    const saving = this.port.saveFile(name, data);
    this.files.set(id, saving);
    return saving.then(
      () => undefined,
      () => NOT_SAVED,
    );
  }

  /** Null when one of them is not here. */
  private async pathsOf(ids: readonly string[] = []): Promise<readonly string[] | null> {
    const paths = await Promise.all(
      ids.map((id) => this.files.get(id)?.catch(() => undefined)),
    );
    const found = paths.filter((path) => path !== undefined);
    return found.length === ids.length ? found : null;
  }

  /** Its files are kept for when the phone sends it again. */
  private unqueue({ id, tabId, index }: UnqueueCommand): void {
    const queued = tabById(this.store.getState(), tabId)?.queued[index];
    for (const [at, path] of (queued?.attachments ?? []).entries()) {
      this.files.set(takenBackFileId(id, at), Promise.resolve(path));
    }
    this.actions.sendPrompt.removeQueued(tabId, index);
  }

  private async carryOut(command: PromptCommand): Promise<void> {
    const { tabId } = command;
    switch (command.type) {
      case "stop":
        return this.actions.cancelTurn.execute(tabId);
      case "unqueue":
        return this.unqueue(command);
      case "approve":
        return this.actions.respondPermission.execute(
          tabId,
          command.requestId,
          command.optionId,
        );
      case "reply":
        return this.actions.respondQuestion.execute(
          tabId,
          command.requestId,
          command.answers,
        );
      case "link":
        return this.actions.respondLink.execute(tabId, command.requestId, command.action);
    }
  }
}

/** Of ports that reject with a sentence for the user. */
function reasonOf(work: Promise<unknown>): Promise<string | undefined> {
  return work.then(() => undefined, String);
}

function refusalOf(
  command: TabCommand,
  tab: TabState,
  settings: AppSettings,
): string | undefined {
  switch (command.type) {
    case "send":
      return changesPermission(command.text, tab, settings)
        ? CHANGES_PERMISSION
        : undefined;
    case "stop":
      return undefined;
    case "unqueue":
      return unqueueRefusal(tab, command.index, command.text);
    case "approve":
      return approvalRefusal(tab, command.requestId, command.optionId);
    case "reply":
      return pendingQuestion(tab.messages, command.requestId)
        ? undefined
        : NO_LONGER_WAITING;
    case "link":
      return pendingLink(tab.messages, command.requestId) ? undefined : NO_LONGER_WAITING;
  }
}

function unqueueRefusal(tab: TabState, index: number, text: string): string | undefined {
  const waiting = tab.queued.slice(index, index + 1);
  if (waiting[0]?.prompt === text) return undefined;
  const isCutShort = remoteQueue(waiting)[0]?.text === text;
  return isCutShort ? TOO_LONG : NO_LONGER_QUEUED;
}

function approvalRefusal(
  tab: TabState,
  requestId: string,
  optionId: string,
): string | undefined {
  const approval = pendingApproval(tab.messages, requestId)?.approval;
  if (!approval) return NO_LONGER_WAITING;
  const offered = optionsForPhone(approval).some(
    (option) => option.optionId === optionId,
  );
  return offered ? undefined : ONLY_ON_THE_COMPUTER;
}

/**
 * True when a slash command, or a step of the sequence it names, is set up
 * to move the tab to another permission level. Sending it would be a way
 * round the rule that a phone cannot.
 */
function changesPermission(text: string, tab: TabState, settings: AppSettings): boolean {
  const { provider, permission } = tab.project;
  return promptsBehind(text, settings).some((prompt) => {
    const command = leadingCommand(prompt);
    const wanted =
      command && settings.commandConfigs[commandConfigKey(provider, command)]?.permission;
    return Boolean(wanted) && wanted !== permission;
  });
}

function promptsBehind(text: string, settings: AppSettings): readonly string[] {
  const command = leadingCommand(text);
  const steps = command ? sequenceSteps(settings.commandSequences, command, "") : [];
  return steps.length > 0 ? steps : [text];
}
