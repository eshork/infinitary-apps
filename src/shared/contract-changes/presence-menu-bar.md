The presence answer of `inf:presence:get` and `inf:presence:set` gains an optional `showInMenuBar`: whether a Mac shows Infinitary's icon in its menu bar.
`inf:presence:set` without it keeps the saved choice, so an older window's set changes nothing about the menu bar.
A new push, `inf:presence:menu-bar`, tells the window opened beside a command's first mate the choice after every change, as `inf:presence:dock` tells it Show in Dock.
An older home sends no `showInMenuBar` and no such push, so a newer window reads the icon as off.
An older window ignores the field and the push, and shows no menu bar icon.
The panel action list, the closed set `inf:plugins:app-panels` and `inf:plugins:personal` read, gains `show-in-menu-bar`, whose value is `{ enabled }`; a home without the change refuses the name, so a panel naming it there changes nothing.
