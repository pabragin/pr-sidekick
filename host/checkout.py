import hashlib
import json
import os
import re
import shutil
import subprocess
import time

MAX_SCAN_DEPTH = 3
SCAN_LISTING_BUDGET = 5000
SKIPPED_DIRECTORIES = {"node_modules", "Library", "vendor", "tmp", "Pods"}
MEDIA_HOME_DIRECTORIES = {"Pictures", "Movies", "Music", "Videos", "Public", "Applications", "snap"}
GIT_TIMEOUT_SECONDS = 10
GH_TIMEOUT_SECONDS = 30
FETCH_TIMEOUT_SECONDS = 120
WORKTREE_TIMEOUT_SECONDS = 120
STDERR_TAIL_CHARS = 2_000
MAX_CHANGED_FILES = 3_000
MAX_SELECTION_LINES = 200
MAX_SELECTION_CHARS = 20_000
SECONDS_PER_DAY = 24 * 60 * 60
RETENTION_DAYS = 7
MAX_WORKTREES = 20
MAX_LINKED_ISSUES = 5
MAX_REVIEW_THREADS = 50
MAX_QUEUE = 20
MAX_QUEUE_TITLE_CHARS = 200
GITHUB_URL_PREFIX = "https://github.com/"
MAX_THREAD_COMMENTS = 20
MAX_THREAD_COMMENT_CHARS = 4_000
REVIEW_THREADS_QUERY = """query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100) {
        nodes {
          isResolved
          isOutdated
          path
          line
          originalLine
          comments(first: %d) { nodes { databaseId author { login } body } }
        }
      }
    }
  }
}""" % MAX_THREAD_COMMENTS
MAX_ISSUE_CHARS = 6_000
MAX_ISSUE_BODY_CHARS = 20_000
MAX_ISSUE_COMMENTS = 30
REF_NAMESPACE = "refs/pr-sidekick"
WORKTREE_ROOT = os.path.join(os.path.expanduser("~"), ".pr-sidekick", "worktrees")
WORKTREE_NAME_PATTERN = re.compile(r"^(?:pr|fix|issue)-(\d+)$")
REVIEW_WORKTREE = "pr"
FIX_WORKTREE = "fix"
ISSUE_WORKTREE = "issue"
SAFE_GIT_OPTIONS = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"]
REMOTE_PATTERN = re.compile(r"^(?:[a-z+]+://)?(?:[^@/?#\\\s]+@)?github\.com(?::\d+)?[:/]+([^/]+)/([^/]+?)(?:\.git)?/?$", re.IGNORECASE)
COMMIT_PATTERN = re.compile(r"^[0-9a-f]{7,40}$")
BRANCH_PATTERN = re.compile(r"^[A-Za-z0-9._/-]{1,250}$")
ANCHOR_PATTERN = re.compile(r"^[0-9a-f]{64}$")
ISSUE_REFERENCE_PATTERN = re.compile(r"(?:(?<![\w/&])#|github\.com/([\w.-]+/[\w.-]+)/(?:issues|pull)/)(\d+)")
REPOSITORY_PATTERN = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
REMOTE_NAME_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")
DEFAULT_REMOTE = "origin"
LEADING_PATH_PATTERN = re.compile(r"^(?:\./|/)+")
OLD_SIDE = "L"
NEW_SIDE = "R"


def environment_for(config):
    environment = dict(os.environ)
    environment["PATH"] = config["path"]
    environment["GIT_TERMINAL_PROMPT"] = "0"
    return environment


def git(environment, path, *arguments, timeout=GIT_TIMEOUT_SECONDS):
    return subprocess.run(
        ["git", *SAFE_GIT_OPTIONS, "-C", path, *arguments],
        env=environment,
        capture_output=True,
        text=True,
        timeout=timeout,
    )


def checked_git(environment, path, *arguments, timeout=WORKTREE_TIMEOUT_SECONDS):
    result = git(environment, path, *arguments, timeout=timeout)
    if result.returncode != 0:
        raise ValueError(f"git {arguments[0]} failed: {result.stderr.strip()[-STDERR_TAIL_CHARS:]}")
    return result.stdout.strip()


def as_commit(value):
    commit = str(value or "").strip().lower()
    return commit if COMMIT_PATTERN.match(commit) else None


def is_safe_branch(name):
    return bool(
        BRANCH_PATTERN.match(name or "")
        and ".." not in name
        and not name.startswith(("-", "/"))
        and not name.endswith(("/", ".lock"))
    )


