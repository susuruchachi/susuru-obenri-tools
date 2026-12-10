package io.github.susuruchachi.susurulauncher;

// アプリの更新（SelfUpdater）の結果を受け取る・閉じて1分後に起こされる
// ・確認が要るとき：アプリを開いていれば確認の画面を開く。裏にいるときは、次に開いたときに聞く
// ・入れ終わると、このアプリは新しい版に入れ替わる（そのときアプリは一度終わる）

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.widget.Toast;

public class SelfUpdateReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context ctx, Intent intent) {
        if (SelfUpdater.ACTION_AUTO.equals(intent.getAction())) {
            if (!SelfUpdater.autoOk(ctx)) return;
            final PendingResult pr = goAsync();
            final Context app = ctx.getApplicationContext();
            new Thread(() -> { try { SelfUpdater.install(app); } finally { pr.finish(); } }).start();
            return;
        }
        if (!SelfUpdater.ACTION_RESULT.equals(intent.getAction())) return;
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            SelfUpdater.installing = false; SelfUpdater.changed();
            Intent confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT);
            if (confirm == null) return;
            if (SelfUpdater.visible == 0) { SelfUpdater.askLater = true; return; }
            confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            try { ctx.startActivity(confirm); } catch (Exception e) { SelfUpdater.askLater = true; }
            return;
        }
        SelfUpdater.installing = false;
        if (status == PackageInstaller.STATUS_SUCCESS) { SelfUpdater.clearFail(ctx); SelfUpdater.changed(); return; }
        String msg = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
        String why = status == PackageInstaller.STATUS_FAILURE_ABORTED ? "入れ替えの確認で「キャンセル」されました"
            : status == PackageInstaller.STATUS_FAILURE_CONFLICT ? "入っているアプリと署名がちがうので、上から入れられませんでした（一度アンインストールしてから入れてください）"
            : status == PackageInstaller.STATUS_FAILURE_STORAGE ? "端末の空きが足りませんでした"
            : status == PackageInstaller.STATUS_FAILURE_BLOCKED ? "端末の設定で入れ替えが止められました"
            : "アプリを入れ替えられませんでした";
        SelfUpdater.fail(ctx, why + (msg != null ? "（" + msg + "）" : ""));
        if (SelfUpdater.visible > 0 && status != PackageInstaller.STATUS_FAILURE_ABORTED)
            Toast.makeText(ctx, "アプリを更新できませんでした" + (msg != null ? "（" + msg + "）" : ""), Toast.LENGTH_LONG).show();
    }
}
