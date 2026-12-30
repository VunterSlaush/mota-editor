import type { PairedPhone } from "../entities/pairedPhone";
import {
  type ComputerMessage,
  isQuestion,
  type PhoneCommand,
  type PhoneMessage,
  phoneMessage,
} from "../entities/remote";
import type { PairingCode, RemotePort } from "../ports/remotePort";
import type { RemotePhone, RemoteState } from "../state/appState";
import type { Store } from "../state/store";
import type { RunPhoneCommand } from "./phoneCommand";
import type { AnswerPhoneQuestion } from "./phoneQuestion";
import { PhoneSession } from "./phoneSession";
import type { UpdateSettings } from "./switchTab";

/** Far more than a phone can have unanswered at any one time. */
const REMEMBERED_COMMANDS = 500;

/**
 * Use case — let paired phones see the tabs and act on them.
 *
 * The phone is a second view of the same tabs: this turns connections into
 * `PhoneSession`s and what they say into the use cases the screen drives.
 * Nothing else in the core knows a phone exists (ADR-0029).
 */
export class RemoteControl {
  private readonly sessions = new Map<string, PhoneSession>();
  /**
   * What came of each command, by phone and id. A phone that lost its
   * connection before the answer asks again, on a new one, and a prompt
   * must not run twice for it.
   */
  private readonly outcomes = new Map<string, Promise<string | undefined>>();

  constructor(
    private readonly store: Store,
    private readonly port: RemotePort,
    private readonly commands: Pick<RunPhoneCommand, "execute">,
    private readonly questions: Pick<AnswerPhoneQuestion, "answer">,
    private readonly updateSettings: Pick<UpdateSettings, "execute">,
  ) {}

  async turnOn(): Promise<void> {
    await this.updateSettings.execute({ remoteControl: true });
    await this.start();
  }

  /** Startup: carries on if it was on when the app was last closed. */
  async resume(): Promise<void> {
    if (this.store.getState().settings.remoteControl) await this.start();
  }

  async turnOff(): Promise<void> {
    await this.updateSettings.execute({ remoteControl: false });
    for (const phoneId of [...this.sessions.keys()]) this.endSession(phoneId);
    await this.port.stop().catch(() => undefined);
    this.change({ status: "off", problem: undefined, phones: [], asking: [] });
  }

  showCode(): Promise<PairingCode> {
    return this.port.showCode();
  }

  async hideCode(): Promise<void> {
    if (this.store.getState().remote.status === "on") await this.port.hideCode();
  }

  async accept(phoneId: string): Promise<void> {
    this.stopAsking(phoneId);
    await this.port.accept(phoneId);
  }

  async decline(phoneId: string): Promise<void> {
    this.stopAsking(phoneId);
    await this.port.decline(phoneId);
  }

  /** Loud when it fails: the phone would still be let in next time. */
  async forget(phoneId: string): Promise<void> {
    this.endSession(phoneId);
    this.change({ phones: this.phones().filter((phone) => phone.id !== phoneId) });
    await this.port
      .forget(phoneId)
      .catch((failure) => this.change({ problem: String(failure) }));
  }

  private async start(): Promise<void> {
    if (this.store.getState().remote.status !== "off") return;
    this.change({ status: "starting", problem: undefined });
    try {
      const paired = await this.port.start({
        asked: (phone) => this.ask(phone),
        withdrawn: (phoneId) => this.stopAsking(phoneId),
        connected: (phone) => this.startSession(phone),
        disconnected: (phoneId) => this.endSession(phoneId),
        received: (phoneId, message) => this.hear(phoneId, message),
      });
      // One can be back before the list of who may come back is read.
      const back = this.phones();
      const phones = paired.map(
        (phone) =>
          back.find(({ id }) => id === phone.id) ?? { ...phone, connected: false },
      );
      this.change({ status: "on", phones });
    } catch (failure) {
      this.change({ status: "off", problem: String(failure) });
    }
  }

  private ask(phone: PairedPhone): void {
    this.change({ asking: [...this.store.getState().remote.asking, phone] });
  }

  private stopAsking(phoneId: string): void {
    const { asking } = this.store.getState().remote;
    this.change({ asking: asking.filter((phone) => phone.id !== phoneId) });
  }

  private startSession(phone: PairedPhone): void {
    this.sessions.get(phone.id)?.close();
    this.sessions.set(
      phone.id,
      new PhoneSession(this.store, (message) => this.port.send(phone.id, message)),
    );
    const others = this.phones().filter((other) => other.id !== phone.id);
    this.change({ phones: [...others, { ...phone, connected: true }] });
  }

  private endSession(phoneId: string): void {
    this.sessions.get(phoneId)?.close();
    this.sessions.delete(phoneId);
    this.notePhone(phoneId, { connected: false, looksAt: undefined });
  }

  private notePhone(phoneId: string, news: Partial<RemotePhone>): void {
    this.change({
      phones: this.phones().map((phone) =>
        phone.id === phoneId ? { ...phone, ...news } : phone,
      ),
    });
  }

  private hear(phoneId: string, raw: unknown): void {
    const message = phoneMessage(raw);
    if (!message) return;
    if (message.type === "watch") {
      const { tabId, looking } = message;
      this.notePhone(phoneId, { looksAt: looking ? tabId : undefined });
      // Put away: it would not be there for the answer.
      if (looking !== false) this.sessions.get(phoneId)?.watch(tabId);
      return;
    }
    // The session is looked up again afterwards: by then the phone may be
    // back on another one, waiting for this answer.
    void this.answerTo(phoneId, message).then((answer) =>
      this.sessions.get(phoneId)?.answer(answer),
    );
  }

  private async answerTo(
    phoneId: string,
    asked: Exclude<PhoneMessage, { type: "watch" }>,
  ): Promise<ComputerMessage> {
    if (isQuestion(asked)) return this.questions.answer(asked);
    const refused = await this.outcomeOf(phoneId, asked);
    if (refused) return { type: "answer", id: asked.id, refused };
    const tabId = asked.type === "openProject" ? this.tabOn(asked.path) : undefined;
    return { type: "answer", id: asked.id, ...(tabId ? { tabId } : {}) };
  }

  private tabOn(path: string): string | undefined {
    const { tabs } = this.store.getState();
    return tabs.find(({ project }) => project.path === path && !project.subtask)?.project
      .id;
  }

  private outcomeOf(phoneId: string, command: PhoneCommand): Promise<string | undefined> {
    const key = `${phoneId} ${command.id}`;
    const known = this.outcomes.get(key);
    if (known) return known;
    const outcome = this.commands.execute(command);
    this.outcomes.set(key, outcome);
    const [oldest] = this.outcomes.keys();
    if (this.outcomes.size > REMEMBERED_COMMANDS) this.outcomes.delete(oldest);
    return outcome;
  }

  private phones(): readonly RemotePhone[] {
    return this.store.getState().remote.phones;
  }

  private change(patch: Partial<RemoteState>): void {
    this.store.dispatch({ type: "remote/changed", patch });
  }
}
