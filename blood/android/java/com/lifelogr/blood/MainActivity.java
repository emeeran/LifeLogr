package com.lifelogr.blood;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.res.Configuration;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.ImageDecoder;
import android.net.Uri;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.util.Log;
import android.widget.Toast;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.bloodlang.ui.BloodView;

public final class MainActivity extends Activity {
    static { System.loadLibrary("lifelogr"); }

    private static final String TAG = "LifeSuvadi";

    /** Events for the Blood side; the numbers match android.blood. */
    private static final int DATA_DIR = 1, TODAY = 2, PICKED = 3, PICTURE = 4, DARK = 5, LEAVING = 6, LATER = 7, ZONE = 8;
    /** What the Blood side asks for. */
    private static final int ASK_FILE = 1, ASK_JOURNAL = 2, ASK_OPEN = 3, ASK_PICTURE = 4, ASK_BARS = 5, ASK_LATER = 6, ASK_IDLE = 7, ASK_LOG = 8, ASK_LINK = 9, ASK_WHOLE = 10;
    private static final int PICTURE_SIDE = 216, WHOLE_SIDE = 1280;
    private static final long FILE_MAX = 25L * 1024 * 1024;

    private static final ExecutorService work = Executors.newSingleThreadExecutor();
    private static volatile MainActivity shown;
    /** The question the open picker answers. */
    private static long pickTag;

    private static volatile boolean dark;

