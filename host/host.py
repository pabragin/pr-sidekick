#!/usr/bin/env python3
import base64
import json
import os
import re
import shutil
import signal
import struct
import subprocess
import sys
import threading
import time

import checks
import prompts
from checkout import (
    FIX_WORKTREE,
    ISSUE_WORKTREE,
    default_branch,
    fetch_branch,
    as_commit,
    build_index,
    changed_files,
    current_branch,
    describe_selection,
    discard_changes,
    environment_for,
    fetch_pull_request,
    git,
    has_commit,
    is_safe_branch,
    issue_details,
    link_clone,
    linked_issues,
    locate_file,
    can_fix_in_clone,
    signs_commits,
    prepare_worktree,
    prune_worktrees,
    pull_request_details,
    remote_for,
    review_queue,
    review_threads,
    stored_refs,
    viewer_login,
    worktree_path,
)
from engines import DEFAULT_MODEL, ENGINES
from prompts import FULL_ACCESS, READ_ONLY

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
CONFIG_PATH = os.path.join(BASE_DIR, "config.json")
HOST_VERSION = 3
UPDATE_TIMEOUT_SECONDS = 120
MAX_CHUNK_CHARS = 200_000
STDERR_TAIL_CHARS = 2_000
MS_PER_SECOND = 1000
TEXT_FLUSH_SECONDS = 0.15
KILL_GRACE_SECONDS = 3
MAX_HISTORY_ENTRIES = 20
MAX_PATH_CHARS = 1000
MODES = ("review", "ask", "update", "ci", "fix", "threads")
MEDIA_TYPES = {
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".mov": "video/quicktime",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
}
MAX_MEDIA_BYTES = 64 * 1024 * 1024
MEDIA_CHUNK_BYTES = 512 * 1024
MAX_DISMISSED = 30
MAX_DISMISSED_CHARS = 500
NO_THREADS_TEXT = "There are no unresolved review threads on this pull request."
SIGNING_TEXT = "Commits are signed here: if a passphrase window appears, answer it, the run waits for it"
UNEXPECTED_ERROR_TEXT = "The local host hit an unexpected error"
THREADS_UNREADABLE_TEXT = "The review threads could not be read: the GitHub CLI is missing or not signed in."
PULL_REQUEST = "pr"
GITHUB_TOKEN_VARIABLES = frozenset({"GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"})
ISSUE = "issue"
REPOSITORY = "repo"
KINDS = (PULL_REQUEST, ISSUE, REPOSITORY)
MAX_PAGE_CHARS = 2000
ISSUE_MODES = ("ask", "fix")
REPO_PATTERN = re.compile(r"^[A-Za-z0-9_.][A-Za-z0-9_.-]*/[A-Za-z0-9_.][A-Za-z0-9_.-]*$")
PAGE_BOUNDARY = ("", "/", "?", "#")
SESSION_PATTERN = re.compile(r"^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$")
MODEL_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/\[\]-]{0,99}$")
LIMIT_TEXT_PATTERN = re.compile(r"usage limit|hit your .{0,20}limit|limit reached|rate limit|quota", re.IGNORECASE)
LIMIT_WARNING = "allowed_warning"
LIMIT_REJECTED = "rejected"
STAGE_PATTERN = re.compile(r"^[ \t]*\[\[stage:[ \t]*(.+?)[ \t]*\]\][ \t]*$")

write_lock = threading.Lock()
state = {"index": None, "everywhere": False, "process": None, "running": False, "cancelled": False}


def load_config():
    with open(CONFIG_PATH) as config_file:
        return json.load(config_file)


def send(message):
    data = json.dumps(message).encode("utf-8")
    with write_lock:
        sys.stdout.buffer.write(struct.pack("<I", len(data)))
        sys.stdout.buffer.write(data)
        sys.stdout.buffer.flush()


def read_message():
    header = sys.stdin.buffer.read(4)
    if len(header) < 4:
        return None
    length = struct.unpack("<I", header)[0]
    return json.loads(sys.stdin.buffer.read(length).decode("utf-8"))


