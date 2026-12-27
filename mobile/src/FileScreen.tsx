import { type ReactNode, useEffect, useMemo, useState } from "react";
import { documentKind, mimeType } from "../../src/core/entities/document";
import { fileName, parentDir } from "../../src/ui/fileName";
import { bytesOf, type Library } from "./library";
import { PageFrame } from "./PageFrame";
import { Words } from "./Words";

/** More than anyone reads here, and as much as is shown without a wait. */
const LONGEST_TEXT = 200_000;

interface Props {
  readonly path: string;
  readonly tabId: string;
  readonly library: Library;
  readonly onOpenFile: (path: string) => void;
  readonly onBack: () => void;
}

/** One of the computer's files, over the chat. */
export function FileScreen({ path, tabId, library, onOpenFile, onBack }: Props) {
  const [data, setData] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  useEffect(() => {
    library.open(tabId, path).then(setData, (why: Error) => setRefused(why.message));
  }, [library, tabId, path]);
  const file = useMemo(() => (data === null ? null : fileFrom(path, data)), [path, data]);

  return (
    <main className="viewer">
      <header>
        <button type="button" className="back" aria-label="Back" onClick={onBack}>
          ‹
        </button>
        <div className="who">
          <strong>{fileName(path)}</strong>
          <small className="link-line">{parentDir(path)}</small>
        </div>
        {file && canShare(file) && (
          <button type="button" onClick={() => share(file)}>
            Share
          </button>
        )}
      </header>
      {refused && <p className="note note--alone">{refused}</p>}
      {!refused && !file && (
        <p className="note note--alone">Getting it from your computer…</p>
      )}
      {file && data !== null && (
        <Content
          file={file}
          path={path}
          data={data}
          tabId={tabId}
          library={library}
          onOpenFile={onOpenFile}
        />
      )}
    </main>
  );
}

interface ContentProps extends Omit<Props, "onBack"> {
  readonly file: File;
  /** The same as `file`, in base64. */
  readonly data: string;
}

function Content(props: ContentProps): ReactNode {
  const { path, data } = props;
  switch (documentKind(path)) {
    case "page":
      return <Page {...props} />;
    case "picture":
      return (
        <div className="picture">
          <img src={`data:${mimeType(path)};base64,${data}`} alt={fileName(path)} />
        </div>
      );
    case "other":
      return <ForAnotherApp file={props.file} />;
    default:
      return <Text {...props} />;
  }
}

function Page({ path, tabId, library, data, file }: ContentProps) {
  const [address, setAddress] = useState<string | null>();
  useEffect(() => {
    void library.showPage(tabId, path, data).then(setAddress);
  }, [library, tabId, path, data]);
  if (address === null) return <ForAnotherApp file={file} />;
  return address && <PageFrame address={address} name={fileName(path)} />;
}

function Text({ file, path, data, onOpenFile }: ContentProps) {
  const text = useMemo(() => new TextDecoder().decode(bytesOf(data)), [data]);
  if (text.includes("\0")) return <ForAnotherApp file={file} />;
  const shown = text.slice(0, LONGEST_TEXT);
  return (
    <div className="reading">
      {documentKind(path) === "markdown" ? (
        <Words text={shown} from={path} onOpenFile={onOpenFile} />
      ) : (
        <pre>{shown}</pre>
      )}
      {shown !== text && <p className="note">The rest is on your computer.</p>}
    </div>
  );
}

function ForAnotherApp({ file }: { file: File }) {
  return (
    <div className="note--alone">
      <p className="note">This kind of file opens in another app.</p>
      {canShare(file) && (
        <button type="button" className="primary" onClick={() => share(file)}>
          Open in…
        </button>
      )}
    </div>
  );
}

function fileFrom(path: string, data: string): File {
  const [type] = mimeType(path).split(";");
  return new File([bytesOf(data)], fileName(path), { type });
}

/** Not every phone's web view has the system's share sheet. */
const canShare = (file: File) => navigator.canShare?.({ files: [file] }) ?? false;

const share = (file: File) =>
  // Closing the sheet counts as a failure.
  void navigator.share({ files: [file] }).catch(() => undefined);
