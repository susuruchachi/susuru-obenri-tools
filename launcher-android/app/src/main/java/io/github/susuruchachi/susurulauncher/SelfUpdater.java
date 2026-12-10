package io.github.susuruchachi.susurulauncher;

// アプリの自動更新（すする帳簿・すするanki の ApkUpdater と同じしくみ。すするアプリ（ランチャー）とすする学習のアプリで同じファイル）
// ・新しい版があるかは、サイトの apk/susuru-launcher.json（{ code, name, date }。APK を作るワークフローが書く）で見る
//   code が、このアプリの versionCode より大きければ、apk/susuru-launcher.apk を裏でダウンロードしておく
// ・見るのは、アプリを開いたとき（3時間に1回まで）と、1日に2回ほど裏で（UpdateJob。電源を入れ直しても続く）
// ・入れ替えは Android の PackageInstaller（セッション）で。このアプリ自身が「このアプリを入れたアプリ」になっていれば
//   （＝一度この仕組みで更新したあと）、Android 12 以上では確認なしで入れられる → アプリを閉じて1分たったら、または裏で、入れ替える
// ・まだ確認なしにできないとき（初めて・Android 11 以前）は、アプリを開いたときに「更新しますか？」と聞く（その1回で、次から確認なしになる）
// ・「自動で更新する」をオフにすると、自分でボタンを押したときだけ

import android.app.Activity;
import android.app.AlarmManager;
import android.app.AlertDialog;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.InstallSourceInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

public final class SelfUpdater {
    static final String BASE = "https://susuruchachi.github.io/susuru-obenri-tools/apk/susuru-launcher";
    static final String LABEL = "すするアプリ";
    static final String PREFS = "self_update";
    static final String ACTION_AUTO = "io.github.susuruchachi.susurulauncher.SELF_UPDATE_AUTO";
    static final String ACTION_RESULT = "io.github.susuruchachi.susurulauncher.SELF_UPDATE_RESULT";
    static final long CHECK_EVERY = 3L * 3600 * 1000;
    static final int JOB_ID = 7301;

    static volatile boolean installing = false;
    static volatile boolean checking = false;
    static volatile int visible = 0;          // 見えているこのアプリの画面の数
    static volatile boolean hold = false;     // 入れ替えを待ってほしいとき（すする学習：音声を流している間）
    static volatile boolean askLater = false; // 裏にいるときに確認が要った → 次に開いたときに聞く
    static volatile Runnable listener;        // 画面の表示を直す（ランチャーの「アプリの更新」）

