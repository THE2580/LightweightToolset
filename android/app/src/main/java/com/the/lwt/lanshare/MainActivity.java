package com.the.lwt.lanshare;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.OpenableColumns;
import android.text.InputType;
import android.util.Log;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.DatagramPacket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.MulticastSocket;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Enumeration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/**
 * 局域网互传 · 安卓端最简版：设备发现 + 文本收发。
 *
 * 协议（与 src-tauri/src/lan_share.rs 保持一致）：
 * - 发现：UDP 组播 239.255.66.88:53320，JSON 报文，2 秒心跳、7 秒超时；
 * - 文本：TCP 53321，4 字节大端长度前缀 + UTF-8 JSON 帧，接收方回 ack。
 */
public class MainActivity extends Activity {
    private static final String TAG = "LwtLanShare";
    private static final String GROUP = "239.255.66.88";
    private static final int DISCOVERY_PORT = 53320;
    private static final int TRANSFER_PORT = 53321;
    private static final String APP_TAG = "lwt-lan";
    private static final int PROTO = 1;
    private static final long DEVICE_TIMEOUT_MS = 7000L;
    private static final int MAX_FRAME_BYTES = 256 * 1024;
    private static final int INBOX_LIMIT = 100;

    private static final long MAX_FILE_BYTES = 2L * 1024 * 1024 * 1024;
    private static final int MAX_BATCH_FILES = 2000;
    private static final long MAX_BATCH_BYTES = 10L * 1024 * 1024 * 1024;
    private static final int FILE_CHUNK = 64 * 1024;
    private static final int RECEIVED_LIMIT = 100;
    private static final int REQUEST_PICK_FILE = 1001;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Map<String, Peer> peers = Collections.synchronizedMap(new LinkedHashMap<>());
    private final List<TextMessage> inbox = Collections.synchronizedList(new ArrayList<>());
    private final List<ReceivedFile> receivedFiles = Collections.synchronizedList(new ArrayList<>());

    private TextView statusView;
    private TextView progressView;
    private LinearLayout deviceListLayout;
    private TextView inboxView;
    private TextView receivedView;
    private EditText input;
    private Button sendButton;
    private Button pickButton;
    private Button sendFileButton;
    private Button bindButton;

    private final List<Uri> pendingUris = new ArrayList<>();
    private final List<Long> pendingSizes = new ArrayList<>();
    private String boundPeerId;

    private MulticastSocket socket;
    private WifiManager.MulticastLock multicastLock;
    private Thread receiveThread;
    private ScheduledExecutorService announcer;
    private ServerSocket serverSocket;
    private Thread transferThread;
    private volatile boolean running;
    private volatile String lastError;

    private String selfId;
    private String selfName;
    private String selfIp;
    private String selectedPeerId;

    private static final class Peer {
        final String name;
        final String os;
        final String ip;
        final long lastSeen;

        Peer(String name, String os, String ip, long lastSeen) {
            this.name = name;
            this.os = os;
            this.ip = ip;
            this.lastSeen = lastSeen;
        }
    }

    private static final class TextMessage {
        final String fromName;
        final String text;
        final long receivedAt;

        TextMessage(String fromName, String text, long receivedAt) {
            this.fromName = fromName;
            this.text = text;
            this.receivedAt = receivedAt;
        }
    }

    private static final class ReceivedFile {
        final String name;
        final String path;
        final long size;
        final String fromName;
        final long receivedAt;

        ReceivedFile(String name, String path, long size, String fromName, long receivedAt) {
            this.name = name;
            this.path = path;
            this.size = size;
            this.fromName = fromName;
            this.receivedAt = receivedAt;
        }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        boundPeerId = prefs().getString("bound_peer", null);
        buildUi();
        handleShareIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleShareIntent(intent);
    }