    private BloodView view;
    private final Runnable idle = () -> send(LATER, "idle");

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        // Draw behind the system bars; the app pads itself from the insets the view reports.
        getWindow().setStatusBarColor(0);
        getWindow().setNavigationBarColor(0);
        if (android.os.Build.VERSION.SDK_INT >= 30) getWindow().setDecorFitsSystemWindows(false);
        else getWindow().getDecorView().setSystemUiVisibility(0x100 | 0x200 | 0x400);
        shown = this;
        dark = night(getResources().getConfiguration());
        view = new BloodView(this, BloodView.Blending.SRGB);
        view.setId(1);
        view.setDarkStatusBarIcons(true);
        setContentView(view);
        view.addOnAttachStateChangeListener(new android.view.View.OnAttachStateChangeListener() {
            @Override public void onViewAttachedToWindow(android.view.View v) {
                view.post(() -> { sendToday(); sendDark(getResources().getConfiguration()); send(DATA_DIR, getFilesDir().getAbsolutePath()); });
            }
            @Override public void onViewDetachedFromWindow(android.view.View v) {}
        });
    }

    @Override protected void onResume() {
        super.onResume();
        if (view.isAttachedToWindow()) sendToday();
    }

    @Override protected void onPause() {
        send(LEAVING, "");
        super.onPause();
    }

    @Override protected void onDestroy() {
        if (shown == this) shown = null;
        super.onDestroy();
    }

    @Override public void onConfigurationChanged(Configuration c) {
        super.onConfigurationChanged(c);
        sendDark(c);
    }

    private void sendToday() {
        send(ZONE, String.valueOf(java.time.ZonedDateTime.now().getOffset().getTotalSeconds() / 60));
        send(TODAY, LocalDate.now().toString());
    }

    private void sendDark(Configuration c) {
        send(DARK, night(c) ? "1" : "0");
    }

    private static boolean night(Configuration c) {
        return (c.uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
    }

    private void send(int code, String text) { view.postEvent(code, text.getBytes(StandardCharsets.UTF_8)); }

    /** Called from bridge.c as the view opens, before any event can reach it. */
    static boolean night() { return dark; }

    /** Called from bridge.c on the app's own thread. */
    static void ask(int what, long tag, byte[] raw) {
        String text = new String(raw, StandardCharsets.UTF_8);
        if (what == ASK_LOG) { Log.w(TAG, text); return; }
        MainActivity a = shown;
        if (a == null) return;
        if (what == ASK_PICTURE || what == ASK_WHOLE) work.execute(() -> a.picture((int) tag, text, what == ASK_WHOLE));
        else a.runOnUiThread(() -> {
            if (what == ASK_BARS) a.view.setDarkStatusBarIcons(tag == 0);
            else if (what == ASK_LATER) a.view.postDelayed(() -> a.send(LATER, ""), 200);
            else if (what == ASK_IDLE) { a.view.removeCallbacks(a.idle); a.view.postDelayed(a.idle, 1500); }
            else if (what == ASK_OPEN) a.open(text);
            else if (what == ASK_LINK) a.browse(text);
            else a.pick(what, tag);
        });
    }

    private void pick(int what, long tag) {
        pickTag = tag;
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
        try { startActivityForResult(i, what); }
        catch (ActivityNotFoundException e) { answer(tag, "", "", "This phone has no file picker."); }
    }

    @Override protected void onActivityResult(int what, int result, Intent data) {
        long tag = pickTag;
        Uri uri = result == RESULT_OK && data != null ? data.getData() : null;
        if (uri == null) { answer(tag, "", "", ""); return; }
        work.execute(() -> copy(what, tag, uri));
    }

    /** Copies a picked file into the cache, because the picker's own link does not last. */
    private void copy(int what, long tag, Uri uri) {
        File dir = new File(getCacheDir(), "picked");
        File[] old = dir.listFiles();
        if (old != null) for (File f : old) f.delete();
        dir.mkdirs();
        String name = nameOf(uri);
        File to = new File(dir, what == ASK_JOURNAL && name.endsWith(".db") ? "journal.db" : "picked");
        try (InputStream in = getContentResolver().openInputStream(uri); OutputStream out = new FileOutputStream(to)) {
            if (in == null) throw new IOException("no data");
            byte[] part = new byte[1 << 16];
            long total = 0;
            for (int n; (n = in.read(part)) > 0; ) {
                total += n;
                if (what == ASK_FILE && total > FILE_MAX) { to.delete(); answer(tag, "", "", "That file is over the 25 MB limit."); return; }
                out.write(part, 0, n);
            }
        } catch (IOException | SecurityException e) {
            Log.w(TAG, "could not copy a picked file: " + e.getClass().getSimpleName());
            to.delete();
            answer(tag, "", "", "That file could not be read.");
            return;
        }
        answer(tag, to.getAbsolutePath(), name, "");
    }

    private String nameOf(Uri uri) {
        try (Cursor c = getContentResolver().query(uri, new String[] {OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst() && c.getString(0) != null) return c.getString(0);
        } catch (RuntimeException e) { Log.w(TAG, "a picked file has no name: " + e.getClass().getSimpleName()); }
        return "file";
    }

    private void answer(long tag, String path, String name, String why) {
        send(PICKED, tag + "\n" + path + "\n" + name.replace('\n', ' ') + "\n" + why);
    }

    private void open(String path) {
        try {
            Uri uri = Files.uri(this, new File(path));
            startActivity(new Intent(Intent.ACTION_VIEW).setDataAndType(uri, getContentResolver().getType(uri)).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION));
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, "No app on this phone opens that kind of file.", Toast.LENGTH_LONG).show();
        } catch (IOException e) {
            Toast.makeText(this, "That file cannot be opened.", Toast.LENGTH_LONG).show();
        }
    }

    /** The renderer draws pictures with square corners, so they are cut here. */
    private static Bitmap rounded(Bitmap b, float share) {
        Bitmap out = Bitmap.createBitmap(b.getWidth(), b.getHeight(), Bitmap.Config.ARGB_8888);
        android.graphics.Paint p = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
        p.setShader(new android.graphics.BitmapShader(b, android.graphics.Shader.TileMode.CLAMP, android.graphics.Shader.TileMode.CLAMP));
        float r = b.getWidth() * share;
        new android.graphics.Canvas(out).drawRoundRect(0, 0, b.getWidth(), b.getHeight(), r, r, p);
        b.recycle();
        return out;
    }

    /** Hands a web page to the phone's browser; this app itself never goes online. */
    private void browse(String url) {
        try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE)); }
        catch (ActivityNotFoundException e) { Toast.makeText(this, "This phone has no browser.", Toast.LENGTH_LONG).show(); }
    }

    /** Sends an RGBA copy after its slot number, width and height: whole, or a small square cut from the middle. */
    private void picture(int slot, String path, boolean whole) {
        try {
            Bitmap b = ImageDecoder.decodeBitmap(path.isEmpty() ? ImageDecoder.createSource(getAssets(), "tribute.jpg") : ImageDecoder.createSource(new File(path)), (d, info, source) -> {
                int w = info.getSize().getWidth(), h = info.getSize().getHeight(), side = Math.min(w, h);
                d.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
                if (whole) {
                    float fit = Math.min(1f, (float) WHOLE_SIDE / Math.max(w, h));
                    d.setTargetSize(Math.max(1, (int) (w * fit)), Math.max(1, (int) (h * fit)));
                    return;
                }
                int tw = Math.max(PICTURE_SIDE, Math.round((float) w * PICTURE_SIDE / side)), th = Math.max(PICTURE_SIDE, Math.round((float) h * PICTURE_SIDE / side));
                d.setTargetSize(tw, th);
                int x = (tw - PICTURE_SIDE) / 2, y = (th - PICTURE_SIDE) / 2;
                d.setCrop(new android.graphics.Rect(x, y, x + PICTURE_SIDE, y + PICTURE_SIDE));
            });
            if (!whole) b = rounded(b, (slot & 0x10000000) != 0 ? 0.5f : (slot & 0x20000000) != 0 ? 0.176f : 0.075f);
            int w = b.getWidth(), h = b.getHeight();
            int[] argb = new int[w * h];
            b.getPixels(argb, 0, w, 0, 0, w, h);
            b.recycle();
            ByteBuffer out = ByteBuffer.allocate(12 + argb.length * 4).putInt(slot).putInt(w).putInt(h);
            for (int p : argb) out.putInt(p << 8 | p >>> 24);
            view.postEvent(PICTURE, out.array());
        } catch (IOException | RuntimeException e) {
            // A picture this phone cannot decode simply has no preview.
            Log.w(TAG, "no preview for a picture: " + e.getClass().getSimpleName());
        }
    }
}
