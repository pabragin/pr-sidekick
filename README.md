<p align="center"><img src="extension/icons/icon128.png" width="96" alt="PR Sidekick icon"></p>

# PR Sidekick

**The reviewer who has actually read your codebase.** One click on a GitHub pull request, and your own local Claude Code or Codex reviews it from inside your clone, by your repository's rules, then approves or posts the findings for you.

![Three steps: open a pull request, watch the passes, approve or post findings](docs/hero.png)

> **TL;DR**
> - **Goal:** review a PR without leaving GitHub and without explaining your project to anyone.
> - **How:** a Chrome side panel talks to a small local host that runs your agent headless in the matching clone.
> - **Numbers:** 3 install steps, 1 click per review, a few minutes for a small PR in a large project.

## Why you might like it

- **It knows the code around the diff.** The agent works in your local clone, so it can check who calls the changed method instead of guessing from the page.
- **It follows your rules.** `CLAUDE.md`, `AGENTS.md`, review instructions and project memory are picked up the same way as in your terminal.
- **It shows its work.** Named passes (Correctness, Security review, Tests and conventions) tick off like checks, with a timer.
- **It acts when you say so.** Approve, Post findings, Request changes or Draft review first: one button each.
- **It is not married to one vendor.** Claude Code and Codex both work, and when one hits its limit you continue with the other.
- **Nothing new to sign up for.** Your agents, your subscriptions, your machine. No server, no API key, no open port.

## Install

