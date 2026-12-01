package com.stickerstudiopro.app;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.UriMatcher;
import android.content.res.AssetFileDescriptor;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.text.TextUtils;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.nio.charset.StandardCharsets;

/**
 * Official WhatsApp StickerContentProvider serving packs written by Capacitor Filesystem
 * inside `files/sticker_packs/<identifier>/` (`contents.json`, `tray.png`, `01.webp`..`30.webp`).
 */
public class StickerContentProvider extends ContentProvider {
    private static final int METADATA_CODE = 1;
    private static final int METADATA_CODE_FOR_SINGLE_PACK = 2;
    private static final int STICKERS_CODE = 3;
    private static final int STICKERS_ASSET_CODE = 4;
    private static final int STICKER_PACK_TRAY_ICON_CODE = 5;

    private static final UriMatcher MATCHER = new UriMatcher(UriMatcher.NO_MATCH);

    @Override
    public boolean onCreate() {
        String authority = getContext().getPackageName() + ".stickercontentprovider";
        MATCHER.addURI(authority, "metadata", METADATA_CODE);
        MATCHER.addURI(authority, "metadata/*", METADATA_CODE_FOR_SINGLE_PACK);
        MATCHER.addURI(authority, "stickers/*", STICKERS_CODE);
        MATCHER.addURI(authority, "stickers_asset/*/*", STICKERS_ASSET_CODE);
        return true;
    }

    private File getPacksRootDir() {
        return new File(getContext().getFilesDir(), "sticker_packs");
    }

    private JSONObject readContentsJson(@Nullable String identifier) throws Exception {
        File target = identifier != null
                ? new File(new File(getPacksRootDir(), identifier), "contents.json")
                : new File(getPacksRootDir(), "contents.json");
        try (FileInputStream fis = new FileInputStream(target)) {
            byte[] data = new byte[(int) target.length()];
            fis.read(data);
            return new JSONObject(new String(data, StandardCharsets.UTF_8));
        }
    }

    @Nullable
    @Override
    public Cursor query(
            @NonNull Uri uri,
            @Nullable String[] projection,
            @Nullable String selection,
            @Nullable String[] selectionArgs,
            @Nullable String sortOrder
    ) {
        int code = MATCHER.match(uri);
        try {
            if (code == METADATA_CODE || code == METADATA_CODE_FOR_SINGLE_PACK) {
                String packId = code == METADATA_CODE_FOR_SINGLE_PACK ? uri.getLastPathSegment() : null;
                JSONObject json = readContentsJson(packId);
                JSONArray packs = json.getJSONArray("sticker_packs");
                MatrixCursor cursor = new MatrixCursor(new String[]{
                        "sticker_pack_identifier",
                        "sticker_pack_name",
                        "sticker_pack_publisher",
                        "sticker_pack_icon",
                        "android_play_store_link",
                        "ios_app_download_link",
                        "sticker_pack_publisher_email",
                        "sticker_pack_publisher_website",
                        "sticker_pack_privacy_policy_website",
                        "sticker_pack_license_agreement_website",
                        "image_data_version",
                        "whatsapp_will_not_cache_stickers",
                        "animated_sticker_pack"
                });
                for (int i = 0; i < packs.length(); i++) {
                    JSONObject p = packs.getJSONObject(i);
                    cursor.addRow(new Object[]{
                            p.getString("identifier"),
                            p.getString("name"),
                            p.getString("publisher"),
                            p.getString("tray_image_file"),
                            json.optString("android_play_store_link", ""),
                            json.optString("ios_app_store_link", ""),
                            p.optString("publisher_email", ""),
                            p.optString("publisher_website", ""),
                            p.optString("privacy_policy_website", ""),
                            p.optString("license_agreement_website", ""),
                            p.optString("image_data_version", "1"),
                            p.optBoolean("avoid_cache", false) ? 1 : 0,
                            p.optBoolean("animated_sticker_pack", false) ? 1 : 0
                    });
                }
                return cursor;
            } else if (code == STICKERS_CODE) {
                String packId = uri.getLastPathSegment();
                JSONObject json = readContentsJson(packId);
                JSONObject pack = json.getJSONArray("sticker_packs").getJSONObject(0);
                JSONArray stickers = pack.getJSONArray("stickers");
                MatrixCursor cursor = new MatrixCursor(new String[]{
                        "sticker_file_name",
                        "sticker_emoji"
                });
                for (int i = 0; i < stickers.length(); i++) {
                    JSONObject s = stickers.getJSONObject(i);
                    JSONArray emojis = s.optJSONArray("emojis");
                    String joined = emojis != null ? emojis.join(",").replace("\"", "") : "";
                    cursor.addRow(new Object[]{s.getString("image_file"), joined});
                }
                return cursor;
            }
        } catch (Exception ignored) {
        }
        return null;
    }

    @Nullable
    @Override
    public AssetFileDescriptor openAssetFile(@NonNull Uri uri, @NonNull String mode)
            throws FileNotFoundException {
        if (MATCHER.match(uri) != STICKERS_ASSET_CODE) {
            throw new FileNotFoundException("Unsupported URI: " + uri);
        }
        java.util.List<String> segments = uri.getPathSegments();
        if (segments.size() < 3) {
            throw new FileNotFoundException("Invalid sticker asset path");
        }
        String identifier = segments.get(1);
        String filename = segments.get(2);
        if (TextUtils.isEmpty(identifier) || TextUtils.isEmpty(filename)
                || identifier.contains("..") || filename.contains("..")) {
            throw new FileNotFoundException("Invalid path segment");
        }
        File file = new File(new File(getPacksRootDir(), identifier), filename);
        if (!file.exists()) {
            throw new FileNotFoundException("Sticker asset not found: " + file.getAbsolutePath());
        }
        ParcelFileDescriptor pfd = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY);
        return new AssetFileDescriptor(pfd, 0, AssetFileDescriptor.UNKNOWN_LENGTH);
    }

    @Nullable
    @Override
    public String getType(@NonNull Uri uri) {
        String authority = getContext().getPackageName() + ".stickercontentprovider";
        switch (MATCHER.match(uri)) {
            case METADATA_CODE:
                return "vnd.android.cursor.dir/vnd." + authority + ".metadata";
            case METADATA_CODE_FOR_SINGLE_PACK:
                return "vnd.android.cursor.item/vnd." + authority + ".metadata";
            case STICKERS_CODE:
                return "vnd.android.cursor.dir/vnd." + authority + ".stickers";
            case STICKERS_ASSET_CODE:
                return uri.toString().endsWith(".png") ? "image/png" : "image/webp";
            default:
                return null;
        }
    }

    @Nullable
    @Override
    public Uri insert(@NonNull Uri uri, @Nullable ContentValues values) {
        throw new UnsupportedOperationException("Read-only StickerContentProvider");
    }

    @Override
    public int delete(@NonNull Uri uri, @Nullable String selection, @Nullable String[] selectionArgs) {
        throw new UnsupportedOperationException("Read-only StickerContentProvider");
    }

    @Override
    public int update(
            @NonNull Uri uri,
            @Nullable ContentValues values,
            @Nullable String selection,
            @Nullable String[] selectionArgs
    ) {
        throw new UnsupportedOperationException("Read-only StickerContentProvider");
    }
}
