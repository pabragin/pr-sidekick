import json
import os
import re
import shlex
import shutil
import signal
import subprocess
import tempfile
import threading
import time

from acp import RESULT, AcpClient, AcpError
from prompts import FULL_ACCESS, READ_ONLY

DEFAULT_MODEL = "default"
SHELL_WRAPPER_ARGUMENTS = 3
STATUS_TIMEOUT_SECONDS = 20
PROBE_TIMEOUT_SECONDS = 20
DISPOSE_TIMEOUT_SECONDS = 3
STDERR_TAIL_CHARS = 2_000
MAX_STEP_CHARS = 120
MODEL_FIELDS = 3
READY = "ready"
NOT_INSTALLED = "not_installed"
NOT_SIGNED_IN = "not_signed_in"
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
MODEL_CACHE_SECONDS = 6 * 60 * 60
NOT_SIGNED_IN_PATTERN = re.compile(r"not logged in|not authenticated|not signed in", re.IGNORECASE)
MODE_FLAG_PATTERN = re.compile(r"--mode(?![A-Za-z0-9-])")


def relative_path(path, cwd):
    prefix = cwd.rstrip("/") + "/"
    return path[len(prefix) :] if path.startswith(prefix) else path


def clip(text):
    text = " ".join(str(text).split())
    return text if len(text) <= MAX_STEP_CHARS else text[: MAX_STEP_CHARS - 1] + "…"


def output_of(command, environment, timeout=STATUS_TIMEOUT_SECONDS):
    try:
        finished = subprocess.run(command, env=environment, capture_output=True, text=True, timeout=timeout, stdin=subprocess.DEVNULL)
    except (OSError, subprocess.TimeoutExpired):
        return ""
    return finished.stdout + finished.stderr


def spawn(command, cwd, environment):
    return subprocess.Popen(
        command,
        cwd=cwd,
        env=environment,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        start_new_session=True,
    )


def kill_group(process):
    try:
        os.killpg(process.pid, signal.SIGKILL)
    except OSError:
        pass


def dispose(process):
    kill_group(process)
    try:
        process.wait(timeout=DISPOSE_TIMEOUT_SECONDS)
    except subprocess.TimeoutExpired:
        pass
    for pipe in (process.stdin, process.stdout, process.stderr):
        try:
            pipe.close()
        except OSError:
            pass


def collect_stderr(process):
    chunks = []
    reader = threading.Thread(target=lambda: chunks.append(process.stderr.read()), daemon=True)
    reader.start()

    def tail():
        reader.join(timeout=1)
        return "".join(chunks).strip()[-STDERR_TAIL_CHARS:]

    return tail


class Engine:
    id = ""
    label = ""
    binaries = ()
    models = []
    tool_note = ""
    readonly = False
    resumable = True
    install_step = {}
    sign_in_step = {}
    status_arguments = []

    def executable(self, config):
        configured = config.get(self.id)
        for candidate in [configured] if configured else self.binaries:
            found = shutil.which(candidate, path=config["path"])
            if found:
                return found
        return None

    def available(self, config):
        return self.executable(config) is not None

    def signed_in(self, executable, environment):
        return not NOT_SIGNED_IN_PATTERN.search(output_of([executable, *self.status_arguments], environment))

    def model_cache_path(self):
        return os.path.join(BASE_DIR, f"models-{self.id}.json")

    def cached_models(self):
        try:
            with open(self.model_cache_path()) as cache_file:
                cache = json.load(cache_file)
            return cache["at"], [tuple(str(part) for part in model) for model in cache["models"] if len(model) == MODEL_FIELDS]
        except (OSError, ValueError, KeyError, TypeError):
            return 0, []

    def remember_models(self, models):
        try:
            with open(self.model_cache_path(), "w") as cache_file:
                json.dump({"at": time.time(), "models": models}, cache_file)
        except OSError:
            pass

    def probe_models(self, config, environment):
        return []

    def model_list(self, config, environment, ready, refresh):
        cached_at, models = self.cached_models()
        if ready and (refresh or time.time() - cached_at > MODEL_CACHE_SECONDS):
            probed = self.probe_models(config, environment)
            if probed:
                models = probed
                self.remember_models(models)
        listed = {model_id for model_id, _, _ in models}
        return [*[model for model in self.models if model[0] not in listed], *models]

    def describe(self, config, environment, refresh=False):
        executable = self.executable(config)
        if not executable:
            state, fix = NOT_INSTALLED, [self.install_step, self.sign_in_step]
        elif not self.signed_in(executable, environment):
            state, fix = NOT_SIGNED_IN, [self.sign_in_step]
        else:
            state, fix = READY, []
        extra = [(model, model, "") for model in (config.get("models") or {}).get(self.id, [])]
        return {
            "id": self.id,
            "label": self.label,
            "state": state,
            "available": state == READY,
            "readonly": self.readonly,
            "resumable": self.resumable,
            "fix": fix,
            "models": [
                {"id": model_id, "label": label, "description": description}
                for model_id, label, description in [*self.model_list(config, environment, state == READY, refresh), *extra]
            ],
        }

    def parser(self, cwd):
        raise NotImplementedError

    def command(self, config, model, session_id, access, isolated, editing):
        raise NotImplementedError

    def place_arguments(self, environment, access, path):
        return []

    def stream(self, config, environment, model, session_id, access, isolated, editing, path, prompt, register):
        command = [*self.command(config, model, session_id, access, isolated, editing), *self.place_arguments(environment, access, path)]
        process = spawn(command, path, environment)
        register(process)
        stderr_tail = collect_stderr(process)
        process.stdin.write(prompt)
        process.stdin.close()
        parse = self.parser(path)
        finished = False
        for line in process.stdout:
            try:
                event = json.loads(line)
            except ValueError:
                continue
            for message in parse(event):
                finished = finished or message["type"] in ("done", "error")
                yield message
        return_code = process.wait()
        if not finished:
            yield {"type": "error", "message": stderr_tail() or f"{self.label} exited with code {return_code}"}