def is_valid_repo(repo):
    return bool(REPO_PATTERN.match(repo)) and not any(part in (".", "..") for part in repo.split("/"))


def candidates_for(config, repo, refresh=False):
    if state["index"] is None or refresh:
        state["index"] = build_index(environment_for(config), config)
        state["everywhere"] = False
    found = state["index"].get(repo.lower(), [])
    if not found and not state["everywhere"]:
        state["index"] = build_index(environment_for(config), config, everywhere=True)
        state["everywhere"] = True
        found = state["index"].get(repo.lower(), [])
    return found


class TextStream:
    def __init__(self, request_id):
        self.request_id = request_id
        self.buffer = ""
        self.pending = ""
        self.opened = False
        self.flushed_at = time.monotonic()

    def feed(self, text):
        *lines, self.buffer = (self.buffer + text).split("\n")
        for line in lines:
            self.take(line + "\n")
        if time.monotonic() - self.flushed_at >= TEXT_FLUSH_SECONDS:
            self.flush()

    def take(self, line):
        stage = STAGE_PATTERN.match(line.rstrip("\n"))
        if not stage:
            self.pending += line
            return
        self.flush()
        self.opened = False
        send({"type": "stage", "id": self.request_id, "text": stage.group(1)})

    def flush(self):
        self.flushed_at = time.monotonic()
        text = self.pending if self.opened else self.pending.lstrip("\n")
        if not text.strip():
            return
        self.pending = ""
        for start in range(0, len(text), MAX_CHUNK_CHARS):
            send({"type": "text", "id": self.request_id, "text": text[start : start + MAX_CHUNK_CHARS], "append": self.opened})
            self.opened = True

    def close(self):
        if self.buffer:
            self.take(self.buffer)
            self.buffer = ""
        self.flush()
        self.pending = ""
        self.opened = False


def handle_engines(config, message):
    environment = environment_for(config)
    described = {}

    def describe(engine):
        described[engine.id] = engine.describe(config, environment, bool(message.get("refresh")))

    threads = [threading.Thread(target=describe, args=(engine,), daemon=True) for engine in ENGINES.values()]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    engines = [described[engine_id] for engine_id in ENGINES if engine_id in described]
    send({"type": "engines", "id": message.get("id"), "host_version": HOST_VERSION, "engines": engines})


def repos_message(config, repo, refresh=False):
    environment = environment_for(config)
    paths = candidates_for(config, repo, refresh=refresh)
    return {
        "type": "repos",
        "repo": repo,
        "roots": config["roots"],
        "candidates": [{"path": path, "branch": current_branch(environment, path)} for path in paths],
    }


def handle_resolve(config, message):
    repo = str(message.get("repo", ""))
    if not is_valid_repo(repo):
        send({"type": "error", "id": message.get("id"), "message": "Invalid repository name"})
        return
    send({**repos_message(config, repo, refresh=bool(message.get("refresh"))), "id": message.get("id")})


def handle_ownership(config, message):
    repo = str(message.get("repo", ""))
    try:
        pr = int(message.get("pr"))
    except (TypeError, ValueError):
        pr = 0
    change = {}
    viewer = ""
    if is_valid_repo(repo) and pr > 0:
        environment = environment_for(config)
        details = pull_request_details(environment, repo, pr, fields="author,headRefName,isCrossRepository")
        change = describe_change(environment, details, None, None, [])
        viewer = viewer_login(environment)
    send({"type": "ownership", "id": message.get("id"), "own": bool(change.get("own")), "fixable": bool(change.get("fixable")), "viewer": viewer})


def handle_media(config, message):
    request_id = message.get("id")
    path = os.path.realpath(os.path.expanduser(str(message.get("path") or "")))
    mime = MEDIA_TYPES.get(os.path.splitext(path)[1].lower())
    try:
        if not mime or not os.path.isfile(path):
            raise ValueError("This is not a picture or video file on this computer")
        size = os.path.getsize(path)
        if size > MAX_MEDIA_BYTES:
            raise ValueError(f"The file is larger than {MAX_MEDIA_BYTES // (1024 * 1024)} MB")
        with open(path, "rb") as media:
            while chunk := media.read(MEDIA_CHUNK_BYTES):
                send({"type": "media-chunk", "id": request_id, "data": base64.b64encode(chunk).decode("ascii")})
        send({"type": "media-end", "id": request_id, "mime": mime, "size": size})
    except (ValueError, OSError) as error:
        send({"type": "media-error", "id": request_id, "message": str(error)})


