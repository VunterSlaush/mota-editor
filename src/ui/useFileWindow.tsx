import { type ReactNode, useCallback, useMemo, useState } from "react";
import { opensIn } from "../core/entities/fileTree";
import type { EditFile, OpenedFile } from "../core/usecases/editFile";
import { FileModal, type FileView } from "./components/FileModal";
import type { FileActions } from "./fileActions";
import { fileName, within } from "./fileName";
import { openFileExternally, openFileWith, revealFile } from "./openFile";

interface Shown {
  readonly file: OpenedFile;
  readonly startAs: FileView;
}

export interface FileWindow {
  /** What the active project's file rows and links can do. */
  readonly actions: FileActions;
  /** How many saves there were: the folder has changed since the last one. */
  readonly saves: number;
  /** The file that is open, to be drawn over the app, or null. */
  readonly window: ReactNode;
}

/**
 * UI — the one file that is open in the app, and the ways to open one
 * (ADR-0034).
 *
 * It belongs to the shell and not to a tab: the chat goes away with every
 * switch of tabs, which a phone can also bring about, and must not take
 * half an edit with it.
 */
export function useFileWindow(editFile: EditFile, projectPath: string): FileWindow {
  const [shown, setShown] = useState<Shown | null>(null);
  const [saves, setSaves] = useState(0);
  const close = useCallback(() => setShown(null), []);
  const countSave = useCallback(() => setSaves((n) => n + 1), []);

  const actions = useMemo<FileActions>(() => {
    const openOutside = (path: string) => openFileExternally(projectPath, path);
    /** `notText` is what to do about a file that turns out not to be. */
    const show = async (
      path: string,
      startAs: FileView,
      notText: () => Promise<string | null>,
    ) => {
      const result = await editFile.open({
        projectPath,
        path: within(projectPath, path),
      });
      if (result.kind === "notText") return notText();
      if (result.kind === "failed") return result.message;
      setShown({ file: result.file, startAs });
      return null;
    };
    return {
      open: async (path) => {
        const place = opensIn(fileName(path));
        if (place === "system") return openOutside(path);
        return show(path, place, () => openOutside(path));
      },
      edit: (path) =>
        show(path, "editor", async () => `${fileName(path)} can't be edited as text.`),
      openOutside,
      openWith: (path) => openFileWith(projectPath, path),
      reveal: (path) => revealFile(projectPath, path),
    };
  }, [editFile, projectPath]);

  const window = shown && (
    <FileModal
      key={`${shown.file.projectPath}/${shown.file.path}`}
      file={shown.file}
      startAs={shown.startAs}
      editFile={editFile}
      onOpenOutside={() => openFileExternally(shown.file.projectPath, shown.file.path)}
      onSaved={countSave}
      onClose={close}
    />
  );
  return { actions, saves, window };
}
