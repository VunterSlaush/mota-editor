# ADR-0032 — Notifications on the phone, through ntfy

- Status: accepted
- Date: 2026-12-29
- Relates to: ADR-0029 (remote control from a phone)

## Context

A phone puts an app to sleep seconds after it leaves the screen, and the link
of ADR-0029 with it. So the user finds out that an agent waits for an answer by
opening the app to look.

Only the makers of the phone can wake it. Apple lets an app of ours do that
with a paid developer account ($99 a year), which its one user does not have.
ntfy is a free app that has done this part: whatever is sent to a channel on
its server shows up on the phones that listen to it. It needs no account.

## Decision

**Mota sends its alerts to a channel on ntfy.sh**, if the user turns it on.
The user installs ntfy next to Mota Remote and pastes the channel into it.

**It says one of three sentences, and nothing else**: an agent is waiting,
finished, or stopped because something went wrong. The server is not the
user's, keeps messages for hours, and the channel's name is all that protects
them. No project, no tab, no computer, no text. That is not a rule to
remember: the sentences are in `src-tauri/src/phone_alerts.rs`, and the command
that sends takes a choice between them, not a text.

**The channel's name cannot be guessed.** It has 122 random bits, is made on
the computer, and reaches the phone over the encrypted link. Turning alerts
off and on again makes a new one, for when a name got out.

**An alert waits for 15 seconds, and is dropped if it was seen meanwhile.**
Seen means that somebody touched Mota's window, or that a phone has that chat or
the list of tabs on screen. It also has to be still true by then. What was
looked at *before* does not count: a window in front of an empty chair is in
front of an empty chair.

**The phone says what is on its screen, and when it is put away.** This is one
optional field, `looking`, in the message that says which chat is open. A
computer that follows another leaves it out, because it can be on with nobody
there, and so never holds an alert back.

**It is set up on the phone**, where the other app is. This is the one setting a
phone may change, and all it decides is whether the phone is told.

## How it is put together

| Part | Where | What it decides |
|---|---|---|
| When to alert | `usecases/phoneAlerts.ts` | What is news, and whether it was seen |
| What the phone shows | `usecases/remoteControl.ts` | `looksAt`, for each phone |
| What is said, and to whom | `src-tauri/src/phone_alerts.rs` | The sentences, and ntfy's address |
| Setting it up | `mobile/src/AlertsScreen.tsx` | Install, paste, try |

It is sent with `curl`, which macOS and Windows bring along. Sending it from the
window would mean that its content security policy lets data out to a server,
and an HTTP client in Rust is a dependency for one request. The message goes in
over stdin, because other programs can read arguments.

A tap opens `mota-remote://`, an address that only opens the phone app. It
does not carry the tab.

## Consequences

- No new dependency, but a service that is not ours. It is free, promises
  nothing, and allows 250 messages a day for one internet address.
- An alert that does not get out is lost, without a word. "Send a test" says
  what is wrong.
- Somebody at the computer who works in another app is alerted too. Mota does
  not know that they are there.
- Two computers are two channels in ntfy.
- An agent that is stopped by the user is not reported.
- Still to be tried on an iPhone: that the app gets to say it was put away
  before the system freezes it. If it does not, the computer believes for up to
  half a minute that the chat is on screen, and an alert in that time is lost.

## Alternatives considered

- **Apple's and Google's own notifications.** They would come from Mota Remote
  itself, could say more, and could open the right chat. It takes the paid
  account, and a server of ours that holds the key, or the key on every
  computer. Worth it if alerts turn out to be used.
- **The project's name in the alert**, as a choice. It is what one wants to
  know. Left out until somebody misses it, since it cannot be taken back.
- **A server of ntfy's kind of our own.** Keeps messages private, but on an
  iPhone it still goes through ntfy.sh to wake the phone.