def handle_queue(config, message):
    send({"type": "queue", "id": message.get("id"), "items": review_queue(environment_for(config))})


def handle_update(config, message):
    root = os.path.dirname(BASE_DIR)
    environment = environment_for(config)
    try:
        if not os.path.exists(os.path.join(root, ".git")):
            raise ValueError("This copy of PR Sidekick was not installed with git, so it cannot update itself")
        pulled = git(environment, root, "pull", "--ff-only", "--quiet", timeout=UPDATE_TIMEOUT_SECONDS)
        if pulled.returncode != 0:
            raise ValueError(f"git pull failed: {pulled.stderr.strip()[-STDERR_TAIL_CHARS:]}")
        installed = subprocess.run(
            ["bash", os.path.join(root, "install.sh"), *config["roots"]],
            cwd=root,
            env=environment,
            capture_output=True,
            text=True,
            timeout=UPDATE_TIMEOUT_SECONDS,
            stdin=subprocess.DEVNULL,
        )
        if installed.returncode != 0:
            raise ValueError(f"The installer failed: {(installed.stderr or installed.stdout).strip()[-STDERR_TAIL_CHARS:]}")
        send({"type": "updated", "id": message.get("id")})
    except (ValueError, OSError, subprocess.TimeoutExpired) as error:
        send({"type": "update-error", "id": message.get("id"), "message": str(error)})


def handle_link(config, message):
    repo = str(message.get("repo", ""))
    path = str(message.get("path", ""))[:MAX_PATH_CHARS]
    try:
        if not is_valid_repo(repo) or not path.strip() or "\0" in path:
            raise ValueError("Enter the folder of your clone")
        config.update(link_clone(environment_for(config), CONFIG_PATH, repo, path))
        send({**repos_message(config, repo, refresh=True), "id": message.get("id")})
    except (ValueError, OSError) as error:
        send({"type": "link-error", "id": message.get("id"), "message": str(error)})


def handle_head(config, message):
    repo = str(message.get("repo", ""))
    try:
        pr = int(message.get("pr"))
    except (TypeError, ValueError):
        pr = 0
    commit = None
    if is_valid_repo(repo) and pr > 0:
        commit = as_commit(pull_request_details(environment_for(config), repo, pr, fields="headRefOid").get("headRefOid"))
    send({"type": "head", "id": message.get("id"), "repo": repo, "pr": pr, "sha": commit})


def handle_locate(config, message):
    repo = str(message.get("repo", ""))
    path = str(message.get("path", ""))
    cited = str(message.get("file", ""))[:MAX_PATH_CHARS]
    located = None
    try:
        pr = int(message.get("pr") or 0)
        if is_valid_repo(repo) and pr >= 0 and "\0" not in cited and path in candidates_for(config, repo):
            located = locate_file(environment_for(config), path, pr, cited)
    except (TypeError, ValueError):
        pass
    send({"type": "located", "id": message.get("id"), "file": located})


def with_limit(outcome, limit):
    if outcome["type"] != "error":
        return outcome
    rejected = bool(limit) and limit.get("status") == LIMIT_REJECTED
    if not rejected and not LIMIT_TEXT_PATTERN.search(outcome["message"]):
        return outcome
    return {
        "type": "limited",
        "message": outcome["message"],
        "resets_at": limit.get("resets_at") if rejected else None,
        "window": limit.get("window") if rejected else None,
    }


def register_process(process):
    state["process"] = process


def agent_environment(environment, access):
    if access != READ_ONLY:
        return environment
    return {name: value for name, value in environment.items() if name not in GITHUB_TOKEN_VARIABLES}