def scan(directory, depth, found, budget):
    if budget["left"] <= 0:
        return
    budget["left"] -= 1
    try:
        entries = list(os.scandir(directory))
    except OSError:
        return
    git_entry = next((entry for entry in entries if entry.name == ".git"), None)
    if git_entry:
        found.append((directory, git_entry.is_dir(follow_symlinks=False)))
        return
    if depth >= MAX_SCAN_DEPTH:
        return
    for entry in entries:
        if entry.name.startswith(".") or entry.name in SKIPPED_DIRECTORIES:
            continue
        try:
            is_directory = entry.is_dir(follow_symlinks=False)
        except OSError:
            continue
        if is_directory:
            scan(entry.path, depth + 1, found, budget)


def home_checkouts():
    found = []
    budget = {"left": SCAN_LISTING_BUDGET}
    home = os.path.expanduser("~")
    try:
        entries = list(os.scandir(home))
    except OSError:
        return found
    for entry in entries:
        if entry.name.startswith(".") or entry.name in SKIPPED_DIRECTORIES or entry.name in MEDIA_HOME_DIRECTORIES:
            continue
        try:
            if entry.is_dir(follow_symlinks=False):
                scan(entry.path, 1, found, budget)
        except OSError:
            continue
    return found


def build_index(environment, config, everywhere=False):
    checkouts = []
    budget = {"left": SCAN_LISTING_BUDGET}
    for root in config["roots"]:
        scan(os.path.expanduser(root), 0, checkouts, budget)
    if everywhere or not config["roots"]:
        known = {path for path, _ in checkouts}
        checkouts += [checkout for checkout in home_checkouts() if checkout[0] not in known]
    clones = {}
    worktrees = {}
    for path, is_clone in checkouts:
        target = clones if is_clone else worktrees
        for repo, name in remotes(environment, path).items():
            paths = target.setdefault(repo, [])
            if name == DEFAULT_REMOTE:
                paths.insert(0, path)
            else:
                paths.append(path)
    index = {repo: clones.get(repo) or worktrees[repo] for repo in {*clones, *worktrees}}
    for repo, path in (config.get("repos") or {}).items():
        expanded = os.path.expanduser(str(path))
        if os.path.exists(os.path.join(expanded, ".git")):
            index[repo.lower()] = [expanded]
    return index


def remotes(environment, path):
    try:
        listed = git(environment, path, "config", "--get-regexp", r"^remote\..*\.url$").stdout
    except (OSError, subprocess.TimeoutExpired):
        return {}
    found = {}
    for line in listed.splitlines():
        key, _, url = line.partition(" ")
        match = REMOTE_PATTERN.search(url.strip())
        name = key[len("remote.") : -len(".url")]
        if not match or not REMOTE_NAME_PATTERN.match(name):
            continue
        repo = f"{match.group(1)}/{match.group(2)}".lower()
        if repo not in found or name == DEFAULT_REMOTE:
            found[repo] = name
    return found


def remote_for(environment, path, repo):
    return remotes(environment, path).get(repo.lower(), DEFAULT_REMOTE)


def default_branch(environment, repo):
    viewed = run_gh(environment, ["repo", "view", repo, "--json", "defaultBranchRef", "--jq", ".defaultBranchRef.name"])
    name = viewed.stdout.strip() if viewed is not None and viewed.returncode == 0 else ""
    if not is_safe_branch(name):
        raise ValueError(f"The default branch of {repo} could not be read")
    return name


def fetch_branch(environment, path, remote, branch):
    checked_git(environment, path, "fetch", "--no-tags", remote, f"refs/heads/{branch}", timeout=FETCH_TIMEOUT_SECONDS)
    return checked_git(environment, path, "rev-parse", "FETCH_HEAD^{commit}")


def link_clone(environment, config_path, repo, path):
    directory = os.path.realpath(os.path.expanduser(path.strip()))
    if not os.path.exists(os.path.join(directory, ".git")):
        raise ValueError(f"{directory} is not a git clone")
    if repo.lower() not in remotes(environment, directory):
        raise ValueError(f"{directory} has no git remote for {repo}")
    with open(config_path) as config_file:
        config = json.load(config_file)
    config.setdefault("repos", {})[repo.lower()] = directory
    with open(config_path, "w") as config_file:
        json.dump(config, config_file, indent=2)
        config_file.write("\n")
    return config


def current_branch(environment, path):
    try:
        return git(environment, path, "rev-parse", "--abbrev-ref", "HEAD").stdout.strip()
    except (OSError, subprocess.TimeoutExpired):
        return ""


