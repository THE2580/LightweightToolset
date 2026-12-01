"""文件传输的对端模拟器（联调用）：向电脑发一个 file 帧 + 裸字节流，并打印回执与速度。

用法：python android/tools/send_file.py <目标IP> <本地文件路径>
"""
import json
import os
import socket
import struct
import sys
import time

APP_TAG = "lwt-lan"
PROTO = 1
TRANSFER_PORT = 53321
CHUNK = 64 * 1024


def read_frame(sock: socket.socket) -> dict:
    head = sock.recv(4)
    while len(head) < 4:
        chunk = sock.recv(4 - len(head))
        if not chunk:
            raise ConnectionError("connection closed")
        head += chunk
    length = struct.unpack(">I", head)[0]
    sock.recv(1)
    body = b""
    while len(body) < length - 1:
        chunk = sock.recv(length - len(body))
        if not chunk:
            raise ConnectionError("connection closed")
        body += chunk
    return json.loads(body.decode("utf-8"))


def main() -> None:
    if len(sys.argv) < 3:
        print("usage: send_file.py <host> <file>")
        return
    host = sys.argv[1]
    path = sys.argv[2]
    size = os.path.getsize(path)
    name = os.path.basename(path)

    with socket.create_connection((host, TRANSFER_PORT), timeout=10) as sock:
        sock.settimeout(60)
        offer = {
            "app": APP_TAG,
            "proto": PROTO,
            "type": "file",
            "from": "mock-android-001",
            "fromName": "模拟手机",
            "name": name,
            "size": size,
        }
        payload = json.dumps(offer, ensure_ascii=False).encode("utf-8")
        sock.sendall(struct.pack(">I", len(payload) + 1) + bytes([0]) + payload)
        ack = read_frame(sock)
        print("file_ack", ack)
        if not ack.get("ok"):
            return

        started = time.time()
        sent = 0
        with open(path, "rb") as file:
            while True:
                chunk = file.read(CHUNK)
                if not chunk:
                    break
                sock.sendall(struct.pack(">I", len(chunk) + 1) + bytes([1]) + chunk)
                sent += len(chunk)
        elapsed = time.time() - started
        done = read_frame(sock)
        print("file_done", done)
        speed = (sent / (1024 * 1024)) / elapsed if elapsed > 0 else 0
        print(f"sent={sent} bytes elapsed={elapsed:.2f}s speed={speed:.1f} MB/s")


if __name__ == "__main__":
    main()
