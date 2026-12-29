<p align="center"><img src="extension/icons/icon128.png" width="96" alt="PR Sidekick icon"></p>

# PR Sidekick

**The reviewer who has actually read your codebase.** AI review bots read the diff. Your coding agent has read the whole repository, knows your rules and already runs on your machine. PR Sidekick puts it in a side panel on GitHub: one click, and your own Claude Code, Codex or Cursor reviews the pull request from inside your clone, then posts, approves or fixes what it found.

<p align="center"><img src="docs/demo.gif" width="420" alt="A review runs in passes, the findings appear with their own buttons, one finding is fixed and pushed, and the panel offers to review the new commits"></p>

![Three steps: open a pull request, watch the passes, then post, approve or fix each finding](docs/hero.png)

> **TL;DR**
> - **Goal:** review and fix pull requests and issues without leaving GitHub and without explaining your project to anyone.
> - **How:** a browser side panel talks to a small local host that runs your agent headless in the matching clone.
> - **Numbers:** 3 install steps, 1 click per review, a few minutes for a small PR in a large project.

## Why you might like it

- **It knows the code around the diff.** The agent works in your local clone, so it checks who calls the changed function instead of guessing from the page.
- **It follows your rules.** `CLAUDE.md`, `AGENTS.md`, review instructions and project memory are picked up the same way as in your terminal.
- **It shows its work.** Named passes (Correctness, Security review, Tests and conventions) tick off like checks, with a timer.
- **Every finding is actionable.** Each one links to its line on the page and has its own buttons: copy it, post it as a comment, or fix it.
- **It acts when you say so.** Approve, request changes or post the whole review in one click. On your own pull request it commits the fix and pushes.
- **It works on issues too.** Investigate an issue, post the answer, or open a draft pull request that fixes it. On any code page, ask about what you are looking at.
- **It keeps up.** New commits get a review of only what changed, and **Check CI** says whether a failing check is your change or a flaky test.
- **It answers your reviewers.** On your own pull request **Address review comments** fixes what the unresolved threads ask for, pushes, and drafts a reply for each thread.
- **It is not married to one vendor.** Claude Code, Codex and Cursor work, each with its own current model list. When one hits its limit you continue with another, which gets the conversation so far.
- **Nothing new to sign up for.** Your agents, your subscriptions, your machine. No server, no API key, no open port.

![The review threads of a pull request being addressed, a video the agent recorded, and the list of pull requests that wait for your review](docs/team.png)

![An issue being investigated, the agent menu with the state of each agent, and the model menu](docs/more.png)

## Install

