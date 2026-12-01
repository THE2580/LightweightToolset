"""最简发现协议的对端模拟器（联调用）：按 lwt-lan 协议发 announce 并打印收到的报文。

用法：python android/tools/mock_peer.py [设备名] [秒数]
"""
import json
import socket
import sys
import time

GROUP = "239.255.66.88"
PORT = 53320
APP_TAG = "lwt-lan"
PROTO = 1


def main() -> None:
    name = sys.argv[1] if len(sys.argv) > 1 else "模拟Windows"
    duration = float(sys.argv[2]) if len(sys.argv) > 2 else 15.0
    iface_ip = sys.argv[3] if len(sys.argv) > 3 else ""
    target_ip = sys.argv[4] if len(sys.argv) > 4 else ""

    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
    sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 4)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.bind(("", PORT))
    # 加入组播时要指定接口：Windows 上 INADDR_ANY 只会加入默认网卡，
    # 默认路由被 VPN/TUN 抢走时会收不到其它网卡的报文。
    join_iface = iface_ip if iface_ip else "0.0.0.0"
    mreq = socket.inet_aton(GROUP) + socket.inet_aton(join_iface)
    sock.setsockopt(socket.IPPROTO_IP, socket.IP_ADD_MEMBERSHIP, mreq)
    if iface_ip:
        sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_IF,
                        socket.inet_aton(iface_ip))
    sock.settimeout(0.3)

    me = {
        "app": APP_TAG,
        "proto": PROTO,
        "id": "mock-windows-001",
        "name": name,
        "os": "windows",
        "port": PORT,
    }

    started = time.time()
    last_announce = 0.0
    while time.time() - started < duration:
        now = time.time()
        if now - last_announce >= 2.0:
            payload = dict(me, type="announce")
            destination = (target_ip, PORT) if target_ip else (GROUP, PORT)
            sock.sendto(json.dumps(payload).encode("utf-8"), destination)
            last_announce = now
            print("announce sent ->", destination, flush=True)
        try:
            data, addr = sock.recvfrom(2048)
            print("recv", addr, data.decode("utf-8", "replace"), flush=True)
        except socket.timeout:
            pass

    bye = dict(me, type="bye")
    sock.sendto(json.dumps(bye).encode("utf-8"), (GROUP, PORT))
    sock.close()
    print("bye sent", flush=True)


if __name__ == "__main__":
    main()
