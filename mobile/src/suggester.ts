import {
  commandToken,
  filterCommands,
  replaceCommand,
} from "../../src/core/entities/command";
import { mentionToken, replaceMention } from "../../src/core/entities/fileMention";
import type { RemoteCommand } from "../../src/core/entities/remote";
import { fileName, parentDir } from "../../src/ui/fileName";

/** One way to finish the word that is being typed. */
export interface Suggestion {
  readonly name: string;
  readonly about: string;
  /** The whole prompt, once it is taken. */
  readonly text: string;
}

/** The computer, as far as a prompt can name what is on it. */
interface Source {
  /** Null when the computer cannot list them. */
  readonly commands: (() => Promise<readonly RemoteCommand[]>) | null;
  readonly find: (text: string) => Promise<readonly string[]>;
}

/** Finishes "/" with a command and "@" with a file, as the computer's own
 *  text box does. */
export class Suggester {
  /** For as long as one is being typed: the list changes with the agent. */
  private commands: Promise<readonly RemoteCommand[]> | null = null;

  constructor(private readonly source: Source) {}

  get hasCommands(): boolean {
    return this.source.commands !== null;
  }

  async finish(text: string): Promise<readonly Suggestion[]> {
    const command = commandToken(text);
    if (command !== null) return this.commandsLike(command, text);
    this.commands = null;
    const mention = mentionToken(text);
    return mention === null ? [] : this.filesLike(mention, text);
  }

  private async commandsLike(token: string, text: string): Promise<Suggestion[]> {
    this.commands ??= this.source.commands?.() ?? null;
    const all = (await this.commands) ?? [];
    return filterCommands(all, token).map(({ name, description }) => ({
      name,
      about: description,
      text: replaceCommand(text, token, name),
    }));
  }

  private async filesLike(token: string, text: string): Promise<Suggestion[]> {
    const paths = await this.source.find(token.slice(1));
    return paths.map((path) => ({
      name: fileName(path),
      about: parentDir(path),
      text: replaceMention(text, token, path),
    }));
  }
}
