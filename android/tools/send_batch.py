"""批次传输的对端模拟器（联调用）：向电脑/手机发 batch + 多个文件，打印回执。

用法：python android/tools/send_batch.py <目标IP> <文件1> [文件2 ...]
"""
import json
import os
import socket
import struct
import sys

APP_TAG = "lwt-lan"
PROTO = 1
TRANSFER_PORT = 53321
CHUNK = 64 * 1024
FRAME_CONTROL = 0
FRAME_DATA = 1


def write_frame(sock: socket.socket, obj: dict) -> None:
    payload = json.dumps(obj, ensure_ascii=False).encode("utf-8")
    sock.sendall(struct.pack(">I", len(payload) + 1) + bytes([FRAME_CONTROL]) + payload)


def write_data(sock: socket.socket, data: bytes) -> None:
    sock.sendall(struct.pack(">I", len(data) + 1) + bytes([FRAME_DATA]) + data)


def read_frame(sock: socket.socket) -> dict:
    head = b""
    while len(head) < 4:
        chunk = sock.recv(4 - len(head))
        if not chunk:
            raise ConnectionError("connection closed")
        head += chunk
    length = struct.unpack(">I", head)[0]
    kind = sock.recv(1)
    if not kind:
        raise ConnectionError("connection closed")
    body = b""
    while len(body) < length - 1:
        chunk = sock.recv(length - 1 - len(body))
        if not chunk:
            raise ConnectionError("connection closed")
        body += chunk
    return json.loads(body.decode("utf-8"))


def main() -> None:
    if len(sys.argv) < 2:
        print("usage: send_batch.py <host> <file...>")
        return
    host = sys.argv[1]
    files = sys.argv[2:]
    entries = [
        {"relPath": os.path.basename(path), "size": os.path.getsize(path)}
        for path in files
    ]
    total = sum(entry["size"] for entry in entries)

    with socket.create_connection((host, TRANSFER_PORT), timeout=10) as sock:
        sock.settimeout(60)
        write_frame(
            sock,
            {
                "app": APP_TAG,
                "proto": PROTO,
                "type": "batch",
                "from": "mock-android-001",
                "fromName": "模拟手机",
                "size": total,
                "files": entries,
            },
        )
        ack = read_frame(sock)
        print("batch_ack", ack.get("ok"))
        if not ack.get("ok"):
            return

        for index, path in enumerate(files):
            size = os.path.getsize(path)
            write_frame(
                sock,
                {
                    "app": APP_TAG,
                    "proto": PROTO,
                    "type": "file",
                    "from": "mock-android-001",
                    "fromName": "模拟手机",
                    "index": index,
                    "relPath": os.path.basename(path),
                    "name": os.path.basename(path),
                    "size": size,
                },
            )
            file_ack = read_frame(sock)
            print("file_ack", file_ack.get("ok"), file_ack.get("name"))
            if not file_ack.get("ok"):
                return
            with open(path, "rb") as handle:
                while True:
                    chunk = handle.read(CHUNK)
                    if not chunk:
                        break
                    write_data(sock, chunk)
            done = read_frame(sock)
            print("file_done", done.get("ok"), done.get("name"))
    print("done")


if __name__ == "__main__":
    main()
