# Privacy

PR Sidekick has no server. The extension and its local host do not collect, store or send your data to the author or to any third party.

## What the extension reads

| What | Where it goes |
|---|---|
| The address of the GitHub page in the active tab | To the local host on your computer, to find the matching clone and the pull request or issue |
| Text you select on a GitHub page | To the local host, only when you send a question while the selection chip is shown |
| What you type in the panel | To the local host, and from there to the coding agent you chose |
| Your choice of agent, model and options, the folder of each repository, and the findings you dismissed | Kept in the browser's local extension storage; dismissed findings are sent to the local host with the next review of that repository |
| The conversation of each page | Kept in the browser's session storage; it is deleted when the page is left and when the browser closes |

When you click **Show** under a video or picture named in an answer, the local host reads that file from your disk for the panel, or the panel loads that attachment from GitHub. Nothing is loaded before the click.

## Where your data goes after that

The local host starts the coding agent that you installed yourself: Claude Code, Codex or the Cursor CLI. That agent talks to its own provider under your own account and that provider's terms, exactly as when you run it in a terminal. The host also runs `git` and the GitHub CLI (`gh`) under your own GitHub login.

PR Sidekick adds no analytics, no telemetry, no advertising and no remote code.

## Permissions

| Permission | Why |
|---|---|
| `nativeMessaging` | To talk to the local host that runs your agent |
| `sidePanel` | To show the panel next to the page |
| `storage` | To remember your choices and the conversation of each page |
| `notifications` (optional, asked only when you turn on **Notify when done**) | To tell you that a request has finished |
| `scripting` and access to `github.com` | To show the button on GitHub pages, read the page address and the selected text, and scroll the pull request to a line |

## Contact

Questions about privacy: open an issue at https://github.com/pabragin/pr-sidekick/issues
