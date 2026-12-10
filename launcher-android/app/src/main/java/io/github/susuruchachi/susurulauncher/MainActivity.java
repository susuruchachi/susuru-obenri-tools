package io.github.susuruchachi.susurulauncher;

// ランチャーの画面：すするanki・航海日誌・すする帳簿のタイル。押すとそのアプリを開く（入っていなければダウンロード）
//  ・アイコンの長押し（shortcuts.xml）：susurulauncher://open?app=… でそのアプリを開く／susurulauncher://home でこの画面
//  ・設定「起動したら、前に開いたアプリをすぐ開く」：アイコンから開いたとき、この画面を出さずに前のアプリへ
//  ・★【1.2.0】「📲 アプリの更新」：このランチャー自身の更新を確認・今すぐ更新するボタンと、「自動で更新する」（SelfUpdater）
// 画面は部品を組み立てて作る（レイアウトのファイルは使わない）

import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Typeface;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Switch;
import android.widget.TextView;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

public class MainActivity extends Activity {
    private static final int INK = 0xFF131E29, PANEL = 0xFF1D2E3D, BRASS = 0xFFE3C384, PARCHMENT = 0xFFEDE6D2, DIM = 0xFF97A8B5, FAINT = 0xFF5E7180;
    private LinearLayout list;
    private TextView upState;
    private TextView upBtn;
    private SharedPreferences prefs;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        prefs = getSharedPreferences(Apps.PREFS, MODE_PRIVATE);
        build();
        if (saved == null) handle(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handle(intent);
    }

    @Override
    protected void onStart() { super.onStart(); SelfUpdater.listener = this::showUpdate; SelfUpdater.onShown(this); }
    @Override
    protected void onStop() { super.onStop(); SelfUpdater.onHidden(this); }

    @Override
    protected void onResume() {
        super.onResume();
        fill();
        showUpdate();
        LauncherWidget.updateAll(this); // 入れた・消したアプリを、ウィジェットにも
    }

    // アイコンの長押し・アイコンから開いたとき
    private void handle(Intent intent) {
        Uri d = intent == null ? null : intent.getData();
        if (d != null && "susurulauncher".equals(d.getScheme())) {
            if ("open".equals(d.getHost())) {
                Apps.App a = Apps.byKey(d.getQueryParameter("app"));
                if (a != null && Apps.open(this, a)) moveTaskToBack(true);
            }
            return; // home：この画面
        }
        if (intent != null && Intent.ACTION_MAIN.equals(intent.getAction()) && prefs.getBoolean(Apps.AUTO, false)) {
            Apps.App a = Apps.byKey(prefs.getString(Apps.LAST, ""));
            if (a != null && Apps.installed(this, a) && Apps.open(this, a)) moveTaskToBack(true);
        }
    }

