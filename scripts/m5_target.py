"""One-shot, forced SSH command for an authorized test service consuming state.json."""
import base64
import fcntl
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import sys
import tempfile

WRITES = ("transfer", "deploy", "rollback")
READS = ("probe", "service_status", "logs", "health", "verify")
STATE = Path("state.json")


def require(ok):
    if not ok:
        raise ValueError("invalid request or target")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def valid(value):
    return isinstance(value, str) and re.fullmatch("[a-f0-9]{64}", value)


def release(key):
    require(valid(key))
    path = Path("releases") / key
    require(not path.is_symlink() and path.is_file() and path.stat().st_size <= 65536)
    data = path.read_bytes()
    require(digest(data) == key)
    return data


def replace(path, data):
    # Readers see one complete snapshot including the active version and its receipt.
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
    os.replace(f.name, path)
    fd = os.open(path.parent, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def save(state):
    replace(STATE, json.dumps(state, separators=(",", ":")).encode())


def install(data, key):
    require(valid(key) and len(data) <= 65536 and digest(data) == key)
    path = Path("releases") / key
    if not path.exists():
        replace(path, data)
    return release(key)


def check(config, route, key):
    conn = http.client.HTTPConnection("127.0.0.1", config["port"], timeout=1)
    try:
        conn.request("GET", route)
        response = conn.getresponse()
        payload = json.loads(response.read(4097))
        return response.status == 200 and payload["ok"] is True and payload["digest"] == key
    except (OSError, http.client.HTTPException, ValueError, KeyError, TypeError):
        return False
    finally:
        conn.close()


def change(q, state, cfg, upload, lookup):
    key, op = q["executionId"], q["action"]
    history = state["history"]
    if key in history:
        record = history[key]
        require(record["request"] == q)
        return record
    before = state["current"]
    record = {"request": q, "outcome": "rejected"}
    if lookup:
        # Holding the same exclusive lock as writers, seal the unused key against late arrivals.
        require(op == "transfer" or state["revision"] == q["previous"])
        record["outcome"] = "fenced"
    elif op == "transfer":
        data = base64.b64decode(upload, validate=True)
        if digest(data) == q["artifact"] and len(data) <= 65536:
            install(data, q["artifact"])
            record["outcome"] = "applied"
    elif state["revision"] == q["previous"] and before != q["artifact"]:
        old = history.get(q["previous"], {})
        if op == "deploy":
            approved = check(cfg, "/health", before) and check(cfg, "/verify", before)
        else:
            approved = (old.get("before") == q["artifact"] and old["request"]["action"] == "deploy"
                        and old["request"]["artifact"] == before and old["outcome"] == "applied")
        if approved:
            try:
                release(q["artifact"])
            except (ValueError, OSError):
                pass
            else:
                state.update(current=q["artifact"], revision=key)
                record.update(outcome="applied", before=before)
    history[key] = record
    save(state)
    return record


def serve():
    cfg = json.loads(Path("target.json").read_bytes())
    require(cfg["environment"] == "test")
    q = json.loads(sys.stdin.buffer.read(131073))
    lookup = q.pop("lookup")
    upload = q.pop("upload", None)
    op = q["action"]
    require(type(lookup) is bool and op in WRITES + READS and op in cfg["operations"])
    require(q["projectId"] == cfg["project"] and q["targetId"] == cfg["id"] and valid(q["executionId"]))
    fields = {"projectId", "targetId", "executionId", "action"}
    if op in WRITES:
        fields.add("artifact")
        require(valid(q["artifact"]))
    if op in ("deploy", "rollback"):
        fields.add("previous")
        require(valid(q["previous"]))
    require(set(q) == fields and (upload is None) == (op != "transfer" or lookup))
    state = json.loads(STATE.read_bytes())
    require(valid(state["revision"]))
    release(state["current"])
    reply = dict(q, outcome="observed")
    if op in WRITES:
        record = change(q, state, cfg, upload, lookup)
        reply.update(record)
        del reply["request"]
        if op == "transfer" and reply["outcome"] == "applied":
            reply["download"] = base64.b64encode(release(q["artifact"])).decode()
    if op == "logs":
        reply["logs"] = [v["request"]["action"] for v in list(state["history"].values())[-20:]]
    current = state["current"]
    reply.update(current=current, revision=state["revision"], healthy=check(cfg, "/health", current),
                 verified=check(cfg, "/verify", current))
    print(json.dumps(reply))


def main():
    os.umask(0o077)
    command, root = sys.argv[1:]
    os.chdir(root)
    st = os.stat(".")
    require(st.st_uid == os.getuid() and not (st.st_mode & 0o077))
    with open(".lock", "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if command == "init":
            require(not STATE.exists())
            Path("releases").mkdir()
            data = sys.stdin.buffer.read(65537)
            key = digest(data)
            install(data, key)
            save({"current": key, "revision": key, "history": {}})
        else:
            require(command == "serve" and not Path("releases").is_symlink())
            serve()


if __name__ == "__main__":
    main()
