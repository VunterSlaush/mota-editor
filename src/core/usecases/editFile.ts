import type { ProjectFile, ProjectFiles } from "../ports/projectFiles";
import type { Store } from "../state/store";

/** A project's file, as it was last read or written. */
export interface OpenedFile extends ProjectFile {
  /** With plain line breaks, whatever the disk has. */
  readonly text: string;
  readonly lineEnding: LineEnding;
  /** Which contents of the file these are, to notice when they change. */
  readonly version: string;
}

type LineEnding = "\n" | "\r\n";

interface Failed {
  readonly kind: "failed";
  readonly message: string;
}

export type OpenFileResult =
  | { readonly kind: "opened"; readonly file: OpenedFile }
  /** A picture, a program, or far too long: nothing a text box can show. */
  | { readonly kind: "notText" }
  | Failed;

export type SaveFileResult =
  | { readonly kind: "saved"; readonly file: OpenedFile }
  | { readonly kind: "changedOnDisk" }
  | Failed;

/**
 * Use case — reading and changing one of a project's files in the app
 * (ADR-0034).
 *
 * An agent is usually at work in the same folder, so the file on the screen
 * is never assumed to be the file on the disk: a save that would write over
 * something newer stops and says so.
 */
export class EditFile {
  constructor(
    private readonly store: Store,
    private readonly disk: ProjectFiles,
  ) {}

  async open({ projectPath, path }: ProjectFile): Promise<OpenFileResult> {
    try {
      const read = await this.disk.readText({ projectPath, path });
      if (!read) return { kind: "notText" };
      const file = {
        projectPath,
        path,
        text: read.text.replace(/\r\n?/g, "\n"),
        lineEnding: usualLineEnding(read.text),
        version: read.version,
      };
      return { kind: "opened", file };
    } catch (e) {
      return failed(e);
    }
  }

  async save(file: OpenedFile, text: string): Promise<SaveFileResult> {
    return this.write(file, text, file.version);
  }

  /** Save whatever the disk has by now — once the user has been told. */
  async overwrite(file: OpenedFile, text: string): Promise<SaveFileResult> {
    return this.write(file, text, null);
  }

  /** The file with changes only the screen has, so that quitting can ask. */
  noteUnsaved(path: string | undefined): void {
    this.store.dispatch({ type: "file/unsavedChanged", path });
  }

  private async write(
    file: OpenedFile,
    text: string,
    replacing: string | null,
  ): Promise<SaveFileResult> {
    try {
      const onDisk = text.replace(/\n/g, file.lineEnding);
      const version = await this.disk.writeText(file, onDisk, replacing);
      if (version === null) return { kind: "changedOnDisk" };
      return { kind: "saved", file: { ...file, text, version } };
    } catch (e) {
      return failed(e);
    }
  }
}

/** The one most lines end with. A text box has only one kind of line
 *  break, so a file with both comes back with the usual one throughout. */
function usualLineEnding(text: string): LineEnding {
  const windows = text.split("\r\n").length - 1;
  const all = text.split("\n").length - 1;
  return windows > all / 2 ? "\r\n" : "\n";
}

function failed(e: unknown): Failed {
  return { kind: "failed", message: e instanceof Error ? e.message : String(e) };
}
