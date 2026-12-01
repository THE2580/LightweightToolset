"""文本传输的对端模拟器（联调用）：向电脑的 53321 端口发一条 text 帧并打印回执。

用法：python android/tools/send_text.py <目标IP> <文本>
"""
import json
import socket
import struct
import sys

APP_TAG = "lwt-lan"
PROTO = 1
TRANSFER_PORT = 53321


def main() -> None:
    if len(sys.argv) < 3:
        print("usage: send_text.py <host> <text>")
        return
    host = sys.argv[1]
    text = sys.argv[2]
    frame = {
        "app": APP_TAG,
        "proto": PROTO,
        "type": "text",
        "from": "mock-android-001",
        "fromName": "模拟手机",
        "text": text,
    }
    payload = json.dumps(frame, ensure_ascii=False).encode("utf-8")
    with socket.create_connection((host, TRANSFER_PORT), timeout=6) as sock:
        sock.sendall(struct.pack(">I", len(payload) + 1) + bytes([0]) + payload)
        head = sock.recv(4)
        length = struct.unpack(">I", head)[0]
        sock.recv(1)
        body = b""
        while len(body) < length - 1:
            chunk = sock.recv(length - len(body))
            if not chunk:
                break
            body += chunk
    print(json.loads(body.decode("utf-8")))


if __name__ == "__main__":
    main()
