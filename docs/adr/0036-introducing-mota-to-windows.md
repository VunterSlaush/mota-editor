# ADR-0036 — Introducing Mota to Windows, for its notifications

- Status: accepted
- Date: 2026-12-29
- Relates to: ADR-0010 (the app badge), ADR-0032 (notifications on the phone)

## Context

Windows shows a notification only for an app it knows, by an id. For any other
it shows nothing and reports nothing, so an agent could wait for an answer
without anybody being told.

Both of our installers, `.exe` and `.msi`, put that id on the Start menu
shortcut. A copy of `mota-editor.exe` alone has no shortcut, and was silent.

## Decision

**Mota writes its id, name and icon to the registry each time it starts on
Windows**, under `HKCU\Software\Classes\AppUserModelId`. That part belongs to
the user, so it takes no administrator. Firefox does the same for its portable
version, and the library underneath our notification plugin has it as its
example for an app without an installer.

It is written with `reg`, which is part of Windows, through
`runner::os_command`. A registry library would be a dependency for two values.
The icon has to be a file, so a copy goes next to Mota's settings.

It happens in the background, and a failure is logged. The dot on the taskbar
(ADR-0010) does not depend on it.

## Consequences

- An installed Mota does it too, though it has no need. Finding out how it was
  installed would take more code than writing two values again.
- Uninstalling leaves the two values and the icon behind.
- Started from `target\debug` or `target\release`, a notification says it is
  from Windows PowerShell. The plugin decides that, for a build that is being
  worked on.
- Clicking a notification on Windows does not bring Mota to the front yet. The
  plugin does not pass the click on.
