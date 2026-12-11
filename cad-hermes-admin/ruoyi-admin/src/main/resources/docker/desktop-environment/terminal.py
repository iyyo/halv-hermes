"""Serve one container PTY over JSON lines on stdin and stdout."""

import base64
import ctypes
import errno
import fcntl
import json
import os
from pathlib import Path
import pty
import selectors
import signal
import struct
import sys
import termios


MAX_FRAME = 65536
PR_SET_CHILD_SUBREAPER = 36


def emit(event: dict) -> None:
    print(json.dumps(event, separators=(",", ":")), flush=True)


def resize(master: int, rows: int, cols: int) -> None:
    if type(rows) is not int or type(cols) is not int or not (1 <= rows <= 1000 and 2 <= cols <= 1000):
        raise ValueError("Invalid terminal dimensions")
    fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))


def command(master: int, line: bytes) -> bool:
    message = json.loads(line)
    if not isinstance(message, dict):
        raise ValueError("Expected a terminal command object")
    match message.get("type"):
        case "input":
            data = memoryview(base64.b64decode(message.get("data", ""), validate=True))
            while data:
                data = data[os.write(master, data):]
        case "resize":
            resize(master, message.get("rows"), message.get("cols"))
        case "close":
            return False
        case _:
            raise ValueError("Unknown terminal command")
    return True


def relay(master: int) -> bool:
    pending = bytearray()
    with selectors.DefaultSelector() as selector:
        selector.register(sys.stdin.fileno(), selectors.EVENT_READ)
        selector.register(master, selectors.EVENT_READ)
        while True:
            for key, _ in selector.select():
                if key.fd == master:
                    try:
                        data = os.read(master, 8192)
                    except OSError as error:
                        if error.errno != errno.EIO:
                            raise
                        return True
                    if not data:
                        return True
                    emit({"type": "output", "data": base64.b64encode(data).decode("ascii")})
                    continue
                data = os.read(key.fd, 8192)
                if not data:
                    return False
                pending.extend(data)
                while (end := pending.find(b"\n")) >= 0:
                    if end > MAX_FRAME:
                        raise ValueError("Terminal frame exceeds the size limit")
                    if not command(master, bytes(pending[:end])):
                        return False
                    del pending[:end + 1]
                if len(pending) > MAX_FRAME:
                    raise ValueError("Terminal frame exceeds the size limit")


def main() -> None:
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) != 0:
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error))
    pid, master = pty.fork()
    if pid == 0:
        os.environ["TERM"] = "xterm-256color"
        os.execv("/bin/bash", ["bash", "--noprofile", "--norc", "-i"])
    exited = False
    try:
        resize(master, 24, 80)
        emit({"type": "ready", "pid": pid})
        exited = relay(master)
    finally:
        os.close(master)
        if not exited:
            kill_child(pid)
        _, status = os.waitpid(pid, 0)
        reap_descendants()
    emit({"type": "exit", "code": os.waitstatus_to_exitcode(status)})


def kill_child(pid: int) -> None:
    try:
        os.kill(pid, signal.SIGKILL)
    except ProcessLookupError:
        pass  # The child exited while the terminal was closing.


def reap_descendants() -> None:
    children = Path(f"/proc/self/task/{os.getpid()}/children")
    while pids := [int(value) for value in children.read_text(encoding="ascii").split()]:
        for pid in pids:
            kill_child(pid)
        for pid in pids:
            os.waitpid(pid, 0)


if __name__ == "__main__":
    main()
