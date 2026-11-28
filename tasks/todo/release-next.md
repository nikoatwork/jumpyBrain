# Changes

- The local search engine moves to QMD 2.9.0, clearing the known security advisories in its dependencies. Rerun the installer to switch: your search index is upgraded in place without re-indexing, and until then the old engine keeps working and `jumpybrain doctor` reports it as outdated.
