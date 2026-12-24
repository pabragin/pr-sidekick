import json
import shlex
import shutil

DEFAULT_MODEL = "default"
READ_ONLY = "read"
FULL_ACCESS = "full"
SHELL_WRAPPER_ARGUMENTS = 3


def relative_path(path, cwd):
    prefix = cwd.rstrip("/") + "/"
    return path[len(prefix) :] if path.startswith(prefix) else path


class Engine:
    id = ""
    label = ""
    models = []
    tool_note = ""

    def executable(self, config):
        return config.get(self.id) or self.id

    def available(self, config):
        return shutil.which(self.executable(config), path=config["path"]) is not None

    def describe(self, config):
        extra = [{"id": model, "label": model} for model in (config.get("models") or {}).get(self.id, [])]
        return {
            "id": self.id,
            "label": self.label,
            "available": self.available(config),
            "models": [{"id": model_id, "label": label} for model_id, label in self.models] + extra,
        }


class ClaudeEngine(Engine):
    id = "claude"
    label = "Claude"
    models = [
        (DEFAULT_MODEL, "Default"),
        ("fable", "Fable"),
        ("opus", "Opus"),
        ("sonnet", "Sonnet"),
        ("haiku", "Haiku"),
    ]
    tool_note = (
        "- Bash runs only single `gh pr view`, `gh pr diff`, `git show`, `git diff`, `git log` and `git blame` commands. "
        "Pipes, redirects, `;`, `&&` and `git -C` are denied, so use Read, Grep and Glob for everything else."
    )
    available_tools = "Read,Grep,Glob,Bash"
    allowed_tools = [
        "Read",
        "Grep",
        "Glob",
        "Bash(gh pr diff:*)",
        "Bash(gh pr view:*)",
        "Bash(git diff:*)",
        "Bash(git log:*)",
        "Bash(git show:*)",
        "Bash(git blame:*)",
    ]
    disallowed_tools = [
        "Bash(git diff * --output*)",
        "Bash(git log * --output*)",
        "Bash(git show * --output*)",
        "Bash(git diff --output*)",
        "Bash(git log --output*)",
        "Bash(git show --output*)",
        "Bash(gh pr view * --web*)",
        "Bash(gh pr diff * --web*)",
    ]
    session_settings = json.dumps({"disableAllHooks": True})

    def command(self, config, model, session_id, access):
        command = [self.executable(config), "-p", "--output-format", "stream-json", "--verbose"]
        if access == READ_ONLY:
            command += [
                "--strict-mcp-config",
                "--settings",
                self.session_settings,
                "--permission-mode",
                "dontAsk",
                "--tools",
                self.available_tools,
                "--allowedTools",
                *self.allowed_tools,
                "--disallowedTools",
                *self.disallowed_tools,
            ]
        if session_id:
            command += ["--resume", session_id]
        if model:
            command += ["--model", model]
        return command

    def describe_tool(self, block, cwd):
        name = block.get("name")
        tool_input = block.get("input") or {}
        if name == "Bash":
            command = str(tool_input.get("command") or "")
            return {"type": "step", "text": str(tool_input.get("description") or command), "detail": command}
        if name == "Read":
            return {"type": "step", "text": f"Read {relative_path(str(tool_input.get('file_path') or ''), cwd)}"}
        if name == "Grep":
            return {"type": "step", "text": f"Search for {tool_input.get('pattern')}"}
        if name == "Glob":
            return {"type": "step", "text": f"Find files {tool_input.get('pattern')}"}
        detail = next(
            (str(tool_input[key]) for key in ("description", "skill", "file_path", "query", "subject") if tool_input.get(key)),
            "",
        )
        return {"type": "step", "text": f"{name} {relative_path(detail, cwd)}".strip()}

    def parse(self, event, cwd):
        kind = event.get("type")
        if kind == "system" and event.get("subtype") == "init":
            return [{"type": "session", "session_id": event.get("session_id")}]
        if kind == "assistant":
            messages = []
            for block in (event.get("message") or {}).get("content") or []:
                if block.get("type") == "text" and block.get("text") and not event.get("parent_tool_use_id"):
                    messages.append({"type": "text", "text": block["text"]})
                elif block.get("type") == "tool_use":
                    messages.append(self.describe_tool(block, cwd))
            return messages
        if kind == "rate_limit_event":
            info = event.get("rate_limit_info") or {}
            window = info.get("rateLimitType")
            return [
                {
                    "type": "limit",
                    "status": info.get("status"),
                    "resets_at": info.get("resetsAt"),
                    "window": window,
                    "utilization": ((info.get("unifiedWindows") or {}).get(window) or {}).get("utilization"),
                }
            ]
        if kind == "result":
            if event.get("is_error"):
                return [{"type": "error", "message": str(event.get("result") or "Claude reported an error")}]
            return [{"type": "done", "cost_usd": event.get("total_cost_usd")}]
        return []


class CodexEngine(Engine):
    id = "codex"
    label = "Codex"
    models = [(DEFAULT_MODEL, "Default")]
    tool_note = "- The sandbox is read-only and has no network access, so use local git commands and file reads only."
    overrides = {
        READ_ONLY: ["-c", 'approval_policy="never"', "-c", 'sandbox_mode="read-only"'],
        FULL_ACCESS: ["-c", 'approvals_reviewer="auto_review"', "-c", 'sandbox_mode="workspace-write"'],
    }

    def command(self, config, model, session_id, access):
        command = [self.executable(config), "exec"]
        if session_id:
            command += ["resume", session_id]
        command += ["--json", *self.overrides[access]]
        if model:
            command += ["-m", model]
        return command + ["-"]

    def describe_command(self, command):
        try:
            arguments = shlex.split(command)
        except ValueError:
            return command
        if len(arguments) == SHELL_WRAPPER_ARGUMENTS and arguments[1] == "-lc":
            return arguments[2]
        return command

    def parse(self, event, cwd):
        kind = event.get("type")
        item = event.get("item") or {}
        if kind == "thread.started":
            return [{"type": "session", "session_id": event.get("thread_id")}]
        if kind == "item.started" and item.get("type") == "command_execution":
            return [{"type": "step", "text": self.describe_command(str(item.get("command") or ""))}]
        if kind == "item.completed" and item.get("type") == "agent_message" and item.get("text"):
            return [{"type": "text", "text": item["text"]}]
        if kind == "turn.completed":
            return [{"type": "done"}]
        if kind == "turn.failed":
            return [{"type": "error", "message": str((event.get("error") or {}).get("message") or "Codex failed")}]
        if kind == "error":
            return [{"type": "error", "message": str(event.get("message") or "Codex reported an error")}]
        return []


ENGINES = {engine.id: engine for engine in (ClaudeEngine(), CodexEngine())}
