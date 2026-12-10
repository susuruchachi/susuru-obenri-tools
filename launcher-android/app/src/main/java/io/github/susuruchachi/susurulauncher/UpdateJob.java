package io.github.susuruchachi.susurulauncher;

// 裏で新しい版を見る（SelfUpdater.schedule で1日に2回ほど）。確認なしで入れられて、アプリを開いていなければ、そのまま入れ替える

import android.app.job.JobParameters;
import android.app.job.JobService;

public class UpdateJob extends JobService {
    @Override
    public boolean onStartJob(JobParameters params) {
        if (!SelfUpdater.autoOn(this)) return false;
        final android.content.Context app = getApplicationContext();
        new Thread(() -> {
            try {
                if (SelfUpdater.check(app) && SelfUpdater.autoOk(app)) SelfUpdater.install(app);
            } finally { jobFinished(params, false); }
        }).start();
        return true;
    }
    @Override
    public boolean onStopJob(JobParameters params) { return false; }
}
