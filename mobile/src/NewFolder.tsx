import { type FormEvent, useState } from "react";

interface Props {
  /** The name of the folder it will be in. */
  readonly within: string;
  /** Rejects with a sentence for the user. */
  readonly create: (name: string) => Promise<void>;
  readonly onCancel: () => void;
}

export function NewFolder({ within, create, onCancel }: Props) {
  const [name, setName] = useState("");
  const [problem, setProblem] = useState("");
  const [isCreating, setIsCreating] = useState(false);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setProblem("");
    setIsCreating(true);
    create(name.trim()).catch((why: Error) => {
      setProblem(why.message);
      setIsCreating(false);
    });
  };
  return (
    <form className="card" onSubmit={submit}>
      <p>New folder in “{within}”</p>
      <input
        aria-label="Name of the new folder"
        placeholder="Name"
        value={name}
        onChange={(event) => setName(event.target.value)}
        autoCapitalize="none"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="done"
        // biome-ignore lint/a11y/noAutofocus: it was asked for by the tap before
        autoFocus
      />
      {problem && <p className="card__warning">{problem}</p>}
      <div className="choices">
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="submit"
          className="primary"
          disabled={isCreating || name.trim() === ""}
        >
          {isCreating ? "Creating…" : "Create"}
        </button>
      </div>
    </form>
  );
}
