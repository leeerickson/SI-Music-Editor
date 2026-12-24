package com.streamingidiot.sidance;

/* SI Dance Files on Android: the one folder (Documents/SI Dance Files) where every studio app saves .dance files and
 * looks for them first (DANCE-FORMAT.md, "Where .dance files live"). Android lets an app read files that another app
 * saved there only through a folder the person allows once, so allow() opens the phone's folder picker at that
 * folder; the choice is kept, and list/read/write work in it from then on.
 * The same file is kept in each phone app; change it in one, copy it to all (master copy: project files
 * studio-tools/unify/kit/android). Register it in MainActivity: registerPlugin(SIDanceFolderPlugin.class).
 *
 * JS (si-files.js wraps it): Capacitor.registerPlugin('SIDanceFolder')
 *   status()                         -> { allowed, name }
 *   allow()                          -> { allowed, name }   (the phone's folder picker)
 *   list()                           -> { files: [{ name, uri, folder, size, mtime }] }  .dance files, one level of subfolders
 *   read({ uri, offset, length })    -> { data (base64), size, done }  in parts, so big files don't fill the bridge
 *   write({ name, data, append })    -> { uri }  data is base64; send big files in parts with append: true after the first
 */

import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.DocumentsContract;
import android.util.Base64;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.InputStream;
import java.io.OutputStream;

@CapacitorPlugin(name = "SIDanceFolder")
public class SIDanceFolderPlugin extends Plugin {
    private static final String PREFS = "si-dance-folder", KEY = "tree";
    private static final String FOLDER = "SI Dance Files";