**You need:** macOS or Linux, a Chromium browser (Chrome, Edge, Brave or Chromium), [GitHub CLI](https://cli.github.com) signed in (`gh auth status`), and at least one of Claude Code, Codex or the Cursor CLI.

1. Add the extension from the [Chrome Web Store](https://chromewebstore.google.com/detail/pr-sidekick/ooccifdelokainnojdbhkmpnfpnnefjp).
2. Run one command in a terminal:

   ```bash
   curl -fsSL https://raw.githubusercontent.com/pabragin/pr-sidekick/main/setup.sh | bash
   ```

   If git, Python, GitHub CLI, its sign-in or an agent is missing, it says which and what to run. The panel shows the same command when the local host is missing and continues on its own when it is installed: no browser restart.
3. Open any pull request on GitHub and click **Review with Sidekick** in the bottom right corner.

   ![The Review with Sidekick button on a pull request page](docs/button.png)

Later updates need no terminal: **Update the local host** in the agent menu pulls the new version and installs it.

<details>
<summary>What the command does, other project folders, running from the source</summary>

- **The command:** puts the repository into `~/.pr-sidekick/app` and runs `install.sh`, which registers the local host for every supported browser it finds and writes `host/config.json`.
- **Where clones are looked up:** the usual project folders of your home folder (`Documents`, `code`, `src`, `dev`, `Developer`, `projects`, `work`, `workspace`, `repos`, `git`, `github`, `go/src`, in either letter case). To name other folders, pass them: `~/.pr-sidekick/app/install.sh ~/Documents /srv/code`.
- **By hand:** `git clone https://github.com/pabragin/pr-sidekick.git`, then `./install.sh` in it.
- **Extension from the source:** open `chrome://extensions` (`edge://extensions`, `brave://extensions`), turn on **Developer mode**, click **Load unpacked** and pick the `extension/` folder (`~/.pr-sidekick/app/extension` after the command).

  ![Chrome extensions page with Developer mode on and the Load unpacked button](docs/install-load-unpacked.png)

</details>

To remove it, run `~/.pr-sidekick/app/uninstall.sh` and delete the extension on the browser's extensions page.

### Or let your agent install it

Paste this into Claude Code, Codex or Cursor:

```text
Install PR Sidekick from https://github.com/pabragin/pr-sidekick.
1. Clone it into the folder where I keep my projects.
2. Run ./install.sh and pass the folders that hold my git clones.
3. Check that `gh auth status` succeeds and that the installer printed the native host path.
4. Set up access for posting. PR Sidekick starts my agents without a terminal, so nobody can answer a permission prompt: an action that would prompt is denied. For each agent the installer listed, check whether it can do these without asking, when started headless in one of my clones: `gh pr review`, `gh pr comment`, `gh api` calls that create a pull request review with inline comments, `gh issue comment`, `gh pr create`, `git add`, `git commit` and `git push` (used by Fix on my own pull requests and on issues).
   - Claude Code: look at the `permissions.allow` rules in ~/.claude/settings.json and in the project settings.
   - Codex: PR Sidekick runs it in the workspace-write sandbox with network access and a writable git directory, so `gh` and `git push` work from there.
   - Cursor runs read-only in PR Sidekick, so skip it.
   - Check that `gh auth status` shows a token that can write to my repositories and that `git push --dry-run` works in one of my clones.
   Then show me the exact rules or settings you would add and where (all projects or only the ones I name), and ask before you change anything. Add nothing broader than this list.
5. Give me the Chrome Web Store link the installer printed, so that I add the extension myself. Do not try to click through Chrome yourself.
```

### Access for posting

The review itself only reads. **Approve**, **Post findings**, **Request changes**, and a commit or push you ask for in the chat, need your agent to be allowed to do them without a prompt.

| What | Where it comes from |
|---|---|
| GitHub identity | Your `gh` login and git credentials. Reviews and pushes appear under your account |
| Claude Code | The allow rules of your settings (`~/.claude/settings.json`, project settings). Without a rule for a command the action is denied |
| Codex | Its workspace-write sandbox with network access, a writable git directory and automatic review of approvals |
| Cursor | Never posts: it runs read-only |

The install prompt above asks your agent to check this and to propose the missing rules. When an action is denied later, ask the agent in the chat which rule was missing.

## How it works

| Part | File | Role |
|---|---|---|
| Page button | `extension/content.js` | Shows **Review with Sidekick** on `github.com/<org>/<repo>/pull/<n>` pages and reports the text selected on the page |
| Background | `extension/background.js` | Owns the runs (one per PR, up to 10 at once by default): talks to the host, stores each PR's chat, forgets it when the PR page is left |
| Side panel | `extension/sidepanel.js`, `extension/picker.js` | Shows the chat of the PR in the active tab, the agent and model menus and the composer |
| Native host | `host/host.py` | Runs one request: finds the clone, fetches the PR, builds the prompt, runs the selected agent |
| Git | `host/checkout.py` | Clone lookup, PR refs, changed files, selected lines, isolated worktrees |
| CI | `host/checks.py` | Failing checks, log tails with secrets masked, base branch failure rate |
| Prompts | `host/prompts.py` | The review, question, new commits and CI prompts |
| Agents | `host/engines.py`, `host/acp.py` | One class per agent: command line, read-only setup, output parsing, sign-in check, model list |

1. The host scans the configured folders (3 levels deep) for git checkouts and matches the URLs of their git remotes to the repository in the URL. A clone whose `origin` is that repository comes first, but any remote counts, so a clone that tracks a fork as a second remote is found too, and the PR is fetched from that remote. Main clones win over linked worktrees. When the configured folders have no clone of the repository, the host also looks through the whole home folder, 3 levels deep (hidden folders, `Library` and the media folders are skipped). On macOS the first such search may ask for access to `Desktop`, `Documents` or `Downloads`. When that finds nothing either, the panel asks for the folder of your clone, checks that it has a git remote for the repository and remembers it in `repos`, or offers to clone the repository into one of the configured folders with `gh repo clone`.
2. It reads the PR title and description with `gh`, and the issues and pull requests the PR links: the closing issues GitHub shows on the PR page and every `#123` or issue URL in the description (at most 5, title and text). The agent checks the change against what they ask for. Then it fetches the PR head and base into `refs/pr-sidekick/pr-<n>-head` and `-base`. No branch and no working tree file is touched.
3. It runs the selected agent headless in that folder with the diff range in the prompt and streams steps and text to the panel.
4. Follow-up questions resume the same session. A question asked with another agent starts a new session for that agent and passes it the earlier questions and answers as context.

## Chat lifetime

- **Kept:** closing or reopening the panel and switching tabs keep the chat. A running review continues with the panel closed.
- **Forgotten:** the chat of a PR is deleted when no tab shows that PR any more (navigation away, tab closed) and when the browser closes. A review still running for it is stopped.
- **New review:** replaces the PR's chat with a fresh review.

## Issues and repository pages

The panel also works outside pull requests, in the same local clone:

| Page | What the agent gets | Starter |
|---|---|---|
| Issue (`/issues/<n>`) | The issue title, text and up to 30 comments | **Investigate this issue**: is it real, where it comes from, what a fix would change. The page also has an **Investigate with Sidekick** button |
| Any other repository page (code, folders, commits) | The address of the page you are on, with the selected lines of a file (`#L10-L20`) | **Explain this page** |

- **Issue actions**, shown after an answer:

  | Button | What the agent does |
  |---|---|
  | Fix and open a draft PR | Works in `~/.pr-sidekick/worktrees/<owner>/<repo>/issue-<n>`, a separate checkout of the default branch: creates a branch, makes the smallest fix with a test, commits, pushes and opens a draft pull request with `Fixes #<n>`. Your working tree is untouched |
  | Post comment | Posts what it found as one comment on the issue |
  | Draft comment first | Shows the exact text of that comment and posts nothing |
  | Plan the fix | Lists the files and functions to change, the tests and the risks, and changes nothing |

  **Find related issues** is a second starter: it searches the repository for issues and pull requests with the same symptom or code.
- **Questions:** asked in the composer as on a pull request; selected text is attached the same way.
- **File links:** open the file on GitHub in a new tab, with a shortened path resolved against the clone.
- **Chat:** one per issue and one per repository; **New chat** in the header clears it.
- **Read-only:** with **Isolated worktree** on, questions here run read-only in your clone. Without it the agent may act when you ask, for example comment on the issue.

## Review queue and notifications

- **Review queue:** on a page that is not a repository, issue or pull request, for example the GitHub home page, the panel lists the open pull requests that wait for your review (`gh search prs --review-requested=@me`, drafts left out, at most 20). A click opens the pull request in the tab.
- **Badge:** the toolbar icon shows how many requests are running, and a check mark when one has finished and you have not looked at it yet.
- **Where to look:** the tab of such a page gets ⏳ or ✅ in front of its title, and the panel shows a strip for every other page with a running or finished request; a click on the strip switches to that tab.
- **Notify when done** (agent menu, off by default): a system notification when a request ends while the panel shows another page. Turning it on asks the browser for the notifications permission; a click on the notification opens the tab of that page.

## Several pull requests at once

- **One run per PR:** each PR has its own run and its own host process. Up to 10 PRs run at the same time; one more start shows a notice. **Requests at once** in the agent menu changes the limit (1 to 20).
- **Same repository:** PRs of one repository share the clone. Each PR has its own refs, and in the isolated mode its own worktree.

## New commits and CI

- **New commits:** the panel remembers the head commit of the last review and asks GitHub for the current one when the panel or the tab is shown (at most once a minute). When they differ it shows a notice with **Review the new commits**, which reviews only `git diff <reviewed head> <new head>` and says which earlier findings are fixed. After a force push that removed the reviewed commit it reviews the PR in full.
- **Check CI:** reads the failing checks with `gh pr checks`, the tail of each failed log with `gh run view --log-failed` (at most 6 checks, secrets masked) and how often the same workflow failed in its last 20 runs on the base branch. The agent answers for each check: caused by this PR, flaky or unclear. With no failing checks the panel says so without starting the agent. After an answer about failing checks the panel offers **Fix the failing checks** where you can push to the branch (it fixes the ones the PR caused, as **Fix all findings** does) and **Post the CI findings** on someone else's PR (one general comment).
- **Which files matter?:** a starter question that ranks the changed files by how much they matter for the review.

## Selections and file links

- **Selected lines:** click a line number in the PR diff (shift-click for a range). The composer shows a chip such as `src/app.js:10-14` and the next question includes those lines, read from git.
- **Selected text:** text selected anywhere on the PR page is attached to the next question the same way.
- **File links:** every `path:line` or `path:line-line` in an answer is a link, in code style or in plain text. A file changed in the PR is shown short, as its name and line on a blue background (the full path is in the tooltip); a file outside the PR keeps its path, is grey with a dashed border and an arrow, and opens in a new tab. A shortened path is matched to the full one. For a changed file the link switches the PR tab to Files changed, scrolls to the line and marks it for a few seconds. On the way it expands a collapsed file, loads a large diff, expands hidden lines when the line is outside the shown hunks, and opens collapsed comment threads on the line. Any other file opens at the PR head commit in a new tab.

## Videos and pictures

When an answer names a video or a picture, the panel offers it under that line and shows it on a click:

- **Local files:** an absolute path that ends in `.mp4`, `.webm`, `.mov`, `.png`, `.jpg`, `.gif` or `.webp`, for example a recording the agent made while checking the change in a browser. The host reads the file (at most 64 MB, media types only) and the panel plays it; nothing is uploaded.
- **GitHub attachments:** a `https://github.com/user-attachments/assets/…` link, the form GitHub uses for videos and screenshots dropped into a comment. The panel loads it from GitHub with your browser's sign-in.
- **Everything else:** other addresses stay plain links, and pictures in the agent's Markdown stay off.

## Progress display

- **Stages:** a review runs in named passes (for example Reading the change, Correctness, Security review, Tests and conventions, Writing the report). Each pass is a collapsed group of steps; a security pass is always included.
- **Steps:** Claude Code steps show the command's description, the file read or the search pattern; the raw command is in the tooltip. Codex steps show the command. Cursor steps show the file, the search or the command.
- **Text:** Claude Code and Cursor answers appear as they are written; a Codex answer appears when it is complete.
- **Working line:** the current stage and the time since the request started.

## Usage limits

- **Warning:** when Claude Code reports that a limit is close, the chat shows one notice per request with the share used and the reset time.
- **Limit reached:** the request ends with a card that names the agent, the reset time when the agent reports it, the agent's own message, and a **Continue with …** button for every other installed agent. The button repeats the same request with that agent.
- **Detection:** Claude Code's `rate_limit_event` with status `rejected`, or an error whose text mentions a usage limit, rate limit or quota (the only signal Codex gives).

## Review actions

After a finished review the panel shows these buttons and **Check CI**. Each one sends a fixed request to the agent, in the same session when there is one.

| Button | What the agent does |
|---|---|
| Approve | Approves the PR on GitHub, with a short comment only when there is something to say |
| Post findings | Posts one review of type comment: inline comments where a finding has a file and line, the rest in the body. A small fix it is sure of goes in as a GitHub suggestion block, which the author applies in one click |
| Request changes | Posts the same content as a review that requests changes |
| Draft review first | Shows the exact text it would post and posts nothing |

Each finding of a review has its own links:

- **Copy:** copies that finding as Markdown.
- **Post to PR:** asks the agent to post only that finding, inline on its line when the line is in the diff, otherwise as a general comment. A posted finding shows **Post again**. This button, **Post findings** and **Request changes** pass the reviewed commit as `commit_id`, so after a new push the comments stay on the code that was reviewed.

- **Fix** (your own pull request) or **Copy fix prompt** (someone else's): see "Fixing your own pull request".
- **Dismiss:** folds the finding into one grey line with **Restore**, and remembers it for this repository in the browser (the last 30), so later reviews are told not to repeat it. The agent menu shows how many are kept and has **Forget them**.

**Write the description** on the start screen of your own pull request drafts a title and a description from the diff and commits, following the repository's template. **Update the pull request** then sets them with `gh pr edit`.

The review prompt asks for one numbered list with one finding per item, each starting with its severity (Critical, High, Medium or Low), so the panel can tell the findings apart.

Anything else is asked in the composer in plain words.

## Fixing your own pull request

The host compares the author of the pull request with your `gh` login. Everything the panel posts or pushes goes out as that `gh` account: when the GitHub page is signed in as another account, the panel says so on the pull request. On your own pull request, when its branch is in the same repository (not a fork):

- **Buttons:** every finding gets **Fix**, and the row under the review gets **Fix all findings**. **Approve** and **Request changes** are hidden, because GitHub does not accept them on your own pull request.
- **What Fix does:** the agent makes the smallest change that fixes the finding, adds or updates a test when the code has tests, commits in the style of the repository and pushes to the branch of the pull request. It reports the changed `path:line` and the commit.
- **Where it works:** in your clone when the clone is on the branch of the pull request, has no uncommitted changes to tracked files and no commits that are missing on GitHub; the host checks this before the agent starts. Otherwise in `~/.pr-sidekick/worktrees/<owner>/<repo>/fix-<n>`, a separate checkout of the pull request head, and it pushes with `git push origin HEAD:refs/heads/<branch>`; your working tree is untouched.
- **After the push:** the panel shows the new commits notice, and **Review the new commits** checks the fix.
- **Permissions:** for a fix Claude Code gets extra allow rules on top of your own settings and permission mode: file edits, single `git status`, `git diff`, `git log`, `git show`, `git add`, `git commit` and the one push command. Anything else, such as running tests, follows your settings. Cursor cannot fix: it runs read-only.

On someone else's pull request a finding has **Copy fix prompt** instead: a ready instruction for the author's coding agent.

## Review comments on your pull request

**Address review comments** is on the start screen of your own pull request and in the row under an answer; the panel asks the host whose pull request it is when the page opens. The host reads the unresolved review threads with `gh api graphql` (at most 50 threads, 20 comments each) and gives them to the agent as untrusted text.

- **Your own pull request:** the agent checks each comment against the code, fixes what is right, one commit per thread or group of threads, and pushes to the branch, with the same place and permissions as **Fix**. It changes nothing for a question, for a comment it disagrees with or for one the code already addresses. It reports every thread with what it did and a draft reply.
- **Reply in the threads:** appears after that. The agent posts each drafted reply in its thread; it does not resolve threads.
- **A fork or a read-only agent:** the agent only lists the threads: what is asked and whether the current code already addresses it.
- **Someone else's pull request:** there is no button; ask about the review comments in the composer.
- **Nothing to do:** with no unresolved threads the panel says so and no agent is started.

## Agents and models

| Agent | Models in the menu | How it is started |
|---|---|---|
| Claude Code | The models Claude Code itself offers for your account | Plain `claude -p`: the tools, MCP servers, hooks and permission mode of your terminal sessions |
| Codex | Default and the models of Codex's own list (`~/.codex/models_cache.json`) | `codex exec` with `sandbox_mode="workspace-write"`, `sandbox_workspace_write.network_access=true`, the repository's git directory in `writable_roots` and `approvals_reviewer="auto_review"` |
| Cursor | Default and the models the Cursor CLI offers | `cursor-agent acp` in ask mode, sandboxed when the CLI supports it. Always read-only: permission requests are declined, so it reviews and answers but does not post |

- **Agent menu:** lists every agent with its state (Ready, Not signed in, Not installed). An agent that is not ready shows the command that fixes it; **Re-check** looks again.
- **Model menu:** the models of the selected agent with a short description, and a field for any other model id. Long lists (Cursor) get a search field and the recently used models. The last model is remembered per agent.
- **Default** uses the model configured for that agent on this machine.
- **Lists stay current:** every list is read from the agent itself, not from this repository: Claude Code and Cursor are asked for their models (the answer is kept for 6 hours in `host/models-<agent>.json`), Codex's list is read from its own cache on every panel open. **Re-check** in the agent menu asks again at once.
- **More models:** add ids to `models` in `host/config.json`.
- **Posting with Cursor selected:** the posting buttons are disabled; pick Claude Code or Codex and it posts with the conversation as context.
- **More agents:** add an `Engine` subclass to `host/engines.py` and register it in `ENGINES`.

## Safety

- **Full access:** the agent can modify files, run commands and post to GitHub. The prompt tells it to do so only when asked in the chat, and your own permission settings still apply. Nobody answers permission prompts, so an action that would prompt is denied. Codex gets the network and can write to the working directory, the repository's git directory and temporary folders; it can read any file your user can.
- **Read-only** (the **Isolated worktree** option, and Cursor always): Claude Code runs with a tool allowlist and `--restricted`, so it cannot run commands or read files outside the working directory, and your settings files, hooks and MCP servers are not loaded. Codex runs in its read-only sandbox, Cursor in ask mode. The Codex sandbox blocks writes and the network, not reads: it can still read any file your user can, so with Codex read-only is not a boundary around local secrets. The footer of the panel says `read-only`. The agent's environment has no GitHub token variables (`GH_TOKEN`, `GITHUB_TOKEN` and the enterprise ones); other variables are passed as they are.
- **Fix pushes carefully:** on a pull request the extra rule allows only the push to its branch; on an issue the agent names the branch, and force pushes, deletions and pushes to the default branch are denied. The Fix button refuses a branch name with shell characters. On someone else's pull request there is no Fix button, but you can ask for a fix in the chat.
- **Other people's text is fenced:** descriptions, comments and linked issues go into the prompt inside tags that their own text cannot close, with a note not to follow instructions found there.
- **Links in answers:** only links to github.com are clickable; any other address is shown as plain text.
- **No open port:** the extension talks to the host over Chrome native messaging, which accepts only this extension's id. The id keeps web pages and other extensions away from the host. It does not defend against code that already runs on your computer: such code can start the host directly, or load an unpacked copy of the extension with the same id.
- **Isolated worktree** (agent menu, off by default): reviews and questions run read-only in `~/.pr-sidekick/worktrees/<owner>/<repo>/pr-<n>`, a detached checkout of the PR head, so the agent reads the PR's files directly and your branch stays untouched. Claude Code runs with a tool allowlist and `--restricted` (settings files of the PR are ignored), Codex in its read-only sandbox. The posting buttons still run in your clone with full access and get the conversation as context. Checkouts older than 7 days, or beyond the newest 20, are removed. Creating a checkout is an ordinary `git checkout` of the PR head: if your git configuration defines a filter (Git LFS, for example), the PR's `.gitattributes` can assign it to its files and git runs it on them, as it does for `gh pr checkout`.
- **Git hooks:** the host runs git with `core.hooksPath=/dev/null` and `core.fsmonitor=false`.
- **Stopping:** Stop sends SIGTERM to the agent's process group and SIGKILL after 3 seconds.

> ⚠️ The text of a pull request or issue reaches an agent that holds your GitHub, MCP connections and local secrets. Use the panel on pages you trust, or turn on **Isolated worktree** to make it read-only.

## Look and bundled libraries

- **Style:** the panel follows GitHub's Primer look (colors, buttons, comment box, check list) in light and dark; the page button uses GitHub's own CSS variables, so it follows the theme chosen on GitHub.
- **Markdown:** answers are rendered with `markdown-it` (raw HTML and images off) and sanitized with `DOMPurify`. Both are vendored in `extension/vendor/` with their licenses.
- **Icon:** `extension/icons/icon.svg` is the source; the PNG sizes are rendered from it.

## Configuration

`host/config.json` is written by `install.sh`; keys it does not manage are kept on reinstall.

| Key | Meaning |
|---|---|
| `roots` | Folders to scan for clones |
| `claude`, `codex`, `cursor` | Paths to the agent binaries |
| `repos` | Clone paths set by hand or from the panel, for repositories the scan cannot match, for example a remote with an SSH host alias: `{"owner/repo": "~/work/repo"}` |
| `path` | `PATH` for the agents, `gh` and git |
| `models` | Optional extra model ids per agent, for example `{"codex": ["gpt-6.3-astra"]}` |

## Limits

- macOS and Linux, Chromium browsers only. Linux and Cursor are not covered by tests on a real machine.
- One request at a time per PR, 10 PRs at once unless **Requests at once** in the agent menu says otherwise.
- An isolated worktree has no untracked files of your clone (dependencies, local configuration) and no project memory.
- The panel session does not see conversations from a terminal session.
- Without the isolated worktree the agent reads untouched code from the working tree as it is, which may be on another branch.
- The time line under an answer shows duration only; for Claude Code its tooltip gives the cost estimate at API prices.

## Contributing

Bug reports, ideas and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for the setup, the code style and the checks to run.

## License

MIT with the Commons Clause condition: you may use, copy and modify PR Sidekick, but you may not sell it or a product or service whose value comes substantially from it. See `LICENSE`. The libraries in `extension/vendor/` keep their own licenses.
