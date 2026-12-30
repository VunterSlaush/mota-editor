import { describe, expect, it } from "vitest";
import type { ProjectFile, ProjectFiles, ProjectText } from "../ports/projectFiles";
import { Store } from "../state/store";
import { EditFile, type OpenedFile } from "./editFile";

/** A disk with one folder, where a file's version is what is in it. */
class FakeDisk implements ProjectFiles {
  problem: string | null = null;
  constructor(readonly files: Map<string, string>) {}
  async walk(): Promise<string[]> {
    return [...this.files.keys()];
  }
  async readText({ path }: ProjectFile): Promise<ProjectText | null> {
    if (this.problem) throw new Error(this.problem);
    const text = this.files.get(path);
    if (text === undefined) throw new Error(`${path} is not there.`);
    return text.includes("\u0000") ? null : { text, version: `v:${text}` };
  }
  async writeText(
    { path }: ProjectFile,
    text: string,
    replacing: string | null,
  ): Promise<string | null> {
    if (this.problem) throw new Error(this.problem);
    if (replacing !== null && replacing !== `v:${this.files.get(path)}`) return null;
    this.files.set(path, text);
    return `v:${text}`;
  }
}

function diskWith(text: string) {
  const disk = new FakeDisk(new Map([["src/port.ts", text]]));
  const store = new Store();
  return { disk, store, editFile: new EditFile(store, disk) };
}

const PORT: ProjectFile = { projectPath: "/work/shop", path: "src/port.ts" };

async function opened(editFile: EditFile): Promise<OpenedFile> {
  const result = await editFile.open(PORT);
  if (result.kind !== "opened") throw new Error(`not opened: ${result.kind}`);
  return result.file;
}

describe("EditFile", () => {
  it("opens a file and saves what was typed in it", async () => {
    const { disk, editFile } = diskWith("port = 1\n");
    const file = await opened(editFile);

    const result = await editFile.save(file, "port = 2\n");

    expect(file.text).toBe("port = 1\n");
    expect(disk.files.get("src/port.ts")).toBe("port = 2\n");
    expect(result).toEqual({
      kind: "saved",
      file: { ...file, text: "port = 2\n", version: "v:port = 2\n" },
    });
  });

  it("saves again after a save", async () => {
    const { disk, editFile } = diskWith("a");
    const first = await editFile.save(await opened(editFile), "b");
    if (first.kind !== "saved") throw new Error(first.kind);

    await editFile.save(first.file, "c");

    expect(disk.files.get("src/port.ts")).toBe("c");
  });

  it("does not write over what the agent wrote in the meantime", async () => {
    const { disk, editFile } = diskWith("a");
    const file = await opened(editFile);
    disk.files.set("src/port.ts", "the agent's");

    expect(await editFile.save(file, "mine")).toEqual({ kind: "changedOnDisk" });
    expect(disk.files.get("src/port.ts")).toBe("the agent's");
  });

  it("writes over it when told to", async () => {
    const { disk, editFile } = diskWith("a");
    const file = await opened(editFile);
    disk.files.set("src/port.ts", "the agent's");

    expect((await editFile.overwrite(file, "mine")).kind).toBe("saved");
    expect(disk.files.get("src/port.ts")).toBe("mine");
  });

  it("gives a Windows file its line endings back", async () => {
    const { disk, editFile } = diskWith("one\r\ntwo\r\n");
    const file = await opened(editFile);

    await editFile.save(file, `${file.text}three\n`);

    expect(file.text).toBe("one\ntwo\n");
    expect(disk.files.get("src/port.ts")).toBe("one\r\ntwo\r\nthree\r\n");
  });

  it("goes with the line ending a mixed file uses most", async () => {
    const { disk, editFile } = diskWith("one\ntwo\nthree\r\n");
    const file = await opened(editFile);

    await editFile.save(file, file.text);

    expect(disk.files.get("src/port.ts")).toBe("one\ntwo\nthree\n");
  });

  it("says when a file is not text", async () => {
    const { editFile } = diskWith("PNG\u0000");

    expect(await editFile.open(PORT)).toEqual({ kind: "notText" });
  });

  it("says why a file could not be opened, or saved", async () => {
    const { disk, editFile } = diskWith("a");
    const file = await opened(editFile);
    disk.problem = "The disk is full.";

    expect(await editFile.open(PORT)).toEqual({
      kind: "failed",
      message: "The disk is full.",
    });
    expect(await editFile.save(file, "b")).toEqual({
      kind: "failed",
      message: "The disk is full.",
    });
  });

  it("lets the rest of the app know what is not saved", () => {
    const { store, editFile } = diskWith("a");

    editFile.noteUnsaved("src/port.ts");
    expect(store.getState().unsavedFile).toBe("src/port.ts");

    editFile.noteUnsaved(undefined);
    expect(store.getState().unsavedFile).toBeUndefined();
  });
});