    private SharedPreferences prefs() { return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE); }

    /** The allowed folder, if the permission is still held. */
    private Uri tree() {
        String s = prefs().getString(KEY, null);
        if (s == null) return null;
        Uri u = Uri.parse(s);
        for (android.content.UriPermission p : getContext().getContentResolver().getPersistedUriPermissions())
            if (p.getUri().equals(u) && p.isReadPermission()) return u;
        return null;
    }

    private String nameOf(Uri tree) {
        String id = DocumentsContract.getTreeDocumentId(tree);
        int i = id.lastIndexOf('/'), j = id.lastIndexOf(':');
        return id.substring(Math.max(i, j) + 1);
    }

    @PluginMethod
    public void status(PluginCall call) {
        Uri t = tree();
        JSObject r = new JSObject();
        r.put("allowed", t != null);
        r.put("name", t != null ? nameOf(t) : FOLDER);
        call.resolve(r);
    }

    @PluginMethod
    public void allow(PluginCall call) {
        // Make the folder first where the phone lets an app do that, so the picker can open right in it.
        try { new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOCUMENTS), FOLDER).mkdirs(); } catch (Exception ignored) {}
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
        if (Build.VERSION.SDK_INT >= 26) {
            Uri start = DocumentsContract.buildDocumentUri("com.android.externalstorage.documents", "primary:Documents/" + FOLDER);
            i.putExtra(DocumentsContract.EXTRA_INITIAL_URI, start);
        }
        startActivityForResult(call, i, "allowDone");
    }

    @ActivityCallback
    private void allowDone(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent data = result.getData();
        if (result.getResultCode() != android.app.Activity.RESULT_OK || data == null || data.getData() == null) {
            JSObject r = new JSObject(); r.put("allowed", tree() != null); r.put("canceled", true); call.resolve(r); return;
        }
        Uri u = data.getData();
        try {
            getContext().getContentResolver().takePersistableUriPermission(u, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        } catch (Exception e) { call.reject("The phone didn't keep the permission: " + e.getMessage()); return; }
        prefs().edit().putString(KEY, u.toString()).apply();
        JSObject r = new JSObject(); r.put("allowed", true); r.put("name", nameOf(u)); call.resolve(r);
    }

    private void scan(Uri tree, String docId, String sub, JSArray out) {
        ContentResolver cr = getContext().getContentResolver();
        Uri kids = DocumentsContract.buildChildDocumentsUriUsingTree(tree, docId);
        String[] cols = { DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                DocumentsContract.Document.COLUMN_MIME_TYPE, DocumentsContract.Document.COLUMN_SIZE, DocumentsContract.Document.COLUMN_LAST_MODIFIED };
        try (Cursor c = cr.query(kids, cols, null, null, null)) {
            if (c == null) return;
            while (c.moveToNext() && out.length() < 500) {
                String id = c.getString(0), name = c.getString(1), mime = c.getString(2);
                if (name == null || name.startsWith(".")) continue;
                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) { if (sub == null) scan(tree, id, name, out); continue; }
                if (!name.toLowerCase().endsWith(".dance")) continue;
                JSObject f = new JSObject();
                f.put("name", name.substring(0, name.length() - 6));
                f.put("uri", DocumentsContract.buildDocumentUriUsingTree(tree, id).toString());
                f.put("folder", sub == null ? "" : sub);
                f.put("size", c.isNull(3) ? 0 : c.getLong(3));
                f.put("mtime", c.isNull(4) ? 0 : c.getLong(4));
                out.put(f);
            }
        }
    }

    @PluginMethod
    public void list(PluginCall call) {
        Uri t = tree();
        if (t == null) { call.reject("not allowed", "NOT_ALLOWED"); return; }
        JSArray files = new JSArray();
        try { scan(t, DocumentsContract.getTreeDocumentId(t), null, files); }
        catch (Exception e) { call.reject("The folder couldn't be read: " + e.getMessage()); return; }
        JSObject r = new JSObject(); r.put("files", files); r.put("name", nameOf(t)); call.resolve(r);
    }

    /** Only documents inside the allowed folder can be read. */
    private boolean inside(Uri t, Uri doc) {
        return doc != null && t != null && doc.getAuthority() != null && doc.getAuthority().equals(t.getAuthority())
                && doc.toString().startsWith(t.toString() + "/document/");
    }

    @PluginMethod
    public void read(PluginCall call) {
        Uri t = tree(), doc = Uri.parse(call.getString("uri", ""));
        if (!inside(t, doc)) { call.reject("That file isn't in the SI Dance Files folder."); return; }
        long offset = call.getLong("offset", 0L);
        int length = call.getInt("length", 3 << 20);
        try (InputStream in = getContext().getContentResolver().openInputStream(doc)) {
            if (in == null) throw new Exception("no file");
            long skipped = 0; while (skipped < offset) { long n = in.skip(offset - skipped); if (n <= 0) break; skipped += n; }
            byte[] buf = new byte[length]; int got = 0;
            while (got < length) { int n = in.read(buf, got, length - got); if (n < 0) break; got += n; }
            JSObject r = new JSObject();
            r.put("data", Base64.encodeToString(buf, 0, got, Base64.NO_WRAP));
            r.put("done", got < length);
            call.resolve(r);
        } catch (Exception e) { call.reject("The file couldn't be read: " + e.getMessage()); }
    }

    @PluginMethod
    public void write(PluginCall call) {
        Uri t = tree();
        if (t == null) { call.reject("not allowed", "NOT_ALLOWED"); return; }
        String name = call.getString("name", "dance.dance").replaceAll("[\\\\/:*?\"<>|]+", " ").trim();
        boolean append = call.getBoolean("append", false);
        ContentResolver cr = getContext().getContentResolver();
        try {
            Uri dir = DocumentsContract.buildDocumentUriUsingTree(t, DocumentsContract.getTreeDocumentId(t)), doc = null;
            Uri kids = DocumentsContract.buildChildDocumentsUriUsingTree(t, DocumentsContract.getTreeDocumentId(t));
            try (Cursor c = cr.query(kids, new String[]{ DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME }, null, null, null)) {
                while (c != null && c.moveToNext()) if (name.equals(c.getString(1))) { doc = DocumentsContract.buildDocumentUriUsingTree(t, c.getString(0)); break; }
            }
            if (doc == null) doc = DocumentsContract.createDocument(cr, dir, "application/octet-stream", name);
            if (doc == null) throw new Exception("the file couldn't be made");
            byte[] bytes = Base64.decode(call.getString("data", ""), Base64.DEFAULT);
            try (OutputStream out = cr.openOutputStream(doc, append ? "wa" : "wt")) {
                if (out == null) throw new Exception("the file couldn't be opened");
                out.write(bytes);
            }
            JSObject r = new JSObject(); r.put("uri", doc.toString()); call.resolve(r);
        } catch (Exception e) { call.reject("The file couldn't be saved: " + e.getMessage()); }
    }
}
