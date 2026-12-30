package com.lifelogr.blood;

import android.app.Activity;
import android.os.Bundle;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import org.bloodlang.ui.BloodView;

public final class MainActivity extends Activity {
    static { System.loadLibrary("lifelogr"); }

    private BloodView view;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        // Draw behind the system bars; the app pads itself from the insets the view reports.
        getWindow().setStatusBarColor(0);
        getWindow().setNavigationBarColor(0);
        if (android.os.Build.VERSION.SDK_INT >= 30) getWindow().setDecorFitsSystemWindows(false);
        else getWindow().getDecorView().setSystemUiVisibility(0x100 | 0x200 | 0x400);
        view = new BloodView(this, BloodView.Blending.SRGB);
        view.setId(1);
        view.setDarkStatusBarIcons(true);
        setContentView(view);
        view.addOnAttachStateChangeListener(new android.view.View.OnAttachStateChangeListener() {
            @Override public void onViewAttachedToWindow(android.view.View v) {
                view.post(() -> { sendToday(); send(1, getFilesDir().getAbsolutePath()); });
            }
            @Override public void onViewDetachedFromWindow(android.view.View v) {}
        });
    }

    @Override protected void onResume() {
        super.onResume();
        if (view.isAttachedToWindow()) sendToday();
    }

    private void sendToday() { send(2, LocalDate.now().toString()); }

    private void send(int code, String text) { view.postEvent(code, text.getBytes(StandardCharsets.UTF_8)); }
}