def run_engine(config, environment, request_id, engine, access, isolated, editing, model, cwd, prompt, session_id):
    started = time.monotonic()
    text = TextStream(request_id)
    outcome = None
    limit = None
    warned = False
    stream = engine.stream(config, agent_environment(environment, access), model, session_id, access, isolated, editing, cwd, prompt, register_process)
    for message in stream:
        kind = message["type"]
        if kind == "text":
            text.feed(message["text"])
            if not message.get("partial"):
                text.close()
            continue
        text.close()
        if kind in ("done", "error"):
            outcome = message
        elif kind == "limit":
            limit = message
            if message.get("status") == LIMIT_WARNING and not warned:
                warned = True
                send({**message, "type": "limit-warning", "id": request_id})
        elif kind != "session" or engine.resumable:
            send({**message, "id": request_id})
    text.close()
    duration_ms = round((time.monotonic() - started) * MS_PER_SECOND)
    if state["cancelled"]:
        return {"type": "done", "cancelled": True}
    if outcome:
        return with_limit({**outcome, "duration_ms": duration_ms}, limit)
    return {"type": "error", "message": f"{engine.label} stopped without an answer"}


def parse_request(config, message):
    request = {
        "repo": str(message.get("repo", "")),
        "path": str(message.get("path", "")),
        "mode": message.get("mode"),
        "text": str(message.get("text") or ""),
        "model": str(message.get("model") or DEFAULT_MODEL),
        "engine": ENGINES.get(message.get("engine")),
        "access": message.get("access") or READ_ONLY,
        "isolated": bool(message.get("worktree")),
        "session_id": message.get("session_id"),
        "since": as_commit(message.get("since")),
        "pr": int(message.get("pr") or 0),
        "kind": message.get("kind") or PULL_REQUEST,
        "page": str(message.get("page") or "")[:MAX_PAGE_CHARS],
    }
    history = message.get("history") or []
    selection = message.get("selection")
    dismissed = message.get("dismissed")
    request["dismissed"] = [text[:MAX_DISMISSED_CHARS] for text in dismissed if isinstance(text, str)][-MAX_DISMISSED:] if isinstance(dismissed, list) else []
    numbered = request["kind"] != REPOSITORY
    if not is_valid_repo(request["repo"]) or request["kind"] not in KINDS or request["mode"] not in MODES:
        raise ValueError("Invalid request")
    allowed_modes = MODES if request["kind"] == PULL_REQUEST else ISSUE_MODES if request["kind"] == ISSUE else ("ask",)
    if (numbered and request["pr"] <= 0) or request["mode"] not in allowed_modes:
        raise ValueError("Invalid request")
    prefix = f"https://github.com/{request['repo']}"
    page = request["page"]
    if page and (not page.startswith(prefix) or page[len(prefix) : len(prefix) + 1] not in PAGE_BOUNDARY or "\n" in page):
        raise ValueError("Invalid page")
    if request["kind"] != PULL_REQUEST:
        request["isolated"] = False
    if request["engine"] is None or not MODEL_PATTERN.match(request["model"]) or request["access"] not in prompts.ACCESS_RULES:
        raise ValueError("Unknown engine, model or access mode")
    if not request["engine"].available(config):
        raise ValueError(f"{request['engine'].label} is not installed")
    if request["mode"] == "ask" and not request["text"].strip():
        raise ValueError("Empty question")
    if request["session_id"] and not SESSION_PATTERN.match(str(request["session_id"])):
        raise ValueError("Invalid session id")
    if not isinstance(history, list) or (selection is not None and not isinstance(selection, dict)):
        raise ValueError("Invalid history or selection")
    if request["path"] not in candidates_for(config, request["repo"]):
        raise ValueError(f"{request['path']} is not a local clone of {request['repo']}")
    if request["mode"] == "fix":
        if request["engine"].readonly:
            raise ValueError(f"{request['engine'].label} runs read-only here. Pick another agent to fix this.")
        request.update({"access": FULL_ACCESS, "isolated": False, "session_id": None})
    if request["mode"] == "threads":
        request["session_id"] = None
        if not request["engine"].readonly:
            request.update({"access": FULL_ACCESS, "isolated": False})
    if request["engine"].readonly or request["isolated"]:
        request["access"] = READ_ONLY
    if request["mode"] == "review" or not request["engine"].resumable:
        request["session_id"] = None
    request["history"] = [turn for turn in history[-MAX_HISTORY_ENTRIES:] if isinstance(turn, dict)]
    request["selection"] = selection
    return request


