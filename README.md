# workflow-tools

Rules, skills and small tools for coding agents: Claude Code, Codex, Gemini CLI and Antigravity, OpenCode and Mistral Vibe. One installer puts the same rules and skills into every CLI that you have installed.

Needs Node.js 22 or newer and git. No npm packages.

## I want my agent to…

| …do this | Use | Kind |
| --- | --- | --- |
| Run tests and builds without flooding its context | [quiet-run](tools/quiet-run/README.md) | tool |
| Not delete, skip or weaken a test without a written reason | [test-guard](tools/test-guard/README.md) | tool |
| Stop before a force push, a production deploy, a publish or a recursive delete of my home folder | [guard hook](tools/claude-hooks/README.md) | Claude Code hook |
| Run a check before it says "done" | [stop-check hook](tools/claude-hooks/README.md) | Claude Code hook |
| Build, test and fix in a loop while I am away, with fresh sessions | [phase-runner](tools/phase-runner/README.md) | tool |
| Write a handoff that a fresh session can resume from | [pause-handoff](skills/pause-handoff/SKILL.md) | skill |
| Find real bugs, each with a reproduction | [bug-hunter](skills/bug-hunter/SKILL.md) | skill |
| Do a security audit with a coverage ledger | [security-audit](skills/security-audit/SKILL.md) | skill |
| Check code against OWASP ASVS 5.0 | [asvs](skills/asvs/SKILL.md) | skill |
| Make CI and the test suite faster without checking less | [ci-speed-audit](skills/ci-speed-audit/SKILL.md) | skill |
| Follow clear UI rules | [design/FRONTEND.md](design/FRONTEND.md) | rules |
| Review pull requests with the same standard each time | [REVIEW.md](REVIEW.md) | template |
| Follow one set of working rules in every CLI | [rules/AGENTS.md](rules/AGENTS.md) | rules |