def signs_commits(environment, path):
    try:
        return git(environment, path, "config", "--type=bool", "--get", "commit.gpgsign").stdout.strip() == "true"
    except (OSError, subprocess.TimeoutExpired):
        return False


def can_fix_in_clone(environment, path, head):
    try:
        status = git(environment, path, "status", "--porcelain", "--untracked-files=no")
        behind = git(environment, path, "merge-base", "--is-ancestor", "HEAD", str(head))
    except (OSError, subprocess.TimeoutExpired):
        return False
    return status.returncode == 0 and not status.stdout.strip() and behind.returncode == 0


def run_gh(environment, arguments, cwd=None, timeout=GH_TIMEOUT_SECONDS):
    try:
        return subprocess.run(["gh", *arguments], cwd=cwd, env=environment, capture_output=True, text=True, timeout=timeout)
    except (OSError, subprocess.TimeoutExpired):
        return None


def pull_request_details(
    environment, repo, pr, fields="title,body,baseRefName,headRefName,headRefOid,isCrossRepository,author,closingIssuesReferences"
):
    viewed = run_gh(environment, ["pr", "view", str(pr), "--repo", repo, "--json", fields])
    if viewed is None or viewed.returncode != 0:
        return {}
    try:
        return json.loads(viewed.stdout)
    except ValueError:
        return {}


def review_queue(environment):
    arguments = ["search", "prs", "--review-requested=@me", "--state=open", "--limit", str(MAX_QUEUE)]
    searched = run_gh(environment, [*arguments, "--json", "repository,number,title,url,author,isDraft"])
    if searched is None or searched.returncode != 0:
        return None
    try:
        found = json.loads(searched.stdout)
    except ValueError:
        return None
    items = []
    for entry in found:
        repo = (entry.get("repository") or {}).get("nameWithOwner") or ""
        url = str(entry.get("url") or "")
        if entry.get("isDraft") or not repo or not url.startswith(GITHUB_URL_PREFIX):
            continue
        items.append(
            {
                "repo": repo,
                "number": entry.get("number"),
                "title": str(entry.get("title") or "")[:MAX_QUEUE_TITLE_CHARS],
                "url": url,
                "author": (entry.get("author") or {}).get("login") or "",
            }
        )
    return items


def review_threads(environment, repo, pr):
    owner, name = repo.split("/")
    arguments = ["api", "graphql", "-f", f"query={REVIEW_THREADS_QUERY}", "-f", f"owner={owner}", "-f", f"name={name}", "-F", f"number={pr}"]
    answered = run_gh(environment, arguments)
    if answered is None or answered.returncode != 0:
        return None
    try:
        nodes = json.loads(answered.stdout)["data"]["repository"]["pullRequest"]["reviewThreads"]["nodes"]
    except (ValueError, KeyError, TypeError):
        return None
    threads = []
    for node in nodes:
        comments = ((node.get("comments") or {}).get("nodes")) or []
        if node.get("isResolved") or not comments:
            continue
        threads.append(
            {
                "path": node.get("path") or "",
                "line": node.get("line") or node.get("originalLine"),
                "outdated": bool(node.get("isOutdated")),
                "comment_id": comments[0].get("databaseId"),
                "comments": [
                    {"author": (comment.get("author") or {}).get("login") or "", "body": (comment.get("body") or "")[:MAX_THREAD_COMMENT_CHARS]}
                    for comment in comments
                ],
            }
        )
    return threads[:MAX_REVIEW_THREADS]


def issue_references(repo, pr, details):
    references = []
    for issue in details.get("closingIssuesReferences") or []:
        repository = issue.get("repository") or {}
        owner = (repository.get("owner") or {}).get("login")
        if owner and repository.get("name") and issue.get("number"):
            references.append((f"{owner}/{repository['name']}", int(issue["number"])))
    for match in ISSUE_REFERENCE_PATTERN.finditer(str(details.get("body") or "")):
        references.append((match.group(1) or repo, int(match.group(2))))
    unique = []
    for reference in references:
        if reference != (repo, pr) and reference not in unique and REPOSITORY_PATTERN.match(reference[0]):
            unique.append(reference)
    return unique[:MAX_LINKED_ISSUES]


def linked_issues(environment, repo, pr, details):
    issues = []
    for issue_repo, number in issue_references(repo, pr, details):
        viewed = run_gh(environment, ["api", f"repos/{issue_repo}/issues/{number}"])
        if viewed is None or viewed.returncode != 0:
            continue
        try:
            issue = json.loads(viewed.stdout)
        except ValueError:
            continue
        issues.append(
            {
                "reference": f"{issue_repo}#{number}",
                "kind": "pull request" if issue.get("pull_request") else "issue",
                "state": str(issue.get("state") or ""),
                "title": str(issue.get("title") or ""),
                "body": str(issue.get("body") or "")[:MAX_ISSUE_CHARS],
            }
        )
    return issues


