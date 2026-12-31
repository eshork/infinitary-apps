# The panels backup

Adds the requests `inf:backup:view`, `inf:backup:installs`, `inf:backup:repositories`, `inf:backup:attach`, `inf:backup:retry`, `inf:backup:stop` and `inf:backup:restore`, which a window or a paired view sends to the first mate's computer to read or change the backup of the panels workspace.
`inf:backup:view` answers the attached repository, the last backup, why it stopped and whether a push is running; `inf:backup:repositories` lists the repositories the app's GitHub sign-in can push to; `inf:backup:installs` lists the other installs a repository holds that have panels, leaving this install's own branch out; `inf:backup:attach` and `inf:backup:restore` are the captain's own clicks.
An older home answers none of them, so a window on a newer build shows no Backup row against it.
