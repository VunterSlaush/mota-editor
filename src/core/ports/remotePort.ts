import type { PairedPhone } from "../entities/pairedPhone";
import type { ComputerMessage, RemoteFolder } from "../entities/remote";

/** A code to scan. It works once, and only for as long as it says. */
export interface PairingCode {
  /** The picture, as something an `img` can show. */
  readonly picture: string;
  /** The same as text, for a computer that has no camera. */
  readonly text: string;
  readonly lifetimeMs: number;
}

export interface RemoteEvents {
  /** A phone used the code, and waits for `accept` or `decline`. */
  asked(phone: PairedPhone): void;
  /** It gave up waiting; there is nothing left to answer. */
  withdrawn(phoneId: string): void;
  /** Also when a phone comes back before it was noticed to be gone. */
  connected(phone: PairedPhone): void;
  disconnected(phoneId: string): void;
  /** As it came off the wire: nothing about it has been checked. */
  received(phoneId: string, message: unknown): void;
}

/**
 * Port — the connection to paired phones (ADR-0029). It knows who may
 * connect and how messages travel, and nothing about what is in them.
 */
export interface RemotePort {
  /** Starts listening, afresh if it already was. Resolves to who is paired. */
  start(events: RemoteEvents): Promise<readonly PairedPhone[]>;
  stop(): Promise<void>;
  /** Puts up a new code, which takes the previous one down. */
  showCode(): Promise<PairingCode>;
  hideCode(): Promise<void>;
  accept(phoneId: string): Promise<void>;
  decline(phoneId: string): Promise<void>;
  /** Hangs up, and stops it from coming back. */
  forget(phoneId: string): Promise<void>;
  /** Resolves when the connection can take more; rejects when it is gone. */
  send(phoneId: string, message: ComputerMessage): Promise<void>;
  /** Keeps a file a phone sent (base64), and resolves to its full path. */
  saveFile(name: string, data: string): Promise<string>;
  /** Reads a file (base64) that has to be in the folder `within`, or
   *  anywhere when that is null. Rejects with a sentence for the user. */
  readFile(path: string, within: string | null): Promise<string>;
  /** What is in a folder of this computer, or in the user's own for null.
   *  Rejects with a sentence for the user. */
  listFolder(path: string | null): Promise<RemoteFolder>;
  /** Rejects with a sentence for the user, also when it is there already. */
  createFolder(within: string, name: string): Promise<void>;
}
