package io.github.susuruchachi.susurustudy;

// すする学習のリスニングの音声を（すするanki のアプリの StudyAudioService と同じ）、画面を消しても・ほかのアプリにしても流しつづける
//  ・ページが音声を流しはじめたら（StudyApp.audioPlaying(true, 名前)）、この「音楽を流している」サービスを前に出す（通知が出る）
//    Android は、裏に回ったアプリを止めることがあるので、流している間はこのサービスでアプリを生かしておく
//  ・止めたら（audioPlaying(false)）サービスを終える
//  ・通知の「⏸ 止める」：ページの音声を止める。通知を押すとアプリを開く

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

import androidx.core.app.NotificationCompat;

public class StudyAudioService extends Service {
    static final String CHANNEL = "study_audio";
    static final String ACTION_START = "start", ACTION_STOP = "stop", ACTION_PAUSE = "pause";
    private static final int NOTIF_ID = 4201;
    static volatile boolean playing = false;

    static void start(Context ctx, String title) {
        Intent i = new Intent(ctx, StudyAudioService.class).setAction(ACTION_START).putExtra("title", title == null ? "" : title);
        try {
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i); else ctx.startService(i);
        } catch (Exception e) { /* 裏から始められないときなど：流れつづけないだけ */ }
    }

    static void stop(Context ctx) {
        playing = false;
        try { ctx.stopService(new Intent(ctx, StudyAudioService.class)); } catch (Exception e) {}
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String act = intent == null ? ACTION_STOP : intent.getAction();
        if (ACTION_PAUSE.equals(act)) {
            MainActivity.pauseStudyAudio();
            playing = false;
            stopForegroundCompat();
            stopSelf();
            return START_NOT_STICKY;
        }
        if (!ACTION_START.equals(act)) { playing = false; stopForegroundCompat(); stopSelf(); return START_NOT_STICKY; }
        playing = true;
        Notification n = build(intent.getStringExtra("title"));
        try {
            if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            else startForeground(NOTIF_ID, n);
        } catch (Exception e) { playing = false; stopSelf(); }
        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() { playing = false; super.onDestroy(); }

    private void stopForegroundCompat() {
        try { if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE); else stopForeground(true); } catch (Exception e) {}
    }

    private Notification build(String title) {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26 && nm != null && nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "すする学習の音声", NotificationManager.IMPORTANCE_LOW);
            ch.setShowBadge(false);
            nm.createNotificationChannel(ch);
        }
        int fl = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        // 押したら、いまの画面のまま前に出す（URL を付けると読み込み直して、音声が止まってしまう）
        Intent open = new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent piOpen = PendingIntent.getActivity(this, NOTIF_ID, open, fl);
        PendingIntent piPause = PendingIntent.getService(this, NOTIF_ID + 1, new Intent(this, StudyAudioService.class).setAction(ACTION_PAUSE), fl);
        return new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_notify)
            .setContentTitle("🎧 すする学習")
            .setContentText(title == null || title.isEmpty() ? "リスニングの音声を流しています" : title)
            .setColor(0xFF7C3FFF)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_TRANSPORT)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setContentIntent(piOpen)
            .addAction(0, "⏸ 止める", piPause)
            .build();
    }
}
