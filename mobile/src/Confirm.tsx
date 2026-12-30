interface Props {
  readonly question: string;
  readonly yes: string;
  readonly look: "primary" | "danger";
  readonly onCancel: () => void;
  readonly onYes: () => void;
}

/** For what cannot be undone from here, or needs a second look. */
export function Confirm({ question, yes, look, onCancel, onYes }: Props) {
  return (
    <div className="card">
      <p>{question}</p>
      <div className="choices">
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className={look} onClick={onYes}>
          {yes}
        </button>
      </div>
    </div>
  );
}
