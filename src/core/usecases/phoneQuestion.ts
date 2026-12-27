import { isDocument } from "../entities/document";
import { FILE_MENTION_LIMIT, filterFiles } from "../entities/fileMention";
import type { ChatMessage } from "../entities/message";
import type { ComputerMessage, PhoneQuestion } from "../entities/remote";
import type { RemotePort } from "../ports/remotePort";
import { type TabState, tabById } from "../state/appState";
import type { Store } from "../state/store";
import type { ListProjectFiles } from "./listProjectFiles";

const TAB_CLOSED = "That tab is closed on your computer.";

/**
 * Use case — tell a phone what it wants to know about a tab's files.
 *
 * Apart from `RunPhoneCommand` because nothing changes: a question can be
 * asked again as often as the connection breaks, and no answer is kept.
 */
export class AnswerPhoneQuestion {
  constructor(
    private readonly store: Store,
    private readonly files: Pick<ListProjectFiles, "execute">,
    private readonly port: Pick<RemotePort, "readFile">,
  ) {}

  async answer(question: PhoneQuestion): Promise<ComputerMessage> {
    const { id, tabId } = question;
    if (question.type === "find") {
      return { type: "found", id, paths: await this.find(tabId, question.text) };
    }
    const tab = tabById(this.store.getState(), tabId);
    if (!tab) return { type: "file", id, refused: TAB_CLOSED };
    const { path } = question;
    return this.port.readFile(path, whereItMayBe(path, tab)).then(
      (data) => ({ type: "file", id, data }),
      (why) => ({ type: "file", id, refused: String(why) }),
    );
  }

  /** What was made to be read comes first: that is what a phone is for. */
  private async find(tabId: string, text: string): Promise<readonly string[]> {
    const all = await this.files.execute(tabId);
    const found = filterFiles(all, text, all.length);
    const documents = found.filter(isDocument);
    const others = found.filter((path) => !isDocument(path));
    return [...documents, ...others].slice(0, FILE_MENTION_LIMIT);
  }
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