def head_ref(pr):
    return f"{REF_NAMESPACE}/pr-{pr}-head"


def base_ref(pr):
    return f"{REF_NAMESPACE}/pr-{pr}-base"


def resolve_refs(environment, path, pr, with_base):
    head = as_commit(git(environment, path, "rev-parse", "--verify", "--quiet", f"{head_ref(pr)}^{{commit}}").stdout)
    if not head or not with_base:
        return head, None
    return head, as_commit(git(environment, path, "merge-base", base_ref(pr), head_ref(pr)).stdout)


def fetch_pull_request(environment, path, pr, base_branch, remote=DEFAULT_REMOTE):
    refspecs = [f"+pull/{pr}/head:{head_ref(pr)}"]
    with_base = is_safe_branch(base_branch)
    if with_base:
        refspecs.append(f"+refs/heads/{base_branch}:{base_ref(pr)}")
    try:
        fetched = git(environment, path, "fetch", "--no-tags", remote, *refspecs, timeout=FETCH_TIMEOUT_SECONDS)
        if fetched.returncode != 0:
            return None, None
        return resolve_refs(environment, path, pr, with_base)
    except (OSError, subprocess.TimeoutExpired):
        return None, None


def stored_refs(environment, path, pr):
    try:
        return resolve_refs(environment, path, pr, True)
    except (OSError, subprocess.TimeoutExpired):
        return None, None


def has_commit(environment, path, commit):
    if not as_commit(commit):
        return False
    try:
        return git(environment, path, "cat-file", "-e", f"{as_commit(commit)}^{{commit}}").returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def changed_files(environment, path, base, head):
    if not base or not head:
        return []
    try:
        listed = git(environment, path, "diff", "--name-only", "-z", base, head, timeout=GH_TIMEOUT_SECONDS)
    except (OSError, subprocess.TimeoutExpired):
        return []
    if listed.returncode != 0:
        return []
    return [name for name in listed.stdout.split("\0") if name][:MAX_CHANGED_FILES]


def issue_details(environment, repo, number):
    viewed = run_gh(environment, ["api", f"repos/{repo}/issues/{number}"])
    listed = run_gh(environment, ["api", f"repos/{repo}/issues/{number}/comments?per_page={MAX_ISSUE_COMMENTS}"])
    try:
        issue = json.loads(viewed.stdout) if viewed is not None and viewed.returncode == 0 else {}
        comments = json.loads(listed.stdout) if listed is not None and listed.returncode == 0 else []
    except ValueError:
        return {}
    if not isinstance(issue, dict) or not isinstance(comments, list):
        return {}
    return {
        "title": str(issue.get("title") or ""),
        "state": str(issue.get("state") or ""),
        "author": str((issue.get("user") or {}).get("login") or ""),
        "body": str(issue.get("body") or "")[:MAX_ISSUE_BODY_CHARS],
        "comments": [
            {"author": str((comment.get("user") or {}).get("login") or ""), "body": str(comment.get("body") or "")[:MAX_ISSUE_CHARS]}
            for comment in comments
            if isinstance(comment, dict)
        ],
    }


def locate_file(environment, path, pr, cited):
    wanted = LEADING_PATH_PATTERN.sub("", cited)
    head = (stored_refs(environment, path, pr)[0] if pr else None) or "HEAD"
    if not wanted:
        return None
    try:
        listed = git(environment, path, "ls-tree", "-r", "--name-only", "-z", head, timeout=GH_TIMEOUT_SECONDS)
    except (OSError, subprocess.TimeoutExpired):
        return None
    names = [name for name in listed.stdout.split("\0") if name]
    if wanted in names:
        return wanted
    deeper = [name for name in names if name.endswith(f"/{wanted}")]
    if deeper:
        return min(deeper, key=len)
    shallower = [name for name in names if wanted.endswith(f"/{name}")]
    return max(shallower, key=len) if shallower else None


def file_anchor(path):
    return hashlib.sha256(path.encode("utf-8")).hexdigest()


def selected_lines(environment, path, commit, file_path, start, end):
    try:
        shown = git(environment, path, "show", f"{commit}:{file_path}", timeout=GH_TIMEOUT_SECONDS)
    except (OSError, subprocess.TimeoutExpired):
        return ""
    if shown.returncode != 0:
        return ""
    lines = shown.stdout.split("\n")[start - 1 : min(end, start + MAX_SELECTION_LINES - 1)]
    return "\n".join(lines)[:MAX_SELECTION_CHARS]


