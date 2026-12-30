import { Component, type ReactNode } from "react";

interface Props {
  /** What is inside, as the sentence says it: "This message". */
  readonly what: string;
  /** What is drawn. Something else in its place is given its own chance. */
  readonly subject?: unknown;
  readonly children: ReactNode;
}

interface State {
  readonly failure: unknown;
}

/**
 * UI — keeps an error while drawing one thing from taking the window with
 * it: React removes everything up to the nearest one of these. What the
 * tabs hold is in the store, out of reach of it, so drawing again is safe.
 *
 * A class because React offers this to nothing else.
 */
export class DisplayGuard extends Component<Props, State> {
  state: State = { failure: undefined };

  static getDerivedStateFromError(failure: unknown): State {
    return { failure: failure ?? new Error("Unknown") };
  }

  componentDidUpdate(before: Props): void {
    if (this.state.failure && before.subject !== this.props.subject) this.retry();
  }

  private readonly retry = () => this.setState({ failure: undefined });

  private readonly copy = () => {
    const { failure } = this.state;
    const details = failure instanceof Error ? (failure.stack ?? "") : "";
    void navigator.clipboard.writeText(`${failure}\n${details}`);
  };

  render(): ReactNode {
    if (!this.state.failure) return this.props.children;
    return (
      <div className="display-guard" role="alert">
        <p>{this.props.what} could not be shown. Nothing is lost, and agents keep on.</p>
        <button type="button" onClick={this.retry}>
          Try again
        </button>
        <button type="button" onClick={this.copy}>
          Copy details
        </button>
      </div>
    );
  }
}
