import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { mimeType } from "../../src/core/entities/document";
import type { ComputerMessage, PhoneMessage } from "../../src/core/entities/remote";
import type { CodeScanner, Computers, KnownComputer, ReadPart } from "./computers";
import { isPartOfPage, PagePaths, preparePart } from "./page";
import type { LinkState } from "./phoneState";

interface News<T> {
  readonly id: string;
  readonly news: T;
}

/** A frame waits for this, or it would load forever. */
interface WantedPart {
  readonly request: number;
  readonly path: string;
}

export class TauriComputers implements Computers {
  private pagesShown = 0;
  private page: { readonly paths: PagePaths; readonly read: ReadPart } | null = null;

  constructor(
    readonly scanner: CodeScanner | null,
    readonly isAPhone: boolean,
  ) {}

  async listen(
    onLink: (id: string, link: LinkState) => void,
    onMessage: (id: string, message: ComputerMessage) => void,
  ): Promise<void> {
    await listen<News<LinkState>>("computer-link", ({ payload }) =>
      onLink(payload.id, payload.news),
    );
    await listen<News<ComputerMessage>>("computer-message", ({ payload }) =>
      onMessage(payload.id, payload.news),
    );
    await listen<WantedPart>("page-wants", ({ payload }) => void this.givePart(payload));
  }

  known(): Promise<readonly KnownComputer[]> {
    return invoke("computers_known");
  }

  pair(code: string): Promise<KnownComputer> {
    return invoke("computers_pair", { code });
  }

  follow(id: string): Promise<void> {
    return invoke("computers_follow", { id });
  }

  say(id: string, message: PhoneMessage): Promise<void> {
    return invoke("computers_say", { id, message });
  }

  forget(id: string): Promise<void> {
    return invoke("computers_forget", { id });
  }

  wake(): Promise<void> {
    return invoke("computers_wake");
  }

  async showPage(path: string, read: ReadPart): Promise<string | null> {
    if (!(await invoke<boolean>("can_show_pages"))) return null;
    this.pagesShown += 1;
    this.page = { paths: new PagePaths(this.pagesShown, path), read };
    return convertFileSrc("", "page") + this.page.paths.address;
  }

  private async givePart({ request, path: address }: WantedPart): Promise<void> {
    const path = this.page?.paths.pathAt(address);
    const isKnown = path && isPartOfPage(path);
    const bytes = isKnown ? await this.page?.read(path).catch(() => null) : null;
    const headers = new Headers({ "page-request": String(request) });
    if (path && bytes) headers.set("page-kind", mimeType(path));
    const part = path && bytes ? preparePart(path, bytes) : new Uint8Array();
    await invoke("give_page_part", part, { headers });
  }
}
