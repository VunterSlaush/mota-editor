import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { PairedPhone } from "../../core/entities/pairedPhone";
import type { ComputerMessage, RemoteFolder } from "../../core/entities/remote";
import type { PairingCode, RemoteEvents, RemotePort } from "../../core/ports/remotePort";

type WireRemoteEvent =
  | { readonly kind: "asked" | "connected"; readonly phone: PairedPhone }
  | { readonly kind: "withdrawn" | "disconnected"; readonly phoneId: string }
  | {
      readonly kind: "received";
      readonly phoneId: string;
      readonly message: unknown;
    };

/**
 * Adapter — paired phones over Tauri: `remote_*` commands down, one
 * `remote-event` topic up.
 */
export class TauriRemote implements RemotePort {
  private listening: Promise<UnlistenFn> | null = null;
  private events: RemoteEvents | null = null;

  async start(events: RemoteEvents): Promise<readonly PairedPhone[]> {
    this.events = events;
    this.listening ??= listen<WireRemoteEvent>("remote-event", ({ payload }) => {
      if (this.events) pass(payload, this.events);
    });
    // Before the backend starts: a phone may be waiting to come back.
    await this.listening;
    return invoke<PairedPhone[]>("remote_start");
  }

  async stop(): Promise<void> {
    this.events = null;
    await invoke("remote_stop");
  }

  showCode(): Promise<PairingCode> {
    return invoke<PairingCode>("remote_show_code");
  }

  hideCode(): Promise<void> {
    return invoke("remote_hide_code");
  }

  accept(phoneId: string): Promise<void> {
    return invoke("remote_accept_phone", { phoneId });
  }

  decline(phoneId: string): Promise<void> {
    return invoke("remote_decline_phone", { phoneId });
  }

  forget(phoneId: string): Promise<void> {
    return invoke("remote_forget_phone", { phoneId });
  }

  send(phoneId: string, message: ComputerMessage): Promise<void> {
    return invoke("remote_send", { phoneId, message });
  }

  saveFile(name: string, data: string): Promise<string> {
    return invoke<string>("remote_save_file", { name, data });
  }

  readFile(path: string, within: string | null): Promise<string> {
    return invoke<string>("remote_read_file", { path, within });
  }

  listFolder(path: string | null): Promise<RemoteFolder> {
    return invoke<RemoteFolder>("remote_list_folder", { path });
  }

  createFolder(within: string, name: string): Promise<void> {
    return invoke("remote_create_folder", { within, name });
  }
}

function pass(event: WireRemoteEvent, events: RemoteEvents): void {
  switch (event.kind) {
    case "asked":
      events.asked(event.phone);
      break;
    case "connected":
      events.connected(event.phone);
      break;
    case "withdrawn":
      events.withdrawn(event.phoneId);
      break;
    case "disconnected":
      events.disconnected(event.phoneId);
      break;
    case "received":
      events.received(event.phoneId, event.message);
      break;
  }
}
