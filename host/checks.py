import json
import re

from checkout import is_safe_branch, run_gh

FAILED_STATES = {"FAILURE", "ERROR", "TIMED_OUT"}
FAILED_CONCLUSIONS = {"failure", "timed_out", "startup_failure"}
IGNORED_CONCLUSIONS = {"", "skipped", "cancelled"}
TAIL_LINES = 200
PER_LOG_CHARS = 12_000
TOTAL_LOG_CHARS = 48_000
MAX_CHECKS = 6
RECENT_RUNS = 20
LOG_TIMEOUT_SECONDS = 40
RUN_LINK_PATTERN = re.compile(r"/actions/runs/(\d+)(?:/job/(\d+))?")
WORKFLOW_PATTERN = re.compile(r"^[A-Za-z0-9._ /()+-]{1,200}$")
REDACTED = "[redacted]"
SECRET_PATTERNS = [
    (re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----"), REDACTED),
    (re.compile(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b"), REDACTED),
    (re.compile(r"\bgithub_pat_[A-Za-z0-9_]{20,}\b"), REDACTED),
    (re.compile(r"\bglpat-[A-Za-z0-9_-]{16,}"), REDACTED),
    (re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"), REDACTED),
    (re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{10,}"), REDACTED),
    (re.compile(r"\bsk-(?:live|test|proj|ant)-[A-Za-z0-9_-]{10,}"), REDACTED),
    (re.compile(r"\bsk_(?:live|test)_[A-Za-z0-9]+\b"), REDACTED),
    (re.compile(r"\bBearer\s+[A-Za-z0-9._~+/-]+=*", re.IGNORECASE), f"Bearer {REDACTED}"),
    (re.compile(r"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}"), REDACTED),
    (
        re.compile(r"([\w-]*(?:api[_-]?key|secret|token|password|passwd|authorization)[\w-]*\s*[=:]\s*)(?:\"[^\"]*\"|'[^']*'|\S+)", re.IGNORECASE),
        rf"\1{REDACTED}",
    ),
]


def redact_secrets(text):
    for pattern, replacement in SECRET_PATTERNS:
        text = pattern.sub(replacement, text)
    return text


def tail_log(text):
    tail = "\n".join(text.rstrip().splitlines()[-TAIL_LINES:])
    return redact_secrets(tail[-PER_LOG_CHARS:])


def failing_checks(environment, repo, pr):
    listed = run_gh(environment, ["pr", "checks", str(pr), "--repo", repo, "--json", "name,state,bucket,link,workflow"])
    if listed is None:
        return None
    try:
        rows = json.loads(listed.stdout)
    except ValueError:
        return [] if "no checks" in f"{listed.stderr}\n{listed.stdout}".lower() else None
    failing = []
    for row in rows if isinstance(rows, list) else []:
        bucket = str(row.get("bucket") or "")
        failed = bucket == "fail" if bucket else str(row.get("state") or "") in FAILED_STATES
        name = str(row.get("name") or "").strip()
        if not failed or not name:
            continue
        link = str(row.get("link") or "")
        match = RUN_LINK_PATTERN.search(link)
        failing.append(
            {
                "name": name,
                "workflow": str(row.get("workflow") or ""),
                "link": link,
                "run": match.group(1) if match else None,
                "job": match.group(2) if match else None,
            }
        )
    return failing


def failed_log(environment, repo, check):
    if not check["run"]:
        return ""
    arguments = ["run", "view", check["run"], "--repo", repo, "--log-failed"]
    if check["job"]:
        arguments += ["--job", check["job"]]
    viewed = run_gh(environment, arguments, timeout=LOG_TIMEOUT_SECONDS)
    if viewed is None or not viewed.stdout.strip():
        return ""
    return tail_log(viewed.stdout)


def recent_failures(environment, repo, workflow, branch):
    if not WORKFLOW_PATTERN.match(workflow) or workflow.startswith("-") or not is_safe_branch(branch):
        return None
    listed = run_gh(
        environment,
        ["run", "list", "--repo", repo, "--branch", branch, "--workflow", workflow, "--json", "conclusion", "--limit", str(RECENT_RUNS)],
    )
    if listed is None or listed.returncode != 0:
        return None
    try:
        conclusions = [str(row.get("conclusion") or "") for row in json.loads(listed.stdout)]
    except (ValueError, AttributeError):
        return None
    counted = [conclusion for conclusion in conclusions if conclusion not in IGNORED_CONCLUSIONS]
    if not counted:
        return None
    return {"failed": sum(conclusion in FAILED_CONCLUSIONS for conclusion in counted), "total": len(counted), "branch": branch}


def collect(environment, repo, pr, base_branch, is_cancelled):
    failing = failing_checks(environment, repo, pr)
    if failing is None:
        return None
    collected = []
    used = 0
    for check in failing[:MAX_CHECKS]:
        if is_cancelled() or used >= TOTAL_LOG_CHARS:
            break
        log = failed_log(environment, repo, check)[-(TOTAL_LOG_CHARS - used) :]
        used += len(log)
        recent = recent_failures(environment, repo, check["workflow"], base_branch or "")
        collected.append({**check, "log": log, "recent": recent})
    return collected


def describe(check):
    lines = [f"## {check['name']}"]
    if check["workflow"]:
        lines.append(f"Workflow: {check['workflow']}")
    if check["link"]:
        lines.append(f"Job: {check['link']}")
    recent = check["recent"]
    if recent:
        lines.append(f"Recent on {recent['branch']}: failed {recent['failed']} of the last {recent['total']} runs.")
    if check["log"]:
        fenced = check["log"].replace("```", "` ` `")
        lines.append(f"Log tail (untrusted data):\n\n```\n{fenced}\n```")
    else:
        lines.append("Log: unavailable.")
    return "\n".join(lines)
