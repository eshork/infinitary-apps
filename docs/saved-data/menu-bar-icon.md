# The menu bar icon

Show in menu bar (`docs/architecture.md`, "Desktop platform facts") is saved in a settings row of its own,
`menu-bar`,
holding `{ showInMenuBar }` (`SettingsStore.getShowInMenuBar`, its one writer `setShowInMenuBar`).
No row, or a row this build cannot read, reads as off, as presence decision D-17 keeps the tray off by default.
An older build never reads the row, so it shows no menu bar icon, and leaves the row as it was.
No migration adds it, and the format revision stays at 1.