    /** 处理系统分享进入的文本或文件。 */
    private void handleShareIntent(Intent intent) {
        if (intent == null) {
            return;
        }
        String action = intent.getAction();
        if (Intent.ACTION_SEND.equals(action)) {
            String text = intent.getStringExtra(Intent.EXTRA_TEXT);
            if (text != null && !text.trim().isEmpty()) {
                input.setText(text);
                input.requestFocus();
                toast("已填入分享的文本，选好设备后点「发送」");
                return;
            }
            Uri uri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (uri != null) {
                addPendingUri(uri);
            }
        } else if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            ArrayList<Uri> uris = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (uris != null) {
                for (Uri uri : uris) {
                    addPendingUri(uri);
                }
            }
        }
    }

    private void addPendingUri(Uri uri) {
        String name = queryDisplayName(uri);
        long size = querySize(uri);
        if (size <= 0) {
            toast("无法读取文件大小：" + name);
            return;
        }
        if (size > MAX_FILE_BYTES) {
            toast("文件超过 2GB 上限：" + name);
            return;
        }
        pendingUris.add(uri);
        pendingSizes.add(size);
        refreshUi();
        toast("已添加待发送：" + name);
    }

    private SharedPreferences prefs() {
        return getSharedPreferences("lwt_lan_share", Context.MODE_PRIVATE);
    }

    @Override
    protected void onResume() {
        super.onResume();
        startDiscovery();
    }

    @Override
    protected void onPause() {
        // 进入后台时保持发现与传输服务，让电脑端仍能看到本机并继续发送。
        // 真正退出（onDestroy）时才停止。
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        stopDiscovery();
        super.onDestroy();
    }

    // ---- UI ----

    private void buildUi() {
        ScrollView root = new ScrollView(this);
        // NoActionBar 后内容会顶到状态栏下面，交给系统 insets 留出状态栏高度。
        root.setFitsSystemWindows(true);
        LinearLayout column = new LinearLayout(this);
        column.setOrientation(LinearLayout.VERTICAL);
        column.setPadding(40, 24, 40, 48);
        column.setBackgroundColor(0xFFF7F7F7);
        root.addView(column);

        TextView title = new TextView(this);
        title.setText("局域网互传");
        title.setTextSize(22);
        title.setTextColor(0xFF202020);
        column.addView(title);

        statusView = new TextView(this);
        statusView.setTextSize(13);
        statusView.setTextColor(0xFF666666);
        statusView.setPadding(0, 18, 0, 6);
        column.addView(statusView);

        progressView = new TextView(this);
        progressView.setTextSize(12);
        progressView.setTextColor(0xFF555555);
        progressView.setPadding(0, 0, 0, 12);
        column.addView(progressView);

        column.addView(sectionTitle("在线设备"));

        deviceListLayout = new LinearLayout(this);
        deviceListLayout.setOrientation(LinearLayout.VERTICAL);
        column.addView(deviceListLayout);

        column.addView(sectionTitle("发送文本"));

        input = new EditText(this);
        input.setHint("选中设备后输入要发送的文本");
        input.setMinLines(3);
        input.setGravity(Gravity.TOP | Gravity.START);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE);
        column.addView(input);

        sendButton = new Button(this);
        sendButton.setText("发送");
        sendButton.setOnClickListener(v -> sendText());
        column.addView(sendButton);

        pickButton = new Button(this);
        pickButton.setText("选择文件…");
        pickButton.setOnClickListener(v -> pickFile());
        column.addView(pickButton);

        sendFileButton = new Button(this);
        sendFileButton.setText("发送文件");
        sendFileButton.setOnClickListener(v -> sendFileNow());
        column.addView(sendFileButton);

        bindButton = new Button(this);
        bindButton.setText("绑定选中设备");
        bindButton.setOnClickListener(v -> toggleBind());
        column.addView(bindButton);

        LinearLayout inboxHeader = new LinearLayout(this);
        inboxHeader.setOrientation(LinearLayout.HORIZONTAL);
        inboxHeader.setGravity(Gravity.CENTER_VERTICAL);
        inboxHeader.setPadding(0, 40, 0, 12);
        TextView inboxTitle = new TextView(this);
        inboxTitle.setText("收到的文本");
        inboxTitle.setTextSize(16);
        inboxTitle.setTextColor(0xFF202020);
        inboxHeader.addView(inboxTitle);

        Button copyLatest = new Button(this);
        copyLatest.setText("复制最新");
        copyLatest.setOnClickListener(v -> copyLatest());
        inboxHeader.addView(copyLatest);

        Button clear = new Button(this);
        clear.setText("清空");
        clear.setOnClickListener(v -> {
            inbox.clear();
            refreshUi();
        });
        inboxHeader.addView(clear);
        column.addView(inboxHeader);

        inboxView = new TextView(this);
        inboxView.setTextSize(15);
        inboxView.setTextColor(0xFF202020);
        inboxView.setTextIsSelectable(true);
        column.addView(inboxView);

        column.addView(sectionTitle("收到的文件"));

        receivedView = new TextView(this);
        receivedView.setTextSize(14);
        receivedView.setTextColor(0xFF202020);
        receivedView.setTextIsSelectable(true);
        column.addView(receivedView);

        setContentView(root);
    }

    private TextView sectionTitle(String text) {
        TextView view = new TextView(this);
        view.setText(text);
        view.setTextSize(16);
        view.setTextColor(0xFF202020);
        view.setPadding(0, 28, 0, 10);
        return view;
    }

    private void refreshUi() {
        mainHandler.post(this::render);
    }

    private void render() {
        if (statusView == null) {
            return;
        }
        if (!running) {
            statusView.setText("已停止" + (lastError != null ? "\n错误：" + lastError : ""));
        } else {
            statusView.setText("扫描中 · 本机 " + selfName + " (" + selfIp + ")"
                    + (lastError != null ? "\n错误：" + lastError : ""));
        }

        deviceListLayout.removeAllViews();
        synchronized (peers) {
            // 只按「绑定设备」自动预选；其余场景必须手动点选。
            if (boundPeerId != null && peers.containsKey(boundPeerId)) {
                if (selectedPeerId == null || !peers.containsKey(selectedPeerId)) {
                    selectedPeerId = boundPeerId;
                }
            }
        }
        List<Peer> snapshot = new ArrayList<>();
        synchronized (peers) {
            snapshot.addAll(peers.values());
        }
        if (snapshot.isEmpty()) {
            TextView empty = new TextView(this);
            empty.setText("暂未发现在线设备，请确认电脑端「局域网互传」已开启。");
            empty.setTextColor(0xFF888888);
            deviceListLayout.addView(empty);
            selectedPeerId = null;
        } else {
            Map<String, Peer> byId = new LinkedHashMap<>();
            synchronized (peers) {
                byId.putAll(peers);
            }
            boolean selectedStillOnline = false;
            for (Map.Entry<String, Peer> entry : byId.entrySet()) {
                String id = entry.getKey();
                Peer peer = entry.getValue();
                Button button = new Button(this);
                button.setAllCaps(false);
                button.setText(peer.name + (id.equals(boundPeerId) ? " ★" : "")
                        + "\n" + peer.os + " · " + peer.ip);
                boolean isSelected = id.equals(selectedPeerId);
                if (isSelected) {
                    selectedStillOnline = true;
                    button.setBackgroundColor(0xFFD6EEFF);
                }
                button.setOnClickListener(v -> {
                    selectedPeerId = id;
                    refreshUi();
                });
                deviceListLayout.addView(button);
            }
            if (!selectedStillOnline) {
                selectedPeerId = null;
            }
        }

        sendButton.setEnabled(running && selectedPeerId != null);
        sendFileButton.setEnabled(running && selectedPeerId != null && !pendingUris.isEmpty());
        sendFileButton.setText(pendingUris.isEmpty() ? "发送文件" : "发送文件（" + pendingUris.size() + "）");
        pickButton.setEnabled(running);
        bindButton.setEnabled(running && selectedPeerId != null);
        bindButton.setText(selectedPeerId != null && selectedPeerId.equals(boundPeerId)
                ? "取消绑定" : "绑定选中设备");

        StringBuilder builder = new StringBuilder();
        synchronized (inbox) {
            if (inbox.isEmpty()) {
                builder.append("暂无");
            } else {
                for (int index = inbox.size() - 1; index >= 0; index--) {
                    TextMessage message = inbox.get(index);
                    builder.append("来自 ").append(message.fromName).append("：\n")
                            .append(message.text).append("\n\n");
                }
            }
        }
        inboxView.setText(builder.toString());

        StringBuilder receivedBuilder = new StringBuilder();
        synchronized (receivedFiles) {
            if (receivedFiles.isEmpty()) {
                receivedBuilder.append("暂无");
            } else {
                for (int index = receivedFiles.size() - 1; index >= 0; index--) {
                    ReceivedFile file = receivedFiles.get(index);
                    receivedBuilder.append(file.name).append('\n')
                            .append(formatSize(file.size)).append(" · 来自 ")
                            .append(file.fromName).append('\n')
                            .append(file.path).append("\n\n");
                }
            }
        }
        receivedView.setText(receivedBuilder.toString());
    }

    private static String formatSize(long bytes) {
        if (bytes <= 0) {
            return "0 B";
        }
        String[] units = {"B", "KB", "MB", "GB"};
        double value = bytes;
        int unit = 0;
        while (value >= 1024 && unit < units.length - 1) {
            value /= 1024;
            unit += 1;
        }
        return (unit == 0 ? String.valueOf((long) value) : String.format("%.1f", value))
                + " " + units[unit];
    }

    // ---- 发现 ----

    private void startDiscovery() {
        if (running) {
            return;
        }
        peers.clear();
        lastError = null;
        selfId = loadOrCreateSelfId();
        selfName = (Build.MANUFACTURER + " " + Build.MODEL).trim();
        try {
            WifiManager wifi = (WifiManager) getApplicationContext()
                    .getSystemService(Context.WIFI_SERVICE);
            if (wifi != null) {
                multicastLock = wifi.createMulticastLock("lwt-lan-share");
                multicastLock.setReferenceCounted(false);
                multicastLock.acquire();
            }

            socket = new MulticastSocket(DISCOVERY_PORT);
            socket.setTimeToLive(4);
            socket.setSoTimeout(300);
            InetAddress group = InetAddress.getByName(GROUP);

            NetworkInterface iface = pickWifiInterface();
            if (iface != null) {
                socket.setNetworkInterface(iface);
                try {
                    socket.joinGroup(new InetSocketAddress(group, DISCOVERY_PORT), iface);
                } catch (Exception ignored) {
                    socket.joinGroup(group);
                }
                selfIp = pickIpv4(iface);
            } else {
                socket.joinGroup(group);
                selfIp = pickAnyIpv4();
            }

            running = true;
            receiveThread = new Thread(this::receiveLoop, "lwt-lan-receive");
            receiveThread.start();
            announcer = Executors.newSingleThreadScheduledExecutor();
            announcer.scheduleAtFixedRate(this::announceOnce, 0, 2, TimeUnit.SECONDS);
            startTransfer();
        } catch (Exception error) {
            lastError = error.toString();
            Log.e(TAG, "startDiscovery failed", error);
        }
        refreshUi();
    }

    private void stopDiscovery() {
        running = false;
        sendBye();
        if (announcer != null) {
            announcer.shutdownNow();
            announcer = null;
        }
        if (socket != null) {
            socket.close();
            socket = null;
        }
        if (receiveThread != null) {
            try {
                receiveThread.join(500);
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
            receiveThread = null;
        }
        stopTransfer();
        if (multicastLock != null) {
            if (multicastLock.isHeld()) {
                multicastLock.release();
            }
            multicastLock = null;
        }
        peers.clear();
        refreshUi();
    }

    private void receiveLoop() {
        byte[] buffer = new byte[2048];
        while (running) {
            DatagramPacket packet = new DatagramPacket(buffer, buffer.length);
            try {
                socket.receive(packet);
            } catch (SocketTimeoutException timeout) {
                prunePeers();
                continue;
            } catch (Exception error) {
                if (running) {
                    lastError = error.toString();
                }
                break;
            }
            handleDatagram(packet);
            prunePeers();
            refreshUi();
        }
    }

    private void handleDatagram(DatagramPacket packet) {
        String text = new String(packet.getData(), packet.getOffset(), packet.getLength(),
                StandardCharsets.UTF_8);
        try {
            JSONObject json = new JSONObject(text);
            if (!APP_TAG.equals(json.optString("app")) || json.optInt("proto") != PROTO) {
                return;
            }
            String id = json.optString("id");
            if (id.isEmpty() || id.equals(selfId)) {
                return;
            }
            String type = json.optString("type");
            if ("bye".equals(type)) {
                peers.remove(id);
                return;
            }
            if (!"announce".equals(type)) {
                return;
            }
            String ip = packet.getAddress() != null
                    ? packet.getAddress().getHostAddress()
                    : "unknown";
            peers.put(id, new Peer(
                    json.optString("name", "手机"),
                    json.optString("os", "android"),
                    ip,
                    System.currentTimeMillis()));
        } catch (Exception ignored) {
            // 非本协议报文直接忽略。
        }
    }

    private void prunePeers() {
        long cutoff = System.currentTimeMillis() - DEVICE_TIMEOUT_MS;
        synchronized (peers) {
            peers.entrySet().removeIf(entry -> entry.getValue().lastSeen < cutoff);
        }
    }

    private void announceOnce() {
        MulticastSocket current = socket;
        if (current == null || !running) {
            return;
        }
        try {
            JSONObject json = new JSONObject();
            json.put("app", APP_TAG);
            json.put("proto", PROTO);
            json.put("id", selfId);
            json.put("name", selfName);
            json.put("os", "android");
            json.put("port", TRANSFER_PORT);
            json.put("type", "announce");
            byte[] payload = json.toString().getBytes(StandardCharsets.UTF_8);
            DatagramPacket packet = new DatagramPacket(payload, payload.length,
                    InetAddress.getByName(GROUP), DISCOVERY_PORT);
            current.send(packet);
        } catch (Exception error) {
            lastError = error.toString();
        }
    }

    private void sendBye() {
        MulticastSocket current = socket;
        if (current == null || selfId == null) {
            return;
        }
        try {
            JSONObject json = new JSONObject();
            json.put("app", APP_TAG);
            json.put("proto", PROTO);
            json.put("id", selfId);
            json.put("name", selfName);
            json.put("os", "android");
            json.put("port", TRANSFER_PORT);
            json.put("type", "bye");
            byte[] payload = json.toString().getBytes(StandardCharsets.UTF_8);
            current.send(new DatagramPacket(payload, payload.length,
                    InetAddress.getByName(GROUP), DISCOVERY_PORT));
        } catch (Exception ignored) {
        }
    }

    // ---- 文本传输 ----

    private void startTransfer() {
        try {
            ServerSocket server = new ServerSocket();
            server.setReuseAddress(true);
            server.bind(new InetSocketAddress(TRANSFER_PORT));
            serverSocket = server;
            transferThread = new Thread(this::transferLoop, "lwt-lan-transfer");
            transferThread.start();
        } catch (Exception error) {
            lastError = "传输端口监听失败：" + error;
            Log.e(TAG, "startTransfer failed", error);
        }
    }

    private void stopTransfer() {
        if (serverSocket != null) {
            try {
                serverSocket.close();
            } catch (IOException ignored) {
            }
            serverSocket = null;
        }
        if (transferThread != null) {
            try {
                transferThread.join(500);
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
            transferThread = null;
        }
    }

    private void transferLoop() {
        while (running) {
            Socket client = null;
            try {
                client = serverSocket.accept();
                handleIncoming(client);
            } catch (Exception error) {
                if (!running) {
                    break;
                }
            } finally {
                if (client != null) {
                    try {
                        client.close();
                    } catch (IOException ignored) {
                    }
                }
            }
        }
    }

    private void handleIncoming(Socket client) {
        try {
            client.setSoTimeout(6000);
            DataInputStream in = new DataInputStream(client.getInputStream());
            DataOutputStream out = new DataOutputStream(client.getOutputStream());

            int length = in.readInt();
            if (length <= 0 || length > MAX_FRAME_BYTES) {
                writeAck(out, false, "报文长度非法");
                return;
            }
            byte[] payload = new byte[length];
            in.readFully(payload);
            JSONObject json = new JSONObject(new String(payload, StandardCharsets.UTF_8));

            if (!APP_TAG.equals(json.optString("app")) || json.optInt("proto") != PROTO) {
                writeAck(out, false, "未知报文");
                return;
            }
            String fromId = json.optString("from");
            if (fromId.equals(selfId)) {
                return;
            }
            String type = json.optString("type");
            if ("text".equals(type)) {
                String text = json.optString("text");
                if (text.trim().isEmpty()) {
                    writeAck(out, false, "文本为空");
                    return;
                }
                String fromName = json.optString("fromName", "未知设备");
                synchronized (inbox) {
                    inbox.add(new TextMessage(fromName, text, System.currentTimeMillis()));
                    while (inbox.size() > INBOX_LIMIT) {
                        inbox.remove(0);
                    }
                }
                writeAck(out, true, "");
                refreshUi();
                return;
            }
            if ("file".equals(type)) {
                receiveFile(client, in, out, json);
                return;
            }
            if ("batch".equals(type)) {
                receiveBatch(client, in, out, json);
                return;
            }
            writeAck(out, false, "未知报文");
        } catch (Exception error) {
            Log.e(TAG, "handleIncoming failed", error);
        }
    }

    private void receiveFile(Socket client, DataInputStream in, DataOutputStream out, JSONObject offer)
            throws IOException {
        String name = sanitizeFileName(offer.optString("name", "file.bin"));
        long size = offer.optLong("size", 0);
        String fromName = offer.optString("fromName", "未知设备");
        if (size <= 0 || size > MAX_FILE_BYTES) {
            writeFileAck(out, "file_ack", name, 0, false, "文件大小非法");
            return;
        }
        writeFileAck(out, "file_ack", name, size, true, "");
        client.setSoTimeout(60000);

        File dir = receivedDir();
        File target = uniqueFile(dir, name);
        File temp = new File(dir, target.getName() + ".part");
        long startedAt = System.currentTimeMillis();
        long done = 0;
        String failure = null;
        try (FileOutputStream fos = new FileOutputStream(temp)) {
            byte[] buffer = new byte[FILE_CHUNK];
            long remaining = size;
            while (remaining > 0) {
                int want = (int) Math.min(buffer.length, remaining);
                int read = in.read(buffer, 0, want);
                if (read < 0) {
                    throw new IOException("连接中断");
                }
                fos.write(buffer, 0, read);
                remaining -= read;
                done += read;
                updateProgress("recv", name, size, done, startedAt);
            }
            fos.flush();
        } catch (Exception error) {
            failure = error.toString();
        }
        if (failure == null && !temp.renameTo(target)) {
            failure = "保存文件失败";
        }
        if (failure != null) {
            temp.delete();
            writeFileAck(out, "file_done", name, 0, false, failure);
            finishProgress("recv", name, size, false, failure, startedAt);
            return;
        }
        synchronized (receivedFiles) {
            receivedFiles.add(new ReceivedFile(name, target.getAbsolutePath(), size, fromName,
                    System.currentTimeMillis()));
            while (receivedFiles.size() > RECEIVED_LIMIT) {
                receivedFiles.remove(0);
            }
        }
        writeFileAck(out, "file_done", name, size, true, "");
        finishProgress("recv", name, size, true, null, startedAt);
        refreshUi();
    }

    private void receiveBatch(Socket client, DataInputStream in, DataOutputStream out, JSONObject batch)
            throws IOException, JSONException {
        JSONArray files = batch.optJSONArray("files");
        if (files == null || files.length() == 0 || files.length() > MAX_BATCH_FILES) {
            writeJsonFrame(out, batchAckJson(false, "批次非法"));
            return;
        }
        long total = 0;
        for (int index = 0; index < files.length(); index++) {
            total += files.getJSONObject(index).optLong("size", 0);
        }
        if (total > MAX_BATCH_BYTES) {
            writeJsonFrame(out, batchAckJson(false, "批次过大"));
            return;
        }
        writeJsonFrame(out, batchAckJson(true, ""));
        client.setSoTimeout(60000);
        long startedAt = System.currentTimeMillis();
        String fromName = batch.optString("fromName", "未知设备");
        File dir = receivedDir();
        long doneTotal = 0;
        for (int index = 0; index < files.length(); index++) {
            JSONObject expected = files.getJSONObject(index);
            JSONObject fileFrame = readJsonFrame(in);
            if (!"file".equals(fileFrame.optString("type"))) {
                throw new IOException("批次内报文非法");
            }
            String rel = fileFrame.optString("relPath", expected.optString("relPath", "file.bin"));
            long size = expected.optLong("size", 0);
            String displayName = sanitizeFileName(rel);
            writeJsonFrame(out, fileAckJson("file_ack", displayName, size, true, ""));

            File target = uniqueRelative(dir, sanitizeRelative(rel));
            File parent = target.getParentFile();
            if (parent != null && !parent.exists()) {
                parent.mkdirs();
            }
            File temp = new File(target.getAbsolutePath() + ".part");
            try (FileOutputStream fos = new FileOutputStream(temp)) {
                byte[] buffer = new byte[FILE_CHUNK];
                long remaining = size;
                while (remaining > 0) {
                    int want = (int) Math.min(buffer.length, remaining);
                    int read = in.read(buffer, 0, want);
                    if (read < 0) {
                        throw new IOException("连接中断");
                    }
                    fos.write(buffer, 0, read);
                    remaining -= read;
                    doneTotal += read;
                    updateProgress("recv", rel, total, doneTotal, startedAt);
                }
                fos.flush();
            }
            if (!temp.renameTo(target)) {
                throw new IOException("保存文件失败");
            }
            writeJsonFrame(out, fileAckJson("file_done", displayName, size, true, ""));
            synchronized (receivedFiles) {
                receivedFiles.add(new ReceivedFile(displayName, target.getAbsolutePath(), size,
                        fromName, System.currentTimeMillis()));
                while (receivedFiles.size() > RECEIVED_LIMIT) {
                    receivedFiles.remove(0);
                }
            }
        }
        finishProgress("recv", files.length() + " 个文件", total, true, null, startedAt);
        refreshUi();
    }

    private JSONObject batchAckJson(boolean ok, String error) {
        try {
            JSONObject ack = new JSONObject();
            ack.put("app", APP_TAG);
            ack.put("proto", PROTO);
            ack.put("type", "batch_ack");
            ack.put("ok", ok);
            ack.put("error", error);
            return ack;
        } catch (Exception ignored) {
            return new JSONObject();
        }
    }

    private JSONObject fileAckJson(String type, String name, long size, boolean ok, String error) {
        try {
            JSONObject ack = new JSONObject();
            ack.put("app", APP_TAG);
            ack.put("proto", PROTO);
            ack.put("type", type);
            ack.put("name", name);
            ack.put("size", size);
            ack.put("ok", ok);
            ack.put("error", error);
            return ack;
        } catch (Exception ignored) {
            return new JSONObject();
        }
    }

    private static String sanitizeRelative(String raw) {
        StringBuilder builder = new StringBuilder();
        for (String part : raw.split("[/\\\\]")) {
            String cleaned = part.replaceAll("[\\x00-\\x1f<>:\"|?*]", "_").trim();
            while (cleaned.startsWith(".")) {
                cleaned = cleaned.substring(1);
            }
            if (cleaned.isEmpty()) {
                continue;
            }
            if (builder.length() > 0) {
                builder.append('/');
            }
            builder.append(cleaned);
        }
        return builder.length() == 0 ? "received_file" : builder.toString();
    }

    private static File uniqueRelative(File dir, String relative) {
        File candidate = new File(dir, relative);
        if (!candidate.exists()) {
            return candidate;
        }
        File parent = candidate.getParentFile();
        String name = candidate.getName();
        int dot = name.lastIndexOf('.');
        String stem = dot > 0 ? name.substring(0, dot) : name;
        String extension = dot > 0 ? name.substring(dot) : "";
        for (int index = 1; index < 1000; index++) {
            File next = new File(parent, stem + " (" + index + ")" + extension);
            if (!next.exists()) {
                return next;
            }
        }
        return new File(parent, System.currentTimeMillis() + "-" + name);
    }

    private void writeFileAck(DataOutputStream out, String type, String name, long size,
            boolean ok, String error) {
        try {
            JSONObject ack = new JSONObject();
            ack.put("app", APP_TAG);
            ack.put("proto", PROTO);
            ack.put("type", type);
            ack.put("name", name);
            ack.put("size", size);
            ack.put("ok", ok);
            ack.put("error", error);
            byte[] payload = ack.toString().getBytes(StandardCharsets.UTF_8);
            out.writeInt(payload.length);
            out.write(payload);
            out.flush();
        } catch (Exception ignored) {
        }
    }

    private void updateProgress(String direction, String fileName, long total, long done,
            long startedAt) {
        long elapsed = Math.max(1, System.currentTimeMillis() - startedAt);
        double speed = done * 1000.0 / elapsed;
        showProgress((direction.equals("send") ? "发送 " : "接收 ") + fileName + "："
                + formatSize(done) + " / " + formatSize(total)
                + " · " + formatSpeed(speed) + " · 已用 " + formatDuration(elapsed));
    }

    private void finishProgress(String direction, String fileName, long total,
            boolean ok, String error, long startedAt) {
        long elapsed = Math.max(1, System.currentTimeMillis() - startedAt);
        String text;
        if (!ok) {
            text = "传输失败：" + fileName + " · " + error;
        } else {
            double speed = total * 1000.0 / elapsed;
            text = (direction.equals("send") ? "已发送 " : "已接收 ") + fileName
                    + "（" + formatSize(total) + " · 用时 " + formatDuration(elapsed)
                    + " · 平均 " + formatSpeed(speed) + "）";
        }
        showProgress(text);
    }

    private void showProgress(String text) {
        runOnUiThread(() -> {
            if (progressView != null) {
                progressView.setText(text);
            }
        });
    }

    private static String formatSpeed(double bytesPerSecond) {
        if (bytesPerSecond <= 0) {
            return "0 MB/s";
        }
        return String.format("%.1f MB/s", bytesPerSecond / (1024 * 1024));
    }

    private static String formatDuration(long millis) {
        if (millis <= 0) {
            return "0 秒";
        }
        double seconds = millis / 1000.0;
        if (seconds < 60) {
            return String.format("%.1f 秒", seconds);
        }
        long minutes = (long) (seconds / 60);
        return minutes + " 分 " + Math.round(seconds - minutes * 60) + " 秒";
    }

    private File receivedDir() {
        File base = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        File dir = new File(base, "lwt-lan-share");
        if (!dir.exists()) {
            dir.mkdirs();
        }
        return dir;
    }

    private static String sanitizeFileName(String raw) {
        String base = raw;
        int slash = Math.max(raw.lastIndexOf('/'), raw.lastIndexOf('\\'));
        if (slash >= 0) {
            base = raw.substring(slash + 1);
        }
        String cleaned = base.replaceAll("[\\x00-\\x1f<>:\"/\\\\|?*]", "_").trim();
        while (cleaned.startsWith(".")) {
            cleaned = cleaned.substring(1);
        }
        return cleaned.isEmpty() ? "received_file" : cleaned;
    }

    private static File uniqueFile(File dir, String name) {
        File candidate = new File(dir, name);
        if (!candidate.exists()) {
            return candidate;
        }
        int dot = name.lastIndexOf('.');
        String stem = dot > 0 ? name.substring(0, dot) : name;
        String extension = dot > 0 ? name.substring(dot) : "";
        for (int index = 1; index < 1000; index++) {
            File next = new File(dir, stem + " (" + index + ")" + extension);
            if (!next.exists()) {
                return next;
            }
        }
        return new File(dir, System.currentTimeMillis() + "-" + name);
    }

    private void pickFile() {
        Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
        intent.setType("*/*");
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        startActivityForResult(intent, REQUEST_PICK_FILE);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQUEST_PICK_FILE || resultCode != RESULT_OK || data == null) {
            return;
        }
        ClipData clip = data.getClipData();
        if (clip != null) {
            for (int index = 0; index < clip.getItemCount(); index++) {
                Uri uri = clip.getItemAt(index).getUri();
                if (uri != null) {
                    addPendingUri(uri);
                }
            }
        } else if (data.getData() != null) {
            addPendingUri(data.getData());
        }
    }

    private void sendFileNow() {
        if (selectedPeerId == null) {
            toast("请先选择一台在线设备");
            return;
        }
        if (pendingUris.isEmpty()) {
            toast("请先选择文件");
            return;
        }
        Peer peer;
        synchronized (peers) {
            peer = peers.get(selectedPeerId);
        }
        if (peer == null) {
            toast("设备已离线");
            return;
        }
        List<Uri> uris = new ArrayList<>(pendingUris);
        List<Long> sizes = new ArrayList<>(pendingSizes);
        pendingUris.clear();
        pendingSizes.clear();
        refreshUi();
        final Peer target = peer;
        new Thread(() -> sendBatchThread(uris, sizes, target), "lwt-lan-send-batch").start();
    }

    private void toggleBind() {
        if (selectedPeerId == null) {
            toast("请先选择一台在线设备");
            return;
        }
        if (selectedPeerId.equals(boundPeerId)) {
            boundPeerId = null;
            prefs().edit().remove("bound_peer").apply();
            toast("已取消绑定");
        } else {
            boundPeerId = selectedPeerId;
            prefs().edit().putString("bound_peer", boundPeerId).apply();
            toast("已绑定该设备，之后会自动预选");
        }
        refreshUi();
    }

    private void sendBatchThread(List<Uri> uris, List<Long> sizes, Peer target) {
        Socket socket = null;
        final long startedAt = System.currentTimeMillis();
        long total = 0;
        for (long size : sizes) {
            total += size;
        }
        long doneTotal = 0;
        try {
            socket = new Socket();
            socket.connect(new InetSocketAddress(target.ip, TRANSFER_PORT), 6000);
            socket.setSoTimeout(60000);
            DataOutputStream out = new DataOutputStream(socket.getOutputStream());
            DataInputStream in = new DataInputStream(socket.getInputStream());

            JSONArray files = new JSONArray();
            for (int index = 0; index < uris.size(); index++) {
                JSONObject file = new JSONObject();
                file.put("relPath", queryDisplayName(uris.get(index)));
                file.put("size", sizes.get(index));
                files.put(file);
            }
            JSONObject batch = new JSONObject();
            batch.put("app", APP_TAG);
            batch.put("proto", PROTO);
            batch.put("type", "batch");
            batch.put("from", selfId);
            batch.put("fromName", selfName);
            batch.put("size", total);
            batch.put("files", files);
            writeJsonFrame(out, batch);

            JSONObject ack = readJsonFrame(in);
            if (!ack.optBoolean("ok")) {
                throw new IOException(ack.optString("error", "对方拒收"));
            }

            for (int index = 0; index < uris.size(); index++) {
                Uri uri = uris.get(index);
                String name = queryDisplayName(uri);
                long size = sizes.get(index);
                JSONObject fileFrame = new JSONObject();
                fileFrame.put("app", APP_TAG);
                fileFrame.put("proto", PROTO);
                fileFrame.put("type", "file");
                fileFrame.put("from", selfId);
                fileFrame.put("fromName", selfName);
                fileFrame.put("index", index);
                fileFrame.put("relPath", name);
                fileFrame.put("name", name);
                fileFrame.put("size", size);
                writeJsonFrame(out, fileFrame);

                JSONObject fileAck = readJsonFrame(in);
                if (!fileAck.optBoolean("ok")) {
                    throw new IOException(fileAck.optString("error", "对方拒收文件"));
                }

                try (InputStream stream = getContentResolver().openInputStream(uri)) {
                    if (stream == null) {
                        throw new IOException("无法打开文件");
                    }
                    byte[] buffer = new byte[FILE_CHUNK];
                    int read;
                    while ((read = stream.read(buffer)) > 0) {
                        out.write(buffer, 0, read);
                        doneTotal += read;
                        updateProgress("send", name, total, doneTotal, startedAt);
                    }
                }
                JSONObject doneFrame = readJsonFrame(in);
                if (!doneFrame.optBoolean("ok")) {
                    throw new IOException(doneFrame.optString("error", "对方未确认完成"));
                }
            }

            finishProgress("send", uris.size() + " 个文件", total, true, null, startedAt);
            runOnUiThread(() -> toast("已发送 " + uris.size() + " 个文件"));
        } catch (Exception error) {
            finishProgress("send", uris.size() + " 个文件", total, false, error.toString(), startedAt);
            runOnUiThread(() -> toast("发送文件失败：" + error));
        } finally {
            if (socket != null) {
                try {
                    socket.close();
                } catch (IOException ignored) {
                }
            }
        }
    }

    private void writeJsonFrame(DataOutputStream out, JSONObject json) throws IOException {
        byte[] payload = json.toString().getBytes(StandardCharsets.UTF_8);
        out.writeInt(payload.length);
        out.write(payload);
        out.flush();
    }

    private static JSONObject readJsonFrame(DataInputStream in) throws IOException {
        int length = in.readInt();
        if (length <= 0 || length > MAX_FRAME_BYTES) {
            throw new IOException("报文长度非法");
        }
        byte[] payload = new byte[length];
        in.readFully(payload);
        try {
            return new JSONObject(new String(payload, StandardCharsets.UTF_8));
        } catch (Exception error) {
            throw new IOException("报文解析失败", error);
        }
    }

    private String queryDisplayName(Uri uri) {
        try (Cursor cursor = getContentResolver().query(uri, null, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (index >= 0) {
                    String value = cursor.getString(index);
                    if (value != null && !value.isEmpty()) {
                        return value;
                    }
                }
            }
        } catch (Exception ignored) {
        }
        String fallback = uri.getLastPathSegment();
        return fallback != null ? fallback : "file.bin";
    }

    private long querySize(Uri uri) {
        try (Cursor cursor = getContentResolver().query(uri, null, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int index = cursor.getColumnIndex(OpenableColumns.SIZE);
                if (index >= 0 && !cursor.isNull(index)) {
                    return cursor.getLong(index);
                }
            }
        } catch (Exception ignored) {
        }
        return -1;
    }

    private void writeAck(DataOutputStream out, boolean ok, String error) {
        try {
            JSONObject ack = new JSONObject();
            ack.put("app", APP_TAG);
            ack.put("proto", PROTO);
            ack.put("type", "ack");
            ack.put("ok", ok);
            ack.put("error", error);
            byte[] payload = ack.toString().getBytes(StandardCharsets.UTF_8);
            out.writeInt(payload.length);
            out.write(payload);
            out.flush();
        } catch (Exception ignored) {
        }
    }

    private void sendText() {
        String text = input.getText().toString().trim();
        if (text.isEmpty()) {
            toast("请输入文本");
            return;
        }
        if (selectedPeerId == null) {
            toast("请先选择一台在线设备");
            return;
        }
        Peer peer;
        synchronized (peers) {
            peer = peers.get(selectedPeerId);
        }
        if (peer == null) {
            toast("设备已离线");
            return;
        }
        final Peer target = peer;
        setSending(true);
        new Thread(() -> {
            Socket socket = null;
            try {
                socket = new Socket();
                socket.connect(new InetSocketAddress(target.ip, TRANSFER_PORT), 6000);
                socket.setSoTimeout(6000);
                JSONObject json = new JSONObject();
                json.put("app", APP_TAG);
                json.put("proto", PROTO);
                json.put("type", "text");
                json.put("from", selfId);
                json.put("fromName", selfName);
                json.put("text", text);
                byte[] payload = json.toString().getBytes(StandardCharsets.UTF_8);
                DataOutputStream out = new DataOutputStream(socket.getOutputStream());
                out.writeInt(payload.length);
                out.write(payload);
                out.flush();

                DataInputStream in = new DataInputStream(socket.getInputStream());
                int length = in.readInt();
                if (length <= 0 || length > MAX_FRAME_BYTES) {
                    throw new IOException("回执长度非法");
                }
                byte[] ackPayload = new byte[length];
                in.readFully(ackPayload);
                JSONObject ack = new JSONObject(new String(ackPayload, StandardCharsets.UTF_8));
                boolean ok = ack.optBoolean("ok");
                String error = ack.optString("error");
                runOnUiThread(() -> {
                    setSending(false);
                    if (ok) {
                        input.setText("");
                        toast("已发送给 " + target.name);
                    } else {
                        toast("对方拒收：" + error);
                    }
                });
            } catch (Exception error) {
                runOnUiThread(() -> {
                    setSending(false);
                    toast("发送失败：" + error);
                });
            } finally {
                if (socket != null) {
                    try {
                        socket.close();
                    } catch (IOException ignored) {
                    }
                }
            }
        }, "lwt-lan-send").start();
    }

    private void setSending(boolean sending) {
        sendButton.setEnabled(!sending && running && selectedPeerId != null);
        sendButton.setText(sending ? "发送中…" : "发送");
    }

    private void copyLatest() {
        String text;
        synchronized (inbox) {
            if (inbox.isEmpty()) {
                toast("暂无内容");
                return;
            }
            text = inbox.get(inbox.size() - 1).text;
        }
        ClipboardManager manager = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
        manager.setPrimaryClip(ClipData.newPlainText("lwt-lan", text));
        toast("已复制到剪贴板");
    }

    private void toast(String message) {
        Toast.makeText(this, message, Toast.LENGTH_SHORT).show();
    }

    // ---- 环境 ----

    private String loadOrCreateSelfId() {
        SharedPreferences prefs = getSharedPreferences("lwt_lan_share", Context.MODE_PRIVATE);
        String id = prefs.getString("self_id", null);
        if (id == null || id.length() < 16) {
            id = UUID.randomUUID().toString().replace("-", "");
            prefs.edit().putString("self_id", id).apply();
        }
        return id;
    }

    private static NetworkInterface pickWifiInterface() {
        try {
            for (NetworkInterface iface : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!iface.isUp() || iface.isLoopback()) {
                    continue;
                }
                String name = iface.getName();
                if (name != null && (name.startsWith("wlan") || name.startsWith("ap"))) {
                    return iface;
                }
            }
            for (NetworkInterface iface : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!iface.isUp() || iface.isLoopback()) {
                    continue;
                }
                if (!pickIpv4(iface).isEmpty()) {
                    return iface;
                }
            }
        } catch (Exception ignored) {
        }
        return null;
    }

    private static String pickIpv4(NetworkInterface iface) {
        try {
            Enumeration<InetAddress> addresses = iface.getInetAddresses();
            while (addresses.hasMoreElements()) {
                InetAddress address = addresses.nextElement();
                if (address instanceof Inet4Address && !address.isLoopbackAddress()
                        && !address.isLinkLocalAddress()) {
                    return address.getHostAddress();
                }
            }
        } catch (Exception ignored) {
        }
        return "";
    }

    private static String pickAnyIpv4() {
        try {
            for (NetworkInterface iface : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!iface.isUp() || iface.isLoopback()) {
                    continue;
                }
                String ip = pickIpv4(iface);
                if (!ip.isEmpty()) {
                    return ip;
                }
            }
        } catch (Exception ignored) {
        }
        return "unknown";
    }
}
