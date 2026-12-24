# Canopy

## Commits and pull requests

Pull requests are squash merged, so the pull request title becomes the commit on `main`. Write every title as a conventional commit: `type(scope): subject`, such as `fix(terminal): keep scrollback after a reset`. Write the commits inside a pull request the same way.

- **Types:** `build`, `chore`, `ci`, `docs`, `feat`, `fix`, `perf`, `refactor`, `revert`, `style`, `test`. The scope is optional and lowercase.
- **The type chooses the next version.** `feat` raises the minor version and `fix` raises the patch version. A `!` before the colon, as in `feat(session)!: read only the new workspace file`, raises the major version. Every other type releases nothing.
- **Choose the type by what a person who uses Canopy gets.** A change they can see or use is `feat`. A repair to something that was wrong for them is `fix`, even when most of the diff is a refactor. Use `!` when an update loses or stops reading their saved work or settings, or removes something they use.
- The **Pull request title** check fails any other title.

## Read when needed

- [Releasing](DEVELOPMENT.md#releasing): before you change the release workflow, the version, or how a release is cut.
