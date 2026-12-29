import type {
  ComputerMessage,
  PhoneCommand,
  PhoneQuestion,
  RemoteCommand,
  RemoteFolder,
} from "../../src/core/entities/remote";
import type { ReadPart } from "./computers";

type Answer = Extract<ComputerMessage, { type: PhoneAnswer }>;

const ANSWERS = ["file", "found", "commands", "folder", "answer"] as const;
type PhoneAnswer = (typeof ANSWERS)[number];

/** A new folder is a command, which the computer carries out once however
 *  often it hears it. But only the screen that asked waits for it. */
type Asked = PhoneQuestion | Extract<PhoneCommand, { type: "createFolder" }>;

interface Waiting {
  readonly question: Asked;
  readonly settle: (answer: Answer) => void;
}

const isAnswer = (message: ComputerMessage): message is Answer =>
  ANSWERS.some((type) => type === message.type);

export const bytesOf = (base64: string) =>
  Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));

/** The computer they are on. */
interface Shelf {
  say(question: Asked): Promise<void>;
  showPage(path: string, read: ReadPart): Promise<string | null>;
}

/** What the computer tells a phone when asked: its files, as far as it shows
 *  them, its folders, and the commands of a tab. */
export class Library {
  private readonly waiting = new Map<string, Waiting>();

  constructor(private readonly computer: Shelf) {}

  /** The file in base64. Rejects with a sentence for the user. */
  async open(tabId: string, path: string): Promise<string> {
    const id = crypto.randomUUID();
    const answer = await this.ask({ type: "open", id, tabId, path });
    if (answer.type === "file" && answer.data !== undefined) return answer.data;
    const refused = answer.type === "file" ? answer.refused : undefined;
    throw new Error(refused ?? `${path} could not be opened.`);
  }

  /** An address to show a page at that `open` gave the `data` of. Null where
   *  pages cannot be shown. */
  showPage(tabId: string, path: string, data: string): Promise<string | null> {
    return this.computer.showPage(path, async (part) =>
      bytesOf(part === path ? data : await this.open(tabId, part)),
    );
  }

  async find(tabId: string, text: string): Promise<readonly string[]> {
    const id = crypto.randomUUID();
    const answer = await this.ask({ type: "find", id, tabId, text });
    return answer.type === "found" ? answer.paths : [];
  }

  async commands(tabId: string): Promise<readonly RemoteCommand[]> {
    const id = crypto.randomUUID();
    const answer = await this.ask({ type: "commands", id, tabId });
    return answer.type === "commands" ? answer.commands : [];
  }

  /** Rejects with a sentence for the user. */
  async folder(path: string | null): Promise<RemoteFolder> {
    const answer = await this.ask({ type: "folder", id: crypto.randomUUID(), path });
    if (answer.type === "folder" && answer.folder) return answer.folder;
    const refused = answer.type === "folder" ? answer.refused : undefined;
    throw new Error(refused ?? "The folder could not be opened.");
  }

  /** Resolves to its path. Rejects with a sentence for the user. */
  async createFolder(within: string, name: string): Promise<string> {
    const id = crypto.randomUUID();
    const answer = await this.ask({ type: "createFolder", id, within, name });
    if (answer.type === "answer" && answer.refused) throw new Error(answer.refused);
    // Looked up, because only the computer knows how it writes a path.
    const { folders } = await this.folder(within);
    const isIt = (one: { name: string }) => one.name.normalize() === name.normalize();
    return folders.find(isIt)?.path ?? within;
  }

  heard(message: ComputerMessage): void {
    if (!isAnswer(message)) return;
    const waiting = this.waiting.get(message.id);
    this.waiting.delete(message.id);
    waiting?.settle(message);
  }

  /** On a new connection: the old one took its questions with it. */
  askAgain(): void {
    for (const { question } of this.waiting.values()) void this.computer.say(question);
  }

  private ask(question: Asked): Promise<Answer> {
    return new Promise((settle) => {
      this.waiting.set(question.id, { question, settle });
      void this.computer.say(question);
    });
  }
}