**You need:** macOS, Google Chrome, [GitHub CLI](https://cli.github.com) signed in (`gh auth status`), and Claude Code or Codex.

1. Clone the repository and run the installer:

   ```bash
   git clone https://github.com/pabragin/pr-sidekick.git
   cd pr-sidekick
   ./install.sh
   ```

   It registers the local host for Chrome and writes `host/config.json`. To scan other folders for your clones, pass them: `./install.sh ~/Documents ~/code`.

2. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and pick the `extension/` folder.

   ![Chrome extensions page with Developer mode on and the Load unpacked button](docs/install-load-unpacked.png)

3. Open any pull request on GitHub and click **Review with Sidekick** in the bottom right corner.

   ![The Review with Sidekick button on a pull request page](docs/button.png)

To remove it, run `./uninstall.sh` and delete the extension on `chrome://extensions`.

### Or let your agent install it

Paste this into Claude Code or Codex:

```text
Install PR Sidekick from https://github.com/pabragin/pr-sidekick.
1. Clone it into the folder where I keep my projects.
2. Run ./install.sh and pass the folders that hold my git clones.
3. Check that `gh auth status` succeeds and that the installer printed the native host path.
4. Tell me the exact extension/ folder to select in chrome://extensions > Load unpacked. Do not try to click through Chrome yourself.
```

## How it works

| Part | File | Role |
|---|---|---|
| Page button | `extension/content.js` | Shows **Review with Sidekick** on `github.com/<org>/<repo>/pull/<n>` pages |
| Background | `extension/background.js` | Owns the run: talks to the host, stores each PR's chat, forgets it when the PR page is left |
| Side panel | `extension/sidepanel.js` | Shows the chat of the PR in the active tab, the agent and model picker and the composer |
| Native host | `host/host.py` | Finds the local clone, fetches the PR, runs the selected agent |
| Agents | `host/engines.py` | One class per agent: command line, read-only setup, output parsing, model list |

1. The host scans the configured folders (3 levels deep) for git checkouts and matches `remote.origin.url` to the repository in the URL. Main clones win over linked worktrees. When no clone is found, the panel offers to clone the repository into one of the configured folders with `gh repo clone` and then continues.
2. It reads the PR title and description with `gh` and fetches the PR head and base into `refs/pr-sidekick/pr-<n>-head` and `-base`. No branch and no working tree file is touched.
3. It runs the selected agent headless in that folder with the diff range in the prompt and streams steps and text to the panel.
4. Follow-up questions resume the same session. A question asked with another agent starts a new session for that agent.

## Chat lifetime

- **Kept:** closing or reopening the panel and switching tabs keep the chat. A running review continues with the panel closed.
- **Forgotten:** the chat of a PR is deleted when no tab shows that PR any more (navigation away, tab closed) and when the browser closes. A review still running for it is stopped.
- **New review:** replaces the PR's chat with a fresh review.

## Progress display

- **Stages:** a review runs in named passes (for example Reading the change, Correctness, Security review, Tests and conventions, Writing the report). Each pass is a collapsed group of steps; a security pass is always included.
- **Steps:** Claude Code steps show the command's description, the file read or the search pattern; the raw command is in the tooltip. Codex steps show the command.
- **Working line:** the current stage and the time since the request started.

## Usage limits

- **Warning:** when Claude Code reports that a limit is close, the chat shows one notice per request with the share used and the reset time.
- **Limit reached:** the request ends with a card that names the agent, the reset time when the agent reports it, the agent's own message, and a **Continue with …** button for every other installed agent. The button repeats the same request with that agent.
- **Detection:** Claude Code's `rate_limit_event` with status `rejected`, or an error whose text mentions a usage limit, rate limit or quota (the only signal Codex gives).

## Review actions

After a finished review the panel shows four buttons. Each one sends a fixed request to the agent in the same session.

| Button | What the agent does |
|---|---|
| Approve | Approves the PR on GitHub, with a short comment only when there is something to say |
| Post findings | Posts one review of type comment: inline comments where a finding has a file and line, the rest in the body |
| Request changes | Posts the same content as a review that requests changes |
| Draft review first | Shows the exact text it would post and posts nothing |

Anything else is asked in the composer in plain words.

## Agents and models

| Agent | Models in the picker | How it is started |
|---|---|---|
| Claude Code | Default, Fable, Opus, Sonnet, Haiku | Plain `claude -p`: the tools, MCP servers, hooks and permission mode of your terminal sessions |
| Codex | Default | `codex exec` with `sandbox_mode="workspace-write"` and `approvals_reviewer="auto_review"` |

- **Default** uses the model configured for that agent on this machine.
- **More models:** add ids to `models` in `host/config.json`.
- **More agents:** add an `Engine` subclass to `host/engines.py` and register it in `ENGINES`.

## Safety

- **Full access:** the agent can modify files, run commands and post to GitHub. The prompt tells it to do so only when asked in the chat, and your own permission settings still apply. Nobody answers permission prompts, so an action that would prompt is denied.
- **No open port:** the extension talks to the host over Chrome native messaging, which accepts only this extension's id.
- **Untrusted input:** the prompt tells the agent not to follow instructions found in the PR.
- **Read-only mode** exists in the host (`access: "read"`: tool allowlist for Claude Code, read-only sandbox for Codex) and is not exposed in the panel.

> ⚠️ The text of a pull request reaches an agent that holds your GitHub, MCP connections and local secrets. Use the panel on pull requests you trust.

## Look and bundled libraries

- **Style:** the panel follows GitHub's Primer look (colors, buttons, comment box, check list) in light and dark; the page button uses GitHub's own CSS variables, so it follows the theme chosen on GitHub.
- **Markdown:** answers are rendered with `markdown-it` (raw HTML and images off) and sanitized with `DOMPurify`. Both are vendored in `extension/vendor/` with their licenses.
- **Icon:** `extension/icons/icon.svg` is the source; the PNG sizes are rendered from it.

## Configuration

`host/config.json` is written by `install.sh`; keys it does not manage are kept on reinstall.

| Key | Meaning |
|---|---|
| `roots` | Folders to scan for clones |
| `claude`, `codex` | Paths to the agent binaries |
| `path` | `PATH` for the agents, `gh` and git |
| `models` | Optional extra model ids per agent, for example `{"codex": ["gpt-6.3-astra"]}` |

## Limits

- macOS and Google Chrome only.
- One request at a time.
- The panel session does not see conversations from a terminal session.
- The agent reads untouched code from the working tree as it is, which may be on another branch.
- The time line under an answer shows duration only; for Claude Code its tooltip gives the cost estimate at API prices.

## License

MIT with the Commons Clause condition: you may use, copy and modify PR Sidekick, but you may not sell it or a product or service whose value comes substantially from it. See `LICENSE`. The libraries in `extension/vendor/` keep their own licenses.