Skills from other projects, installed with `--external` (see [Third-party skills](#third-party-skills)):

| …do this | Skill |
| --- | --- |
| Write in ASD-STE100 Simplified Technical English | asd-ste100 |
| Answer in very few words | caveman |
| Question me about a plan until we agree | grilling, grill-me |
| Review a branch against the repo standards and the issue | code-review |
| Check React code | react-doctor |
| Reverse engineer a binary, a package or a web app | reverse-engineer-anything |
| Design frontends with taste | taste-skill |

## Install

```sh
git clone https://github.com/perikx/workflow-tools.git ~/workflow-tools
cd ~/workflow-tools
node install.mjs            # shows what it would change, changes nothing
node install.mjs --apply    # makes the changes
```

Options:

| Option | Effect |
| --- | --- |
| `--apply` | Make the changes. Without it, the installer only shows them. |
| `--check` | Change nothing. Exit 0 when everything is installed and current, 1 on drift, 2 on invalid input. |
| `--hooks` | Also add the Claude Code hooks and a deny list. Later runs keep them until `--no-hooks`. |
| `--external` | Also fetch the third-party skills at their pinned commits and link them. Later runs keep them until `--no-external`. |
| `--cli claude,codex` | Only these CLIs. |
| `--local <dir>` | Your private layer. Default: `local/` in this folder. Later runs keep it. |
| `--no-local` | Forget the folder from `--local` and use `local/` in this folder again. |
| `--force` | Replace an instruction block that you edited by hand. The old file goes to the backup folder. Also remove hooks from a run that stopped, when the installer cannot tell them from yours. |
| `--uninstall --apply` | Remove everything the installer added, also in configuration folders that an earlier run found. With `--cli`, only for these CLIs. |

Update: `git pull`, then `node install.mjs --apply`.

## What the installer changes

It finds a CLI by its configuration folder. A CLI without its folder is skipped.

| CLI | Instruction file | Skills folder |
| --- | --- | --- |
| Claude Code | `~/.claude/CLAUDE.md` (or `$CLAUDE_CONFIG_DIR`) | `~/.claude/skills` |
| Codex | `~/.codex/AGENTS.md` (or `$CODEX_HOME`) | `~/.codex/skills` |
| Gemini CLI, Antigravity | `~/.gemini/GEMINI.md` | `~/.gemini/skills` |
| OpenCode | `~/.config/opencode/AGENTS.md` (or `$XDG_CONFIG_HOME`) | `~/.config/opencode/skills` |
| Mistral Vibe | `~/.vibe/AGENTS.md` (or `$VIBE_HOME`) | `~/.agents/skills` |

- **Instruction files.** The installer writes the rules between `<!-- workflow-tools:begin -->` and `<!-- workflow-tools:end -->`. Text outside these markers stays as it is. Each CLI gets a full copy: `rules/AGENTS.md`, then `overlays/<cli>.md`, then your private layer. In the copy, `<workflow-tools>` becomes the path of this folder.
- **Skills.** Each skill folder gets a link in the skills folder of the CLI: a junction on Windows, a symbolic link on macOS and Linux. The installer changes and removes only links that it made. A folder or link that you made stays as it is, and the installer reports it. The installer also updates the links in a config folder from an earlier run, for example after you moved this folder or changed `CLAUDE_CONFIG_DIR`.
- **Hooks** (only with `--hooks`). The installer adds two hooks and a deny list to `settings.json` of Claude Code. It records each entry that it added and removes only those. When you copied one of these entries, your copy stays. The run stops when a hook script in `tools/claude-hooks` is missing or is not a file.
- **State and backups.** `~/.workflow-tools/state.json` records what the installer owns. Before it changes a file, it copies the file to `~/.workflow-tools/backups/<time>/`. Before each change, it records the change as pending. When a run stops halfway, the next run compares each pending change with the disk and claims only what it can prove it wrote. A skill link from such a run stays and is reported, because a link that you made looks the same. When `settings.json` changed after such a run, the installer cannot tell its hooks from yours: it reports a conflict, and `--force` removes them. Only one run at a time can change a home: a second run stops with exit 2. The lock is `~/.workflow-tools/lock`. The installer removes a lock only when it wrote it and its process has ended. To remove a lock, a run first takes `~/.workflow-tools/lock.recover`, so that two runs never remove the same lock. When a run stopped while it held that file, delete both files. Set `WORKFLOW_TOOLS_HOME` to use another folder. A state file from another version of workflow-tools stops the run: uninstall with that version first.

When you edit the block in an instruction file by hand, the next run stops and reports a conflict. Move your text to your private layer, then run with `--force`. A file that changes while the installer runs is not written: run again. An editor that saves in the last moment before the installer replaces the file can still lose that save, so close edits to these files before a run.

The installer reads and writes UTF-8 only. It reports a UTF-16 file, or a file with NUL bytes, and does not change it. It keeps a byte order mark and your line ends: the block uses CRLF when the file has CRLF. In `settings.json`, it stops when it cannot write a number back exactly as it is, for example a number larger than 2^53, a number with too many digits, or `1e400`. Write such a number as a string. Two CLIs that use the same instruction file or the same skills folder also stop the run: give one of them another folder. A block or link that the installer made for one CLI is never changed for another CLI.

## Your private layer

Put your own rules in `local/`. Git ignores this folder. Or keep them in a private repository and point to it with `--local <dir>`. The installer remembers the folder. When that folder is missing on a later run, the installer stops: restore it, give its new place with `--local`, or use `--no-local`.

```text
local/
  rules.md                 added after the shared rules, for every CLI
  overlays/claude.md       added only for one CLI
  machines/<hostname>.md   added only on the machine with this name
  skills/<name>/SKILL.md   your own skills, linked like the others
  config.json              more configuration folders, for example a second Claude Code home
  private-patterns.txt     strings that scripts/check-public.mjs must not find
```

[examples/local](examples/local) has one example of each file.

## Third-party skills

[third-party.json](third-party.json) lists skills from other projects with their source and a pinned commit. They are not copied into this repository. `--external` fetches each pinned commit into `~/.workflow-tools/external/<id>-<commit>-<paths>/` and links the skills. The last part of the name changes when the list of skill folders changes. It downloads only the skill folders, not the full repository. The folder contains plain files and no Git data. The file `~/.workflow-tools/external/.manifests/<folder name>.json` lists the hash of each file. It is outside the checkout, so a file in the upstream repository cannot change it. The taste-skill folder is about 120 MB, because it contains about 3,000 image and asset files. Read a skill before you install it: a skill is an instruction to your agent.

The installer uses and deletes a checkout only when all its files match that list. When you changed, added or removed a file, the installer reports a conflict, removes the links to its skills and keeps the folder. To get the pinned version again, keep your changes elsewhere and delete the folder. A folder that the installer did not make is reported and kept. A `.partial-*` folder is left from a fetch that stopped, and a `.removing-*` folder from a delete that stopped: you can delete them. A copy of a checkout under another name is never used or deleted.

| Skill | Source | License |
| --- | --- | --- |
| asd-ste100 | [danyuchn/asd-ste100-skill](https://github.com/danyuchn/asd-ste100-skill) | MIT |
| caveman | [JuliusBrussee/caveman](https://github.com/JuliusBrussee/caveman) | Apache-2.0 |
| code-review, grill-me, grilling | [mattpocock/skills](https://github.com/mattpocock/skills) | MIT |
| react-doctor | [millionco/react-doctor](https://github.com/millionco/react-doctor) | Modified MIT |
| reverse-engineer-anything | [morluto/rea](https://github.com/morluto/rea) | MIT |
| taste-skill | [Leonxlnx/taste-skill](https://github.com/Leonxlnx/taste-skill) | MIT |

To move to a newer upstream version, change the commit in `third-party.json` and run `node install.mjs --apply`.

## Tests

```sh
node scripts/test.mjs            # every test suite
node scripts/check-public.mjs    # home paths, tailnet addresses, emails and your private patterns
```

## License

MIT, see [LICENSE](LICENSE). The files in `skills/asvs/references/` are copied from the [OWASP ASVS](https://github.com/OWASP/ASVS) project and keep its license, CC BY-SA 4.0.