def describe_change(environment, details, head, base, files):
    author = (details.get("author") or {}).get("login") or ""
    own = bool(author) and author == viewer_login(environment)
    return {
        "type": "change",
        "head": head,
        "base": base,
        "files": files,
        "own": own,
        "fixable": own and bool(details.get("headRefName")) and not details.get("isCrossRepository"),
    }


def fix_place(environment, request, details, head):
    branch = str(details.get("headRefName") or "")
    if not is_safe_branch(branch) or details.get("isCrossRepository"):
        raise ValueError("This pull request comes from a fork or its branch name is unusual, so the fix cannot be pushed from here")
    if current_branch(environment, request["path"]) == branch and can_fix_in_clone(environment, request["path"], head):
        return request["path"], branch, True
    directory = prepare_worktree(environment, request["path"], request["repo"], request["pr"], head, FIX_WORKTREE)
    return directory, branch, False


def note_signing(environment, request_id, path):
    if signs_commits(environment, path):
        send({"type": "step", "id": request_id, "text": SIGNING_TEXT})


def issue_fix(environment, request_id, request, context, remote):
    repo, number, path = request["repo"], request["pr"], request["path"]
    send({"type": "step", "id": request_id, "text": "Preparing a checkout of the default branch"})
    base = default_branch(environment, repo)
    commit = fetch_branch(environment, path, remote, base)
    directory = prepare_worktree(environment, path, repo, number, commit, ISSUE_WORKTREE)
    note_signing(environment, request_id, directory)
    prompt = prompts.issue_fix_prompt(context, request["history"], repo, number, base, remote, request["text"])
    editing = {"commands": prompts.issue_fix_commands(remote), "denied": prompts.issue_fix_denials(base)}
    return prompt, directory, editing


def page_prompt(environment, request_id, request, resumed):
    repo, number, access = request["repo"], request["pr"], request["access"]
    context = ""
    remote = remote_for(environment, request["path"], repo)
    if not resumed and request["kind"] == ISSUE:
        send({"type": "step", "id": request_id, "text": f"Reading issue #{number}"})
        context = prompts.issue_context(access, repo, number, issue_details(environment, repo, number), remote)
    elif not resumed:
        context = prompts.repository_context(access, repo, remote)
    if request["mode"] == "fix":
        return issue_fix(environment, request_id, request, context, remote)
    selection = request["selection"]
    described = {"text": str(selection.get("text") or "")[:MAX_PAGE_CHARS * 10]} if selection and selection.get("text") else None
    page = request["page"] if request["kind"] == REPOSITORY else ""
    history = [] if resumed else request["history"]
    return prompts.page_prompt(context, history, page, described, request["text"], access, resumed), request["path"], None


def tidy_worktrees(config, environment, keep):
    try:
        prune_worktrees(environment, lambda name: next(iter(candidates_for(config, name)), None), keep)
    except OSError:
        pass


def finished_with(request_id, text):
    send({"type": "text", "id": request_id, "text": text, "append": False})
    return {"type": "done", "duration_ms": 0}


