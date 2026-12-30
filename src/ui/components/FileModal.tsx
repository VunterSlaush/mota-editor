import { ArrowSquareOut, Eye, PencilSimple, X } from "@phosphor-icons/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { opensIn } from "../../core/entities/fileTree";
import { indentAt, indentUnit } from "../../core/entities/typing";
import type { EditFile, OpenedFile, SaveFileResult } from "../../core/usecases/editFile";
import { fileName } from "../fileName";
import { IS_MAC } from "../platform";
import { useResizableModal } from "../useResizableModal";
import { ConfirmDialog } from "./ConfirmDialog";
import { Markdown } from "./MarkdownLite";

/** Markdown as it reads, or any file as the text it is. */
export type FileView = "page" | "editor";

/** A resized modal never goes below this; the CSS caps handle the top end. */
const MINIMUM = { width: 360, height: 240 };

const SAVE_KEYS = IS_MAC ? "⌘S" : "Ctrl+S";

interface Props {
  file: OpenedFile;
  startAs: FileView;
  editFile: EditFile;
  /** Hands the same file to the OS; resolves with why it could not. */
  onOpenOutside: () => Promise<string | null>;
  onSaved: () => void;
  onClose: () => void;
}

/**
 * UI — one of the project's files, to read or to change (ADR-0034).
 *
 * A text box and no more: for the small change you would otherwise leave
 * the app for, or ask an agent to make. Markdown opens as a page, with the
 * text behind it one click away. The default app stays one click away too.
 *
 * Nothing here is lost without asking: not the changes when the window
 * closes, and not what somebody else wrote in the file in the meantime.
 */
