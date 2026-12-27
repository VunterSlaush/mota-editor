/** Entities layer — a phone that has been let in once, and may come back. */
export interface PairedPhone {
  /** The key it proves on every connection. */
  readonly id: string;
  /** Its own word for itself, which proves nothing. */
  readonly name: string;
}