def run(config, message):
    request_id = message.get("id")
    environment = environment_for(config)
    outcome = None
    worktree = None
    try:
        request = parse_request(config, message)
        engine, repo, pr, path, mode = request["engine"], request["repo"], request["pr"], request["path"], request["mode"]
        access, isolated, session_id = request["access"], request["isolated"], request["session_id"]
        resumed = bool(session_id)
        if request["kind"] != PULL_REQUEST:
            send({"type": "access", "id": request_id, "access": access})
            prompt, cwd, editing = page_prompt(environment, request_id, request, resumed)
            if state["cancelled"]:
                raise InterruptedError
            send({"type": "step", "id": request_id, "text": f"Starting {engine.label}"})
            model = None if request["model"] == DEFAULT_MODEL else request["model"]
            outcome = run_engine(config, environment, request_id, engine, access, False, editing, model, cwd, prompt, session_id)
            return
        quick = mode == "ask" and resumed
        details = {}
        if quick:
            head, base = stored_refs(environment, path, pr)
        else:
            send({"type": "step", "id": request_id, "text": f"Fetching pull request #{pr}"})
            details = pull_request_details(environment, repo, pr)
            head, base = fetch_pull_request(environment, path, pr, details.get("baseRefName"), remote_for(environment, path, repo))
        files = changed_files(environment, path, base, head) if request["selection"] or not quick else []
        change = None if quick else describe_change(environment, details, head, base, files)
        if change:
            send({**change, "access": access, "id": request_id})
        else:
            send({"type": "access", "id": request_id, "access": access})
        cwd = path
        if isolated:
            worktree = worktree_path(repo, pr)
            if not quick or not os.path.isdir(worktree):
                send({"type": "step", "id": request_id, "text": "Preparing the worktree"})
                prune_worktrees(environment, lambda name: next(iter(candidates_for(config, name)), None), worktree)
                prepare_worktree(environment, path, repo, pr, head)
            cwd = worktree
        if state["cancelled"]:
            raise InterruptedError
        editing = None
        selection = describe_selection(environment, path, head, base, files, request["selection"]) if request["selection"] else None
        issues = [] if resumed else linked_issues(environment, repo, pr, details)
        if issues:
            listed = ", ".join(issue["reference"] for issue in issues)
            send({"type": "step", "id": request_id, "text": f"Reading linked issues: {listed}"})
        context = "" if resumed else prompts.context_block(engine, access, repo, pr, details, head, base, isolated, issues)
        history = [] if resumed else request["history"]
        if mode == "review":
            prompt = prompts.review_prompt(context, request["dismissed"])
        elif mode == "ask":
            if resumed:
                prompt = prompts.follow_up_prompt(access, selection, request["text"])
            else:
                prompt = prompts.ask_prompt(context, history, selection, request["text"])
        elif mode == "fix":
            send({"type": "step", "id": request_id, "text": "Preparing the branch"})
            cwd, branch, in_clone = fix_place(environment, request, details, head)
            note_signing(environment, request_id, cwd)
            remote = remote_for(environment, path, repo)
            editing = {"commands": prompts.fix_commands(branch, in_clone, remote)}
            prompt = prompts.fix_prompt(context, history, branch, in_clone, remote, head, request["text"])
        elif mode == "threads":
            send({"type": "step", "id": request_id, "text": "Reading the review threads"})
            threads = review_threads(environment, repo, pr)
            if not threads:
                outcome = finished_with(request_id, THREADS_UNREADABLE_TEXT if threads is None else NO_THREADS_TEXT)
                return
            if change["fixable"] and access == FULL_ACCESS:
                send({"type": "step", "id": request_id, "text": "Preparing the branch"})
                cwd, branch, in_clone = fix_place(environment, request, details, head)
                note_signing(environment, request_id, cwd)
                remote = remote_for(environment, path, repo)
                editing = {"commands": prompts.fix_commands(branch, in_clone, remote)}
                prompt = prompts.threads_prompt(context, history, branch, in_clone, remote, head, threads)
            else:
                prompt = prompts.threads_summary_prompt(context, history, threads)
        elif mode == "update":
            since = request["since"] if has_commit(environment, path, request["since"]) else None
            if since and head and head.startswith(since):
                outcome = finished_with(request_id, "There are no new commits since the last review.")
                return
            prompt = prompts.update_prompt(context, history, since, head, request["dismissed"])
        else:
            send({"type": "step", "id": request_id, "text": "Reading the failing checks"})
            collected = checks.collect(environment, repo, pr, details.get("baseRefName"), lambda: state["cancelled"])
            if collected == []:
                outcome = finished_with(request_id, "No checks are failing on this pull request.")
                return
            if collected:
                send({"type": "checks", "id": request_id, "failing": len(collected)})
            prompt = prompts.ci_prompt(context, history, collected)
        if state["cancelled"]:
            raise InterruptedError
        send({"type": "step", "id": request_id, "text": f"Starting {engine.label}"})
        selected_model = None if request["model"] == DEFAULT_MODEL else request["model"]
        outcome = run_engine(config, environment, request_id, engine, access, isolated, editing, selected_model, cwd, prompt, session_id)
    except InterruptedError:
        outcome = {"type": "done", "cancelled": True}
    except (ValueError, TypeError, OSError, subprocess.TimeoutExpired) as error:
        outcome = {"type": "error", "message": str(error)}
    except Exception as error:
        outcome = {"type": "error", "message": f"{UNEXPECTED_ERROR_TEXT}: {error!r}"}
    finally:
        if worktree:
            discard_changes(environment, worktree)
        tidy_worktrees(config, environment, worktree)
        state["process"] = None
        state["running"] = False
        if outcome:
            send({**outcome, "id": request_id})


