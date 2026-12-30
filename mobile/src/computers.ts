import type { ComputerMessage, PhoneMessage } from "../../src/core/entities/remote";
import type { LinkState } from "./phoneState";

/** A computer this device was paired with. */
export interface KnownComputer {
  /** The key it proves on every connection. */
  readonly id: string;
  /** Its own word for itself. */
  readonly name: string;
}

/** Rejects when there is no such file. */
export type ReadPart = (path: string) => Promise<Uint8Array>;

/**
 * The boundary to the computers at the other end. The screens talk to this
 * and do not know whether there are real ones behind it.
 */
export interface Computers {
  /** Reads a code with the camera. Null on a device that has none, where a
   *  code is pasted instead. */
  readonly scanner: CodeScanner | null;
  /** A phone that shows something is being looked at. Of a window on a
   *  computer nobody can tell. */
  readonly isAPhone: boolean;
  /** Both listeners stay for the life of the app. */
  listen(
    onLink: (id: string, link: LinkState) => void,
    onMessage: (id: string, message: ComputerMessage) => void,
  ): Promise<void>;
  known(): Promise<readonly KnownComputer[]>;
  /** Resolves once the user has accepted this device on the computer.
   *  Rejects with a sentence for the user. */
  pair(code: string): Promise<KnownComputer>;
  /** Stays connected to it from now on. Nothing is heard of it before. */
  follow(id: string): Promise<void>;
  say(id: string, message: PhoneMessage): Promise<void>;
  forget(id: string): Promise<void>;
  /** The app is on screen again; whatever was open may be long dead. */
  wake(): Promise<void>;
  /** An address to show a page at, in a frame. The page itself and what it
   *  refers to come from `read`, until another page is shown. Null where a
   *  page could reach out of its frame. */
  showPage(path: string, read: ReadPart): Promise<string | null>;
}

export interface CodeScanner {
  /** Shows the camera. Null when the user backed out. */
  scan(): Promise<string | null>;
  cancel(): Promise<void>;
}