    private int dp(float v) { return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics())); }

    private TextView text(String s, float sp, int color, boolean bold) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        t.setTextColor(color);
        if (bold) t.setTypeface(Typeface.DEFAULT_BOLD);
        return t;
    }

    private GradientDrawable round(int color, float r) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(color);
        g.setCornerRadius(dp(r));
        return g;
    }

    private void build() {
        ScrollView sv = new ScrollView(this);
        sv.setBackgroundColor(INK);
        sv.setFillViewport(true);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        int pad = dp(20);
        root.setPadding(pad, dp(16), pad, dp(24));
        sv.addView(root, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        // Android 15 からは画面のはし（状態バー・ナビゲーションバー）の下まで描くので、そのぶん空ける
        sv.setOnApplyWindowInsetsListener((v, ins) -> {
            root.setPadding(pad + ins.getSystemWindowInsetLeft(), dp(16) + ins.getSystemWindowInsetTop(), pad + ins.getSystemWindowInsetRight(), dp(24) + ins.getSystemWindowInsetBottom());
            return ins;
        });

        root.addView(text(new SimpleDateFormat("M月d日（E）", Locale.JAPAN).format(new Date()), 14, DIM, false));
        TextView title = text("どれを開く？", 30, PARCHMENT, true);
        title.setPadding(0, 0, 0, dp(14));
        root.addView(title);

        list = new LinearLayout(this);
        list.setOrientation(LinearLayout.VERTICAL);
        root.addView(list);

        // 設定
        LinearLayout set = new LinearLayout(this);
        set.setOrientation(LinearLayout.VERTICAL);
        set.setPadding(dp(16), dp(14), dp(16), dp(14));
        set.setBackground(round(PANEL, 20));
        LinearLayout.LayoutParams sp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        sp.topMargin = dp(10);
        root.addView(set, sp);
        set.addView(text("⚙️ ランチャー", 16, PARCHMENT, true));
        Switch auto = new Switch(this);
        auto.setText("起動したら、前に開いたアプリをすぐ開く");
        auto.setTextColor(PARCHMENT);
        auto.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        auto.setChecked(prefs.getBoolean(Apps.AUTO, false));
        auto.setPadding(0, dp(8), 0, dp(4));
        auto.setOnCheckedChangeListener((b, on) -> prefs.edit().putBoolean(Apps.AUTO, on).apply());
        set.addView(auto);
        TextView hint = text("この画面に戻るときは、アイコンを長押しして「ランチャー」。アイコンの長押しからは、それぞれのアプリもすぐ開けます。ホーム画面のウィジェット「すするアプリ」からも、それぞれのアプリを直接開けます。\n\nすするanki・航海日誌・すする帳簿・すする学習は今まで通り、それぞれ別のアプリです（データ・ウィジェット・アプリの自動更新もそれぞれ）。すする学習のアプリが入っていなければ、すするankiのアプリの中で開きます。", 12, DIM, false);
        hint.setPadding(0, dp(6), 0, 0);
        set.addView(hint);

        // ★【1.2.0】このランチャーの更新
        LinearLayout up = new LinearLayout(this);
        up.setOrientation(LinearLayout.VERTICAL);
        up.setPadding(dp(16), dp(14), dp(16), dp(14));
        up.setBackground(round(PANEL, 20));
        root.addView(up, sp2());
        up.addView(text("📲 アプリの更新", 16, PARCHMENT, true));
        upState = text("", 13, DIM, false);
        upState.setPadding(0, dp(6), 0, dp(10));
        up.addView(upState);
        upBtn = text("🔄 更新を確認する", 15, INK, true);
        upBtn.setGravity(Gravity.CENTER);
        upBtn.setPadding(dp(12), dp(12), dp(12), dp(12));
        upBtn.setBackground(round(BRASS, 12));
        upBtn.setClickable(true);
        upBtn.setFocusable(true);
        upBtn.setOnClickListener(v -> {
            if (SelfUpdater.checking || SelfUpdater.installing) return;
            if (SelfUpdater.ready(this)) SelfUpdater.installNow(this); else SelfUpdater.checkNow(this);
            showUpdate();
        });
        up.addView(upBtn, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        Switch autoUp = new Switch(this);
        autoUp.setText("自動で更新する（新しい版が出たら、閉じているあいだに入れ替える）");
        autoUp.setTextColor(PARCHMENT);
        autoUp.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        autoUp.setChecked(SelfUpdater.autoOn(this));
        autoUp.setPadding(0, dp(10), 0, dp(4));
        autoUp.setOnCheckedChangeListener((b, on) -> { SelfUpdater.setAuto(this, on); showUpdate(); });
        up.addView(autoUp);
        TextView uh = text("はじめの1回だけ、Android の「更新しますか？」の確認が出ます（「この提供元のアプリを許可」も）。そのあとは Android 12 以上なら、確認なしで入れ替わります。", 12, DIM, false);
        uh.setPadding(0, dp(6), 0, 0);
        up.addView(uh);

        String ver = "";
        try { ver = getPackageManager().getPackageInfo(getPackageName(), 0).versionName; } catch (Exception ignored) {}
        TextView foot = text("すするアプリ " + ver, 11, FAINT, false);
        foot.setGravity(Gravity.CENTER);
        foot.setPadding(0, dp(16), 0, 0);
        root.addView(foot, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        setContentView(sv);
    }

    private LinearLayout.LayoutParams sp2() {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(10);
        return lp;
    }

    // 「📲 アプリの更新」の表示を、いまのようすに合わせる
    private void showUpdate() {
        if (upState == null) return;
        String me = SelfUpdater.myName(this);
        long latest = SelfUpdater.latestCode(this), at = SelfUpdater.checkedAt(this);
        StringBuilder b = new StringBuilder("いまの版：" + me);
        if (SelfUpdater.checking) { b.append("\n新しい版を確かめています…"); upBtn.setText("確かめています…"); }
        else if (SelfUpdater.installing) { b.append("\n入れ替えています…"); upBtn.setText("入れ替えています…"); }
        else if (SelfUpdater.ready(this)) {
            String n = SelfUpdater.latestName(this);
            b.append("\n新しい版" + (n.isEmpty() ? "" : "（" + n + "）") + "があります" + (SelfUpdater.canSilent(this) && SelfUpdater.autoOn(this) ? "。この画面を閉じると、1分ほどで入れ替わります" : ""));
            upBtn.setText("⬆ 今すぐ更新する");
        } else {
            if (at > 0) b.append(latest > SelfUpdater.myCode(this) ? "\n新しい版をダウンロードできていません" : "\n最新です");
            upBtn.setText("🔄 更新を確認する");
        }
        if (at > 0) b.append("（" + new SimpleDateFormat("M/d H:mm", Locale.JAPAN).format(new Date(at)) + " に確認）");
        String err = SelfUpdater.error(this);
        if (!err.isEmpty()) b.append("\n⚠️ ").append(err);
        upState.setText(b.toString());
    }

    // タイル（開くたびに、入っているかを見直す）
    private void fill() {
        list.removeAllViews();
        for (Apps.App a : Apps.ALL) {
            boolean ok = Apps.installed(this, a);
            LinearLayout tile = new LinearLayout(this);
            tile.setOrientation(LinearLayout.HORIZONTAL);
            tile.setGravity(Gravity.CENTER_VERTICAL);
            tile.setPadding(dp(16), dp(14), dp(16), dp(14));
            tile.setBackground(round(PANEL, 20));
            tile.setClickable(true);
            tile.setFocusable(true);
            tile.setOnClickListener((v) -> Apps.open(this, a));

            ImageView ic = new ImageView(this);
            Drawable d = Apps.icon(this, a);
            ic.setImageDrawable(d != null ? d : getDrawable(R.drawable.ic_launcher));
            if (!ok) ic.setAlpha(0.4f);
            tile.addView(ic, new LinearLayout.LayoutParams(dp(56), dp(56)));

            LinearLayout tx = new LinearLayout(this);
            tx.setOrientation(LinearLayout.VERTICAL);
            tx.setPadding(dp(14), 0, dp(8), 0);
            tx.addView(text(a.name, 19, PARCHMENT, true));
            tx.addView(text(a.sub, 12, DIM, false));
            if (!ok) tx.addView(text("まだ入っていません（押すとダウンロード）", 12, BRASS, true));
            tile.addView(tx, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
            tile.addView(text(ok ? "›" : "⬇", 22, DIM, false));

            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            lp.bottomMargin = dp(10);
            list.addView(tile, lp);
        }
    }
}
