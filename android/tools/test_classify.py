"""分类存储验证：向电脑发单文件与文件夹结构。"""
import json
import os
import socket
import struct
import sys

APP_TAG = "lwt-lan"
PROTO = 1
TRANSFER_PORT = 53321
CHUNK = 64 * 1024


def write_frame(sock, obj):
    payload = json.dumps(obj, ensure_ascii=False).encode("utf-8")
    sock.sendall(struct.pack(">I", len(payload) + 1) + bytes([0]) + payload)


def write_data(sock, data):
    sock.sendall(struct.pack(">I", len(data) + 1) + bytes([1]) + data)


def read_frame(sock):
    head = b""
    while len(head) < 4:
        chunk = sock.recv(4 - len(head))
        if not chunk:
            raise ConnectionError("closed")
        head += chunk
    length = struct.unpack(">I", head)[0]
    kind = sock.recv(1)[0]
    body = b""
    while len(body) < length - 1:
        chunk = sock.recv(length - 1 - len(body))
        if not chunk:
            raise ConnectionError("closed")
        body += chunk
    return kind, json.loads(body.decode("utf-8"))


def main():
    host = sys.argv[1]
    items = [
        ("a.txt", b"x" * (1024 * 1024)),
        ("b.png", b"\x89PNG" + b"y" * (512 * 1024)),
        ("照片集/1.jpg", b"\xff\xd8" + b"z" * (256 * 1024)),
        ("照片集/sub/2.mp4", b"\x00" * (128 * 1024)),
    ]
    total = sum(len(data) for _, data in items)
    with socket.create_connection((host, TRANSFER_PORT), timeout=10) as sock:
        sock.settimeout(60)
        write_frame(sock, {
            "app": APP_TAG, "proto": PROTO, "type": "batch",
            "from": "mock-android-002", "fromName": "模拟手机",
            "size": total,
            "files": [{"relPath": name, "size": len(data)} for name, data in items],
        })
        kind, ack = read_frame(sock)
        print("batch_ack", ack.get("ok"))
        for index, (name, data) in enumerate(items):
            write_frame(sock, {
                "app": APP_TAG, "proto": PROTO, "type": "file",
                "from": "mock-android-002", "fromName": "模拟手机",
                "index": index, "relPath": name, "name": name, "size": len(data),
            })
            _, file_ack = read_frame(sock)
            print("file_ack", name, file_ack.get("ok"))
            for offset in range(0, len(data), CHUNK):
                write_data(sock, data[offset:offset + CHUNK])
            _, done = read_frame(sock)
            print("file_done", name, done.get("ok"))
    print("done")


if __name__ == "__main__":
    main()
