/** All there is to say. The words are the adapter's, and fixed: they pass a
 *  server that is not the user's (ADR-0032). */
export type PhoneAlert = "waiting" | "finished" | "failed" | "test";

/** Port — reaching a phone whose app is closed, and knowing when not to. */
export interface PhoneAlertPort {
  /** Whoever knows the channel hears it. Rejects with a sentence for the user. */
  send(channel: string, alert: PhoneAlert): Promise<void>;
  /** When the user last touched this window, as `Date.now()`. 0 for never. */
  lastInputAt(): number;
}
