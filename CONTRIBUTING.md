# Contributing to PR Sidekick

Bug reports, ideas and pull requests are welcome. This page says how to send each of them so that it can be acted on quickly.

## Before you start

- **A bug:** open an issue with the bug report form. Say what you did, what you expected and what happened.
- **An idea:** open an issue with the feature request form before writing code, so we can agree on the shape first.
- **A small fix** (a typo, a wrong label, an obvious bug): a pull request without an issue is fine.
- **A security problem:** do not post the details in a public issue. Open an issue that only says you have a security report, and the details will be taken in private.

## Setting up

1. Fork the repository and clone your fork.
2. Run `./install.sh` and pass the folders that hold your git clones.
3. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and pick the `extension/` folder.
4. After a change to the extension, press the reload button of the extension on `chrome://extensions`. A change to the host needs no reload: the host starts again for every request.

## How the code is laid out

| Part | Where | What lives there |
|---|---|---|
| Page script | `extension/content.js` | The button on GitHub pages, the selection, scrolling to a line |
| Background | `extension/background.js` | Runs, chats and the connection to the host |
| Side panel | `extension/sidepanel.js`, `extension/picker.js`, `extension/markdown.js` | Everything you see in the panel |
| Host | `host/host.py` | One request from start to finish |
| Git and GitHub | `host/checkout.py`, `host/checks.py` | Clones, pull request refs, worktrees, CI logs |
| Prompts | `host/prompts.py` | Every prompt the agent gets |
| Agents | `host/engines.py`, `host/acp.py` | One class per agent |

## Code style

- **No comments.** Name things so that the code explains itself.
- **No magic values.** Numbers, timeouts and strings with a meaning go into named constants at the top of the file.
- **No new dependencies** without a reason stated in the pull request. The host uses only the Python standard library, and the extension has no build step.
- **Keep it small.** Change what the task needs and leave the rest as it is.
- **Text in the interface is English**, short and without exclamation marks.

## Checks before you open a pull request

Run the checks:

```bash
./tests/run.sh
```

It needs Python 3, Node.js 22 or newer and git. The side panel tests use jsdom, the only development dependency: the script runs `npm ci` once when it is missing. The extension itself has no dependencies. The script checks the syntax, then runs the host tests (`tests/host/`, `unittest`) and the extension tests (`tests/extension/`, Node's own test runner). The same script runs on every pull request, on Linux.

| What is covered | Where |
|---|---|
| Prompts, input checks, clone lookup, worktrees, CI logs | `tests/host/` |
| Agents: command lines, output parsing, Cursor against a stub of its protocol | `tests/host/test_engines.py` |
| Runs, chats, sessions and access in the background script | `tests/extension/background.test.js` |
| Side panel: rendering of answers, finding buttons, setup card, menus, file and media links | `tests/extension/panel.test.js` |
| Page script: the button, the tab title, scrolling to a line, selections | `tests/extension/content.test.js` |

The read-only mode has its own check with a real agent, run by hand because it needs a signed-in agent:

```bash
python3 tests/probes/read_only.py claude --model haiku
python3 tests/probes/read_only.py codex
```

It builds a throwaway checkout next to files it must not reach, runs the agent with the host's read-only flags and reports what got through: reads outside the checkout (`git blame --contents`, `git -C`, `git diff --no-index`, symlinks, chained commands), writes, the network, and a program named by the checkout's `.gitattributes`, caught by its output or by a file it leaves behind. Claude Code must let nothing through. Codex reads files outside the checkout by design of its sandbox, and nothing else. Run it when you change the read-only flags or the tool lists.

Add a test with your change when it touches one of these. The panel and page tests run in jsdom, not in a browser, and no test starts a real agent, so try the change by hand in the browser too:

- [ ] Review a pull request from start to finish.
- [ ] Ask a follow-up question.
- [ ] If you touched an agent, run it with that agent.
- [ ] If you touched the page script, check a pull request page and an issue page.

Say in the pull request what you ran and on which agent. Say also what you could not check.

## Pull requests

- **One change per pull request.** Two unrelated fixes are two pull requests.
- **Commit messages** are lowercase and start with a verb: `fix the stale notice after a force push`.
- **Screenshots** for anything that changes the panel, in the light and the dark theme.
- **README** is updated in the same pull request when behaviour changes. It describes the current state only.

## Prompts and permissions

Changes to `host/prompts.py` and to the flags an agent is started with (`host/engines.py`) decide what the agent may do on a user's machine. For such a change, explain in the pull request what the agent can do after it that it could not do before.

## License

By sending a pull request you agree that your contribution is licensed under the license of this repository: MIT with the Commons Clause condition. See `LICENSE`.