class ClaudeEngine(Engine):
    id = "claude"
    label = "Claude"
    binaries = ("claude",)
    models = [
        (DEFAULT_MODEL, "Default", "The model configured in Claude Code"),
        ("fable", "Fable", "Most capable, slowest"),
        ("opus", "Opus", "Strong reasoning"),
        ("sonnet", "Sonnet", "Balanced"),
        ("haiku", "Haiku", "Fastest, for light questions"),
    ]
    tool_note = (
        "- Bash runs only single `gh pr view`, `gh pr diff`, `git show`, `git diff` and `git log` commands. "
        "Pipes, redirects, `;`, `&&` and `git -C` are denied, so use Read, Grep and Glob for everything else."
    )
    install_step = {"text": "Install Claude Code", "command": "curl -fsSL https://claude.ai/install.sh | bash"}
    sign_in_step = {"text": "Run Claude Code once and complete the sign-in, then quit it", "command": "claude"}
    status_arguments = ["auth", "status"]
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
    ]
    disallowed_tools = [
        "Bash(git blame:*)",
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
    edit_tools = ["Edit", "Write", "MultiEdit", "NotebookEdit"]

    def signed_in(self, executable, environment):
        try:
            return json.loads(output_of([executable, *self.status_arguments], environment)).get("loggedIn") is not False
        except (ValueError, AttributeError):
            return True

    def probe_models(self, config, environment):
        command = [self.executable(config), "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"]
        with tempfile.TemporaryDirectory() as directory:
            process = spawn(command, directory, environment)
            timer = threading.Timer(PROBE_TIMEOUT_SECONDS, kill_group, args=(process,))
            timer.start()
            try:
                request = {"type": "control_request", "request_id": "models", "request": {"subtype": "initialize"}}
                process.stdin.write(json.dumps(request) + "\n")
                process.stdin.flush()
                for line in process.stdout:
                    try:
                        event = json.loads(line)
                    except ValueError:
                        continue
                    if event.get("type") != "control_response":
                        continue
                    offered = ((event.get("response") or {}).get("response") or {}).get("models") or []
                    return [
                        (str(model["value"]), str(model.get("displayName") or model["value"]), str(model.get("description") or ""))
                        for model in offered
                        if model.get("value")
                    ]
                return []
            except (OSError, AttributeError, TypeError, KeyError):
                return []
            finally:
                timer.cancel()
                dispose(process)

    def command(self, config, model, session_id, access, isolated, editing):
        command = [self.executable(config), "-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages"]
        if editing:
            command += ["--allowedTools", *self.edit_tools, *[f"Bash({rule})" for rule in editing["commands"]]]
            if editing.get("denied"):
                command += ["--disallowedTools", *[f"Bash({rule})" for rule in editing["denied"]]]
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
        if access == READ_ONLY:
            command.append("--restricted")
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

    def describe_limit(self, event):
        info = event.get("rate_limit_info") or {}
        window = info.get("rateLimitType")
        return {
            "type": "limit",
            "status": info.get("status"),
            "resets_at": info.get("resetsAt"),
            "window": window,
            "utilization": ((info.get("unifiedWindows") or {}).get(window) or {}).get("utilization"),
        }

    def parser(self, cwd):
        streamed = {"text": False}

        def parse(event):
            kind = event.get("type")
            nested = bool(event.get("parent_tool_use_id"))
            if kind == "system" and event.get("subtype") == "init":
                return [{"type": "session", "session_id": event.get("session_id")}]
            if kind == "stream_event":
                delta = (event.get("event") or {}).get("delta") or {}
                if nested or delta.get("type") != "text_delta" or not delta.get("text"):
                    return []
                streamed["text"] = True
                return [{"type": "text", "text": delta["text"], "partial": True}]
            if kind == "assistant":
                messages = []
                for block in (event.get("message") or {}).get("content") or []:
                    if block.get("type") == "text" and block.get("text") and not nested and not streamed["text"]:
                        messages.append({"type": "text", "text": block["text"]})
                    elif block.get("type") == "tool_use":
                        messages.append(self.describe_tool(block, cwd))
                if not nested:
                    streamed["text"] = False
                return messages
            if kind == "rate_limit_event":
                return [self.describe_limit(event)]
            if kind == "result":
                if event.get("is_error"):
                    return [{"type": "error", "message": str(event.get("result") or "Claude reported an error")}]
                return [{"type": "done", "cost_usd": event.get("total_cost_usd")}]
            return []

        return parse


class CodexEngine(Engine):
    id = "codex"
    label = "Codex"
    binaries = ("codex",)
    models = [(DEFAULT_MODEL, "Default", "The model configured in Codex")]
    tool_note = "- The sandbox is read-only and has no network access, so use local git commands and file reads only."
    install_step = {"text": "Install Codex", "command": "npm install -g @openai/codex"}
    sign_in_step = {"text": "Sign in to Codex", "command": "codex login"}
    status_arguments = ["login", "status"]
    listed_visibility = "list"

    def model_list(self, config, environment, ready, refresh):
        home = environment.get("CODEX_HOME") or os.path.join(os.path.expanduser("~"), ".codex")
        try:
            with open(os.path.join(home, "models_cache.json")) as cache_file:
                cached = json.load(cache_file)["models"]
            listed = [model for model in cached if model.get("visibility") == self.listed_visibility and model.get("slug")]
            listed.sort(key=lambda model: model.get("priority") or 0)
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            listed = []
        offered = [(str(model["slug"]), str(model.get("display_name") or model["slug"]), str(model.get("description") or "")) for model in listed]
        return [*self.models, *offered]

    overrides = {
        READ_ONLY: ["-c", 'approval_policy="never"', "-c", 'sandbox_mode="read-only"'],
        FULL_ACCESS: [
            "-c",
            'approvals_reviewer="auto_review"',
            "-c",
            'sandbox_mode="workspace-write"',
            "-c",
            "sandbox_workspace_write.network_access=true",
        ],
    }
    prompt_from_stdin = "-"
    directive_pattern = re.compile(r"^::[a-z][a-z-]*\{.*\}[ \t]*\n?", re.MULTILINE)

    def command(self, config, model, session_id, access, isolated, editing):
        command = [self.executable(config), "exec"]
        if session_id:
            command += ["resume", session_id]
        command += ["--json", *self.overrides[access]]
        if model:
            command += ["-m", model]
        return command

    def place_arguments(self, environment, access, path):
        if access != FULL_ACCESS:
            return [self.prompt_from_stdin]
        located = output_of(["git", "-C", path, "rev-parse", "--path-format=absolute", "--git-common-dir", "--absolute-git-dir"], environment)
        git_directories = list(dict.fromkeys(line for line in located.splitlines() if os.path.isdir(line)))
        if not git_directories:
            return [self.prompt_from_stdin]
        return ["-c", f"sandbox_workspace_write.writable_roots={json.dumps(git_directories)}", self.prompt_from_stdin]

    def describe_command(self, command):
        try:
            arguments = shlex.split(command)
        except ValueError:
            return command
        if len(arguments) == SHELL_WRAPPER_ARGUMENTS and arguments[1] == "-lc":
            return arguments[2]
        return command

    def parser(self, cwd):
        def parse(event):
            kind = event.get("type")
            item = event.get("item") or {}
            if kind == "thread.started":
                return [{"type": "session", "session_id": event.get("thread_id")}]
            if kind == "item.started" and item.get("type") == "command_execution":
                return [{"type": "step", "text": self.describe_command(str(item.get("command") or ""))}]
            if kind == "item.completed" and item.get("type") == "agent_message" and item.get("text"):
                text = self.directive_pattern.sub("", item["text"]).strip()
                return [{"type": "text", "text": text}] if text else []
            if kind == "turn.completed":
                return [{"type": "done"}]
            if kind == "turn.failed":
                return [{"type": "error", "message": str((event.get("error") or {}).get("message") or "Codex failed")}]
            if kind == "error":
                return [{"type": "error", "message": str(event.get("message") or "Codex reported an error")}]
            return []

        return parse


class CursorEngine(Engine):
    id = "cursor"
    label = "Cursor"
    binaries = ("cursor-agent", "agent")
    models = [(DEFAULT_MODEL, "Default", "The model configured in Cursor")]
    tool_note = "- The session is read-only: file edits and commands that need approval are declined."
    readonly = True
    resumable = False
    install_step = {"text": "Install the Cursor CLI", "command": "curl https://cursor.com/install -fsS | bash"}
    sign_in_step = {"text": "Sign in to the Cursor CLI", "command": "cursor-agent login"}
    status_arguments = ["status"]

    def executable(self, config):
        found = super().executable(config)
        if found and os.path.basename(found) == "agent" and "cursor" not in output_of([found, "--help"], None).lower():
            return None
        return found

    def server_arguments(self, executable, environment):
        usage = output_of([executable, "--help"], environment) + output_of([executable, "acp", "--help"], environment)
        arguments = []
        if "--sandbox" in usage:
            arguments += ["--sandbox", "enabled"]
        if MODE_FLAG_PATTERN.search(usage):
            arguments += ["--mode", "ask"]
        return [executable, *arguments, "acp"]

    def offered_models(self, session):
        offered = {}
        for model in (session.get("models") or {}).get("availableModels") or []:
            value = str(model.get("modelId") or "")
            name = value.split("[")[0]
            if name and name != DEFAULT_MODEL:
                offered.setdefault(name, value)
        return offered

    def probe_models(self, config, environment):
        executable = self.executable(config)
        with tempfile.TemporaryDirectory() as directory:
            process = spawn(self.server_arguments(executable, environment), directory, environment)
            timer = threading.Timer(PROBE_TIMEOUT_SECONDS, kill_group, args=(process,))
            timer.start()
            try:
                return [(name, name, "") for name in self.offered_models(AcpClient(process).open_session(directory))]
            except (AcpError, OSError):
                return []
            finally:
                timer.cancel()
                dispose(process)

    def describe_tool(self, tool, cwd):
        tool_input = tool.get("input") or {}
        kind = tool.get("kind")
        title = clip(tool.get("title") or "")
        if kind == "read" and tool_input.get("path"):
            return f"Read {relative_path(str(tool_input['path']), cwd)}"
        if kind == "search" and tool_input.get("globPattern"):
            return f"Find files {clip(tool_input['globPattern'])}"
        if kind == "search" and (tool_input.get("query") or tool_input.get("pattern")):
            return f"Search for {clip(tool_input.get('query') or tool_input.get('pattern'))}"
        if kind == "execute":
            return clip(tool_input.get("command") or title or "Run a command")
        return title or f"Use a tool ({kind or 'unknown'})"

    def stream(self, config, environment, model, session_id, access, isolated, editing, path, prompt, register):
        executable = self.executable(config)
        process = spawn(self.server_arguments(executable, environment), path, environment)
        register(process)
        stderr_tail = collect_stderr(process)
        client = AcpClient(process)
        tools = {}
        try:
            session = client.open_session(path)
            acp_session = str(session.get("sessionId") or "")
            try:
                client.request("session/set_mode", {"sessionId": acp_session, "modeId": "ask"})
            except AcpError:
                pass
            offered = self.offered_models(session)
            if offered:
                self.remember_models([(name, name, "") for name in offered])
            if model:
                if model not in offered:
                    yield {"type": "error", "message": f"Cursor has no model {model}. Pick another one in the model menu."}
                    return
                client.request("session/set_model", {"sessionId": acp_session, "modelId": offered[model]})
            request = {"sessionId": acp_session, "prompt": [{"type": "text", "text": prompt}]}
            for kind, payload in client.exchange("session/prompt", request):
                if kind == RESULT:
                    if payload.get("stopReason") == "refusal":
                        yield {"type": "error", "message": "Cursor declined to answer"}
                    else:
                        yield {"type": "done"}
                    continue
                update = payload.get("sessionUpdate")
                content = payload.get("content") or {}
                if update == "agent_message_chunk" and content.get("type") == "text" and content.get("text"):
                    yield {"type": "text", "text": content["text"], "partial": True}
                elif update in ("tool_call", "tool_call_update"):
                    tool = tools.setdefault(str(payload.get("toolCallId")), {})
                    tool.update({key: payload[key] for key in ("kind", "title") if isinstance(payload.get(key), str)})
                    if payload.get("rawInput"):
                        tool["input"] = payload["rawInput"]
                    started = tool.get("input") or payload.get("status") not in (None, "pending")
                    if started and not tool.get("shown"):
                        tool["shown"] = True
                        yield {"type": "step", "text": self.describe_tool(tool, path)}
        except (AcpError, OSError) as error:
            yield {"type": "error", "message": stderr_tail() or str(error)}
        finally:
            kill_group(process)
            stderr_tail()
            dispose(process)


ENGINES = {engine.id: engine for engine in (ClaudeEngine(), CodexEngine(), CursorEngine())}
