import { tabStatus } from "../entities/tabStatus";
import type { PhoneAlert, PhoneAlertPort } from "../ports/phoneAlertPort";
import { type AppState, isOnAPhone, type TabState, tabById } from "../state/appState";
import type { Store } from "../state/store";
import type { UpdateSettings } from "./switchTab";
import { type StatusChange, watchStatuses } from "./watchStatuses";

/** Long enough to show that one has seen it, here or on the phone. */
export const ALERT_DELAY_MS = 15_000;

/**
 * Use case — tell the user's phone that an agent needs them, finished or
 * failed, while the phone app is closed (ADR-0032).
 *
 * Nobody wants to hear of what they are looking at, and where they look is
 * only known afterwards: a window in front of an empty chair looks the same
 * as any other. So an alert waits, and is dropped if meanwhile the window was
 * touched, the phone had it on screen, or it is no longer so.
 */
export class PhoneAlerts {
  private readonly pending = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private readonly store: Store,
    private readonly port: PhoneAlertPort,
    private readonly updateSettings: Pick<UpdateSettings, "execute">,
    /** Has to be impossible to guess: it is all that keeps others out. */
    private readonly newChannel: () => string,
  ) {}

  /** Once, at startup. */
  watch(): void {
    watchStatuses(this.store, (change) => {
      const alert = alertFor(change);
      if (alert && isOn(this.store.getState())) {
        this.sendLater(change.tab.project.id, alert);
      }
    });
  }

  async turnOn(): Promise<void> {
    if (this.channel()) return;
    await this.updateSettings.execute({ alertChannel: this.newChannel() });
  }

  /** Forgets the channel, which is the way to be rid of one that got out. */
  async turnOff(): Promise<void> {
    await this.updateSettings.execute({ alertChannel: "" });
  }

  /** Rejects with a sentence for the user. */
  async test(): Promise<void> {
    const channel = this.channel();
    if (!channel) throw "Notifications are off on this computer.";
    await this.port.send(channel, "test");
  }

  private sendLater(tabId: string, alert: PhoneAlert): void {
    const since = Date.now();
    clearTimeout(this.pending.get(tabId));
    const send = () => {
      this.pending.delete(tabId);
      if (!this.isNews(tabId, alert) || this.port.lastInputAt() > since) return;
      // One that does not get out is not worth interrupting anybody for. The
      // test says why.
      void this.port.send(this.channel(), alert).catch(() => undefined);
    };
    this.pending.set(tabId, setTimeout(send, ALERT_DELAY_MS));
  }

  /** Still so, and nothing the phone shows. */
  private isNews(tabId: string, alert: PhoneAlert): boolean {
    const state = this.store.getState();
    const tab = tabById(state, tabId);
    if (!tab || !isOn(state)) return false;
    return !isOnAPhone(state, tabId) && isStill(alert, tab);
  }

  private channel(): string {
    return this.store.getState().settings.alertChannel;
  }
}

function isOn({ settings, remote }: AppState): boolean {
  return settings.alertChannel !== "" && remote.status === "on";
}

function alertFor({ before, now }: StatusChange): PhoneAlert | null {
  if (now === "needsInput") return "waiting";
  if (now === "error") return "failed";
  return before === "busy" ? "finished" : null;
}

function isStill(alert: PhoneAlert, tab: TabState): boolean {
  const status = tabStatus(tab);
  if (alert === "waiting") return status === "needsInput";
  if (alert === "failed") return status === "error";
  return (status === "done" || status === "idle") && !wasStopped(tab);
}

/** By the user, who knows. */
function wasStopped({ messages }: TabState): boolean {
  const prompts = messages.filter(({ turn }) => turn);
  return prompts.at(-1)?.turn?.stopReason === "cancelled";
}
