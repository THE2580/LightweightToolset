package com.the.lwt.lanshare;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;

/** 开机自启动：仅当用户在设置里开启「开机自启动」时启动前台服务。 */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || !Intent.ACTION_BOOT_COMPLETED.equals(intent.getAction())) {
            return;
        }
        SharedPreferences prefs = context.getSharedPreferences("lan_share", Context.MODE_PRIVATE);
        if (!prefs.getBoolean("auto_start", false)) {
            return;
        }
        Intent service = new Intent(context, LanShareService.class);
        context.startForegroundService(service);
    }
}
