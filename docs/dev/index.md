# pi-studio Developer Documentation

Documentation for people (and LLM agents) working on the pi-studio codebase. If you are a **user** of pi-studio, see the [User Manual](../manual/en/index.md) instead; for a project overview, see the [README](../../README.md).

> Language note: this index, [contributing.md](contributing.md) and [test-constraints.md](test-constraints.md) are in English. All other documents in this directory are currently **Japanese only**. test-constraints.md is English because it is read alongside the test names and assertion messages it describes, which are English.

> Internal records: a reference such as 「保守者の内部記録」 (the maintainer's internal record) names a design, investigation, check or task record that the maintainer keeps outside this repository. The document that cites it states the facts a reader needs; the reference only tells the maintainer where the longer record is.

## Documents

### Start here

| Document                           | Contents                                                                                                                                                                                                |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [architecture.md](architecture.md) | Project structure, build system (rolldown/VSIX/vendor copying), SDK integration patterns, postMessage protocol, security design principles, and the major gotchas around bundling and session lifecycle |
| [contributing.md](contributing.md) | Git workflow, commit conventions, versioning/release flow, and the documentation update rules (which file to update when)                                                                               |

### Implementation guides

| Document                                             | Contents                                                                                                                                                                           |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [extending.md](extending.md)                         | How to add slash commands, settings, and extensions; the three extension load forms; extension correctness rules; Extension UI compatibility layer (stub TUI, overlays, renderers) |
| [tool-template.md](tool-template.md)                 | Copy-paste template for adding a tool in TypeScript: `ToolDefinition` contract, wiring, acceptance checklist                                                                       |
| [ui-guide.md](ui-guide.md)                           | WebView UI implementation: overlays, slash-command routing layers, toolbar/DOM injection, Session Tree, tab lifecycle                                                              |
| [child-sessions.md](child-sessions.md)               | In-process child pi sessions (subagent / skill-fork / taskflow router): provider bridging, childPolicy, lineage persistence                                                        |
| [env-preamble-template.md](env-preamble-template.md) | Examples of the text the `pi-studio-env` skill generates for the `<pi-studio-env>` block (`AGENTS.md`) and how to rewrite it; also the optional scratchpad block                   |
| [extension-compat.md](extension-compat.md)           | Compatibility matrix of the pi extension API (`ctx.ui.*`, hooks, tool/command registration) in pi-studio                                                                           |

### Reference

| Document                                   | Contents                                                                                                                                                                                    |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [known-issues.md](known-issues.md)         | Currently unresolved issues, accepted design constraints, and model-specific caveats                                                                                                        |
| [design-notes.md](design-notes.md)         | Records of design decisions and resolved problems: why the implementation is the way it is (tool-call compat hardening, checkpoint backing choice, compaction visualization pitfalls, etc.) |
| [not-implemented.md](not-implemented.md)   | Features intentionally not implemented, with reasons; PRs for these are not accepted                                                                                                        |
| [test-constraints.md](test-constraints.md) | Facts about the world outside this repository that the test suite depends on: platform defaults, third-party tool output formats, measured external limits, observed vendor behaviour       |

## Related documentation

- [../../README.md](../../README.md) — project overview, feature digest, install, license (English; Japanese: `README_ja.md`)
- [../manual/en/index.md](../manual/en/index.md) — end-user manual (English under `en/`, Japanese counterpart with the same filename under `ja/`)
- User-facing troubleshooting lives in [../manual/en/troubleshooting.md](../manual/en/troubleshooting.md); developer-facing issue records live in [known-issues.md](known-issues.md)

## Keeping docs in sync

Code changes must update the affected documents in the same turn. The mapping of change type → target document is defined in [contributing.md](contributing.md#documentation-update-rules).