    private SelfUpdater() {}

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE); }
    static boolean autoOn(Context c) { return prefs(c).getBoolean("auto", true); }
    static void setAuto(Context c, boolean on) { prefs(c).edit().putBoolean("auto", on).apply(); if (on) schedule(c); else cancelJob(c); }

    static long myCode(Context c) {
        try {
            PackageInfo pi = c.getPackageManager().getPackageInfo(c.getPackageName(), 0);
            return Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : pi.versionCode;
        } catch (Exception e) { return 0; }
    }
    static String myName(Context c) {
        try { return c.getPackageManager().getPackageInfo(c.getPackageName(), 0).versionName; } catch (Exception e) { return ""; }
    }

    static File apkFile(Context c) { File d = new File(c.getCacheDir(), "self-update"); d.mkdirs(); return new File(d, "susuru-launcher.apk"); }

    // ダウンロード済みの APK の versionCode（無い・壊れていれば 0）
    static long readyVersion(Context c) {
        File f = apkFile(c);
        if (!f.exists()) return 0;
        try {
            PackageInfo pi = c.getPackageManager().getPackageArchiveInfo(f.getAbsolutePath(), 0);
            if (pi == null || !c.getPackageName().equals(pi.packageName)) return 0;
            return Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : pi.versionCode;
        } catch (Exception e) { return 0; }
    }
    static boolean ready(Context c) { return readyVersion(c) > myCode(c); }

    static void fail(Context c, String msg) { prefs(c).edit().putString("error", msg).putLong("errorAt", System.currentTimeMillis()).apply(); changed(); }
    static void clearFail(Context c) { prefs(c).edit().remove("error").remove("errorAt").apply(); }
    static String error(Context c) { return prefs(c).getString("error", ""); }
    static long latestCode(Context c) { return prefs(c).getLong("latestCode", 0); }
    static String latestName(Context c) { return prefs(c).getString("latestName", ""); }
    static long checkedAt(Context c) { return prefs(c).getLong("checkedAt", 0); }

    static void changed() {
        Runnable r = listener;
        if (r != null) new Handler(Looper.getMainLooper()).post(r);
    }

    // 確認なしで入れられるか（Android 12 以上で、このアプリを入れたのがこのアプリ自身・提供元の許可あり）
    static boolean canSilent(Context c) {
        if (Build.VERSION.SDK_INT < 31) return false;
        try {
            if (!c.getPackageManager().canRequestPackageInstalls()) return false;
            InstallSourceInfo s = c.getPackageManager().getInstallSourceInfo(c.getPackageName());
            String me = c.getPackageName();
            if (Build.VERSION.SDK_INT >= 34 && me.equals(s.getUpdateOwnerPackageName())) return true;
            return me.equals(s.getInstallingPackageName());
        } catch (Exception e) { return false; }
    }

    private static String get(String url, int max) throws Exception {
        HttpURLConnection con = (HttpURLConnection) new URL(url).openConnection();
        con.setConnectTimeout(15000); con.setReadTimeout(20000); con.setUseCaches(false);
        try {
            int code = con.getResponseCode();
            if (code != 200) throw new Exception("HTTP " + code);
            try (InputStream in = con.getInputStream(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                byte[] buf = new byte[8192]; int n;
                while ((n = in.read(buf)) > 0 && out.size() < max) out.write(buf, 0, n);
                return out.toString("UTF-8");
            }
        } finally { con.disconnect(); }
    }

    // 新しい版があるかを見て、あればダウンロードしておく（裏のスレッドで呼ぶ）。新しい版がダウンロード済みなら true
    static boolean check(Context c) {
        if (checking) return ready(c);
        checking = true; changed();
        try {
            JSONObject j = new JSONObject(get(BASE + ".json?t=" + System.currentTimeMillis(), 65536));
            long code = j.optLong("code", 0);
            prefs(c).edit().putLong("latestCode", code).putString("latestName", j.optString("name", "")).putLong("checkedAt", System.currentTimeMillis()).apply();
            if (code <= myCode(c)) { clearFail(c); return false; }
            return download(c, code);
        } catch (Exception e) {
            fail(c, "新しい版を確かめられませんでした（" + e.getClass().getSimpleName() + (e.getMessage() == null ? "" : "：" + e.getMessage()) + "）");
            return ready(c);
        } finally { checking = false; changed(); }
    }

    static boolean download(Context c, long want) {
        if (readyVersion(c) >= want) { clearFail(c); return true; }
        File tmp = new File(apkFile(c).getParentFile(), "download.tmp");
        try {
            HttpURLConnection con = (HttpURLConnection) new URL(BASE + ".apk?v=" + want).openConnection();
            con.setConnectTimeout(20000); con.setReadTimeout(60000); con.setUseCaches(false);
            try {
                int code = con.getResponseCode();
                if (code != 200) { fail(c, "サイトから受け取れませんでした（HTTP " + code + "）"); return false; }
                try (InputStream in = con.getInputStream(); FileOutputStream out = new FileOutputStream(tmp)) {
                    byte[] buf = new byte[65536]; int n;
                    while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                }
            } finally { con.disconnect(); }
            File f = apkFile(c);
            if (f.exists()) f.delete();
            if (!tmp.renameTo(f)) { fail(c, "ダウンロードしたものを置けませんでした（端末の空きが少ないかも）"); return false; }
            if (readyVersion(c) < want) {
                fail(c, readyVersion(c) == 0 ? "ダウンロードしたものが、このアプリの APK ではありませんでした"
                    : "サイトにまだ古い版が残っていました（10分ほどすると新しい版になります）");
                return ready(c);
            }
            clearFail(c);
            return true;
        } catch (Exception e) {
            tmp.delete();
            fail(c, "ダウンロードできませんでした（" + e.getClass().getSimpleName() + (e.getMessage() == null ? "" : "：" + e.getMessage()) + "）");
            return false;
        }
    }

    // セッションで入れる。確認が要るときは、結果の受け取り（SelfUpdateReceiver）が確認の画面を開く
    static boolean install(Context c) {
        if (installing || !ready(c)) return false;
        installing = true; changed();
        PackageInstaller pi = c.getPackageManager().getPackageInstaller();
        try {
            PackageInstaller.SessionParams p = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
            p.setAppPackageName(c.getPackageName());
            if (Build.VERSION.SDK_INT >= 31) p.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
            if (Build.VERSION.SDK_INT >= 34) p.setRequestUpdateOwnership(true);
            File f = apkFile(c);
            int id = pi.createSession(p);
            try (PackageInstaller.Session s = pi.openSession(id)) {
                try (InputStream in = new FileInputStream(f); OutputStream out = s.openWrite("base.apk", 0, f.length())) {
                    byte[] buf = new byte[65536]; int n;
                    while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                    s.fsync(out);
                }
                Intent i = new Intent(c, SelfUpdateReceiver.class).setAction(ACTION_RESULT);
                int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
                s.commit(PendingIntent.getBroadcast(c, 3, i, flags).getIntentSender());
            }
            return true;
        } catch (Exception e) {
            installing = false;
            fail(c, "入れ替えを始められませんでした（" + e.getClass().getSimpleName() + (e.getMessage() == null ? "" : "：" + e.getMessage()) + "）");
            return false;
        }
    }

    // 裏で入れ替えてよいか（見えている画面がなく、待ってほしいことが無い）
    static boolean autoOk(Context c) { return visible == 0 && !hold && autoOn(c) && ready(c) && canSilent(c); }

    // ---- 画面から ----
    static void onShown(Activity a) {
        visible++;
        alarm(a, false);
        Context app = a.getApplicationContext();
        if (autoOn(app)) schedule(app);
        // 新しい版に入れ替わってから、はじめて開いたとき
        SharedPreferences p = prefs(app);
        long last = p.getLong("seenCode", 0), me = myCode(app);
        if (last != 0 && last < me) Toast.makeText(a, "📲 " + LABEL + "のアプリを新しくしました（" + myName(app) + "）", Toast.LENGTH_LONG).show();
        if (last != me) { p.edit().putLong("seenCode", me).apply(); apkFile(app).delete(); }
        if (askLater) { askLater = false; new Thread(() -> install(app)).start(); return; }
        if (autoOn(app) && System.currentTimeMillis() - checkedAt(app) > CHECK_EVERY && !checking) {
            new Thread(() -> { if (check(app)) new Handler(Looper.getMainLooper()).post(() -> maybeAsk(a)); }).start();
        } else maybeAsk(a);
    }
    static void onHidden(Context c) {
        visible = Math.max(0, visible - 1);
        if (visible == 0 && autoOn(c) && ready(c) && canSilent(c)) alarm(c, true);
    }

    // 確認なしで入れられないとき：「更新しますか？」（同じ版は1日に1回まで）
    static void maybeAsk(Activity a) {
        Context c = a.getApplicationContext();
        if (a.isFinishing() || visible == 0 || installing || !autoOn(c) || !ready(c) || canSilent(c)) return;
        SharedPreferences p = prefs(c);
        long v = readyVersion(c);
        if (p.getLong("askedCode", 0) == v && System.currentTimeMillis() - p.getLong("askedAt", 0) < 24L * 3600 * 1000) return;
        p.edit().putLong("askedCode", v).putLong("askedAt", System.currentTimeMillis()).apply();
        try {
            new AlertDialog.Builder(a)
                .setTitle("📲 " + LABEL + "の新しい版があります")
                .setMessage("新しい版" + (latestName(c).isEmpty() ? "" : "（" + latestName(c) + "）") + "に更新しますか？\n\n"
                    + (Build.VERSION.SDK_INT >= 31 ? "ここで一度更新すると、次からは、アプリを閉じているあいだに自動で入れ替わります。" : "この端末では、更新のたびに確認が出ます。"))
                .setPositiveButton("更新する", (d, w) -> installNow(a))
                .setNegativeButton("あとで", null)
                .show();
        } catch (Exception ignored) {}
    }

    // 「今すぐ更新する」：提供元の許可が無ければ設定を開く
    static void installNow(Activity a) {
        Context c = a.getApplicationContext();
        if (Build.VERSION.SDK_INT >= 26 && !c.getPackageManager().canRequestPackageInstalls()) {
            Toast.makeText(a, "「この提供元のアプリを許可」をオンにしてから、もう一度「更新する」を押してください", Toast.LENGTH_LONG).show();
            try { a.startActivity(new Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + c.getPackageName()))); } catch (Exception e) {}
            return;
        }
        new Thread(() -> { if (!install(c)) new Handler(Looper.getMainLooper()).post(() -> Toast.makeText(a, "更新を始められませんでした", Toast.LENGTH_SHORT).show()); }).start();
    }

    // 「更新を確認する」ボタン：見て、新しい版があればそのまま入れる
    static void checkNow(Activity a) {
        Context c = a.getApplicationContext();
        if (checking) return;
        new Thread(() -> {
            boolean r = check(c);
            new Handler(Looper.getMainLooper()).post(() -> {
                if (r) installNow(a);
                else if (error(c).isEmpty()) Toast.makeText(a, "✅ いまの版（" + myName(c) + "）が最新です", Toast.LENGTH_SHORT).show();
                else Toast.makeText(a, error(c), Toast.LENGTH_LONG).show();
            });
        }).start();
    }

    // 閉じて1分後に起こしてもらう（on=false で取り消し）
    static void alarm(Context c, boolean on) {
        try {
            AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
            PendingIntent pi = PendingIntent.getBroadcast(c, 4, new Intent(c, SelfUpdateReceiver.class).setAction(ACTION_AUTO), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            if (am == null) return;
            if (on) am.set(AlarmManager.RTC_WAKEUP, System.currentTimeMillis() + 60000L, pi); else am.cancel(pi);
        } catch (Exception e) {}
    }

    // 裏で、1日に2回ほど新しい版を見る（ネットにつながっているとき）
    static void schedule(Context c) {
        try {
            JobScheduler js = (JobScheduler) c.getSystemService(Context.JOB_SCHEDULER_SERVICE);
            if (js == null || js.getPendingJob(JOB_ID) != null) return;
            js.schedule(new JobInfo.Builder(JOB_ID, new ComponentName(c, UpdateJob.class))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPeriodic(12L * 3600 * 1000)
                .setPersisted(true)
                .build());
        } catch (Exception e) {}
    }
    static void cancelJob(Context c) {
        try { ((JobScheduler) c.getSystemService(Context.JOB_SCHEDULER_SERVICE)).cancel(JOB_ID); } catch (Exception e) {}
    }
}
