package com.the.lwt.lanshare;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.pm.PackageManager;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Path;
import android.content.res.ColorStateList;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.StateListDrawable;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.DocumentsContract;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.text.InputType;
import android.util.Log;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import android.webkit.MimeTypeMap;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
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
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.ArrayList;
import java.util.Locale;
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
    private static final int REQUEST_PICK_DIR = 1002;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private static final Map<String, Peer> peers = Collections.synchronizedMap(new LinkedHashMap<>());
    private static final List<TextMessage> inbox = Collections.synchronizedList(new ArrayList<>());
    private static final List<ReceivedFile> receivedFiles = Collections.synchronizedList(new ArrayList<>());
    private static final List<SentFile> sentFiles = Collections.synchronizedList(new ArrayList<>());

    private TextView statusView;
    private TextView progressView;
    private LinearLayout progressPanel;
    private ProgressBar progressBar;
    private TextView progressText;
    private final Handler progressHideHandler = new Handler(Looper.getMainLooper());
    private final Runnable progressHideRunnable = () -> {
        if (progressPanel != null) {
            progressPanel.setVisibility(View.GONE);
        }
    };
    private Button pendingButton;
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
    private static String boundPeerId;

    private boolean resumed;
    private boolean foreground;
    private boolean sending;
    private String sendingKind;
    private boolean destroyed;
    private ClipboardManager clipboardManager;
    private ClipboardManager.OnPrimaryClipChangedListener clipboardListener;
    private String lastClipboardText = "";
    private String skipClipboardText;
    private String pendingClipboardText;
    private Button cleanTempButton;

    private static MulticastSocket socket;
    private static WifiManager.MulticastLock multicastLock;
    private static WifiManager.WifiLock wifiLock;
    private static Thread receiveThread;
    private static ScheduledExecutorService announcer;
    private static ServerSocket serverSocket;
    private static Thread transferThread;
    private static volatile boolean running;
    private static volatile String lastError;

    private static String selfId;
    private static String selfName;
    private static String selfIp;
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

    private static final class HistoryEntry {
        final String name;
        final long size;
        final boolean isDir;
        final boolean top;

        HistoryEntry(String name, long size, boolean isDir, boolean top) {
            this.name = name;
            this.size = size;
            this.isDir = isDir;
            this.top = top;
        }
    }

    private static final class SentFile {
        final String name;
        final long size;
        final String targetName;
        final long sentAt;
        final boolean ok;
        final String error;
        final List<HistoryEntry> entries;

        SentFile(String name, long size, String targetName, long sentAt, boolean ok, String error) {
            this(name, size, targetName, sentAt, ok, error, java.util.Collections.emptyList());
        }

        SentFile(String name, long size, String targetName, long sentAt, boolean ok, String error,
                 List<HistoryEntry> entries) {
            this.name = name;
            this.size = size;
            this.targetName = targetName;
            this.sentAt = sentAt;
            this.ok = ok;
            this.error = error;
            this.entries = entries;
        }
    }

    private static final class ReceivedFile {
        final String name;
        final String path;
        final long size;
        final String fromName;
        final long receivedAt;
        final List<HistoryEntry> entries;

        ReceivedFile(String name, String path, long size, String fromName, long receivedAt) {
            this(name, path, size, fromName, receivedAt, java.util.Collections.emptyList());
        }

        ReceivedFile(String name, String path, long size, String fromName, long receivedAt,
                     List<HistoryEntry> entries) {
            this.name = name;
            this.path = path;
            this.size = size;
            this.fromName = fromName;
            this.receivedAt = receivedAt;
            this.entries = entries;
        }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        boundPeerId = prefs().getString("bound_peer", null);
        loadHistory();
        buildUi();
        setupNotifications();
        startRunningService();
        handleShareIntent(getIntent());
        boolean openedFromNotification = openFileFromIntent(getIntent());
        if (!openedFromNotification
                && getIntent() != null
                && getIntent().getBooleanExtra("open_latest", false)) {
            getIntent().removeExtra("open_latest");
            openLatestFile();
        }
    }

    /** 点击接收通知进入时，对该次接收的文件弹「选择打开方式」；返回是否已处理。 */
    private boolean openFileFromIntent(Intent intent) {
        if (intent == null) {
            return false;
        }
        String path = intent.getStringExtra("open_file_path");
        if (path == null || path.isEmpty()) {
            return false;
        }
        String name = intent.getStringExtra("open_file_name");
        intent.removeExtra("open_file_path");
        intent.removeExtra("open_file_name");
        Uri uri = Uri.parse(path);
        String fileName = name == null ? "" : name;
        mainHandler.postDelayed(() -> openWithChooser(uri, fileName), 300);
        return true;
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleShareIntent(intent);
        boolean openedFromNotification = openFileFromIntent(intent);
        if (!openedFromNotification
                && intent != null
                && intent.getBooleanExtra("open_latest", false)) {
            intent.removeExtra("open_latest");
            openLatestFile();
        }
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
        resumed = true;
        foreground = true;
        startDiscovery();
        if (pendingClipboardText != null) {
            if (applyClipboardText(pendingClipboardText)) {
                pendingClipboardText = null;
            }
        }
        startClipboardSync();
    }

    @Override
    protected void onPause() {
        // 进入后台时保持发现与传输服务，让电脑端仍能看到本机并继续发送。
        // 真正退出（onDestroy）时才停止。
        resumed = false;
        foreground = false;
        stopClipboardSync();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        destroyed = true;
        stopClipboardSync();
        // 界面销毁即停止网络：避免旧线程绑定已销毁的界面导致新界面读不到设备。
        // 前台服务与通知仍保留；重新打开 App 时重新开始发现。
        stopDiscovery();
        super.onDestroy();
    }

    // ---- 剪贴板同步（仅绑定设备；Android 后台不能读剪贴板，所以只在前台监听） ----

    private void startClipboardSync() {
        if (clipboardManager == null) {
            clipboardManager = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
        }
        if (clipboardManager == null || clipboardListener != null || boundPeerId == null) {
            return;
        }
        clipboardListener = () -> {
            if (boundPeerId == null) {
                return;
            }
            ClipData clip = clipboardManager.getPrimaryClip();
            if (clip == null || clip.getItemCount() == 0) {
                return;
            }
            CharSequence value = clip.getItemAt(0).coerceToText(this);
            if (value == null) {
                return;
            }
            String text = value.toString();
            if (text.trim().isEmpty() || text.length() > 64 * 1024) {
                return;
            }
            if (text.equals(skipClipboardText)) {
                skipClipboardText = null;
                return;
            }
            if (text.equals(lastClipboardText)) {
                return;
            }
            lastClipboardText = text;
            sendClipboardText(text);
        };
        clipboardManager.addPrimaryClipChangedListener(clipboardListener);
    }

    private void stopClipboardSync() {
        if (clipboardManager != null && clipboardListener != null) {
            clipboardManager.removePrimaryClipChangedListener(clipboardListener);
        }
        clipboardListener = null;
    }

    private boolean applyClipboardText(String text) {
        try {
            skipClipboardText = text;
            ClipboardManager manager = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
            if (manager == null) {
                return false;
            }
            manager.setPrimaryClip(ClipData.newPlainText("lwt-lan", text));
            return true;
        } catch (Exception error) {
            return false;
        }
    }

    private void sendClipboardText(String text) {
        String bound = boundPeerId;
        if (bound == null) {
            return;
        }
        Peer peer;
        synchronized (peers) {
            peer = peers.get(bound);
        }
        if (peer == null) {
            return;
        }
        final Peer target = peer;
        new Thread(() -> {
            try {
                Socket socket = new Socket();
                socket.connect(new InetSocketAddress(target.ip, TRANSFER_PORT), 4000);
                socket.setSoTimeout(4000);
                DataOutputStream out = new DataOutputStream(socket.getOutputStream());
                DataInputStream in = new DataInputStream(socket.getInputStream());
                JSONObject frame = new JSONObject();
                frame.put("app", APP_TAG);
                frame.put("proto", PROTO);
                frame.put("type", "text");
                frame.put("from", selfId);
                frame.put("fromName", selfName);
                frame.put("text", text);
                frame.put("source", "clipboard");
                writeJsonFrame(out, frame);
                readJsonFrame(in);
                socket.close();
            } catch (Exception ignored) {
            }
        }, "lwt-lan-clipboard").start();
    }

    // ---- UI ----

    private void buildUi() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setFitsSystemWindows(true);
        root.setBackgroundColor(0xFFF7F7F7);

        LinearLayout header = new LinearLayout(this);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setPadding(40, 28, 40, 6);

        ArrowIconView icon = new ArrowIconView(this);
        GradientDrawable iconBg = new GradientDrawable();
        iconBg.setColor(0xFFD6E3FF);
        iconBg.setCornerRadius(dp(10));
        icon.setBackground(iconBg);
        header.addView(icon, new LinearLayout.LayoutParams(dp(34), dp(34)));

        TextView title = new TextView(this);
        title.setText("局域网互传");
        title.setTextSize(22);
        title.setTextColor(0xFF202020);
        title.setPadding(20, 0, 0, 0);
        header.addView(title, new LinearLayout.LayoutParams(0,
                LinearLayout.LayoutParams.WRAP_CONTENT, 1f));

        header.addView(glyphButton(new HistoryGlyphView(this), this::showHistoryDialog));
        header.addView(glyphButton(new SettingsGlyphView(this), this::showSettingsDialog));
        root.addView(header);

        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        LinearLayout column = new LinearLayout(this);
        column.setOrientation(LinearLayout.VERTICAL);
        column.setPadding(40, 8, 40, 24);
        column.setClipChildren(false);
        column.setClipToPadding(false);
        scroll.addView(column);

        statusView = new TextView(this);
        statusView.setTextSize(12);
        statusView.setTextColor(0xFF77808F);
        statusView.setPadding(0, 12, 0, 8);
        column.addView(statusView);

        column.addView(sectionTitle("在线设备"));

        deviceListLayout = new LinearLayout(this);
        deviceListLayout.setOrientation(LinearLayout.VERTICAL);
        column.addView(deviceListLayout);

        input = new EditText(this);
        input.setHint("选中设备后输入要发送的文本");
        input.setMinLines(4);
        input.setGravity(Gravity.TOP | Gravity.START);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE);
        input.setBackground(inputBackground());
        input.setPadding(28, 24, 28, 24);
        LinearLayout.LayoutParams inputParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, 380);
        inputParams.topMargin = 24;
        column.addView(input, inputParams);

        LinearLayout row1 = new LinearLayout(this);
        row1.setOrientation(LinearLayout.HORIZONTAL);
        row1.setPadding(0, 16, 0, 0);
        row1.setClipChildren(false);
        row1.setClipToPadding(false);
        pickButton = actionButton("选择文件…", false);
        pickButton.setOnClickListener(v -> pickFile());
        row1.addView(pickButton);
        pendingButton = actionButton("待发送列表（0）", false);
        pendingButton.setOnClickListener(v -> showPendingDialog());
        row1.addView(pendingButton);
        column.addView(row1);

        LinearLayout row2 = new LinearLayout(this);
        row2.setOrientation(LinearLayout.HORIZONTAL);
        row2.setPadding(0, 12, 0, 0);
        row2.setClipChildren(false);
        row2.setClipToPadding(false);
        sendButton = actionButton("发送文本", true);
        sendButton.setOnClickListener(v -> sendText());
        row2.addView(sendButton);
        sendFileButton = actionButton("发送文件（0）", true);
        sendFileButton.setOnClickListener(v -> sendFileNow());
        row2.addView(sendFileButton);

        column.addView(row2);

        root.addView(scroll, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));

        progressPanel = new LinearLayout(this);
        progressPanel.setOrientation(LinearLayout.VERTICAL);
        progressPanel.setPadding(40, 12, 40, 24);
        progressPanel.setBackgroundColor(0xFFFFFFFF);
        progressBar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progressBar.setMax(100);
        progressPanel.addView(progressBar, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, 12));
        progressText = new TextView(this);
        progressText.setTextSize(12);
        progressText.setTextColor(0xFF555555);
        progressText.setPadding(0, 8, 0, 0);
        progressPanel.addView(progressText);
        progressPanel.setVisibility(View.GONE);
        root.addView(progressPanel);

        // 保留引用但不再显示在界面上的旧控件（render 仍会更新，避免空指针）。
        bindButton = new Button(this);
        cleanTempButton = new Button(this);
        inboxView = new TextView(this);
        receivedView = new TextView(this);
        progressView = new TextView(this);

        setContentView(root);
    }

    private TextView iconButton(String text, Runnable action) {
        TextView view = new TextView(this);
        view.setText(text);
        view.setTextSize(20);
        view.setTextColor(0xFF202020);
        view.setGravity(Gravity.CENTER);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(0xFFFFFFFF);
        bg.setStroke(2, 0xFFDCE4F0);
        bg.setCornerRadius(14);
        view.setBackground(bg);
        view.setPadding(24, 12, 24, 12);
        view.setOnClickListener(v -> action.run());
        return view;
    }

    private View glyphButton(View glyph, Runnable action) {
        FrameLayout button = new FrameLayout(this);
        StateListDrawable states = new StateListDrawable();
        states.addState(new int[]{android.R.attr.state_pressed}, buttonColor(0xFFD6DCE6, true));
        states.addState(new int[]{}, buttonColor(0xFFE8EBF0, true));
        button.setBackground(states);
        button.setElevation(dp(2));
        FrameLayout.LayoutParams inner = new FrameLayout.LayoutParams(dp(20), dp(20));
        inner.gravity = Gravity.CENTER;
        button.addView(glyph, inner);
        button.setOnClickListener(v -> action.run());
        LinearLayout.LayoutParams outer = new LinearLayout.LayoutParams(dp(32), dp(32));
        outer.setMargins(dp(6), 0, 0, 0);
        button.setLayoutParams(outer);
        return button;
    }

    private static final class HistoryGlyphView extends View {
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Path path = new Path();

        HistoryGlyphView(Context context) {
            super(context);
            paint.setColor(0xFF202020);
            paint.setStyle(Paint.Style.STROKE);
            paint.setStrokeCap(Paint.Cap.ROUND);
            paint.setStrokeJoin(Paint.Join.ROUND);
        }

        @Override
        protected void onDraw(Canvas canvas) {
            float size = Math.min(getWidth(), getHeight());
            float cx = getWidth() / 2f;
            float cy = getHeight() / 2f;
            float radius = size * 0.33f;
            paint.setStrokeWidth(size * 0.10f);
            android.graphics.RectF oval = new android.graphics.RectF(
                    cx - radius, cy - radius, cx + radius, cy + radius);
            // 缺口在右上，顺时针画弧；箭头位于起点并指向圆弧前进方向（右下）。
            canvas.drawArc(oval, 225f, -270f, false, paint);
            float ax = cx + radius * 0.7071f;
            float ay = cy - radius * 0.7071f;
            float tx = -0.7071f;
            float ty = -0.7071f;
            float nx = 0.7071f;
            float ny = -0.7071f;
            float edge = size * 0.16f;
            float tipX = ax + tx * edge;
            float tipY = ay + ty * edge;
            float wing1X = ax + nx * edge * 0.8f;
            float wing1Y = ay + ny * edge * 0.8f;
            float wing2X = ax - nx * edge * 0.8f;
            float wing2Y = ay - ny * edge * 0.8f;
            path.reset();
            path.moveTo(wing1X, wing1Y);
            path.lineTo(tipX, tipY);
            path.lineTo(wing2X, wing2Y);
            canvas.drawPath(path, paint);
        }
    }

    private static final class SettingsGlyphView extends View {
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);

        SettingsGlyphView(Context context) {
            super(context);
            paint.setColor(0xFF202020);
            paint.setStyle(Paint.Style.STROKE);
            paint.setStrokeCap(Paint.Cap.ROUND);
        }

        @Override
        protected void onDraw(Canvas canvas) {
            float size = Math.min(getWidth(), getHeight());
            float cx = getWidth() / 2f;
            float cy = getHeight() / 2f;
            float outer = size * 0.32f;
            float inner = size * 0.13f;
            paint.setStrokeWidth(size * 0.09f);
            canvas.drawCircle(cx, cy, outer, paint);
            canvas.save();
            canvas.translate(cx, cy);
            for (int i = 0; i < 8; i++) {
                canvas.rotate(45f);
                canvas.drawLine(0, -outer, 0, -outer - size * 0.12f, paint);
            }
            canvas.restore();
            canvas.drawCircle(cx, cy, inner, paint);
        }
    }

    private static final class ArrowIconView extends View {
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Path path = new Path();

        ArrowIconView(Context context) {
            super(context);
            paint.setColor(0xFF1E4FD0);
            paint.setStyle(Paint.Style.STROKE);
            paint.setStrokeCap(Paint.Cap.ROUND);
            paint.setStrokeJoin(Paint.Join.ROUND);
        }

        @Override
        protected void onDraw(Canvas canvas) {
            int width = getWidth();
            int height = getHeight();
            float size = Math.min(width, height);
            float left = size * 0.28f;
            float right = width - left;
            float upper = height * 0.42f;
            float lower = height * 0.58f;
            float head = size * 0.12f;
            paint.setStrokeWidth(size * 0.07f);

            canvas.drawLine(left, upper, right, upper, paint);
            path.reset();
            path.moveTo(right - head, upper - head);
            path.lineTo(right, upper);
            path.lineTo(right - head, upper + head);
            canvas.drawPath(path, paint);

            canvas.drawLine(right, lower, left, lower, paint);
            path.reset();
            path.moveTo(left + head, lower - head);
            path.lineTo(left, lower);
            path.lineTo(left + head, lower + head);
            canvas.drawPath(path, paint);
        }
    }

    private Button actionButton(String text, boolean primary) {
        Button button = new Button(this);
        button.setText(text);
        button.setAllCaps(false);
        button.setTextSize(14);
        button.setTextColor(new ColorStateList(
                new int[][]{
                        new int[]{-android.R.attr.state_enabled},
                        new int[]{}
                },
                new int[]{
                        primary ? 0xFFFFFFFF : 0xFF9AA3B2,
                        primary ? 0xFFFFFFFF : 0xFF555555
                }));
        button.setBackground(buttonBackground(primary));
        button.setElevation(dp(2));
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(0, dp(40), 1f);
        params.setMargins(6, 0, 6, 0);
        button.setLayoutParams(params);
        return button;
    }

    private GradientDrawable buttonColor(int color, boolean outlined) {
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(color);
        bg.setCornerRadius(dp(8));
        if (outlined) {
            bg.setStroke(2, 0xFFE2E6ED);
        }
        return bg;
    }

    private StateListDrawable buttonBackground(boolean primary) {
        StateListDrawable states = new StateListDrawable();
        states.addState(new int[]{-android.R.attr.state_enabled},
                buttonColor(primary ? 0xFFB9CCF5 : 0xFFE0E4EA, !primary));
        states.addState(new int[]{android.R.attr.state_pressed},
                buttonColor(primary ? 0xFF1E4FD0 : 0xFFC2CAD6, !primary));
        states.addState(new int[]{}, buttonColor(primary ? 0xFF2B63E8 : 0xFFD3D9E2, !primary));
        return states;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private LinearLayout.LayoutParams weighted() {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(0,
                LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        params.setMargins(6, 0, 6, 0);
        return params;
    }

    private TextView actionChip(String text) {
        TextView view = new TextView(this);
        view.setText(text);
        view.setTextSize(12);
        view.setTextColor(0xFF2B63E8);
        view.setGravity(Gravity.CENTER);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(0xFFFFFFFF);
        bg.setStroke(2, 0xFFC9D6F0);
        bg.setCornerRadius(dp(6));
        view.setBackground(bg);
        return view;
    }

    private GradientDrawable primaryButtonBackground() {
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(0xFF2B63E8);
        bg.setCornerRadius(14);
        return bg;
    }

    private GradientDrawable inputBackground() {
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(0xFFFFFFFF);
        bg.setStroke(2, 0xFFDCE4F0);
        bg.setCornerRadius(16);
        return bg;
    }

    private void showPendingDialog() {
        if (pendingUris.isEmpty()) {
            toast("待发送列表为空");
            return;
        }
        final AlertDialog[] dialogRef = new AlertDialog[1];

        LinearLayout titleRow = new LinearLayout(this);
        titleRow.setOrientation(LinearLayout.HORIZONTAL);
        titleRow.setGravity(Gravity.CENTER_VERTICAL);
        titleRow.setPadding(dp(24), dp(20), dp(24), dp(4));

        LinearLayout iconCard = new LinearLayout(this);
        iconCard.setOrientation(LinearLayout.VERTICAL);
        iconCard.setGravity(Gravity.CENTER);
        GradientDrawable iconBg = new GradientDrawable();
        iconBg.setColor(0xFFEDF3FF);
        iconBg.setCornerRadius(dp(12));
        iconCard.setBackground(iconBg);
        TextView iconText = new TextView(this);
        iconText.setText("📄");
        iconText.setTextSize(17);
        iconText.setIncludeFontPadding(false);
        iconText.setGravity(Gravity.CENTER);
        iconCard.addView(iconText);
        titleRow.addView(iconCard, new LinearLayout.LayoutParams(dp(40), dp(40)));

        LinearLayout textColumn = new LinearLayout(this);
        textColumn.setOrientation(LinearLayout.VERTICAL);
        TextView titleText = new TextView(this);
        titleText.setText("待发送列表");
        titleText.setTextSize(17);
        titleText.setTextColor(0xFF202020);
        textColumn.addView(titleText);
        TextView subText = new TextView(this);
        subText.setText(pendingUris.size() + " 个文件");
        subText.setTextSize(13);
        subText.setTextColor(0xFF77808F);
        textColumn.addView(subText);
        LinearLayout.LayoutParams columnParams = new LinearLayout.LayoutParams(0,
                LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        columnParams.leftMargin = dp(16);
        titleRow.addView(textColumn, columnParams);

        LinearLayout list = new LinearLayout(this);
        list.setOrientation(LinearLayout.VERTICAL);
        list.setPadding(dp(24), dp(4), dp(24), dp(4));
        ScrollView scroll = new ScrollView(this);
        scroll.addView(list);

        AlertDialog dialog = new AlertDialog.Builder(this)
                .setCustomTitle(titleRow)
                .setView(scroll)
                .setPositiveButton("清空", null)
                .setNegativeButton("关闭", null)
                .create();
        dialogRef[0] = dialog;
        dialog.setOnShowListener(d -> dialog.getButton(AlertDialog.BUTTON_POSITIVE)
                .setOnClickListener(v -> {
                    pendingUris.clear();
                    pendingSizes.clear();
                    refreshUi();
                    toast("已清空");
                    dialog.dismiss();
                }));
        fillPendingList(list, dialogRef);
        dialog.show();
    }

    private String fileEmoji(String name) {
        String lower = name.toLowerCase(Locale.ROOT);
        int dot = lower.lastIndexOf('.');
        String extension = dot >= 0 ? lower.substring(dot + 1) : "";
        if (extension.matches("png|jpg|jpeg|gif|webp|bmp|heic|heif|svg|ico|tif|tiff")) {
            return "🖼️";
        }
        if (extension.matches("mp4|mov|avi|mkv|webm|flv|wmv|m4v")) {
            return "🎬";
        }
        if (extension.matches("mp3|wav|flac|aac|ogg|m4a|wma|opus")) {
            return "🎵";
        }
        if (extension.matches("zip|rar|7z|tar|gz|bz2|xz")) {
            return "📦";
        }
        if (extension.matches("txt|md|pdf|doc|docx|xls|xlsx|ppt|pptx|json|xml|html|css|js|ts|csv")) {
            return "📄";
        }
        return "📎";
    }

    private void fillPendingList(LinearLayout list, AlertDialog[] dialogRef) {
        list.removeAllViews();
        for (int i = 0; i < pendingUris.size(); i++) {
            final Uri uri = pendingUris.get(i);
            LinearLayout row = new LinearLayout(this);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setGravity(Gravity.CENTER_VERTICAL);
            row.setPadding(0, dp(10), 0, dp(10));

            String displayName = queryDisplayName(uri);
            TextView icon = new TextView(this);
            icon.setText(fileEmoji(displayName));
            icon.setTextSize(16);
            row.addView(icon);

            TextView name = new TextView(this);
            name.setText(displayName);
            name.setTextSize(13);
            name.setTextColor(0xFF202020);
            name.setSingleLine(true);
            name.setEllipsize(android.text.TextUtils.TruncateAt.MIDDLE);
            LinearLayout.LayoutParams nameParams = new LinearLayout.LayoutParams(0,
                    LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
            nameParams.leftMargin = dp(10);
            row.addView(name, nameParams);

            TextView remove = new TextView(this);
            remove.setText("×");
            remove.setTextSize(18);
            remove.setTextColor(0xFF77808F);
            remove.setPadding(dp(10), 0, 0, 0);
            remove.setOnClickListener(v -> {
                int index = pendingUris.indexOf(uri);
                if (index < 0) {
                    return;
                }
                pendingUris.remove(index);
                if (index < pendingSizes.size()) {
                    pendingSizes.remove(index);
                }
                if (pendingUris.isEmpty()) {
                    if (dialogRef[0] != null) {
                        dialogRef[0].dismiss();
                    }
                    toast("待发送列表已清空");
                    return;
                }
                fillPendingList(list, dialogRef);
                refreshUi();
            });
            row.addView(remove);
            list.addView(row);
        }
    }

    private void showHistoryDialog() {
        final boolean[] showReceived = {true};
        final java.util.Set<String> selected = new java.util.HashSet<>();
        final java.util.Set<String> expanded = new java.util.HashSet<>();

        LinearLayout container = new LinearLayout(this);
        container.setOrientation(LinearLayout.VERTICAL);

        LinearLayout titleRow = new LinearLayout(this);
        titleRow.setOrientation(LinearLayout.HORIZONTAL);
        titleRow.setGravity(Gravity.CENTER_VERTICAL);
        titleRow.setPadding(dp(24), dp(20), dp(24), dp(4));

        LinearLayout iconCard = new LinearLayout(this);
        iconCard.setOrientation(LinearLayout.VERTICAL);
        iconCard.setGravity(Gravity.CENTER);
        GradientDrawable iconBg = new GradientDrawable();
        iconBg.setColor(0xFFEDF3FF);
        iconBg.setCornerRadius(dp(12));
        iconCard.setBackground(iconBg);
        TextView iconText = new TextView(this);
        iconText.setText("🗂");
        iconText.setTextSize(17);
        iconText.setIncludeFontPadding(false);
        iconText.setGravity(Gravity.CENTER);
        iconCard.addView(iconText);
        titleRow.addView(iconCard, new LinearLayout.LayoutParams(dp(40), dp(40)));

        LinearLayout textColumn = new LinearLayout(this);
        textColumn.setOrientation(LinearLayout.VERTICAL);
        TextView titleText = new TextView(this);
        titleText.setText("文件传输历史");
        titleText.setTextSize(17);
        titleText.setTextColor(0xFF202020);
        textColumn.addView(titleText);
        TextView subText = new TextView(this);
        subText.setText("接收与发送的文件");
        subText.setTextSize(13);
        subText.setTextColor(0xFF77808F);
        textColumn.addView(subText);
        LinearLayout.LayoutParams columnParams = new LinearLayout.LayoutParams(0,
                LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        columnParams.leftMargin = dp(16);
        titleRow.addView(textColumn, columnParams);

        LinearLayout tabs = new LinearLayout(this);
        tabs.setOrientation(LinearLayout.HORIZONTAL);
        tabs.setPadding(dp(24), dp(8), dp(24), dp(4));
        TextView receivedTab = segmentButton("接收");
        TextView sentTab = segmentButton("发送");
        tabs.addView(receivedTab, new LinearLayout.LayoutParams(0, dp(34), 1f));
        LinearLayout.LayoutParams sentParams = new LinearLayout.LayoutParams(0, dp(34), 1f);
        sentParams.leftMargin = dp(8);
        tabs.addView(sentTab, sentParams);

        LinearLayout list = new LinearLayout(this);
        list.setOrientation(LinearLayout.VERTICAL);
        list.setPadding(dp(24), dp(4), dp(24), dp(4));
        ScrollView scroll = new ScrollView(this);
        scroll.addView(list);

        final Runnable[] rebuildRef = new Runnable[1];
        final AlertDialog[] dialogRef = new AlertDialog[1];

        final Runnable[] updateButtons = new Runnable[1];
        updateButtons[0] = () -> {
            if (dialogRef[0] == null) {
                return;
            }
            android.widget.Button remove =
                    dialogRef[0].getButton(AlertDialog.BUTTON_POSITIVE);
            if (remove != null) {
                remove.setEnabled(!selected.isEmpty());
                remove.setText("删除选中");
            }
        };

        rebuildRef[0] = () -> {
            list.removeAllViews();
            if (showReceived[0]) {
                receivedTab.setBackground(segmentBackground(true));
                receivedTab.setTextColor(0xFF2B63E8);
                sentTab.setBackground(segmentBackground(false));
                sentTab.setTextColor(0xFF77808F);
            } else {
                receivedTab.setBackground(segmentBackground(false));
                receivedTab.setTextColor(0xFF77808F);
                sentTab.setBackground(segmentBackground(true));
                sentTab.setTextColor(0xFF2B63E8);
            }
            if (showReceived[0]) {
                List<ReceivedFile> snapshot;
                synchronized (receivedFiles) {
                    snapshot = new ArrayList<>(receivedFiles);
                }
                if (snapshot.isEmpty()) {
                    list.addView(historyEmpty("暂无。手机端收到的文件会出现在这里。"));
                } else {
                    for (int i = snapshot.size() - 1; i >= 0; i--) {
                        ReceivedFile file = snapshot.get(i);
                        String key = "r:" + file.path;
                        boolean isSelected = selected.contains(key);
                        LinearLayout row = historyItem(fileEmoji(file.name), file.name,
                                formatSize(file.size) + " · 来自 " + file.fromName
                                        + " · " + formatDateTime(file.receivedAt),
                                isSelected);
                        if (file.entries.size() > 1) {
                            TextView arrow = new TextView(this);
                            arrow.setText(expanded.contains(key) ? "▾" : "▸");
                            arrow.setTextSize(14);
                            arrow.setTextColor(0xFF77808F);
                            arrow.setPadding(dp(8), 0, 0, 0);
                            arrow.setOnClickListener(v -> {
                                if (!expanded.add(key)) {
                                    expanded.remove(key);
                                }
                                rebuildRef[0].run();
                            });
                            row.addView(arrow);
                        }
                        row.setOnClickListener(v -> {
                            if (selected.contains(key)) {
                                selected.remove(key);
                            } else {
                                selected.add(key);
                            }
                            rebuildRef[0].run();
                        });
                        row.setOnLongClickListener(v -> {
                            try {
                                openWithChooser(Uri.parse(file.path), file.name);
                            } catch (Exception ignored) {
                            }
                            return true;
                        });
                        list.addView(row);
                        if (expanded.contains(key)) {
                            for (HistoryEntry entry : file.entries) {
                                list.addView(historySubItem(entry));
                            }
                        }
                    }
                }
            } else {
                List<SentFile> snapshot;
                synchronized (sentFiles) {
                    snapshot = new ArrayList<>(sentFiles);
                }
                if (snapshot.isEmpty()) {
                    list.addView(historyEmpty("暂无。你发送的文件会出现在这里。"));
                } else {
                    for (int i = snapshot.size() - 1; i >= 0; i--) {
                        SentFile file = snapshot.get(i);
                        String key = "s:" + file.sentAt + ":" + file.name;
                        boolean isSelected = selected.contains(key);
                        String subtitle = formatSize(file.size) + " · 发给 " + file.targetName
                                + " · " + formatDateTime(file.sentAt)
                                + (file.ok ? "" : " · 失败");
                        LinearLayout row = historyItem(fileEmoji(file.name), file.name, subtitle, isSelected);
                        if (file.entries.size() > 1) {
                            TextView arrow = new TextView(this);
                            arrow.setText(expanded.contains(key) ? "▾" : "▸");
                            arrow.setTextSize(14);
                            arrow.setTextColor(0xFF77808F);
                            arrow.setPadding(dp(8), 0, 0, 0);
                            arrow.setOnClickListener(v -> {
                                if (!expanded.add(key)) {
                                    expanded.remove(key);
                                }
                                rebuildRef[0].run();
                            });
                            row.addView(arrow);
                        }
                        row.setOnClickListener(v -> {
                            if (selected.contains(key)) {
                                selected.remove(key);
                            } else {
                                selected.add(key);
                            }
                            rebuildRef[0].run();
                        });
                        list.addView(row);
                        if (expanded.contains(key)) {
                            for (HistoryEntry entry : file.entries) {
                                list.addView(historySubItem(entry));
                            }
                        }
                    }
                }
            }
            updateButtons[0].run();
        };

        receivedTab.setOnClickListener(v -> {
            showReceived[0] = true;
            rebuildRef[0].run();
        });
        sentTab.setOnClickListener(v -> {
            showReceived[0] = false;
            rebuildRef[0].run();
        });

        AlertDialog dialog = new AlertDialog.Builder(this)
                .setCustomTitle(titleRow)
                .setView(container)
                .setPositiveButton("删除选中", null)
                .setNegativeButton("清空", null)
                .create();
        dialogRef[0] = dialog;
        container.addView(tabs);
        container.addView(scroll, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, dp(360)));
        dialog.setOnShowListener(d -> {
            android.widget.Button remove = dialog.getButton(AlertDialog.BUTTON_POSITIVE);
            remove.setOnClickListener(v -> {
                if (showReceived[0]) {
                    synchronized (receivedFiles) {
                        receivedFiles.removeIf(file -> selected.contains("r:" + file.path));
                    }
                } else {
                    synchronized (sentFiles) {
                        sentFiles.removeIf(file ->
                                selected.contains("s:" + file.sentAt + ":" + file.name));
                    }
                }
                selected.clear();
                persistHistory();
                rebuildRef[0].run();
                refreshUi();
            });
            android.widget.Button clear = dialog.getButton(AlertDialog.BUTTON_NEGATIVE);
            clear.setOnClickListener(v -> {
                if (showReceived[0]) {
                    synchronized (receivedFiles) {
                        receivedFiles.clear();
                    }
                } else {
                    synchronized (sentFiles) {
                        sentFiles.clear();
                    }
                }
                selected.clear();
                persistHistory();
                rebuildRef[0].run();
                refreshUi();
            });
            rebuildRef[0].run();
        });
        dialog.show();
    }

    private TextView segmentButton(String text) {
        TextView view = new TextView(this);
        view.setText(text);
        view.setTextSize(13);
        view.setGravity(Gravity.CENTER);
        view.setBackground(segmentBackground(false));
        view.setTextColor(0xFF77808F);
        return view;
    }

    private GradientDrawable segmentBackground(boolean active) {
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(active ? 0xFFEDF3FF : 0xFFF2F4F7);
        bg.setCornerRadius(dp(8));
        return bg;
    }

    private LinearLayout historyItem(String emoji, String name, String subtitle, boolean selected) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPadding(dp(8), dp(8), dp(8), dp(8));
        if (selected) {
            GradientDrawable bg = new GradientDrawable();
            bg.setColor(0xFFEDF3FF);
            bg.setCornerRadius(dp(8));
            row.setBackground(bg);
        }
        TextView icon = new TextView(this);
        icon.setText(emoji);
        icon.setTextSize(16);
        row.addView(icon);

        LinearLayout texts = new LinearLayout(this);
        texts.setOrientation(LinearLayout.VERTICAL);
        TextView nameView = new TextView(this);
        nameView.setText(name);
        nameView.setTextSize(13);
        nameView.setTextColor(0xFF202020);
        nameView.setSingleLine(true);
        nameView.setEllipsize(android.text.TextUtils.TruncateAt.MIDDLE);
        texts.addView(nameView);
        TextView subView = new TextView(this);
        subView.setText(subtitle);
        subView.setTextSize(12);
        subView.setTextColor(0xFF77808F);
        texts.addView(subView);
        LinearLayout.LayoutParams textParams = new LinearLayout.LayoutParams(0,
                LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        textParams.leftMargin = dp(10);
        row.addView(texts, textParams);
        return row;
    }

    private String batchTitle(List<HistoryEntry> entries) {
        int topFiles = 0;
        java.util.Set<String> dirs = new java.util.HashSet<>();
        for (HistoryEntry entry : entries) {
            if (entry.isDir) {
                String first = entry.name.contains("/")
                        ? entry.name.substring(0, entry.name.indexOf('/'))
                        : entry.name;
                dirs.add(first);
            } else if (entry.top) {
                topFiles += 1;
            }
        }
        String text = topFiles + " 个文件";
        if (!dirs.isEmpty()) {
            text += " " + dirs.size() + " 个文件夹";
        }
        return text;
    }

    private LinearLayout historySubItem(HistoryEntry entry) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPadding(dp(34), dp(6), dp(8), dp(6));

        String baseName = entry.name;
        int slash = Math.max(baseName.lastIndexOf('/'), baseName.lastIndexOf('\\'));
        if (slash >= 0) {
            baseName = baseName.substring(slash + 1);
        }
        TextView icon = new TextView(this);
        icon.setText(entry.isDir ? "📁" : fileEmoji(baseName));
        icon.setTextSize(14);
        row.addView(icon);

        TextView name = new TextView(this);
        name.setText(baseName);
        name.setTextSize(12);
        name.setTextColor(0xFF202020);
        name.setSingleLine(true);
        name.setEllipsize(android.text.TextUtils.TruncateAt.MIDDLE);
        LinearLayout.LayoutParams nameParams = new LinearLayout.LayoutParams(0,
                LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        nameParams.leftMargin = dp(8);
        row.addView(name, nameParams);

        TextView size = new TextView(this);
        size.setText(formatSize(entry.size));
        size.setTextSize(12);
        size.setTextColor(0xFF77808F);
        row.addView(size);
        return row;
    }

    private static String formatDateTime(long millis) {
        if (millis <= 0) {
            return "";
        }
        java.text.SimpleDateFormat format = new java.text.SimpleDateFormat(
                "yyyy/MM/dd HH:mm:ss", java.util.Locale.getDefault());
        return format.format(new java.util.Date(millis));
    }

    private TextView historyRow(String text) {
        TextView row = new TextView(this);
        row.setText(text);
        row.setTextSize(13);
        row.setTextColor(0xFF202020);
        row.setPadding(40, 24, 40, 24);
        return row;
    }

    private TextView historyEmpty(String text) {
        TextView empty = new TextView(this);
        empty.setText(text);
        empty.setTextColor(0xFF888888);
        empty.setPadding(40, 32, 40, 32);
        return empty;
    }

    private void showSettingsDialog() {
        LinearLayout container = new LinearLayout(this);
        container.setOrientation(LinearLayout.VERTICAL);
        container.setPadding(40, 8, 40, 8);

        android.widget.CheckBox autoStart = new android.widget.CheckBox(this);
        autoStart.setText("开机自启动");
        autoStart.setTextSize(14);
        autoStart.setChecked(prefs().getBoolean("auto_start", false));
        autoStart.setOnCheckedChangeListener((button, checked) ->
                prefs().edit().putBoolean("auto_start", checked).apply());
        container.addView(autoStart);

        Button openLatest = new Button(this);
        openLatest.setText("打开最近收到的文件");
        openLatest.setAllCaps(false);
        openLatest.setOnClickListener(v -> openLatestFile());

        Button battery = new Button(this);
        battery.setText("忽略电池优化");
        battery.setAllCaps(false);
        battery.setOnClickListener(v -> requestIgnoreBatteryOptimizations());
        container.addView(battery);

        Button pin = new Button(this);
        pin.setText("设置 PIN");
        pin.setAllCaps(false);
        pin.setOnClickListener(v -> promptPin());
        container.addView(pin);

        Button openDir = new Button(this);
        openDir.setText("打开接收目录");
        openDir.setAllCaps(false);
        openDir.setOnClickListener(v -> openReceivedDir());
        container.addView(openDir);
        container.addView(openLatest);

        Button clean = new Button(this);
        clean.setText("清理临时文件");
        clean.setAllCaps(false);
        clean.setOnClickListener(v -> cleanTempFiles());
        container.addView(clean);

        new AlertDialog.Builder(this)
                .setTitle("设置")
                .setView(container)
                .setNegativeButton("关闭", null)
                .show();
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
        if (destroyed) {
            return;
        }
        mainHandler.post(this::render);
    }

    private void render() {
        if (statusView == null) {
            return;
        }
        if (!running) {
            statusView.setText("已停止" + (lastError != null ? "\n错误：" + lastError : ""));
        } else {
            String pin = prefs().getString("pin", "");
            statusView.setText("设备名称：" + selfName
                    + "\n设备PIN：" + (pin.isEmpty() ? "--" : pin)
                    + "\n设备IP：" + selfIp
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
                boolean isSelected = id.equals(selectedPeerId);
                if (isSelected) {
                    selectedStillOnline = true;
                }
                deviceListLayout.addView(buildDeviceCard(id, peer, isSelected));
            }
            if (!selectedStillOnline) {
                selectedPeerId = null;
            }
        }

        sendButton.setEnabled(!sending && running && selectedPeerId != null
                && !input.getText().toString().trim().isEmpty());
        sendFileButton.setEnabled(!sending && running && selectedPeerId != null
                && !pendingUris.isEmpty());
        if ("file".equals(sendingKind)) {
            sendFileButton.setText("发送中…");
        } else {
            sendFileButton.setText(pendingUris.isEmpty() ? "发送文件"
                    : "发送文件（" + pendingUris.size() + "）");
        }
        if (pendingButton != null) {
            pendingButton.setText("待发送列表（" + pendingUris.size() + "）");
            pendingButton.setEnabled(running);
        }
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

    private View buildDeviceCard(String id, Peer peer, boolean selected) {
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(selected ? 0xFFEDF3FF : 0xFFFFFFFF);
        bg.setStroke(2, selected ? 0xFF2B63E8 : 0xFFDCE4F0);
        bg.setCornerRadius(20);
        card.setBackground(bg);
        card.setPadding(32, 28, 32, 28);

        LinearLayout nameRow = new LinearLayout(this);
        nameRow.setOrientation(LinearLayout.HORIZONTAL);
        nameRow.setGravity(Gravity.CENTER_VERTICAL);

        TextView icon = new TextView(this);
        icon.setText(peer.os != null && peer.os.contains("android") ? "📱" : "💻");
        icon.setTextSize(14);
        nameRow.addView(icon);

        TextView name = new TextView(this);
        if (id.equals(boundPeerId)) {
            android.text.SpannableStringBuilder label =
                    new android.text.SpannableStringBuilder(peer.name + " ★");
            label.setSpan(new android.text.style.ForegroundColorSpan(0xFFE0A100),
                    peer.name.length(), label.length(),
                    android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            name.setText(label);
        } else {
            name.setText(peer.name);
        }
        name.setTextSize(16);
        name.setTextColor(0xFF202020);
        name.setPadding(12, 0, 0, 0);
        nameRow.addView(name);

        String note = noteOf(id);
        if (!note.isEmpty()) {
            TextView tag = new TextView(this);
            tag.setText(note);
            tag.setTextSize(11);
            GradientDrawable tagBg = new GradientDrawable();
            tagBg.setColor(0xFFEDF3FF);
            tagBg.setCornerRadius(20);
            tag.setBackground(tagBg);
            tag.setTextColor(0xFF2B63E8);
            tag.setPadding(16, 4, 16, 4);
            LinearLayout.LayoutParams tagParams = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.WRAP_CONTENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT);
            tagParams.leftMargin = 12;
            nameRow.addView(tag, tagParams);
        }
        card.addView(nameRow);

        TextView sub = new TextView(this);
        sub.setText(peer.os + " · " + peer.ip);
        sub.setTextSize(12);
        sub.setTextColor(0xFF77808F);
        sub.setPadding(26, 6, 0, 0);
        card.addView(sub);

        LinearLayout actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        actions.setPadding(0, dp(10), 0, 0);
        actions.setVisibility(selected ? View.VISIBLE : View.GONE);
        TextView noteAction = actionChip("备注");
        noteAction.setOnClickListener(v -> promptNote(id, peer));
        actions.addView(noteAction, new LinearLayout.LayoutParams(0, dp(30), 1f));
        TextView bindAction = actionChip(id.equals(boundPeerId) ? "取消绑定" : "绑定");
        bindAction.setOnClickListener(v -> {
            selectedPeerId = id;
            toggleBind();
            refreshUi();
        });
        LinearLayout.LayoutParams bindParams = new LinearLayout.LayoutParams(0, dp(30), 1f);
        bindParams.leftMargin = dp(8);
        actions.addView(bindAction, bindParams);
        card.addView(actions);

        card.setOnClickListener(v -> {
            if (id.equals(selectedPeerId)) {
                boolean onlyBound = peers.size() == 1 && id.equals(boundPeerId);
                if (!onlyBound) {
                    selectedPeerId = null;
                }
            } else {
                selectedPeerId = id;
            }
            refreshUi();
        });
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        params.bottomMargin = 16;
        card.setLayoutParams(params);
        return card;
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
        if (running && socket != null && !socket.isClosed()
                && receiveThread != null && receiveThread.isAlive()) {
            return;
        }
        if (running) {
            // 界面/进程重建后残留的运行标记：先清理旧 socket 与线程再重新开始。
            stopDiscovery();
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
                wifiLock = wifi.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "lwt-lan-wifi");
                wifiLock.setReferenceCounted(false);
                wifiLock.acquire();
            }

            socket = new MulticastSocket(DISCOVERY_PORT);
            socket.setTimeToLive(4);
            socket.setSoTimeout(300);
            // 热点（手机作为 AP）下组播可能不回传，允许用广播兜底。
            socket.setBroadcast(true);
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
        if (wifiLock != null && wifiLock.isHeld()) {
            wifiLock.release();
        }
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
                Log.e(TAG, "receive loop stopped", error);
                break;
            }
            handleDatagram(packet);
            prunePeers();
            refreshUi();
        }
    }

    private void handleDatagram(DatagramPacket packet) {
        Log.d(TAG, "datagram from " + packet.getAddress());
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
            // USB 共享/热点下对端可能收不到组播，直接向来源单播回应一次。
            sendAnnounceTo(ip);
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

    private byte[] buildAnnouncePayload() throws Exception {
        JSONObject json = new JSONObject();
        json.put("app", APP_TAG);
        json.put("proto", PROTO);
        json.put("id", selfId);
        json.put("name", selfName);
        json.put("os", "android");
        json.put("port", TRANSFER_PORT);
        json.put("type", "announce");
        return json.toString().getBytes(StandardCharsets.UTF_8);
    }

    private void sendAnnounceTo(String ip) {
        MulticastSocket current = socket;
        if (current == null || !running || ip == null || ip.isEmpty()) {
            return;
        }
        try {
            byte[] payload = buildAnnouncePayload();
            DatagramPacket packet = new DatagramPacket(payload, payload.length,
                    InetAddress.getByName(ip), DISCOVERY_PORT);
            current.send(packet);
        } catch (Exception ignored) {
        }
    }

    private void announceOnce() {
        MulticastSocket current = socket;
        if (current == null || !running) {
            return;
        }
        try {
            byte[] payload = buildAnnouncePayload();
            DatagramPacket packet = new DatagramPacket(payload, payload.length,
                    InetAddress.getByName(GROUP), DISCOVERY_PORT);
            current.send(packet);
            Log.d(TAG, "announce ok");
            // 热点场景兜底：同时发受限广播，电脑侧绑定 0.0.0.0 的接收 socket 能收到。
            try {
                DatagramPacket broadcast = new DatagramPacket(payload, payload.length,
                        InetAddress.getByName("255.255.255.255"), DISCOVERY_PORT);
                current.send(broadcast);
            } catch (Exception ignored) {
            }
            // USB 共享/热点兜底：对已知设备单播一次，避免组播/广播到不了对端网卡。
            List<Peer> snapshot;
            synchronized (peers) {
                snapshot = new ArrayList<>(peers.values());
            }
            for (Peer known : snapshot) {
                try {
                    DatagramPacket unicast = new DatagramPacket(payload, payload.length,
                            InetAddress.getByName(known.ip), DISCOVERY_PORT);
                    current.send(unicast);
                } catch (Exception ignored) {
                }
            }
        } catch (Exception error) {
            lastError = error.toString();
            Log.e(TAG, "announce failed", error);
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

            JSONObject json = readJsonFrame(in);

            if (!APP_TAG.equals(json.optString("app")) || json.optInt("proto") != PROTO) {
                writeAck(out, false, "未知报文");
                return;
            }
            String fromId = json.optString("from");
            if (fromId.equals(selfId)) {
                return;
            }
            String type = json.optString("type");
            String fromIdForPin = json.optString("from");
            boolean mutualBound = fromIdForPin.equals(boundPeerId)
                    && json.optBoolean("boundToYou");
            if (json.optBoolean("pinRequired") && !mutualBound) {
                if (!confirmPin(in, out, json, client)) {
                    return;
                }
            }
            if ("text".equals(type)) {
                String text = json.optString("text");
                if ("clipboard".equals(json.optString("source"))) {
                    // Android 10+ 后台也能写剪贴板；写失败再暂存、回前台重试。
                    if (!applyClipboardText(text)) {
                        pendingClipboardText = text;
                    }
                    writeAck(out, true, "");
                    refreshUi();
                    return;
                }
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
                // 文本历史已废弃：收到的文本直接写入剪贴板，方便立即粘贴。
                if (!applyClipboardText(text)) {
                    pendingClipboardText = text;
                }
                writeAck(out, true, "");
                runOnUiThread(() -> toast("收到 " + fromName + " 发送的文本，已复制到剪贴板"));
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

        File temp = new File(tmpDir(), "recv-" + System.currentTimeMillis() + "-" + name + ".part");
        long startedAt = System.currentTimeMillis();
        long done = 0;
        String failure = null;
        Uri published = null;
        try (FileOutputStream fos = new FileOutputStream(temp)) {
            done = receiveStream(in, fos, size, 0, startedAt, name, size);
            fos.flush();
        } catch (Exception error) {
            failure = error.toString();
        }
        if (failure == null) {
            try {
                published = publishToDownloads(temp, name);
            } catch (Exception error) {
                failure = error.toString();
            }
        }
        temp.delete();
        if (failure != null) {
            writeFileAck(out, "file_done", name, 0, false, failure);
            finishProgress("recv", name, size, done, false, failure, startedAt);
            return;
        }
        synchronized (receivedFiles) {
            receivedFiles.add(new ReceivedFile(name, published != null ? published.toString() : "",
                    size, fromName, System.currentTimeMillis()));
            while (receivedFiles.size() > RECEIVED_LIMIT) {
                receivedFiles.remove(0);
            }
        }
        persistHistory();
        writeFileAck(out, "file_done", name, size, true, "");
        finishProgress("recv", name, size, done, true, null, startedAt);
        refreshUi();
        notifyReceived("已接收 " + name + " · 来自 " + fromName, published, name);
        if (foreground && published != null) {
            openWithChooser(published, name);
        }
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
        long doneTotal = 0;
        Uri lastPublished = null;
        String lastName = null;
        List<HistoryEntry> entries = new ArrayList<>();
        try {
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

                File temp = new File(tmpDir(),
                        "recv-" + System.currentTimeMillis() + "-" + displayName + ".part");
                try (FileOutputStream fos = new FileOutputStream(temp)) {
                    doneTotal = receiveStream(in, fos, size, doneTotal, startedAt, rel, total);
                    fos.flush();
                }
                Uri published;
                try {
                    published = publishToDownloads(temp, rel);
                } finally {
                    temp.delete();
                }
                writeJsonFrame(out, fileAckJson("file_done", displayName, size, true, ""));
                lastPublished = published;
                lastName = displayName;
                entries.add(new HistoryEntry(displayName, size, false, true));
            }
        } catch (Exception error) {
            finishProgress("recv", files.length() + " 个文件", total, doneTotal, false,
                    error.toString(), startedAt);
            throw error;
        }
        if (lastPublished != null) {
            synchronized (receivedFiles) {
                if (files.length() == 1) {
                    receivedFiles.add(new ReceivedFile(lastName, lastPublished.toString(), total,
                            fromName, System.currentTimeMillis()));
                } else {
                    receivedFiles.add(new ReceivedFile(batchTitle(entries),
                            lastPublished.toString(), total, fromName,
                            System.currentTimeMillis(), entries));
                }
                while (receivedFiles.size() > RECEIVED_LIMIT) {
                    receivedFiles.remove(0);
                }
            }
            persistHistory();
        }
        finishProgress("recv", files.length() + " 个文件", total, doneTotal, true, null, startedAt);
        refreshUi();
        notifyReceived("已接收 " + files.length() + " 个文件 · 来自 " + fromName,
                lastPublished, lastName);
        if (foreground && lastPublished != null) {
            openWithChooser(lastPublished, lastName);
        }
    }

    private static final String CHANNEL_ID = "lan_share";
    private static final String CHANNEL_ID_HIGH = "lan_share_high";

    private void startRunningService() {
        try {
            Intent service = new Intent(this, LanShareService.class);
            if (Build.VERSION.SDK_INT >= 26) {
                startForegroundService(service);
            } else {
                startService(service);
            }
        } catch (Exception ignored) {
        }
    }

    private void setupNotifications() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID, "局域网互传", NotificationManager.IMPORTANCE_DEFAULT);
            NotificationChannel high = new NotificationChannel(
                    CHANNEL_ID_HIGH, "局域网互传（接收提醒）", NotificationManager.IMPORTANCE_HIGH);
            high.setDescription("接收文件完成时弹横幅提醒");
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null) {
                manager.createNotificationChannel(channel);
                manager.createNotificationChannel(high);
            }
        }
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, 1);
        }
    }

    private void requestIgnoreBatteryOptimizations() {
        try {
            android.os.PowerManager power = getSystemService(android.os.PowerManager.class);
            if (power != null && power.isIgnoringBatteryOptimizations(getPackageName())) {
                toast("已在电池优化白名单中");
                return;
            }
            Intent intent = new Intent(
                    android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
            intent.setData(Uri.parse("package:" + getPackageName()));
            startActivity(intent);
        } catch (Exception error) {
            toast("请到系统设置中关闭本应用的电池优化");
        }
    }

    private void bringToFrontForPin(String deviceName) {
        // 后台启动界面受系统限制，这里只用高优先级通知引导用户点回前台。
        try {
            Intent intent = new Intent(this, MainActivity.class);
            intent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
            PendingIntent pending = PendingIntent.getActivity(this, 1, intent,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            Notification notification = new Notification.Builder(this, CHANNEL_ID_HIGH)
                    .setSmallIcon(R.drawable.ic_notification)
                    .setContentTitle("需要输入 PIN")
                    .setContentText(deviceName + " 请求发送，点击输入 PIN")
                    .setContentIntent(pending)
                    .setPriority(Notification.PRIORITY_HIGH)
                    .setDefaults(Notification.DEFAULT_ALL)
                    .setAutoCancel(true)
                    .build();
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null) {
                manager.notify(2002, notification);
            }
        } catch (Exception ignored) {
        }
    }

    private void notifyReceived(String summary, Uri file, String name) {
        try {
            Intent intent = new Intent(this, MainActivity.class);
            intent.putExtra("open_latest", true);
            if (file != null) {
                intent.putExtra("open_file_path", file.toString());
                intent.putExtra("open_file_name", name == null ? "" : name);
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
            int requestCode = (int) (System.currentTimeMillis() % 100000);
            PendingIntent pending = PendingIntent.getActivity(this, requestCode, intent,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            Notification notification = new Notification.Builder(this, CHANNEL_ID_HIGH)
                    .setSmallIcon(R.drawable.ic_notification)
                    .setContentTitle("局域网互传")
                    .setContentText(summary)
                    .setContentIntent(pending)
                    .setPriority(Notification.PRIORITY_HIGH)
                    .setDefaults(Notification.DEFAULT_ALL)
                    .setAutoCancel(true)
                    .build();
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null) {
                manager.notify((int) (System.currentTimeMillis() % 100000), notification);
            }
        } catch (Exception ignored) {
        }
    }

    private void openWithChooser(Uri uri, String name) {
        try {
            String extension = MimeTypeMap.getFileExtensionFromUrl(Uri.encode(name == null ? "" : name));
            String mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension);
            if (mime == null) {
                mime = "*/*";
            }
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, mime);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivity(Intent.createChooser(intent, "选择打开方式"));
        } catch (Exception error) {
            toast("无法打开文件：" + error);
        }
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
            writeJsonFrame(out, ack);
        } catch (Exception ignored) {
        }
    }

    /** 读取一个文件的全部数据帧。 */
    private long receiveStream(DataInputStream in, FileOutputStream fos, long size, long doneBase,
            long startedAt, String name, long total) throws IOException {
        long remaining = size;
        while (remaining > 0) {
            TypedFrame frame = readTypedFrame(in);
            if (frame.kind == FRAME_DATA) {
                fos.write(frame.payload);
                remaining -= frame.payload.length;
                doneBase += frame.payload.length;
                updateProgress("recv", name, total, doneBase, startedAt);
            } else if (frame.kind != FRAME_CONTROL) {
                throw new IOException("未知帧类型");
            }
        }
        return doneBase;
    }

    /** 发送一个文件的数据帧。 */
    private long sendStream(DataOutputStream out, InputStream stream, long doneBase,
            long startedAt, String name, long total) throws IOException {
        byte[] buffer = new byte[FILE_CHUNK];
        int read;
        while ((read = stream.read(buffer)) > 0) {
            writeDataFrame(out, buffer, read);
            doneBase += read;
            updateProgress("send", name, total, doneBase, startedAt);
        }
        return doneBase;
    }

    private void updateProgress(String direction, String fileName, long total, long done,
            long startedAt) {
        long elapsed = Math.max(1, System.currentTimeMillis() - startedAt);
        double speed = done * 1000.0 / elapsed;
        showProgress((direction.equals("send") ? "发送 " : "接收 ") + fileName + "："
                + formatSize(done) + " / " + formatSize(total)
                + " · " + formatSpeed(speed) + " · 已用 " + formatDuration(elapsed));
    }

    private void finishProgress(String direction, String fileName, long total, long done,
            boolean ok, String error, long startedAt) {
        long elapsed = Math.max(1, System.currentTimeMillis() - startedAt);
        String text;
        if (!ok) {
            text = "传输失败：" + fileName + " · " + formatSize(done) + " / " + formatSize(total)
                    + " · " + error;
        } else {
            double speed = total * 1000.0 / elapsed;
            text = (direction.equals("send") ? "已发送 " : "已接收 ") + fileName
                    + "（" + formatSize(total) + " · 用时 " + formatDuration(elapsed)
                    + " · 平均 " + formatSpeed(speed) + "）";
        }
        showProgress(text);
    }

    private void showProgress(String text) {
        if (destroyed) {
            return;
        }
        runOnUiThread(() -> {
            boolean finished = text.startsWith("已发送") || text.startsWith("已接收")
                    || text.startsWith("传输失败");
            if (progressText != null) {
                progressText.setText(text);
            }
            if (progressPanel != null) {
                progressPanel.setVisibility(View.VISIBLE);
            }
            if (progressBar != null) {
                progressBar.setIndeterminate(!finished);
                if (finished) {
                    progressBar.setProgress(100);
                }
            }
            progressHideHandler.removeCallbacks(progressHideRunnable);
            if (finished) {
                progressHideHandler.postDelayed(progressHideRunnable, 5000);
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

    // ---- 备注 / PIN ----

    private String noteOf(String id) {
        String json = prefs().getString("notes", "");
        if (json.isEmpty()) {
            return "";
        }
        try {
            return new JSONObject(json).optString(id, "");
        } catch (Exception error) {
            return "";
        }
    }

    private void setNote(String id, String note) {
        try {
            JSONObject notes = new JSONObject(prefs().getString("notes", "{}"));
            if (note.trim().isEmpty()) {
                notes.remove(id);
            } else {
                notes.put(id, note.trim());
            }
            prefs().edit().putString("notes", notes.toString()).apply();
        } catch (Exception ignored) {
        }
        refreshUi();
    }

    private void promptNote(String id, Peer peer) {
        LinearLayout container = new LinearLayout(this);
        container.setOrientation(LinearLayout.VERTICAL);
        container.setPadding(dp(24), dp(4), dp(24), 0);
        EditText input = new EditText(this);
        input.setText(noteOf(id));
        input.setHint("未设置备注");
        container.addView(input);

        LinearLayout titleRow = new LinearLayout(this);
        titleRow.setOrientation(LinearLayout.HORIZONTAL);
        titleRow.setGravity(Gravity.CENTER_VERTICAL);
        titleRow.setPadding(dp(24), dp(20), dp(24), dp(4));

        LinearLayout iconCard = new LinearLayout(this);
        iconCard.setOrientation(LinearLayout.VERTICAL);
        iconCard.setGravity(Gravity.CENTER);
        GradientDrawable iconBg = new GradientDrawable();
        iconBg.setColor(0xFFEDF3FF);
        iconBg.setCornerRadius(dp(12));
        iconCard.setBackground(iconBg);
        TextView iconText = new TextView(this);
        iconText.setText("✎");
        iconText.setTextSize(17);
        iconText.setIncludeFontPadding(false);
        iconText.setGravity(Gravity.CENTER);
        iconCard.addView(iconText);
        titleRow.addView(iconCard, new LinearLayout.LayoutParams(dp(40), dp(40)));

        LinearLayout textColumn = new LinearLayout(this);
        textColumn.setOrientation(LinearLayout.VERTICAL);
        TextView titleText = new TextView(this);
        titleText.setText("设备备注");
        titleText.setTextSize(17);
        titleText.setTextColor(0xFF202020);
        textColumn.addView(titleText);
        TextView subText = new TextView(this);
        subText.setText(peer.name);
        subText.setTextSize(13);
        subText.setTextColor(0xFF77808F);
        textColumn.addView(subText);
        LinearLayout.LayoutParams columnParams = new LinearLayout.LayoutParams(0,
                LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        columnParams.leftMargin = dp(16);
        titleRow.addView(textColumn, columnParams);

        new AlertDialog.Builder(this)
                .setCustomTitle(titleRow)
                .setView(container)
                .setPositiveButton("保存", (dialog, which) -> setNote(id, input.getText().toString()))
                .setNegativeButton("取消", null)
                .show();
    }

    private void promptPin() {
        LinearLayout container = new LinearLayout(this);
        container.setOrientation(LinearLayout.VERTICAL);
        container.setPadding(dp(24), dp(4), dp(24), 0);
        EditText input = new EditText(this);
        input.setInputType(InputType.TYPE_CLASS_NUMBER);
        input.setText(prefs().getString("pin", ""));
        input.setHint("未设置");
        container.addView(input);

        LinearLayout titleRow = new LinearLayout(this);
        titleRow.setOrientation(LinearLayout.HORIZONTAL);
        titleRow.setGravity(Gravity.CENTER_VERTICAL);
        titleRow.setPadding(dp(24), dp(20), dp(24), dp(4));

        LinearLayout iconCard = new LinearLayout(this);
        iconCard.setOrientation(LinearLayout.VERTICAL);
        iconCard.setGravity(Gravity.CENTER);
        GradientDrawable iconBg = new GradientDrawable();
        iconBg.setColor(0xFFEDF3FF);
        iconBg.setCornerRadius(dp(12));
        iconCard.setBackground(iconBg);
        TextView iconText = new TextView(this);
        iconText.setText("🔑");
        iconText.setTextSize(17);
        iconText.setIncludeFontPadding(false);
        iconText.setGravity(Gravity.CENTER);
        iconCard.addView(iconText);
        titleRow.addView(iconCard, new LinearLayout.LayoutParams(dp(40), dp(40)));

        LinearLayout textColumn = new LinearLayout(this);
        textColumn.setOrientation(LinearLayout.VERTICAL);
        TextView titleText = new TextView(this);
        titleText.setText("设置本机 PIN");
        titleText.setTextSize(17);
        titleText.setTextColor(0xFF202020);
        textColumn.addView(titleText);
        TextView subText = new TextView(this);
        subText.setText("留空表示不启用接收确认；未绑定设备给你发送时需要输入你的 PIN。");
        subText.setTextSize(13);
        subText.setTextColor(0xFF77808F);
        textColumn.addView(subText);
        LinearLayout.LayoutParams columnParams = new LinearLayout.LayoutParams(0,
                LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        columnParams.leftMargin = dp(16);
        titleRow.addView(textColumn, columnParams);

        new AlertDialog.Builder(this)
                .setCustomTitle(titleRow)
                .setView(container)
                .setPositiveButton("保存", (dialog, which) -> {
                    prefs().edit().putString("pin", input.getText().toString().trim()).apply();
                    toast("PIN 已保存");
                    refreshUi();
                })
                .setNegativeButton("取消", null)
                .show();
    }

    /** 发送方：读回执；对端先发 PIN 帧时校验并回结果，再读真正的 ack。 */
    private JSONObject awaitAck(DataInputStream in, DataOutputStream out, String expectedType,
                                Socket socket) throws IOException {
        boolean pinUsed = false;
        try {
            // PIN 等待期间对方可能停在输入弹窗（最长 20 秒），放宽读超时。
            socket.setSoTimeout(25000);
            JSONObject reply = readJsonFrame(in);
            socket.setSoTimeout(60000);
            if ("pin".equals(reply.optString("type"))) {
                String myPin = prefs().getString("pin", "");
                boolean ok = !myPin.isEmpty() && myPin.equals(reply.optString("pin"));
                JSONObject result = new JSONObject();
                result.put("app", APP_TAG);
                result.put("proto", PROTO);
                result.put("type", "pin_result");
                result.put("ok", ok);
                result.put("error", ok ? "" : "PIN 错误");
                writeJsonFrame(out, result);
                if (!ok) {
                    throw new IOException("对方 PIN 校验失败");
                }
                reply = readJsonFrame(in);
                pinUsed = true;
            }
            if ("pin_result".equals(reply.optString("type")) && !reply.optBoolean("ok")) {
                throw new IOException(reply.optString("error", "对方未确认接收"));
            }
            if (!expectedType.equals(reply.optString("type"))) {
                throw new IOException("期望 " + expectedType + "，收到 " + reply.optString("type"));
            }
            if (pinUsed) {
                runOnUiThread(() -> toast("PIN 校验成功，开始发送"));
            }
            return reply;
        } catch (JSONException error) {
            throw new IOException("回执解析失败", error);
        }
    }

    /** 取异常的可读信息，避免把 java.io.IOException 之类类名展示给用户。 */
    private static String friendlyError(Exception error) {
        String message = error.getMessage();
        if (message != null && !message.isEmpty()) {
            return message;
        }
        return error.toString();
    }

    private void writePinResult(DataOutputStream out, boolean ok, String error) {
        try {
            JSONObject result = new JSONObject();
            result.put("app", APP_TAG);
            result.put("proto", PROTO);
            result.put("type", "pin_result");
            result.put("ok", ok);
            result.put("error", error);
            writeJsonFrame(out, result);
        } catch (Exception ignored) {
        }
    }

    /** 接收方：等用户输入对方 PIN 并让发送方校验。 */
    private boolean confirmPin(DataInputStream in, DataOutputStream out, JSONObject json,
                               Socket client) throws IOException {
        String deviceName = json.optString("fromName", "未知设备");
        if (destroyed) {
            // 界面已销毁（划掉任务）：无法输入 PIN，直接拒绝，避免后台弹窗崩溃。
            writePinResult(out, false, "对方未确认接收");
            return false;
        }
        if (!foreground) {
            // 后台收到 PIN 请求：尝试把界面拉到前台，并弹高优先级通知引导用户。
            bringToFrontForPin(deviceName);
        }
        int emptyCount = 0;
        while (true) {
            final String[] input = new String[1];
            final CountDownLatch latch = new CountDownLatch(1);
            final AlertDialog[] dialogRef = new AlertDialog[1];
            final TextView[] titleRef = new TextView[1];
            runOnUiThread(() -> {
                LinearLayout content = new LinearLayout(this);
                content.setOrientation(LinearLayout.VERTICAL);
                content.setPadding(48, 8, 48, 0);
                EditText field = new EditText(this);
                field.setInputType(InputType.TYPE_CLASS_NUMBER);
                content.addView(field);
                LinearLayout titleRow = new LinearLayout(this);
                titleRow.setOrientation(LinearLayout.HORIZONTAL);
                titleRow.setGravity(Gravity.CENTER_VERTICAL);
                titleRow.setPadding(48, 24, 48, 8);

                LinearLayout iconCard = new LinearLayout(this);
                iconCard.setOrientation(LinearLayout.VERTICAL);
                iconCard.setGravity(Gravity.CENTER);
                GradientDrawable iconBg = new GradientDrawable();
                iconBg.setColor(0xFFEDF3FF);
                iconBg.setCornerRadius(dp(16));
                iconCard.setBackground(iconBg);
                TextView iconText = new TextView(this);
                iconText.setText("🔑");
                iconText.setTextSize(17);
                iconText.setIncludeFontPadding(false);
                iconText.setGravity(Gravity.CENTER);
                iconCard.addView(iconText);
                titleRow.addView(iconCard, new LinearLayout.LayoutParams(dp(40), dp(40)));

                LinearLayout textColumn = new LinearLayout(this);
                textColumn.setOrientation(LinearLayout.VERTICAL);
                TextView titleText = new TextView(this);
                titleText.setText("PIN 校验（剩余 20 秒）");
                titleText.setTextSize(17);
                titleText.setTextColor(0xFF202020);
                textColumn.addView(titleText);
                TextView subText = new TextView(this);
                subText.setText(deviceName + " 请求发送，需要输入对方 PIN");
                subText.setTextSize(13);
                subText.setTextColor(0xFF77808F);
                textColumn.addView(subText);
                LinearLayout.LayoutParams columnParams = new LinearLayout.LayoutParams(0,
                        LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
                columnParams.leftMargin = dp(16);
                titleRow.addView(textColumn, columnParams);
                titleRef[0] = titleText;
                AlertDialog dialog = new AlertDialog.Builder(this)
                        .setCustomTitle(titleRow)
                        .setView(content)
                        .setPositiveButton("确认", (d, which) -> {
                            input[0] = field.getText().toString().trim();
                            latch.countDown();
                        })
                        .setNegativeButton("拒绝", (d, which) -> {
                            input[0] = null;
                            latch.countDown();
                        })
                        .setOnCancelListener(d -> {
                            input[0] = null;
                            latch.countDown();
                        })
                        .create();
                dialogRef[0] = dialog;
                dialog.show();
            });

            final Handler tickHandler = new Handler(Looper.getMainLooper());
            final int[] remain = {20};
            Runnable tick = new Runnable() {
                @Override
                public void run() {
                    remain[0] -= 1;
                    if (remain[0] <= 0) {
                        return;
                    }
                    if (dialogRef[0] != null && dialogRef[0].isShowing()) {
                        if (titleRef[0] != null) {
                            titleRef[0].setText("PIN 校验（剩余 " + remain[0] + " 秒）");
                        }
                    }
                    tickHandler.postDelayed(this, 1000);
                }
            };
            tickHandler.postDelayed(tick, 1000);

            long deadline = System.currentTimeMillis() + 20_000;
            boolean answered = false;
            boolean disconnected = false;
            try {
                while (System.currentTimeMillis() < deadline) {
                    if (latch.await(500, TimeUnit.MILLISECONDS)) {
                        answered = true;
                        break;
                    }
                    // 等待输入期间探测对方是否断开（读取不应有数据，EOF/异常即断开）。
                    try {
                        client.setSoTimeout(200);
                        int value = in.read();
                        if (value == -1) {
                            disconnected = true;
                            break;
                        }
                    } catch (SocketTimeoutException ignored) {
                    } catch (IOException error) {
                        disconnected = true;
                        break;
                    } finally {
                        try {
                            client.setSoTimeout(6000);
                        } catch (IOException ignored) {
                        }
                    }
                }
            } catch (InterruptedException error) {
                Thread.currentThread().interrupt();
                disconnected = true;
            }
            tickHandler.removeCallbacks(tick);
            runOnUiThread(() -> {
                if (dialogRef[0] != null && dialogRef[0].isShowing()) {
                    dialogRef[0].dismiss();
                }
            });
            if (disconnected) {
                writePinResult(out, false, "对方未确认接收");
                runOnUiThread(() -> toast("对方已断开连接"));
                return false;
            }
            if (!answered) {
                writePinResult(out, false, "对方未确认接收");
                runOnUiThread(() -> toast("等待 PIN 超时"));
                return false;
            }
            if (input[0] == null) {
                writePinResult(out, false, "对方未确认接收");
                runOnUiThread(() -> toast("您已拒绝接收"));
                return false;
            }
            String value = input[0];
            if (value.isEmpty()) {
                emptyCount++;
                if (emptyCount >= 3) {
                    writePinResult(out, false, "对方未确认接收");
                    runOnUiThread(() -> toast("连续 3 次未输入，已拒绝接收"));
                    return false;
                }
                final int remaining = 3 - emptyCount;
                runOnUiThread(() -> toast("请输入 PIN（再空 " + remaining + " 次将拒绝接收）"));
                continue;
            }
            try {
                JSONObject pinFrame = new JSONObject();
                pinFrame.put("app", APP_TAG);
                pinFrame.put("proto", PROTO);
                pinFrame.put("type", "pin");
                pinFrame.put("pin", value);
                writeJsonFrame(out, pinFrame);
                JSONObject result = readJsonFrame(in);
                boolean ok = "pin_result".equals(result.optString("type"))
                        && result.optBoolean("ok");
                if (!ok) {
                    runOnUiThread(() -> toast("PIN 错误"));
                } else {
                    runOnUiThread(() -> toast("PIN 校验成功，开始接收"));
                }
                return ok;
            } catch (JSONException error) {
                throw new IOException("PIN 握手失败", error);
            }
        }
    }

    /** 按后缀给接收方分类目录。 */
    private static String categoryDir(String fileName) {
        String lower = fileName.toLowerCase(Locale.ROOT);
        int dot = lower.lastIndexOf('.');
        String ext = dot >= 0 ? lower.substring(dot + 1) : "";
        if (ext.matches("png|jpg|jpeg|gif|webp|bmp|heic|heif|svg|ico|tif|tiff")) {
            return "图片";
        }
        if (ext.matches("mp4|mov|avi|mkv|webm|flv|wmv|m4v")) {
            return "视频";
        }
        if (ext.matches("mp3|wav|flac|aac|ogg|m4a|wma|opus")) {
            return "音频";
        }
        if (ext.matches("pdf|doc|docx|xls|xlsx|ppt|pptx|txt|md|csv|rtf|odt|ods|odp|epub")) {
            return "文档";
        }
        if (ext.matches("zip|rar|7z|tar|gz|bz2|xz|zst")) {
            return "压缩包";
        }
        return "其他";
    }

    /** 清理接收目录下失败的 .part 临时文件与空目录。 */
    private void cleanTempFiles() {
        File dir = tmpDir();
        int[] removed = {0};
        cleanPartFiles(dir, removed, true);
        toast("已清理 " + removed[0] + " 个临时文件");
        refreshUi();
    }

    private static void cleanPartFiles(File dir, int[] removed, boolean isRoot) {
        File[] entries = dir.listFiles();
        if (entries == null) {
            return;
        }
        for (File entry : entries) {
            if (entry.isDirectory()) {
                cleanPartFiles(entry, removed, false);
                File[] left = entry.listFiles();
                if (!isRoot && left != null && left.length == 0) {
                    entry.delete();
                }
            } else if (entry.getName().toLowerCase(Locale.ROOT).endsWith(".part")) {
                if (entry.delete()) {
                    removed[0]++;
                }
            }
        }
    }

    /** 传输中的临时文件目录（应用私有），完成后发布到公共 Downloads。 */
    private File tmpDir() {
        File base = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        File dir = new File(base, "lwt-lan-share/tmp");
        if (!dir.exists()) {
            dir.mkdirs();
        }
        return dir;
    }

    /** 生成不冲突的下载文件名，冲突时保留后缀加序号（file (1).png）。 */
    private String uniqueDisplayName(String relative, String fileName) {
        int dot = fileName.lastIndexOf('.');
        String stem = dot > 0 ? fileName.substring(0, dot) : fileName;
        String extension = dot > 0 ? fileName.substring(dot) : "";
        for (int index = 0; index < 100; index++) {
            String candidate = index == 0 ? fileName : stem + " (" + index + ")" + extension;
            if (!downloadNameExists(relative, candidate)) {
                return candidate;
            }
        }
        return System.currentTimeMillis() + "-" + fileName;
    }

    private boolean downloadNameExists(String relative, String name) {
        String path = relative.endsWith("/") ? relative : relative + "/";
        String selection = MediaStore.MediaColumns.RELATIVE_PATH + "=? AND "
                + MediaStore.MediaColumns.DISPLAY_NAME + "=?";
        try (Cursor cursor = getContentResolver().query(
                MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                new String[]{MediaStore.MediaColumns._ID},
                selection,
                new String[]{path, name},
                null)) {
            return cursor != null && cursor.moveToFirst();
        } catch (Exception error) {
            return false;
        }
    }

    /** 把临时文件发布到公共 `Downloads/局域网互传/<分类或 文件夹/目录>/`，返回 MediaStore uri。 */
    private Uri publishToDownloads(File temp, String relPath) throws IOException {
        String sanitized = sanitizeRelative(relPath);
        boolean folderTransfer = relPath.contains("/") || relPath.contains("\\");
        int slash = sanitized.lastIndexOf('/');
        String dirPart = slash >= 0 ? sanitized.substring(0, slash) : "";
        String fileName = slash >= 0 ? sanitized.substring(slash + 1) : sanitized;
        if (fileName.isEmpty()) {
            fileName = "received_file";
        }
        String relative = "Download/局域网互传/" + categoryDir(sanitizeFileName(relPath));
        if (!dirPart.isEmpty()) {
            relative += "/" + dirPart;
        }
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, uniqueDisplayName(relative, fileName));
        values.put(MediaStore.MediaColumns.MIME_TYPE, mimeTypeFor(fileName));
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, relative);
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri created = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
        if (created == null) {
            throw new IOException("无法创建下载文件");
        }
        try (OutputStream output = getContentResolver().openOutputStream(created);
                FileInputStream input = new FileInputStream(temp)) {
            if (output == null) {
                throw new IOException("无法写入下载文件");
            }
            byte[] buffer = new byte[FILE_CHUNK];
            int read;
            while ((read = input.read(buffer)) > 0) {
                output.write(buffer, 0, read);
            }
            output.flush();
        }
        values.clear();
        values.put(MediaStore.MediaColumns.IS_PENDING, 0);
        getContentResolver().update(created, values, null, null);
        return created;
    }

    private static String mimeTypeFor(String fileName) {
        String extension = MimeTypeMap.getFileExtensionFromUrl(fileName.replace(' ', '_'));
        String mime = extension == null
                ? null
                : MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension.toLowerCase(Locale.ROOT));
        return mime != null ? mime : "application/octet-stream";
    }

    /** 打开接收根目录：优先用已授权的 SAF 目录，首次点击时让用户授权。 */
    private void openReceivedDir() {
        String saved = prefs().getString("tree_uri", "");
        Uri tree = saved.isEmpty() ? null : Uri.parse(saved);
        if (tree != null) {
            if (tryOpenDirectory(tree)) {
                return;
            }
            openLatestFile();
            return;
        }
        Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        pick.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        try {
            startActivityForResult(pick, REQUEST_PICK_DIR);
        } catch (Exception error) {
            openLatestFile();
        }
    }

    private boolean tryOpenDirectory(Uri treeUri) {
        try {
            String documentId = DocumentsContract.getTreeDocumentId(treeUri);
            Uri documentUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, documentId);
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(documentUri, "vnd.android.document/directory");
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivity(Intent.createChooser(intent, "选择打开方式"));
            return true;
        } catch (Exception error) {
            return false;
        }
    }

    /** 打开最近收到的文件（系统选择器挑应用）；没有文件时提示。 */
    private void openLatestFile() {
        ReceivedFile last = null;
        synchronized (receivedFiles) {
            if (!receivedFiles.isEmpty()) {
                last = receivedFiles.get(receivedFiles.size() - 1);
            }
        }
        if (last == null) {
            toast("还没有收到的文件");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(Uri.parse(last.path), mimeTypeFor(last.name));
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        try {
            startActivity(Intent.createChooser(intent, "选择打开方式"));
        } catch (Exception error) {
            toast("无法打开：" + error.getMessage());
        }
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
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.setType("*/*");
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        // 固定初始位置，避免被「打开接收根目录」的 SAF 授权带到局域网互传目录。
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            // 常量名用字符串写，兼容编译用的旧 android.jar。
            intent.putExtra(
                    "android.intent.extra.INITIAL_URI",
                    Uri.parse("content://com.android.externalstorage.documents/root/primary"));
        }
        startActivityForResult(intent, REQUEST_PICK_FILE);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQUEST_PICK_DIR) {
            if (resultCode != RESULT_OK || data == null || data.getData() == null) {
                toast("未授权目录，已改为打开最近文件");
                openLatestFile();
                return;
            }
            Uri tree = data.getData();
            try {
                getContentResolver().takePersistableUriPermission(
                        tree, Intent.FLAG_GRANT_READ_URI_PERMISSION);
            } catch (Exception ignored) {
            }
            prefs().edit().putString("tree_uri", tree.toString()).apply();
            if (!tryOpenDirectory(tree)) {
                openLatestFile();
            }
            return;
        }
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
        if (!prefs().getString("pin", "").isEmpty()) {
            toast("已向 " + peer.name + " 发起传输，等待对方确认 PIN…");
        }
        setSending("file");
        final Peer target = peer;
        final String targetId = selectedPeerId;
        new Thread(() -> sendBatchThread(uris, sizes, target, targetId), "lwt-lan-send-batch").start();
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

    private void removePending(List<Uri> uris, List<Long> sizes) {
        synchronized (pendingUris) {
            for (Uri uri : uris) {
                int index = pendingUris.indexOf(uri);
                if (index >= 0) {
                    pendingUris.remove(index);
                    if (index < pendingSizes.size()) {
                        pendingSizes.remove(index);
                    }
                }
            }
        }
        refreshUi();
    }

    private void sendBatchThread(List<Uri> uris, List<Long> sizes, Peer target, String targetId) {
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
            String myPin = prefs().getString("pin", "");
            batch.put("pinRequired", !myPin.isEmpty());
            batch.put("boundToYou", targetId.equals(boundPeerId));
            writeJsonFrame(out, batch);

            JSONObject ack = awaitAck(in, out, "batch_ack", socket);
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
                    doneTotal = sendStream(out, stream, doneTotal, startedAt, name, total);
                }
                JSONObject doneFrame = readJsonFrame(in);
                if (!doneFrame.optBoolean("ok")) {
                    throw new IOException(doneFrame.optString("error", "对方未确认完成"));
                }
            }

            finishProgress("send", uris.size() + " 个文件", total, doneTotal, true, null, startedAt);
            List<HistoryEntry> sentEntries = new ArrayList<>();
            for (int index = 0; index < uris.size(); index++) {
                sentEntries.add(new HistoryEntry(queryDisplayName(uris.get(index)),
                        index < sizes.size() ? sizes.get(index) : 0, false, true));
            }
            String sentTitle = uris.size() == 1 && !sentEntries.isEmpty()
                    ? sentEntries.get(0).name
                    : uris.size() + " 个文件";
            synchronized (sentFiles) {
                sentFiles.add(new SentFile(sentTitle, total, target.name,
                        System.currentTimeMillis(), true, "", sentEntries));
                while (sentFiles.size() > RECEIVED_LIMIT) {
                    sentFiles.remove(0);
                }
            }
            persistHistory();
            runOnUiThread(() -> {
                setSending(null);
                toast("已发送 " + uris.size() + " 个文件");
                removePending(uris, sizes);
            });
        } catch (Exception error) {
            finishProgress("send", uris.size() + " 个文件", total, doneTotal, false,
                    friendlyError(error), startedAt);
            List<HistoryEntry> failedEntries = new ArrayList<>();
            for (int index = 0; index < uris.size(); index++) {
                failedEntries.add(new HistoryEntry(queryDisplayName(uris.get(index)),
                        index < sizes.size() ? sizes.get(index) : 0, false, true));
            }
            String failedTitle = uris.size() == 1 && !failedEntries.isEmpty()
                    ? failedEntries.get(0).name
                    : uris.size() + " 个文件";
            synchronized (sentFiles) {
                sentFiles.add(new SentFile(failedTitle, total, target.name,
                        System.currentTimeMillis(), false, friendlyError(error), failedEntries));
                while (sentFiles.size() > RECEIVED_LIMIT) {
                    sentFiles.remove(0);
                }
            }
            persistHistory();
            runOnUiThread(() -> {
                setSending(null);
                toast("发送文件失败：" + friendlyError(error));
            });
        } finally {
            if (socket != null) {
                try {
                    socket.close();
                } catch (IOException ignored) {
                }
            }
        }
    }

    private static final int FRAME_CONTROL = 0;
    private static final int FRAME_DATA = 1;

    private static final class TypedFrame {
        final int kind;
        final byte[] payload;

        TypedFrame(int kind, byte[] payload) {
            this.kind = kind;
            this.payload = payload;
        }
    }

    private void writeJsonFrame(DataOutputStream out, JSONObject json) throws IOException {
        byte[] payload = json.toString().getBytes(StandardCharsets.UTF_8);
        out.writeInt(payload.length + 1);
        out.writeByte(FRAME_CONTROL);
        out.write(payload);
        out.flush();
    }

    private static void writeDataFrame(DataOutputStream out, byte[] data, int length)
            throws IOException {
        out.writeInt(length + 1);
        out.writeByte(FRAME_DATA);
        out.write(data, 0, length);
    }

    private static TypedFrame readTypedFrame(DataInputStream in) throws IOException {
        int length;
        try {
            length = in.readInt();
        } catch (SocketTimeoutException error) {
            throw new IOException("读取失败: 等待对方响应超时", error);
        } catch (IOException error) {
            throw new IOException("读取失败: 对方已断开连接", error);
        }
        if (length <= 0 || length > MAX_FRAME_BYTES + 1) {
            throw new IOException("报文长度非法");
        }
        int kind;
        byte[] payload;
        try {
            kind = in.readUnsignedByte();
            payload = new byte[length - 1];
            in.readFully(payload);
        } catch (SocketTimeoutException error) {
            throw new IOException("读取失败: 等待对方响应超时", error);
        } catch (IOException error) {
            throw new IOException("读取失败: 对方已断开连接", error);
        }
        return new TypedFrame(kind, payload);
    }

    private static JSONObject readJsonFrame(DataInputStream in) throws IOException {
        TypedFrame frame = readTypedFrame(in);
        if (frame.kind != FRAME_CONTROL) {
            throw new IOException("期望控制帧");
        }
        try {
            return new JSONObject(new String(frame.payload, StandardCharsets.UTF_8));
        } catch (Exception error) {
            throw new IOException("报文解析失败", error);
        }
    }

    private void persistHistory() {
        try {
            JSONArray receivedArray = new JSONArray();
            synchronized (receivedFiles) {
                for (ReceivedFile file : receivedFiles) {
                    JSONObject item = new JSONObject();
                    item.put("name", file.name);
                    item.put("path", file.path);
                    item.put("size", file.size);
                    item.put("fromName", file.fromName);
                    item.put("receivedAt", file.receivedAt);
                    item.put("entries", entriesToJson(file.entries));
                    receivedArray.put(item);
                }
            }
            JSONArray sentArray = new JSONArray();
            synchronized (sentFiles) {
                for (SentFile file : sentFiles) {
                    JSONObject item = new JSONObject();
                    item.put("name", file.name);
                    item.put("size", file.size);
                    item.put("targetName", file.targetName);
                    item.put("sentAt", file.sentAt);
                    item.put("ok", file.ok);
                    item.put("error", file.error);
                    item.put("entries", entriesToJson(file.entries));
                    sentArray.put(item);
                }
            }
            prefs().edit()
                    .putString("history_received", receivedArray.toString())
                    .putString("history_sent", sentArray.toString())
                    .apply();
        } catch (JSONException ignored) {
        }
    }

    private void loadHistory() {
        try {
            JSONArray receivedArray = new JSONArray(prefs().getString("history_received", "[]"));
            synchronized (receivedFiles) {
                receivedFiles.clear();
                for (int i = 0; i < receivedArray.length(); i++) {
                    JSONObject item = receivedArray.getJSONObject(i);
                    receivedFiles.add(new ReceivedFile(item.optString("name"), item.optString("path"),
                            item.optLong("size"), item.optString("fromName"), item.optLong("receivedAt"),
                            entriesFromJson(item.optJSONArray("entries"))));
                }
            }
            JSONArray sentArray = new JSONArray(prefs().getString("history_sent", "[]"));
            synchronized (sentFiles) {
                sentFiles.clear();
                for (int i = 0; i < sentArray.length(); i++) {
                    JSONObject item = sentArray.getJSONObject(i);
                    sentFiles.add(new SentFile(item.optString("name"), item.optLong("size"),
                            item.optString("targetName"), item.optLong("sentAt"),
                            item.optBoolean("ok", true), item.optString("error"),
                            entriesFromJson(item.optJSONArray("entries"))));
                }
            }
        } catch (JSONException ignored) {
        }
    }

    private JSONArray entriesToJson(List<HistoryEntry> entries) {
        JSONArray array = new JSONArray();
        for (HistoryEntry entry : entries) {
            try {
                JSONObject item = new JSONObject();
                item.put("name", entry.name);
                item.put("size", entry.size);
                item.put("isDir", entry.isDir);
                item.put("top", entry.top);
                array.put(item);
            } catch (JSONException ignored) {
            }
        }
        return array;
    }

    private List<HistoryEntry> entriesFromJson(JSONArray array) {
        List<HistoryEntry> entries = new ArrayList<>();
        if (array == null) {
            return entries;
        }
        for (int i = 0; i < array.length(); i++) {
            JSONObject item = array.optJSONObject(i);
            if (item == null) {
                continue;
            }
            entries.add(new HistoryEntry(item.optString("name"), item.optLong("size"),
                    item.optBoolean("isDir"), item.optBoolean("top", true)));
        }
        return entries;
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
            writeJsonFrame(out, ack);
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
        final String targetId = selectedPeerId;
        if (!prefs().getString("pin", "").isEmpty()) {
            toast("已向 " + target.name + " 发起传输，等待对方确认 PIN…");
        }
        setSending("text");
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
                String myPin = prefs().getString("pin", "");
                json.put("pinRequired", !myPin.isEmpty());
                json.put("boundToYou", targetId.equals(boundPeerId));
                DataOutputStream out = new DataOutputStream(socket.getOutputStream());
                writeJsonFrame(out, json);

                DataInputStream in = new DataInputStream(socket.getInputStream());
                JSONObject ack = awaitAck(in, out, "ack", socket);
                boolean ok = ack.optBoolean("ok");
                String error = ack.optString("error");
                runOnUiThread(() -> {
                    setSending(null);
                    if (ok) {
                        input.setText("");
                        toast("已发送给 " + target.name);
                    } else {
                        toast("对方拒收：" + error);
                    }
                });
            } catch (Exception error) {
                runOnUiThread(() -> {
                    setSending(null);
                    toast("发送失败：" + friendlyError(error));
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

    private void setSending(String kind) {
        sendingKind = kind;
        sending = kind != null;
        sendButton.setText("text".equals(kind) ? "发送中…" : "发送文本");
        sendFileButton.setText("file".equals(kind)
                ? "发送中…"
                : (pendingUris.isEmpty() ? "发送文件" : "发送文件（" + pendingUris.size() + "）"));
        refreshUi();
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
        if (destroyed) {
            return;
        }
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
