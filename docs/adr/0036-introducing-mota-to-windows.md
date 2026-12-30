# ADR-0036 — Notifications on Windows: an introduction, and a click

- Status: accepted
- Date: 2026-12-30
- Relates to: ADR-0010 (the app badge), ADR-0032 (notifications on the phone)

## Context

Windows shows a notification only for an app it knows, by an id. For any other
it shows nothing and reports nothing, so an agent could wait for an answer
without anybody being told.

Both of our installers, `.exe` and `.msi`, put that id on the Start menu
shortcut. A copy of `mota-editor.exe` alone has no shortcut, and was silent.

Clicking a notification did nothing either. macOS brings the app to the front by
itself. Windows tells the program, and the notification plugin drops it.

## Decision

**Mota writes its id, name and icon to the registry each time it starts on
Windows**, under `HKCU\Software\Classes\AppUserModelId`. That part belongs to
the user, so it takes no administrator. Firefox does the same for its portable
version, and the library underneath our notification plugin has it as its
example for an app without an installer.

It is written with `reg`, which is part of Windows, through
`runner::os_command`. A registry library would be a dependency for two values.
The icon has to be a file, so a copy goes next to Mota's settings. It happens in
the background, and a failure is logged.

**On Windows the notification is shown with `tauri-winrt-notification`
directly**, and a click on it brings Mota to the front. That is the library the
plugin uses itself, so nothing is added to what gets built. It is a dependency
on Windows alone. Other systems keep the plugin.

**GitHub compiles and tests the Windows side after every push**
(`.github/workflows/windows.yml`), because nobody who works on Mota does so on
Windows. One of the tests shows a notification and then asks Windows whether it
did. Each run also has an installer to download.

## Consequences

- An installed Mota registers itself too, though it has no need. Finding out how
  it was installed would take more code than writing two values again.
- Uninstalling leaves the two values and the icon behind.
- A click brings back a Mota that is running. After it was closed, clicking an
  old notification does nothing.
- No test clicks on a notification.
