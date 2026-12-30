import { isDocument } from "../entities/document";
import { FILE_MENTION_LIMIT, filterFiles } from "../entities/fileMention";
import type { ChatMessage } from "../entities/message";
import { folderAround } from "../entities/project";
import type { ComputerMessage, PhoneQuestion, RemoteFolder } from "../entities/remote";
import type { RemotePort } from "../ports/remotePort";
import { type AppState, type TabState, tabById, trustsFolder } from "../state/appState";
import type { Store } from "../state/store";
import type { ListCommands } from "./listCommands";
import type { ListProjectFiles } from "./listProjectFiles";
import { remoteCommands } from "./remoteView";

type OpenQuestion = Extract<PhoneQuestion, { type: "open" }>;

const TAB_CLOSED = "That tab is closed on your computer.";

/** What the computer lists for its own screen. */
interface Lists {
  readonly files: Pick<ListProjectFiles, "execute">;
  readonly commands: Pick<ListCommands, "execute">;
}

/**
 * Use case — tell a phone what it wants to know: about a tab its files and
 * the commands a prompt may begin with, and about the computer its folders.
 *
 * Apart from `RunPhoneCommand` because nothing changes: a question can be
 * asked again as often as the connection breaks, and no answer is kept.
 */
export class AnswerPhoneQuestion {
  constructor(
    private readonly store: Store,
    private readonly lists: Lists,
    private readonly port: Pick<RemotePort, "readFile" | "listFolder">,
  ) {}

  async answer(question: PhoneQuestion): Promise<ComputerMessage> {
    const { id } = question;
    switch (question.type) {
      case "open":
        return this.open(question);
      case "find": {
        const paths = await this.find(question.tabId, question.text);
        return { type: "found", id, paths };
      }
      case "commands": {
        const commands = await this.lists.commands.execute(question.tabId);
        return { type: "commands", id, commands: remoteCommands(commands) };
      }
      case "folder":
        return this.look(question.path).then(
          (folder) => ({ type: "folder", id, folder: this.withTrust(folder) }),
          (why) => ({ type: "folder", id, refused: String(why) }),
        );
    }
  }

  private open({ id, tabId, path }: OpenQuestion): Promise<ComputerMessage> {
    const tab = tabById(this.store.getState(), tabId);
    if (!tab) return Promise.resolve({ type: "file", id, refused: TAB_CLOSED });
    return this.port.readFile(path, whereItMayBe(path, tab)).then(
      (data) => ({ type: "file", id, data }),
      (why) => ({ type: "file", id, refused: String(why) }),
    );
  }

  private withTrust(folder: RemoteFolder): RemoteFolder {
    return { ...folder, trusted: trustsFolder(this.store.getState(), folder.path) };
  }

  /** Without a path it begins where the projects are, or else at home. */
  private look(path: string | null): Promise<RemoteFolder> {
    const start = path ?? whereProjectsAre(this.store.getState());
    if (path !== null || start === null) return this.port.listFolder(start);
    return this.port.listFolder(start).catch(() => this.port.listFolder(null));
  }

  /** What was made to be read comes first: that is what a phone is for. */
  private async find(tabId: string, text: string): Promise<readonly string[]> {
    const all = await this.lists.files.execute(tabId);
    const found = filterFiles(all, text, all.length);
    const documents = found.filter(isDocument);
    const others = found.filter((path) => !isDocument(path));
    return [...documents, ...others].slice(0, FILE_MENTION_LIMIT);
  }
}

/** Next to the one on screen. A worktree is kept elsewhere than its project. */
function whereProjectsAre({ tabs, activeTabId }: AppState): string | null {
  const project = tabs.find((tab) => tab.project.id === activeTabId)?.project;
  return project ? folderAround(project.worktreeOf ?? project.path) : null;
}

/**
 * The folder a file has to be in, or null for anywhere. A phone sees the
 * project, and what the agent itself pointed to outside of it: slides on
 * the desktop, or a page in a temp folder.
 */
function whereItMayBe(path: string, { project, messages }: TabState): string | null {
  const isElsewhere = /^([~/\\]|[A-Za-z]:)/.test(path);
  return isElsewhere && messages.some((message) => pointsTo(path, message))
    ? null
    : project.path;
}

function pointsTo(path: string, { role, text, toolCall }: ChatMessage): boolean {
  if (role === "user") return false;
  return (
    text.includes(path) ||
    Boolean(toolCall?.locations.some((location) => location.path === path))
  );
}
