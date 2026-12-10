package io.github.susuruchachi.susurustudy;

// すする学習の Android アプリ（WebView 版。すする帳簿・航海日誌のアプリと同じしくみ）
// ・中身はウェブ版（すするanki のサイトの study/）をそのまま表示する。ウェブ版を更新すれば、アプリの中身も新しくなる
// ・ログイン：すするanki のアプリとはデータの置き場所が別なので、このアプリで一度ログインする（すするanki と同じアカウント）。
//   WebView の中では Google がログインを許さないので、ブラウザで study/app-login.html を開いてログインし、
//   「アプリに戻る」（susurustudy://auth?state=…&id=…）で受け取る。ページが StudyApp.takeLogin で受け取って Firebase にログインする
// ・リスニングの音声は、裏に回っても流しつづける（StudyAudioService。通知の「⏸ 止める」で止まる）
// ・ポモドーロの1セットが終わったら（StudyApp.openAnkiPlan）：すするanki のアプリがあれば、そちらで週間プランの続きを開く
//   すするanki のページ（study/ の外）へのリンクも、すするanki のアプリがあればそちらで開く（無ければこのアプリの中で）
// ・アプリの自動更新（SelfUpdater）：新しい APK を裏でダウンロードし、閉じているあいだに入れ替える（はじめの1回だけ確認が出る）

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.lang.ref.WeakReference;
import java.security.SecureRandom;

public class MainActivity extends Activity {
    static final String ANKI = "io.github.susuruchachi.susuruanki";
    private static final String LOGIN_PREFS = "study_login";
    private static final int BG = 0xFF0F1020;
    private static final int REQ_FILE = 42, REQ_NOTIFY = 43;
    private WebView web;
    private String lastUrl = null;
    private ValueCallback<Uri[]> fileCb;
    private static WeakReference<MainActivity> current = new WeakReference<>(null);

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        current = new WeakReference<>(this);
        getWindow().setStatusBarColor(BG);
        getWindow().setNavigationBarColor(BG);

        web = new WebView(this);
        web.setBackgroundColor(BG);
        setContentView(web);
        // Android 15 からは画面のはし（状態バー・ナビゲーションバー）の下まで描くので、そのぶん空ける
        web.setOnApplyWindowInsetsListener((v, ins) -> {
            v.setPadding(ins.getSystemWindowInsetLeft(), ins.getSystemWindowInsetTop(), ins.getSystemWindowInsetRight(), ins.getSystemWindowInsetBottom());
            return ins;
        });

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setSupportMultipleWindows(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setUserAgentString(s.getUserAgentString() + " SusuruStudyApp/" + BuildConfig.VERSION_NAME);
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true);

