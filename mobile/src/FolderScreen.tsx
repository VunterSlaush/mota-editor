import { ArrowUp, File, Folder, FolderPlus } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import type { RemoteFolder } from "../../src/core/entities/remote";
import { fileName } from "../../src/ui/fileName";
import { Confirm } from "./Confirm";
import type { Followed } from "./fleet";
import { NewFolder } from "./NewFolder";
import { TooOld } from "./TooOld";

/** By then something holds it up, and a Mac asks its user the first time. */
const SLOW_MS = 4_000;

interface Props {
  readonly followed: Followed;
  readonly onBack: () => void;
}

/** Looks through a computer's folders, to open one in a new tab. */
export function FolderScreen({ followed: { follower, now }, onBack }: Props) {
  const { library } = follower;
  // Null is where the computer would begin.
  const [path, setPath] = useState<string | null>(null);
  const [folder, setFolder] = useState<RemoteFolder | null>(null);
  const [problem, setProblem] = useState("");
  const [isSlow, setIsSlow] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  // There is nothing in it yet that could be anyone else's.
  const [created, setCreated] = useState<string | null>(null);
  const [isAsking, setIsAsking] = useState(false);
  useEffect(() => {
    let isWanted = true;
    setFolder(null);
    setProblem("");
    setIsSlow(false);
    setIsAsking(false);
    library.folder(path).then(
      (found) => isWanted && setFolder(found),
      (why: Error) => isWanted && setProblem(why.message),
    );
    const timer = setTimeout(() => setIsSlow(true), SLOW_MS);
    return () => {
      isWanted = false;
      clearTimeout(timer);
    };
  }, [library, path]);

  const asked = now.sent.find(({ command }) => command.type === "openProject");
  const refused = asked?.refused;
  const at = folder?.path ?? path ?? "";
  const { computer } = now.link;
  const name = fileName(at) || computer;
  const create = async (called: string) => {
    const made = await library.createFolder(at, called);
    setCreated(made);
    setPath(made);
    setIsCreating(false);
  };
  const mustAsk = folder?.trusted === false && at !== created;
  const open = () => {
    if (asked) follower.refusalRead(asked.command.id);
    follower.ask({ type: "openProject", path: at, trusted: true });
    setIsAsking(false);
  };
  return (
    <main className="viewer">
      <header>
        <button type="button" className="back" aria-label="Back" onClick={onBack}>
          ‹
        </button>
        <div className="who">
          <strong>{name}</strong>
          <small className="path">{at}</small>
        </div>
        <button
          type="button"
          className="round quiet"
          aria-label="New folder"
          aria-expanded={isCreating}
          disabled={!folder || !at}
          onClick={() => setIsCreating(!isCreating)}
        >
          <FolderPlus size={24} />
        </button>
      </header>
      {isCreating &&
        (now.accepts.includes("createFolder") ? (
          <NewFolder
            within={name}
            create={create}
            onCancel={() => setIsCreating(false)}
          />
        ) : (
          <TooOld
            computer={computer}
            to="create folders from here"
            onRead={() => setIsCreating(false)}
          />
        ))}
      <div className="tabs">
        {folder?.parent !== undefined && (
          <Row
            icon={<ArrowUp />}
            name={fileName(folder.parent) || computer}
            onOpen={() => setPath(folder.parent ?? null)}
          />
        )}
        {folder?.folders.map((sub) => (
          <Row
            key={sub.path}
            icon={<Folder />}
            name={sub.name}
            onOpen={() => setPath(sub.path)}
          />
        ))}
        {folder?.files.map((name) => (
          <p key={name} className="folder-file">
            <File />
            {name}
          </p>
        ))}
        {folder?.folders.length === 0 && folder.files.length === 0 && (
          <p className="note">This folder is empty.</p>
        )}
        {!folder && !problem && <p className="note">Looking…</p>}
        {!folder && !problem && isSlow && (
          <p className="note">
            Your computer may be asking whether Mota may look in this folder.
          </p>
        )}
        {problem && (
          <>
            <p className="note">{problem}</p>
            <button type="button" onClick={() => setPath(null)}>
              Back to the start
            </button>
          </>
        )}
      </div>
      {folder && at && (
        <footer className="open-folder">
          {refused && <p className="note">{refused}</p>}
          {isAsking ? (
            <Confirm
              question={`Do you trust “${name}”? Its agent starts as soon as it is open, and settings inside a folder can run programs on your computer.`}
              yes="Trust and open"
              look="primary"
              onCancel={() => setIsAsking(false)}
              onYes={open}
            />
          ) : (
            <button
              type="button"
              className="primary"
              disabled={Boolean(asked) && !refused}
              onClick={mustAsk ? () => setIsAsking(true) : open}
            >
              Open “{name}” in a new tab
            </button>
          )}
        </footer>
      )}
    </main>
  );
}

interface RowProps {
  readonly icon: JSX.Element;
  readonly name: string;
  readonly onOpen: () => void;
}

function Row({ icon, name, onOpen }: RowProps) {
  return (
    <button type="button" className="tab" onClick={onOpen}>
      {icon}
      <span className="tab__text">
        <strong>{name}</strong>
      </span>
      <span className="tab__open" aria-hidden="true">
        ›
      </span>
    </button>
  );
}
