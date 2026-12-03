package com.the.lwt.lanshare;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Intent;
import android.os.Build;
import android.os.IBinder;

/**
 * 局域网互传前台服务：常驻通知保活，让退到后台的 App 不被系统冻结/回收。
 * 网络逻辑目前仍随 Activity 存活；划掉任务后由 START_STICKY 重启服务。
 */
public class LanShareService extends Service {
    private static final String CHANNEL_ID = "lan_share_running";
    private static final int NOTIFICATION_ID = 1001;

    @Override
    public void onCreate() {
        super.onCreate();
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID, "局域网互传运行中", NotificationManager.IMPORTANCE_LOW);
            channel.setDescription("保持局域网互传在后台运行");
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null) {
                manager.createNotificationChannel(channel);
            }
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        Notification notification = new Notification.Builder(this, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.stat_sys_upload)
                .setContentTitle("局域网互传运行中")
                .setContentText("后台保持设备发现与接收")
                .setOngoing(true)
                .build();
        startForeground(NOTIFICATION_ID, notification);
        return START_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        // 划掉最近任务：立即重新拉起服务，尽量保住常驻能力。
        Intent restart = new Intent(getApplicationContext(), LanShareService.class);
        if (Build.VERSION.SDK_INT >= 26) {
            startForegroundService(restart);
        } else {
            startService(restart);
        }
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