        web.addJavascriptInterface(new Bridge(), "StudyApp");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                if ("susurustudy".equals(u.getScheme()) && "retry".equals(u.getHost())) { retry(); return true; }
                String path = u.getPath() == null ? "" : u.getPath();
                if (isStudyPage(u)) {
                    if (path.endsWith("app-login.html")) { openExternal(u); return true; }
                    return false;
                }
                // すするanki のページ：すするanki のアプリがあれば、そちらで開く（無ければこのアプリの中で）
                if (isAnkiPage(u)) return openInAnki(u);
                openExternal(u); // ほかのページは、ブラウザで開く
                return true;
            }
            @Override
            public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
                if (!req.isForMainFrame()) return;
                lastUrl = req.getUrl().toString();
                showOffline(err == null ? "" : String.valueOf(err.getDescription()));
            }
        });

        // <input type="file">：音声ファイル・読み込むファイルをえらぶ（WebView はそのままでは何もしないので、アプリが出す）
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> cb, FileChooserParams params) {
                if (fileCb != null) fileCb.onReceiveValue(null);
                fileCb = cb;
                Intent pick = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
                String[] types = params.getAcceptTypes();
                java.util.ArrayList<String> mimes = new java.util.ArrayList<>();
                if (types != null) for (String t : types) for (String one : t.split(",")) { one = one.trim(); if (one.contains("/")) mimes.add(one); }
                if (mimes.size() == 1) pick.setType(mimes.get(0));
                else if (mimes.size() > 1) pick.putExtra(Intent.EXTRA_MIME_TYPES, mimes.toArray(new String[0]));
                if (params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                try { startActivityForResult(Intent.createChooser(pick, "ファイルをえらぶ"), REQ_FILE); }
                catch (ActivityNotFoundException e) { fileCb = null; toast("ファイルをえらぶ画面を開けませんでした"); return false; }
                return true;
            }
        });

        Intent in = getIntent();
        if (isLoginReturn(in)) receiveLogin(in.getData());
        if (saved != null) web.restoreState(saved);
        else web.loadUrl(getString(R.string.launchUrl));
    }

    private boolean onSite(Uri u) { return "https".equals(u.getScheme()) && getString(R.string.hostName).equals(u.getHost()); }
    private boolean isStudyPage(Uri u) { return onSite(u) && u.getPath() != null && u.getPath().startsWith(getString(R.string.studyPath)); }
    private boolean isAnkiPage(Uri u) { return onSite(u) && u.getPath() != null && u.getPath().startsWith(getString(R.string.ankiPath)); }
    private boolean ankiInstalled() { return getPackageManager().getLaunchIntentForPackage(ANKI) != null; }

    // true：このアプリでは開かない（すするanki のアプリで開いた）／false：このアプリの中で開く
    private boolean openInAnki(Uri u) {
        if (!ankiInstalled()) return false;
        try { startActivity(new Intent(Intent.ACTION_VIEW, u).setPackage(ANKI).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); return true; }
        catch (Exception e) { return false; }
    }

    // つながらないとき：アプリの中に案内を出す（「もう一度ためす」で読み直す）
    private void showOffline(String why) {
        String html = "<!doctype html><html lang=ja><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'>"
            + "<body style='margin:0;background:#0F1020;color:#EEF;font-family:sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center'>"
            + "<div style='max-width:320px;margin:24px;padding:24px 20px;background:#1B1C33;border:1px solid #3A3B66;border-radius:16px;text-align:center'>"
            + "<p style='font-size:18px;margin:0 0 8px'>📴 つながりません</p>"
            + "<p style='font-size:13px;line-height:1.7;color:#AAB;margin:0 0 18px'>電波のよいところで、もう一度ためしてください。<br>（" + android.text.Html.escapeHtml(why) + "）</p>"
            + "<a href='susurustudy://retry' style='display:block;padding:12px;border-radius:10px;background:#7C3FFF;color:#fff;font-weight:600;text-decoration:none'>もう一度ためす</a>"
            + "</div></body></html>";
        web.loadDataWithBaseURL(null, html, "text/html", "utf-8", null);
    }
    private void retry() { web.loadUrl(lastUrl != null ? lastUrl : getString(R.string.launchUrl)); }

    private static boolean isLoginReturn(Intent i) {
        Uri d = i == null ? null : i.getData();
        return d != null && "susurustudy".equals(d.getScheme()) && "auth".equals(d.getHost());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (isLoginReturn(intent)) {
            receiveLogin(intent.getData());
            web.evaluateJavascript("window.__studyLoginArrived&&window.__studyLoginArrived()", null);
        }
        // susurustudy://open（すするanki から戻る）：いまの画面のまま前に出す
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        if (req == REQ_FILE && fileCb != null) {
            Uri[] r = null;
            if (res == RESULT_OK && data != null) {
                if (data.getClipData() != null) {
                    r = new Uri[data.getClipData().getItemCount()];
                    for (int i = 0; i < r.length; i++) r[i] = data.getClipData().getItemAt(i).getUri();
                } else if (data.getData() != null) r = new Uri[] { data.getData() };
            }
            fileCb.onReceiveValue(r);
            fileCb = null;
            return;
        }
        super.onActivityResult(req, res, data);
    }

    @Override
    protected void onSaveInstanceState(Bundle out) { super.onSaveInstanceState(out); web.saveState(out); }

    // 戻るボタン：ページの中で戻れれば戻る。戻れなければアプリを裏に回す（音声は流れたまま）
    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack(); else moveTaskToBack(true);
    }

    @Override
    protected void onStart() { super.onStart(); SelfUpdater.onShown(this); }
    @Override
    protected void onStop() { super.onStop(); SelfUpdater.onHidden(this); }
    @Override
    protected void onPause() { super.onPause(); CookieManager.getInstance().flush(); }
    @Override
    protected void onDestroy() {
        if (current.get() == this) { StudyAudioService.stop(this); SelfUpdater.hold = false; }
        super.onDestroy();
    }

    // 通知の「⏸ 止める」から：音声を止める
    static void pauseStudyAudio() {
        MainActivity a = current.get();
        SelfUpdater.hold = false;
        if (a == null || a.web == null) return;
        a.runOnUiThread(() -> a.web.evaluateJavascript("try{var e=document.getElementById('audioEl');if(e)e.pause();}catch(x){}", null));
    }

    private void openExternal(Uri u) {
        try { startActivity(new Intent(Intent.ACTION_VIEW, u).addCategory(Intent.CATEGORY_BROWSABLE)); }
        catch (ActivityNotFoundException e) { toast("開けるアプリがありません"); }
    }

    private void toast(String m) { runOnUiThread(() -> Toast.makeText(this, m, Toast.LENGTH_SHORT).show()); }

    // ブラウザでのログインから戻ってきた：合言葉（state）が、アプリが送ったものと同じときだけ受け取る
    private void receiveLogin(Uri d) {
        SharedPreferences p = getSharedPreferences(LOGIN_PREFS, Context.MODE_PRIVATE);
        String want = p.getString("state", "");
        String got = d.getQueryParameter("state");
        String id = d.getQueryParameter("id");
        String at = d.getQueryParameter("at");
        JSONObject o = new JSONObject();
        try {
            if (want.isEmpty() || got == null || !want.equals(got)) o.put("error", "ログインの確認が合いませんでした。もう一度「Google でログイン」から試してください");
            else if (id == null || id.isEmpty()) o.put("error", "Google のトークンを受け取れませんでした");
            else { o.put("idToken", id); if (at != null) o.put("accessToken", at); }
        } catch (Exception ignored) {}
        p.edit().remove("state").putString("pending", o.toString()).apply();
    }

    // 音声を流しはじめたとき（Android 13 から）：通知を出してよいか、1回だけ聞く（流しているあいだの「⏸ 止める」の通知）
    private void askNotifyOnce() {
        if (Build.VERSION.SDK_INT < 33 || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return;
        SharedPreferences p = getSharedPreferences("study_app", MODE_PRIVATE);
        if (p.getBoolean("askedNotify", false)) return;
        p.edit().putBoolean("askedNotify", true).apply();
        runOnUiThread(() -> requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, REQ_NOTIFY));
    }

    // ---------------- ウェブ版（study/）から呼ぶ：window.StudyApp ----------------
    private class Bridge {
        @JavascriptInterface public String version() { return BuildConfig.VERSION_NAME; }
        @JavascriptInterface public int versionCode() { return BuildConfig.VERSION_CODE; }
        @JavascriptInterface public String platform() { return "android"; }

        // リスニングの音声：流している間は裏に回っても流しつづける・アプリの入れ替えを待つ
        @JavascriptInterface public void audioPlaying(boolean on) { audioPlaying(on, ""); }
        @JavascriptInterface public void audioPlaying(boolean on, String title) {
            SelfUpdater.hold = on;
            if (on) { askNotifyOnce(); StudyAudioService.start(MainActivity.this, title); }
            else StudyAudioService.stop(MainActivity.this);
        }

        // ポモドーロの1セットが終わったとき：すするanki の週間プランの続き
        @JavascriptInterface public void openAnkiPlan() {
            String url = "https://" + getString(R.string.hostName) + getString(R.string.ankiPath) + "?plantask=next&from=study";
            runOnUiThread(() -> { if (!openInAnki(Uri.parse(url))) web.loadUrl(url); });
        }
        @JavascriptInterface public boolean hasAnkiApp() { return ankiInstalled(); }

        // ブラウザで Google にログイン：合言葉を作って、ブラウザで app-login.html を開く
        @JavascriptInterface public void googleSignInBrowser() {
            byte[] b = new byte[24];
            new SecureRandom().nextBytes(b);
            String state = Base64.encodeToString(b, Base64.URL_SAFE | Base64.NO_PADDING | Base64.NO_WRAP);
            getSharedPreferences(LOGIN_PREFS, Context.MODE_PRIVATE).edit().putString("state", state).remove("pending").apply();
            runOnUiThread(() -> openExternal(Uri.parse(getString(R.string.loginUrl) + "#state=" + state)));
        }
        // 受け取ったログイン（{ idToken, accessToken } か { error }）を1回だけ渡す。無ければ空
        @JavascriptInterface public String takeLogin() {
            SharedPreferences p = getSharedPreferences(LOGIN_PREFS, Context.MODE_PRIVATE);
            String v = p.getString("pending", "");
            if (!v.isEmpty()) p.edit().remove("pending").apply();
            return v;
        }

        // アプリの更新（ページの「📲 アプリの更新」から）
        @JavascriptInterface public String updateStatus() {
            JSONObject o = new JSONObject();
            try {
                Context c = MainActivity.this;
                o.put("version", BuildConfig.VERSION_NAME);
                o.put("latest", SelfUpdater.latestName(c));
                o.put("ready", SelfUpdater.ready(c));
                o.put("checking", SelfUpdater.checking);
                o.put("installing", SelfUpdater.installing);
                o.put("auto", SelfUpdater.autoOn(c));
                o.put("canSilent", SelfUpdater.canSilent(c));
                o.put("checkedAt", SelfUpdater.checkedAt(c));
                o.put("error", SelfUpdater.error(c));
            } catch (Exception ignored) {}
            return o.toString();
        }
        @JavascriptInterface public void checkUpdate() {
            runOnUiThread(() -> { if (SelfUpdater.ready(MainActivity.this)) SelfUpdater.installNow(MainActivity.this); else SelfUpdater.checkNow(MainActivity.this); });
        }
        @JavascriptInterface public void setAutoUpdate(boolean on) { SelfUpdater.setAuto(MainActivity.this, on); }

        // ファイルを「ダウンロード」フォルダーに保存する（記録のエクスポート。WebView ではブラウザのダウンロードが動かないため）
        @JavascriptInterface public boolean saveFile(String name, String mime, String base64) {
            try {
                byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
                String safe = name.replaceAll("[\\\\/:*?\"<>|]", "_");
                if (Build.VERSION.SDK_INT >= 29) {
                    ContentValues cv = new ContentValues();
                    cv.put(MediaStore.Downloads.DISPLAY_NAME, safe);
                    cv.put(MediaStore.Downloads.MIME_TYPE, mime == null || mime.isEmpty() ? "application/octet-stream" : mime);
                    Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
                    if (uri == null) return false;
                    try (OutputStream os = getContentResolver().openOutputStream(uri)) { os.write(bytes); }
                } else {
                    File dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                    if (dir == null) return false;
                    try (FileOutputStream os = new FileOutputStream(new File(dir, safe))) { os.write(bytes); }
                }
                toast("「ダウンロード」に保存しました：" + safe);
                return true;
            } catch (Exception e) { toast("保存できませんでした"); return false; }
        }
    }
}
