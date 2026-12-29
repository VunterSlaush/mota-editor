# ADR-0030 — Files, and pages an agent made, open on the phone

- Status: accepted
- Date: 2026-12-27
- Relates to: ADR-0029 (remote control from a phone), ADR-0019 (markdown opens
  in the app, everything else leaves)

## Context

An agent asked for slides or a report writes a file and says where it is. At
the desk that is enough: a click opens it. On a phone the file is on another
computer, and there is nothing to click.

ADR-0019 sends every file but markdown to the system, because the system has
an app for it. A phone cannot do that with a page: iPhone has no app that runs
an HTML file with its scripts. So the phone app has to show it, and the page
was written by an agent, which may have read something that told it what to
write. The phone app can approve an agent's work. A page must not be able to.

## Decision

**The phone shows what it can, and hands on the rest.** Pages, markdown,
pictures and text open in the app. Everything else, such as a PDF or
PowerPoint, goes to the system's share sheet, from where another app opens it.
`src/core/entities/document.ts` decides which is which.

**The phone asks, the computer decides.** Two questions join the list of what
a phone may say: `open` one file, and `find` files by name. They change nothing,
so unlike commands they are asked again as often as the link breaks and no
answer is kept. A phone can open:

- what is in the tab's project, through the same `confine_to_project` as
  everything else that names a file from outside;
- a file elsewhere, only when the agent itself wrote or named it in that chat:
  slides on the desktop, a page in a temp folder.

ADR-0019 kept the window from having a command that reads any file. That
stands for the project window: `remote_read_file` is for the answer above, and
the 10 MB limit is that of files going the other way.

**A page runs in a sandboxed frame, at an address of its own.** The address is
`page://`, a protocol the phone app registers. A page shown from the app's own
address, or from inside it, would get the app's rules, which allow no script
but ours. What the page asks for next to it, its styles and pictures, is asked
of the computer in turn. Between the page and the rest are:

| What | Keeps the page from |
|---|---|
| `sandbox` without `allow-same-origin` | the app's window, its storage, and leaving the frame |
| Tauri's key, which only the main window is given | the app's commands |
| The page's own content security policy | the app's addresses |
| Only the kinds of file pages are made of | `.env` files, keys, anything unknown |
| No permission to read what it shows, but for fonts | sending the project's files somewhere |

A page may load from the web, because many use a library or a font from there.

**What the app adds to a page is one script, before its own.** It reports how
wide the page wants to be, so that one made for a computer is shrunk to the
screen as a phone's browser would. It says when the page listens to the
keyboard, as slides do, and the app then shows a previous and a next button.
And it stands in for `localStorage`, which throws in a sandbox. What comes back
from the page is not trusted: a link it says was tapped is shown to the user
before it opens.

**Three ways in.** A button under the steps in which the agent wrote the file,
the file's name in what the agent says, and a search of the project.

**A phone can look through all folders, and open any of them as a tab.** It
begins where the projects are and sees names, not contents, and nothing
hidden. A tab it opens gets the user's defaults, as one opened on the computer
does. This is wider than the rule for files, and on purpose: a project is
anywhere, and the folder dialog of the computer is no use to somebody who is
not there. It gives a paired phone nothing new, because an agent it can prompt
could list and read the same. The rule for files keeps a mistake small; what
keeps a stranger out is pairing.

**It can create a folder there too**, for a project that does not exist yet.
One empty folder with a plain name, in the folder it is looking at. It cannot
replace, rename or delete anything, and a name that is a path is refused. This
is a command and not a question, so one asked for again after a break is not
created twice.

## Consequences

- No new dependency. The desktop's markdown renderer is used as it is.
- A page whose script is a module in a file of its own does not run, nor does
  one that fetches a data file next to it. Neither works from a file on a
  computer, so agents rarely write them that way. A site that needs its server
  is not shown either.
- A page can send what is in itself to the web, as it could in any browser,
  and that includes what a script of the project gives away when it runs.
- That only the main window gets Tauri's key was checked on Apple's WebKit,
  with a page that tried to get out. Android and Windows build it differently
  and give pages the key too, so there a page is handed to another app and not
  shown (ADR-0031).
- "Save Image" in the share sheet closes an app that has not said why it wants
  to, hence the line in `Info.ios.plist`.
- A Mac asks its user before an app looks in Documents, Downloads, the desktop
  or another disk for the first time. Until somebody answers at the computer
  the phone waits, and says what it may be waiting for.
- Files are fetched whole, each time. Fine for documents; a video is not.

## Alternatives considered

- **Serve the project over HTTP through the link**, and point the phone's
  browser at it. Pages would work as they do on a computer, but it needs a web
  server on the phone or a public address, and shows far more than was asked.
- **Turn pages into a picture or a PDF on the computer.** Safe and always the
  right size, but slides that move, and anything to press, are lost, and the
  app would have to run the page there.
- **Apple's own document preview** inside the app, for PDF and PowerPoint.
  Better than the share sheet, but native code for one platform. Worth it if
  those turn out to be what people open.
