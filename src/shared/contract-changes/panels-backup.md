# The panels backup

Adds the requests `inf:backup:view`, `inf:backup:installs`, `inf:backup:repositories`, `inf:backup:attach`, `inf:backup:retry`, `inf:backup:stop` and `inf:backup:restore`, which a window or a paired view sends to the first mate's computer to read or change the backup of the panels workspace.
`inf:backup:view` answers the attached repository, the last backup, why it stopped and whether a push is running; `inf:backup:repositories` lists the repositories the app's GitHub sign-in can push to; `inf:backup:installs` lists the other installs a repository holds that have panels, leaving this install's own branch out; `inf:backup:attach` starts the backup and `inf:backup:restore` copies picked panels into the workspace; `inf:backup:retry` pushes once more and `inf:backup:stop` ends the backup.
An older home answers none of them.
An answer's `asks` is `public` when the repository is public or its privacy cannot be told, and `grants` when a restore names what each picked panel asks for first; `inf:backup:restore` takes `confirmed` to go ahead after that question.
