# Chrome Web Store listing

Everything the developer dashboard asks for, ready to paste. Pictures are in `docs/store/`.

## Package

Build the archive with `./scripts/package.sh`. It copies `extension/`, removes the `key` field of the manifest (the store assigns its own) and writes `dist/pr-sidekick-<version>.zip`.

After the first upload the dashboard shows the id of the item. Put it into `STORE_EXTENSION_ID` and the address of the listing into `STORE_URL` at the top of `install.sh`, so that the local host accepts the store build.

## Store listing

| Field | Value |
|---|---|
| Name | PR Sidekick |
| Summary (132 characters at most) | Review and fix GitHub pull requests and issues with your local Claude Code, Codex or Cursor, in a side panel next to the diff. |
| Category | Developer Tools |
| Language | English |
| Homepage | https://github.com/pabragin/pr-sidekick |
| Support | https://github.com/pabragin/pr-sidekick/issues |
| Privacy policy | https://github.com/pabragin/pr-sidekick/blob/main/PRIVACY.md |

### Description

```text
AI review bots read the diff. Your coding agent has read the whole repository, knows your rules and already runs on your machine. PR Sidekick puts it in a side panel on GitHub.

Open a pull request and click once. Your own Claude Code, Codex or Cursor reviews it inside your local clone, in passes you can watch: correctness, security, tests. Every finding links to its line on the page and has its own buttons: copy it, post it as a comment, or fix it.

WHAT IT DOES
• Knows the code around the diff: the agent works in your local clone and checks who calls the changed function.
• Follows your rules: CLAUDE.md, AGENTS.md and project memory work as in your terminal.
• Acts when you say so: approve, request changes or post the review in one click. On your own pull request it commits the fix and pushes.
• Works on issues: investigate one, post the answer, or open a draft pull request that fixes it.
• Keeps up: new commits get a review of only what changed, and Check CI says whether a failing check is your change or a flaky test.
• Three agents: when one hits its limit you continue with another, and it gets the conversation so far.

BEFORE YOU INSTALL
This extension needs a small local program and at least one coding agent on your computer. After adding the extension, open the panel on any GitHub page: it shows the commands to run in a terminal, written for macOS or Linux, each with a Copy button. Later updates of the local program are one click in the panel. You need macOS or Linux, git, Python 3, the GitHub CLI signed in, and Claude Code, Codex or the Cursor CLI.

PRIVACY AND SAFETY
There is no server, no API key and no account to create. The extension talks only to the local program on your computer, and the agent uses the subscription you already have. The agent runs with your own permissions, so use it on pull requests and issues you trust, or turn on the read-only "Isolated worktree" mode.

Free and source-available: https://github.com/pabragin/pr-sidekick
```

## Pictures

| Field | File |
|---|---|
| Icon, 128×128 | `extension/icons/icon128.png` |
| Screenshots, 1280×800 | `docs/store/screenshot-1.png`, `screenshot-2.png`, `screenshot-3.png` |
| Small promo tile, 440×280 | `docs/store/promo-440x280.png` |
| Marquee promo tile, 1400×560 | `docs/store/marquee-1400x560.png` |

The screenshots show the real panel with sample data.

## Privacy practices tab

| Question | Answer |
|---|---|
| Single purpose | Review and discuss the GitHub pull request, issue or file in the active tab with a coding agent that runs on the user's own computer. |
| `nativeMessaging` | The extension sends the page address and the user's request to a local program installed by the user, which runs the user's own coding agent. This is the core function. |
| `sidePanel` | The whole interface is a side panel next to the GitHub page. |
| `storage` | Remembers the chosen agent, model and options, the clone folder of each repository, and the conversation of each page for the browser session. |
| `scripting` | Adds the page script to GitHub tabs that were open before the extension was installed or updated, so the button works without a page reload. |
| Host permission `https://github.com/*` | Shows a button on pull request and issue pages, reads the page address and the text the user selected, and scrolls the pull request page to a line the user clicked in the panel. |
| Remote code | No. All code is in the package. |
| Data collected | None. Nothing is sent to the developer or to third parties. |

Certify the three statements about not selling data, not using it for unrelated purposes and not using it for creditworthiness.

## Review notes

Reviewers cannot run the local program, so say so in the notes for the review team:

```text
This extension is a front end for a local native messaging host that the user installs separately (open source at https://github.com/pabragin/pr-sidekick). Without the host the side panel shows a setup card with the install command, which is the expected state on a test machine. The extension contains no remote code and contacts no server: its only communication is chrome.runtime.connectNative with the local host.
```
