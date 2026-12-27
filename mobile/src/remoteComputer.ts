import type { ComputerMessage, PhoneMessage } from "../../src/core/entities/remote";
import type { LinkState } from "./phoneState";

/**
 * The boundary to the computer at the other end. The screen talks to this
 * and does not know whether a real one is behind it.
 */
export interface RemoteComputer {
  /** Both listeners stay for the life of the app. */
  listen(
    onLink: (link: LinkState) => void,
    onMessage: (message: ComputerMessage) => void,
  ): Promise<void>;
  /** Starts connecting to the computer paired earlier, and names it. Null
   *  when there is none. */
  resume(): Promise<string | null>;
  /** Shows the camera. Null when the user backed out. */
  scanCode(): Promise<string | null>;
  cancelScan(): Promise<void>;
  /** Resolves once the user has accepted this phone on the computer.
   *  Rejects with a sentence for the user. */
  pair(code: string): Promise<void>;
  say(message: PhoneMessage): Promise<void>;
  /** The app is on screen again; whatever was open may be long dead. */
  wake(): Promise<void>;
  forget(): Promise<void>;
}
