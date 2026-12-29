interface Props {
  readonly computer: string;
  /** What it cannot do yet, after "too old to". */
  readonly to: string;
  readonly onRead: () => void;
}

/** Said when it is tapped, so that nobody has to look for a missing button. */
export function TooOld({ computer, to, onRead }: Props) {
  return (
    <div className="card">
      <p>
        The Mota on {computer} is too old to {to} from here. Update it first.
      </p>
      <button type="button" onClick={onRead}>
        OK
      </button>
    </div>
  );
}