def clone(config, message):
    request_id = message.get("id")
    outcome = None
    destination = None
    created = False
    try:
        repo = str(message.get("repo", ""))
        root = str(message.get("root", ""))
        if not is_valid_repo(repo) or root not in config["roots"]:
            raise ValueError("Invalid clone request")
        destination = os.path.join(os.path.expanduser(root), repo.split("/")[1])
        if os.path.exists(destination):
            raise ValueError(f"{destination} already exists")
        send({"type": "step", "id": request_id, "text": f"Cloning {repo} into {destination}"})
        created = True
        process = subprocess.Popen(
            ["gh", "repo", "clone", repo, destination],
            env=environment_for(config),
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            text=True,
            start_new_session=True,
        )
        state["process"] = process
        errors = process.communicate()[1]
        if state["cancelled"]:
            raise InterruptedError
        if process.returncode != 0:
            raise ValueError(errors.strip()[-STDERR_TAIL_CHARS:] or "Clone failed")
        created = False
        outcome = repos_message(config, repo, refresh=True)
    except InterruptedError:
        outcome = {"type": "done", "cancelled": True}
    except (ValueError, OSError) as error:
        outcome = {"type": "error", "message": str(error)}
    except Exception as error:
        outcome = {"type": "error", "message": f"{UNEXPECTED_ERROR_TEXT}: {error!r}"}
    finally:
        if created:
            shutil.rmtree(destination, ignore_errors=True)
        state["process"] = None
        state["running"] = False
        send({**outcome, "id": request_id})


def start_task(config, message, task):
    if state["running"]:
        send({"type": "error", "id": message.get("id"), "message": "Another request is still running"})
        return
    state["running"] = True
    state["cancelled"] = False
    threading.Thread(target=task, args=(config, message), daemon=True).start()


def handle_run(config, message):
    start_task(config, message, run)


def handle_clone(config, message):
    start_task(config, message, clone)


def signal_group(process, signal_number):
    if process.poll() is not None:
        return
    try:
        os.killpg(process.pid, signal_number)
    except OSError:
        pass


def stop_process():
    process = state["process"]
    if process is None or process.poll() is not None:
        return
    state["cancelled"] = True
    signal_group(process, signal.SIGTERM)
    timer = threading.Timer(KILL_GRACE_SECONDS, signal_group, args=(process, signal.SIGKILL))
    timer.daemon = True
    timer.start()


def handle_cancel(config, message):
    state["cancelled"] = True
    stop_process()


HANDLERS = {
    "engines": handle_engines,
    "resolve": handle_resolve,
    "head": handle_head,
    "link": handle_link,
    "update": handle_update,
    "queue": handle_queue,
    "media": handle_media,
    "ownership": handle_ownership,
    "locate": handle_locate,
    "run": handle_run,
    "clone": handle_clone,
    "cancel": handle_cancel,
}


def main():
    config = load_config()
    try:
        while True:
            message = read_message()
            if message is None:
                break
            handler = HANDLERS.get(message.get("type"))
            if handler:
                handler(config, message)
    finally:
        process = state["process"]
        stop_process()
        if process is not None:
            try:
                process.wait(timeout=KILL_GRACE_SECONDS)
            except subprocess.TimeoutExpired:
                signal_group(process, signal.SIGKILL)


if __name__ == "__main__":
    main()
