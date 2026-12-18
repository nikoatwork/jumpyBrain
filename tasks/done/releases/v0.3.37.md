# Changes

- Editing a note with `jumpybrain update` and only its text (for example `show --json` `.body`) no longer removes its title, tags or other metadata, and no update can remove a title by leaving it out. This is how agent edits left pages without a name.
- `remember` without `--title` now titles the memory from its first heading or first words (never merging it into another page) and warns; agents are told to always pass `--title`.
- `jumpybrain process --mode ensure-titles` lists documents without a title and the title each would get; `--apply` writes them.
- `jumpybrain backend stop` now stays stopped: a backend that was still starting in the background can no longer take over the brain right after the stop.
