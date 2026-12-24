import json
import sys

MODELS = [{"modelId": "fast-one[reasoning=low]"}, {"modelId": "deep-two"}, {"modelId": "default"}]
arguments = sys.argv[1:]


def reply(message):
    sys.stdout.write(json.dumps({"jsonrpc": "2.0", **message}) + "\n")
    sys.stdout.flush()


def update(session_update):
    reply({"method": "session/update", "params": {"sessionId": "s1", "update": session_update}})


if "--help" in arguments:
    print("Cursor Agent\n  --sandbox <mode>\n  --mode <mode>\n  --model <model>\nAgent Client Protocol")
    sys.exit(0)
if arguments == ["status"]:
    print("Logged in as someone")
    sys.exit(0)
if not arguments or arguments[-1] != "acp":
    sys.exit(2)

for line in sys.stdin:
    message = json.loads(line)
    method = message.get("method")
    if method == "initialize":
        reply({"id": message["id"], "result": {"protocolVersion": 1}})
    elif method == "session/new":
        reply({"id": message["id"], "result": {"sessionId": "s1", "models": {"currentModelId": "default", "availableModels": MODELS}}})
    elif method in ("session/set_mode", "session/set_model"):
        reply({"id": message["id"], "result": {}})
    elif method == "session/prompt":
        update({"sessionUpdate": "tool_call", "toolCallId": "t1", "kind": "read", "title": "Read", "status": "pending"})
        update({"sessionUpdate": "tool_call_update", "toolCallId": "t1", "rawInput": {"path": "README.md"}, "status": "in_progress"})
        reply({"id": 900, "method": "session/request_permission", "params": {"sessionId": "s1", "options": []}})
        permission = json.loads(sys.stdin.readline())
        outcome = permission["result"]["outcome"]["outcome"]
        for chunk in ("Looks ", "fine. ", f"Permission was {outcome}."):
            update({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": chunk}})
        reply({"id": message["id"], "result": {"stopReason": "end_turn"}})
