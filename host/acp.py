import json

PROTOCOL_VERSION = 1
CLIENT_CAPABILITIES = {"fs": {"readTextFile": False, "writeTextFile": False}, "terminal": False}
METHOD_NOT_FOUND = -32601
UPDATE = "update"
RESULT = "result"


class AcpError(Exception):
    pass


class AcpClient:
    def __init__(self, process):
        self.process = process
        self.next_id = 1

    def write(self, message):
        self.process.stdin.write(json.dumps({"jsonrpc": "2.0", **message}) + "\n")
        self.process.stdin.flush()

    def answer(self, message):
        if message["method"] == "session/request_permission":
            self.write({"id": message["id"], "result": {"outcome": {"outcome": "cancelled"}}})
        else:
            self.write({"id": message["id"], "error": {"code": METHOD_NOT_FOUND, "message": "Method not found"}})

    def exchange(self, method, params):
        request_id = self.next_id
        self.next_id += 1
        self.write({"id": request_id, "method": method, "params": params})
        for line in self.process.stdout:
            try:
                message = json.loads(line)
            except ValueError:
                continue
            if not isinstance(message, dict):
                continue
            if isinstance(message.get("method"), str):
                if message["method"] == "session/update":
                    yield UPDATE, (message.get("params") or {}).get("update") or {}
                elif "id" in message:
                    self.answer(message)
                continue
            if message.get("id") != request_id:
                continue
            error = message.get("error")
            if error:
                raise AcpError(str((error.get("data") or {}).get("message") or error.get("message") or "The agent returned an error"))
            yield RESULT, message.get("result") or {}
            return
        raise AcpError("The agent stopped before it answered")

    def request(self, method, params):
        for kind, payload in self.exchange(method, params):
            if kind == RESULT:
                return payload
        return {}

    def open_session(self, cwd):
        self.request("initialize", {"protocolVersion": PROTOCOL_VERSION, "clientCapabilities": CLIENT_CAPABILITIES})
        return self.request("session/new", {"cwd": cwd, "mcpServers": []})