def describe_selection(environment, path, head, base, files, selection):
    described = {"text": str(selection.get("text") or "")[:MAX_SELECTION_CHARS]}
    anchor = str(selection.get("anchor") or "")
    file_path = next((name for name in files if file_anchor(name) == anchor), None) if ANCHOR_PATTERN.match(anchor) else None
    if not file_path:
        return described if described["text"] else None
    described["path"] = file_path
    start = selection.get("start")
    end = selection.get("end") or start
    if not isinstance(start, int) or not isinstance(end, int) or start < 1 or end < start:
        return described
    old_side = selection.get("side") == OLD_SIDE
    commit = base if old_side else head
    described.update({"start": start, "end": end, "old": old_side})
    if commit and not described["text"]:
        described["text"] = selected_lines(environment, path, commit, file_path, start, end)
    return described


def viewer_login(environment):
    viewed = run_gh(environment, ["api", "user", "--jq", ".login"])
    return viewed.stdout.strip() if viewed is not None and viewed.returncode == 0 else ""


def worktree_path(repo, pr, kind=REVIEW_WORKTREE):
    owner, name = repo.lower().split("/")
    return os.path.join(WORKTREE_ROOT, owner, name, f"{kind}-{pr}")


def is_inside_worktree_root(directory):
    root = os.path.realpath(WORKTREE_ROOT)
    return os.path.realpath(directory).startswith(root + os.sep)


def remove_worktree_directory(directory):
    if os.path.islink(directory):
        os.unlink(directory)
    elif os.path.isdir(directory) and is_inside_worktree_root(directory):
        shutil.rmtree(directory, ignore_errors=True)


def discard_changes(environment, directory):
    if not os.path.exists(os.path.join(directory, ".git")) or not is_inside_worktree_root(directory):
        return
    try:
        git(environment, directory, "reset", "--hard", "--quiet", timeout=GH_TIMEOUT_SECONDS)
        git(environment, directory, "clean", "-ffdxq", timeout=GH_TIMEOUT_SECONDS)
    except (OSError, subprocess.TimeoutExpired):
        pass


def prepare_worktree(environment, clone, repo, pr, head, kind=REVIEW_WORKTREE):
    commit = as_commit(head)
    if not commit:
        raise ValueError("The pull request could not be fetched, so there is no commit to check out")
    directory = worktree_path(repo, pr, kind)
    if os.path.exists(os.path.join(directory, ".git")) and is_inside_worktree_root(directory):
        discard_changes(environment, directory)
        checked_git(environment, directory, "checkout", "--detach", "--quiet", commit)
    else:
        remove_worktree_directory(directory)
        os.makedirs(os.path.dirname(directory), exist_ok=True)
        checked_git(environment, clone, "worktree", "prune")
        checked_git(environment, clone, "worktree", "add", "--detach", "--quiet", directory, commit)
    os.utime(directory)
    return directory


def list_worktrees():
    found = []
    try:
        owners = list(os.scandir(WORKTREE_ROOT))
    except OSError:
        return found
    for owner in owners:
        if not owner.is_dir(follow_symlinks=False):
            continue
        for repo in os.scandir(owner.path):
            if not repo.is_dir(follow_symlinks=False):
                continue
            for entry in os.scandir(repo.path):
                if WORKTREE_NAME_PATTERN.match(entry.name):
                    found.append((entry.stat(follow_symlinks=False).st_mtime, f"{owner.name}/{repo.name}", entry.path))
    return sorted(found)


def prune_worktrees(environment, clone_for, keep):
    cutoff = time.time() - RETENTION_DAYS * SECONDS_PER_DAY
    entries = [entry for entry in list_worktrees() if entry[2] != keep]
    expired = [entry for entry in entries if entry[0] < cutoff]
    fresh = [entry for entry in entries if entry[0] >= cutoff]
    surplus = fresh[: max(0, len(fresh) + 1 - MAX_WORKTREES)]
    for _, repo, directory in expired + surplus:
        clone = clone_for(repo)
        try:
            if clone:
                git(environment, clone, "worktree", "remove", "--force", directory, timeout=GH_TIMEOUT_SECONDS)
            remove_worktree_directory(directory)
            if clone:
                git(environment, clone, "worktree", "prune", timeout=GH_TIMEOUT_SECONDS)
        except (OSError, subprocess.TimeoutExpired):
            continue
