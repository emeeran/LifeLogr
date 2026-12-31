package com.lifelogr.blood;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import android.webkit.MimeTypeMap;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;

/** Lends one attached file at a time, read-only, to the app the person opens it with. */
public final class Files extends ContentProvider {
    static Uri uri(Context c, File file) throws IOException {
        String root = media(c).getCanonicalPath() + "/", path = file.getCanonicalPath();
        if (!path.startsWith(root)) throw new IOException("outside the media folder");
        return new Uri.Builder().scheme("content").authority("com.lifelogr.blood.files").path(path.substring(root.length())).build();
    }

    private static File media(Context c) { return new File(c.getFilesDir(), "media"); }

    private File file(Uri uri) throws FileNotFoundException {
        try {
            String root = media(getContext()).getCanonicalPath() + "/";
            File f = new File(root, String.valueOf(uri.getPath())).getCanonicalFile();
            if (f.getPath().startsWith(root) && f.isFile()) return f;
        } catch (IOException ignored) { }
        throw new FileNotFoundException();
    }

    @Override public boolean onCreate() { return true; }

    @Override public String getType(Uri uri) {
        String path = String.valueOf(uri.getPath());
        String type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(path.substring(path.lastIndexOf('.') + 1));
        return type == null ? "application/octet-stream" : type;
    }

    @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        if (!"r".equals(mode)) throw new FileNotFoundException("read only");
        return ParcelFileDescriptor.open(file(uri), ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override public Cursor query(Uri uri, String[] columns, String where, String[] args, String order) {
        MatrixCursor out = new MatrixCursor(new String[] {OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE});
        try { File f = file(uri); out.addRow(new Object[] {f.getName(), f.length()}); } catch (FileNotFoundException ignored) { }
        return out;
    }

    @Override public Uri insert(Uri uri, ContentValues values) { return null; }
    @Override public int delete(Uri uri, String where, String[] args) { return 0; }
    @Override public int update(Uri uri, ContentValues values, String where, String[] args) { return 0; }
}
