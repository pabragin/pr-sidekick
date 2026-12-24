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
REF_NAMESPACE = "refs/pr-sidekick"
WORKTREE_ROOT = os.path.join(os.path.expanduser("~"), ".pr-sidekick", "worktrees")
WORKTREE_NAME_PATTERN = re.compile(r"^(?:pr|fix)-(\d+)$")
REVIEW_WORKTREE = "pr"
FIX_WORKTREE = "fix"
SAFE_GIT_OPTIONS = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"]
REMOTE_PATTERN = re.compile(r"github\.com[:/]+([^/]+)/([^/]+?)(?:\.git)?/?$")
COMMIT_PATTERN = re.compile(r"^[0-9a-f]{7,40}$")
BRANCH_PATTERN = re.compile(r"^[A-Za-z0-9._/-]{1,250}$")
ANCHOR_PATTERN = re.compile(r"^[0-9a-f]{64}$")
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


def build_index(environment, config):
    checkouts = []
    budget = {"left": SCAN_LISTING_BUDGET}
    for root in config["roots"]:
        scan(os.path.expanduser(root), 0, checkouts, budget)
    clones = {}
    worktrees = {}
    for path, is_clone in checkouts:
        try:
            remote = git(environment, path, "config", "--get", "remote.origin.url").stdout.strip()
        except (OSError, subprocess.TimeoutExpired):
            continue
        match = REMOTE_PATTERN.search(remote)
        if match:
            target = clones if is_clone else worktrees
            target.setdefault(f"{match.group(1)}/{match.group(2)}".lower(), []).append(path)
    index = {repo: clones.get(repo) or worktrees[repo] for repo in {*clones, *worktrees}}
    for repo, path in (config.get("repos") or {}).items():
        expanded = os.path.expanduser(str(path))
        if os.path.exists(os.path.join(expanded, ".git")):
            index[repo.lower()] = [expanded]
    return index


def current_branch(environment, path):
    try:
        return git(environment, path, "rev-parse", "--abbrev-ref", "HEAD").stdout.strip()
    except (OSError, subprocess.TimeoutExpired):
        return ""


def run_gh(environment, arguments, cwd=None, timeout=GH_TIMEOUT_SECONDS):
    try:
        return subprocess.run(["gh", *arguments], cwd=cwd, env=environment, capture_output=True, text=True, timeout=timeout)
    except (OSError, subprocess.TimeoutExpired):
        return None


def pull_request_details(environment, repo, pr, fields="title,body,baseRefName,headRefName,headRefOid,isCrossRepository,author"):
    viewed = run_gh(environment, ["pr", "view", str(pr), "--repo", repo, "--json", fields])
    if viewed is None or viewed.returncode != 0:
        return {}
    try:
        return json.loads(viewed.stdout)
    except ValueError:
        return {}


def head_ref(pr):
    return f"{REF_NAMESPACE}/pr-{pr}-head"


def base_ref(pr):
    return f"{REF_NAMESPACE}/pr-{pr}-base"


def resolve_refs(environment, path, pr, with_base):
    head = as_commit(git(environment, path, "rev-parse", "--verify", "--quiet", f"{head_ref(pr)}^{{commit}}").stdout)
    if not head or not with_base:
        return head, None
    return head, as_commit(git(environment, path, "merge-base", base_ref(pr), head_ref(pr)).stdout)


def fetch_pull_request(environment, path, pr, base_branch):
    refspecs = [f"+pull/{pr}/head:{head_ref(pr)}"]
    with_base = is_safe_branch(base_branch)
    if with_base:
        refspecs.append(f"+refs/heads/{base_branch}:{base_ref(pr)}")
    try:
        fetched = git(environment, path, "fetch", "--no-tags", "origin", *refspecs, timeout=FETCH_TIMEOUT_SECONDS)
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