export function FileModal({
  file,
  startAs,
  editFile,
  onOpenOutside,
  onSaved,
  onClose,
}: Props) {
  const [saved, setSaved] = useState(file);
  const [text, setText] = useState(file.text);
  const [view, setView] = useState(startAs);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [changedOnDisk, setChangedOnDisk] = useState(false);
  const [askingToClose, setAskingToClose] = useState(false);
  const { ref, size, startResize, resetSize } = useResizableModal(MINIMUM, "center");
  const { path } = file;
  const unsaved = text !== saved.text;

  useEffect(() => {
    editFile.noteUnsaved(unsaved ? path : undefined);
    return () => editFile.noteUnsaved(undefined);
  }, [editFile, unsaved, path]);

  const write = async (
    how: (file: OpenedFile, text: string) => Promise<SaveFileResult>,
  ) => {
    if (saving) return;
    setSaving(true);
    setProblem(null);
    const result = await how(saved, text);
    setSaving(false);
    setChangedOnDisk(result.kind === "changedOnDisk");
    if (result.kind === "failed") setProblem(result.message);
    if (result.kind !== "saved") return;
    setSaved(result.file);
    onSaved();
  };
  const save = () => write((of, now) => editFile.save(of, now));
  const saveOver = () => write((of, now) => editFile.overwrite(of, now));

  const takeTheirs = async () => {
    const result = await editFile.open(saved);
    if (result.kind === "opened") {
      setSaved(result.file);
      setText(result.file.text);
      setChangedOnDisk(false);
      setProblem(null);
    } else
      setProblem(
        result.kind === "failed" ? result.message : `${path} isn't text any more.`,
      );
  };

  const requestClose = () => (unsaved ? setAskingToClose(true) : onClose());
  const stay = useCallback(() => {
    setAskingToClose(false);
    // The question took the keyboard; the text is what it was asked about.
    ref.current?.querySelector("textarea")?.focus();
  }, [ref]);

  // Wherever the keyboard is in the window: reading a page has no field.
  const onKeyDown = useRef<(e: KeyboardEvent) => void>(() => undefined);
  onKeyDown.current = (e) => {
    // Escape also ends a half-composed letter, and then means only that.
    if (e.isComposing) return;
    // Escape is for the question on top, when there is one.
    const dialogs = document.querySelectorAll("[role='dialog']");
    if (dialogs[dialogs.length - 1] !== ref.current) return;
    if (e.key === "Escape") requestClose();
    if (e.key.toLowerCase() !== "s" || e.altKey || !(IS_MAC ? e.metaKey : e.ctrlKey))
      return;
    e.preventDefault();
    if (unsaved) void save();
  };
  useEffect(() => {
    const listener = (e: KeyboardEvent) => onKeyDown.current(e);
    document.addEventListener("keydown", listener);
    return () => document.removeEventListener("keydown", listener);
  }, []);

  return (
    <>
      <div className="modal-overlay modal-overlay--center" onMouseDown={requestClose}>
        <div
          ref={ref}
          className="file-modal"
          role="dialog"
          aria-modal="true"
          aria-label={path}
          style={size ?? undefined}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <header className="file-modal__header">
            <span className="file-modal__name">{fileName(path)}</span>
            <span className="file-modal__path">{path}</span>
            {unsaved && <span className="file-modal__unsaved">Not saved</span>}
            {(unsaved || view === "editor") && (
              <button
                type="button"
                className="file-modal__save"
                disabled={!unsaved || saving}
                title={`Save (${SAVE_KEYS})`}
                onClick={() => void save()}
              >
                Save
              </button>
            )}
            {opensIn(fileName(path)) === "page" && (
              <button
                type="button"
                className="icon-button"
                aria-label={view === "page" ? "Edit" : "Show as a page"}
                title={view === "page" ? "Edit" : "Show as a page"}
                onClick={() => setView(view === "page" ? "editor" : "page")}
              >
                {view === "page" ? <PencilSimple /> : <Eye />}
              </button>
            )}
            <button
              type="button"
              className="icon-button"
              aria-label="Open in the default app"
              title="Open in the default app"
              onClick={() => void onOpenOutside().then(setProblem)}
            >
              <ArrowSquareOut />
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label="Close file"
              title="Close (Escape)"
              onClick={requestClose}
            >
              <X />
            </button>
          </header>

          {changedOnDisk && (
            <div className="file-modal__notice" role="alert">
              <span>
                This file has changed on disk since you opened it, so nothing was saved.
              </span>
              <button type="button" onClick={() => void takeTheirs()}>
                Drop my changes
              </button>
              <button type="button" onClick={() => void saveOver()}>
                Save mine over it
              </button>
            </div>
          )}
          {problem && (
            <div className="file-modal__notice file-modal__notice--error" role="alert">
              {problem}
            </div>
          )}

          {view === "editor" ? (
            <TextBox path={path} text={text} onChange={setText} />
          ) : (
            <div className="file-modal__page">
              {text.trim() === "" ? (
                <p className="file-modal__empty">This file is empty.</p>
              ) : (
                <Markdown text={text} />
              )}
            </div>
          )}
          {/* biome-ignore lint/a11y/noStaticElementInteractions: a pointer-only affordance; the modal is fully usable at its default size */}
          <div
            className="file-modal__resize"
            title="Drag to resize · double-click to reset"
            onPointerDown={startResize}
            onDoubleClick={resetSize}
          />
        </div>
      </div>
      {/* Beside the window and not in it: a click next to the question would
          reach the window's own overlay, and ask it again. */}
      {askingToClose && (
        <ConfirmDialog
          title={`${fileName(path)} isn't saved`}
          message="Closing it now loses what you changed."
          confirmLabel="Close without saving"
          onCancel={stay}
          onConfirm={onClose}
        />
      )}
    </>
  );
}

/** The text itself. Tab indents, the way the file already does, and Enter
 *  keeps the line's indent; Shift+Tab is still the way out of the box. */
function TextBox({
  path,
  text,
  onChange,
}: {
  path: string;
  text: string;
  onChange: (text: string) => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    field.current?.focus();
    // At the top, where one starts to read, and not at the end.
    field.current?.setSelectionRange(0, 0);
  }, []);

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || e.nativeEvent.isComposing)
      return;
    if (e.key !== "Tab" && e.key !== "Enter") return;
    e.preventDefault();
    const typed =
      e.key === "Tab"
        ? indentUnit(text)
        : `\n${indentAt(text, e.currentTarget.selectionStart)}`;
    // Deprecated and without a successor: the only way in that undo knows of.
    document.execCommand("insertText", false, typed);
  };

  return (
    <textarea
      ref={field}
      className="file-modal__text"
      value={text}
      aria-label={path}
      wrap="off"
      spellCheck={false}
      autoCapitalize="off"
      autoCorrect="off"
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={onKeyDown}
    />
  );
}
