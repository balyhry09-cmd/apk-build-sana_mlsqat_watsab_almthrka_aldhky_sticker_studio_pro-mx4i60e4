package com.apkpro.sana_mlsqat_watsab_almthrka_aldhky_sticker_studio_pro;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.text.TextUtils;
import android.util.Base64;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.util.ArrayList;

@CapacitorPlugin(name = "StickerPack")
public class StickerPackPlugin extends Plugin {
    public static final String ACTION_ENABLE_STICKER_PACK = "com.whatsapp.intent.action.ENABLE_STICKER_PACK";
    public static final String EXTRA_STICKER_PACK_ID = "sticker_pack_id";
    public static final String EXTRA_STICKER_PACK_AUTHORITY = "sticker_pack_authority";
    public static final String EXTRA_STICKER_PACK_NAME = "sticker_pack_name";

    private static final String WHATSAPP_PACKAGE = "com.whatsapp";
    private static final String WHATSAPP_BUSINESS_PACKAGE = "com.whatsapp.w4b";
    private static final String TELEGRAM_PACKAGE = "org.telegram.messenger";
    private static final String TELEGRAM_X_PACKAGE = "org.thunderdog.challegram";

    private boolean isPackageInstalled(String pkgName) {
        try {
            getContext().getPackageManager().getPackageInfo(pkgName, 0);
            return true;
        } catch (PackageManager.NameNotFoundException e) {
            return false;
        }
    }

    private String sanitizeId(String raw) {
        String cleaned = (raw == null ? "" : raw).replaceAll("[^a-zA-Z0-9._-]", "_");
        if (TextUtils.isEmpty(cleaned)) {
            cleaned = "pack_" + System.currentTimeMillis();
        }
        return cleaned;
    }

    private boolean isBase64Source(String trimmed) {
        return trimmed.startsWith("data:")
                || (!trimmed.startsWith("/")
                && !trimmed.startsWith("file://")
                && !trimmed.startsWith("content://")
                && trimmed.length() > 64);
    }

    private void copyStreamToFile(InputStream in, File dst) throws Exception {
        File parent = dst.getParentFile();
        if (parent != null && !parent.exists()) parent.mkdirs();
        try (FileOutputStream out = new FileOutputStream(dst)) {
            byte[] buf = new byte[8192];
            int len;
            while ((len = in.read(buf)) > 0) {
                out.write(buf, 0, len);
            }
        }
    }

    private void writeSourceToFile(String source, File dst) throws Exception {
        if (TextUtils.isEmpty(source)) {
            throw new IllegalArgumentException("Empty sticker image source");
        }
        String trimmed = source.trim();
        if (isBase64Source(trimmed)) {
            String cleanBase64 = trimmed.contains(",") ? trimmed.split(",", 2)[1] : trimmed;
            byte[] decoded = Base64.decode(cleanBase64, Base64.DEFAULT);
            File parent = dst.getParentFile();
            if (parent != null && !parent.exists()) parent.mkdirs();
            try (FileOutputStream fos = new FileOutputStream(dst)) {
                fos.write(decoded);
            }
            return;
        }

        if (trimmed.startsWith("content://")) {
            try (InputStream in = getContext().getContentResolver().openInputStream(Uri.parse(trimmed))) {
                if (in == null) throw new IllegalArgumentException("Cannot open content URI: " + trimmed);
                copyStreamToFile(in, dst);
            }
            return;
        }

        String path = trimmed.startsWith("file://") ? Uri.parse(trimmed).getPath() : trimmed;
        File srcFile = new File(path);
        if (!srcFile.exists()) {
            File altFiles = new File(getContext().getFilesDir(), path);
            File altCache = new File(getContext().getCacheDir(), path);
            if (altFiles.exists()) srcFile = altFiles;
            else if (altCache.exists()) srcFile = altCache;
        }
        if (!srcFile.exists()) {
            throw new IllegalArgumentException("Sticker source file not found: " + trimmed);
        }
        if (srcFile.getAbsolutePath().equals(dst.getAbsolutePath())) {
            return;
        }
        try (FileInputStream fis = new FileInputStream(srcFile)) {
            copyStreamToFile(fis, dst);
        }
    }

    private String pickFirstNonEmpty(String... values) {
        if (values == null) return "";
        for (String v : values) {
            if (!TextUtils.isEmpty(v)) return v;
        }
        return "";
    }

    @PluginMethod
    public void checkInstalledApps(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("whatsapp", isPackageInstalled(WHATSAPP_PACKAGE));
        ret.put("whatsappBusiness", isPackageInstalled(WHATSAPP_BUSINESS_PACKAGE));
        ret.put("telegram", isPackageInstalled(TELEGRAM_PACKAGE));
        ret.put("telegramX", isPackageInstalled(TELEGRAM_X_PACKAGE));
        call.resolve(ret);
    }

    @PluginMethod
    public void addToWhatsApp(PluginCall call) {
        try {
            Context ctx = getContext();
            String rawIdentifier = pickFirstNonEmpty(
                    call.getString("identifier"),
                    call.getString("id"),
                    call.getString("packId"),
                    "pack_" + System.currentTimeMillis()
            );
            String identifier = sanitizeId(rawIdentifier);
            String name = pickFirstNonEmpty(
                    call.getString("name"),
                    call.getString("packName"),
                    "My Sticker Pack"
            );
            String publisher = pickFirstNonEmpty(call.getString("publisher"), "Sticker Studio");
            String imageDataVersion = pickFirstNonEmpty(
                    call.getString("imageDataVersion"),
                    String.valueOf(System.currentTimeMillis() / 1000)
            );
            boolean animated = Boolean.TRUE.equals(call.getBoolean("animatedStickerPack", call.getBoolean("animated", false)));
            boolean avoidCache = Boolean.TRUE.equals(call.getBoolean("avoidCache", false));
            String targetPackage = pickFirstNonEmpty(call.getString("targetPackage"), "");

            File packDir = StickerContentProvider.getPackDir(ctx, identifier);

            // Save 96x96 tray icon inside filesDir/stickers/{identifier}/
            String explicitTrayBase64 = pickFirstNonEmpty(
                    call.getString("trayImageBase64"),
                    call.getString("trayDataBase64"),
                    call.getString("trayIconBase64")
            );
            String traySource = !TextUtils.isEmpty(explicitTrayBase64)
                    ? explicitTrayBase64
                    : pickFirstNonEmpty(
                            call.getString("trayImage"),
                            call.getString("trayIcon"),
                            call.getString("trayImageFile"),
                            call.getString("iconPath")
                    );
            String trayFileName = traySource.contains("image/webp") ? "tray.webp" : "tray.png";
            if (!TextUtils.isEmpty(traySource)) {
                if (!TextUtils.isEmpty(explicitTrayBase64) || isBase64Source(traySource.trim())) {
                    StickerContentProvider.saveBase64Asset(ctx, identifier, trayFileName, traySource);
                } else {
                    writeSourceToFile(traySource, new File(packDir, trayFileName));
                }
            }

            // Save 512x512 WebP stickers from dataBase64 into filesDir/stickers/{identifier}/
            JSArray stickersInput = call.getArray("stickers");
            if (stickersInput == null || stickersInput.length() == 0) {
                call.reject("Stickers array is required (minimum 3 WebP stickers for WhatsApp).");
                return;
            }

            JSONArray stickersMeta = new JSONArray();
            for (int i = 0; i < stickersInput.length(); i++) {
                Object rawItem = stickersInput.get(i);
                String src;
                boolean isExplicitBase64 = false;
                String fileName = "sticker_" + (i + 1) + ".webp";
                JSONArray emojis = new JSONArray();

                if (rawItem instanceof JSONObject) {
                    JSONObject obj = (JSONObject) rawItem;
                    String explicitBase64 = pickFirstNonEmpty(
                            obj.optString("dataBase64", ""),
                            obj.optString("base64", ""),
                            obj.optString("imageBase64", ""),
                            obj.optString("webpBase64", "")
                    );
                    if (!TextUtils.isEmpty(explicitBase64)) {
                        src = explicitBase64;
                        isExplicitBase64 = true;
                    } else {
                        src = pickFirstNonEmpty(
                                obj.optString("data", ""),
                                obj.optString("path", ""),
                                obj.optString("uri", ""),
                                obj.optString("imageFile", "")
                        );
                    }
                    String explicitName = pickFirstNonEmpty(
                            obj.optString("fileName", ""),
                            obj.optString("image_file", ""),
                            obj.optString("imageFile", "")
                    );
                    if (!TextUtils.isEmpty(explicitName) && !explicitName.startsWith("data:") && explicitName.length() < 120) {
                        fileName = explicitName.replaceAll("[^a-zA-Z0-9._-]", "_");
                    }
                    JSONArray eArr = obj.optJSONArray("emojis");
                    if (eArr != null && eArr.length() > 0) {
                        emojis = eArr;
                    } else {
                        String eStr = obj.optString("emoji", "😀");
                        emojis.put(eStr);
                    }
                } else {
                    src = String.valueOf(rawItem);
                    emojis.put("😀");
                }

                if (!fileName.toLowerCase().endsWith(".webp")) {
                    fileName = fileName + ".webp";
                }
                if (isExplicitBase64 || isBase64Source(src.trim())) {
                    StickerContentProvider.saveBase64Asset(ctx, identifier, fileName, src);
                } else {
                    writeSourceToFile(src, new File(packDir, fileName));
                }

                // Fallback tray icon from first sticker if no dedicated tray icon was passed
                if (i == 0 && TextUtils.isEmpty(traySource)) {
                    trayFileName = fileName;
                }

                JSONObject stEntry = new JSONObject();
                stEntry.put("image_file", fileName);
                stEntry.put("imageFile", fileName);
                stEntry.put("emojis", emojis);
                stickersMeta.put(stEntry);
            }

            // Persist pack metadata into filesDir/stickers/contents.json for StickerContentProvider
            JSONObject packMeta = new JSONObject();
            packMeta.put("identifier", identifier);
            packMeta.put("name", name);
            packMeta.put("publisher", publisher);
            packMeta.put("tray_image_file", trayFileName);
            packMeta.put("trayImageFile", trayFileName);
            packMeta.put("image_data_version", imageDataVersion);
            packMeta.put("imageDataVersion", imageDataVersion);
            packMeta.put("avoid_cache", avoidCache);
            packMeta.put("avoidCache", avoidCache);
            packMeta.put("animated_sticker_pack", animated);
            packMeta.put("animatedStickerPack", animated);
            packMeta.put("stickers", stickersMeta);
            StickerContentProvider.savePackMetadata(ctx, packMeta);

            String authority = ctx.getPackageName() + ".stickercontentprovider";
            Intent intent = new Intent("com.whatsapp.intent.action.ENABLE_STICKER_PACK");
            intent.putExtra(EXTRA_STICKER_PACK_ID, identifier);
            intent.putExtra(EXTRA_STICKER_PACK_AUTHORITY, authority);
            intent.putExtra(EXTRA_STICKER_PACK_NAME, name);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);

            boolean hasWa = isPackageInstalled(WHATSAPP_PACKAGE);
            boolean hasWaBiz = isPackageInstalled(WHATSAPP_BUSINESS_PACKAGE);

            if (!TextUtils.isEmpty(targetPackage) && isPackageInstalled(targetPackage)) {
                intent.setPackage(targetPackage);
            } else if (hasWa && !hasWaBiz) {
                intent.setPackage(WHATSAPP_PACKAGE);
            } else if (!hasWa && hasWaBiz) {
                intent.setPackage(WHATSAPP_BUSINESS_PACKAGE);
            } else if (!hasWa && !hasWaBiz) {
                call.reject("تطبيق واتساب غير مثبّت على هذا الجهاز.");
                return;
            }

            getActivity().runOnUiThread(() -> {
                try {
                    if (!TextUtils.isEmpty(intent.getPackage())) {
                        getActivity().startActivity(intent);
                    } else {
                        Intent chooser = Intent.createChooser(intent, "إضافة حزمة الملصقات إلى واتساب");
                        chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        getActivity().startActivity(chooser);
                    }
                    JSObject ret = new JSObject();
                    ret.put("success", true);
                    ret.put("identifier", identifier);
                    ret.put("authority", authority);
                    ret.put("stickerCount", stickersMeta.length());
                    call.resolve(ret);
                } catch (Exception ex) {
                    call.reject("تعذر فتح نافذة ملصقات واتساب: " + ex.getMessage());
                }
            });
        } catch (Exception e) {
            call.reject("فشل تجهيز حزمة ملصقات واتساب: " + e.getMessage());
        }
    }

    @PluginMethod
    public void addToTelegram(PluginCall call) {
        try {
            Context ctx = getContext();
            String identifier = sanitizeId(pickFirstNonEmpty(
                    call.getString("identifier"),
                    call.getString("id"),
                    "tg_" + System.currentTimeMillis()
            ));
            boolean animated = Boolean.TRUE.equals(call.getBoolean("animated", call.getBoolean("animatedStickerPack", false)));
            String targetPackage = pickFirstNonEmpty(call.getString("targetPackage"), "");

            JSArray stickersInput = call.getArray("stickers");
            if (stickersInput == null || stickersInput.length() == 0) {
                call.reject("Stickers array is required for Telegram import.");
                return;
            }

            File tgDir = new File(new File(ctx.getCacheDir(), "telegram_stickers"), identifier);
            if (!tgDir.exists()) tgDir.mkdirs();

            ArrayList<Uri> uris = new ArrayList<>();
            ArrayList<String> emojis = new ArrayList<>();
            String fileProviderAuthority = ctx.getPackageName() + ".fileprovider";

            for (int i = 0; i < stickersInput.length(); i++) {
                Object rawItem = stickersInput.get(i);
                String src;
                String ext = animated ? ".webm" : ".webp";
                String emoji = "😀";

                if (rawItem instanceof JSONObject) {
                    JSONObject obj = (JSONObject) rawItem;
                    src = pickFirstNonEmpty(
                            obj.optString("dataBase64", ""),
                            obj.optString("base64", ""),
                            obj.optString("data", ""),
                            obj.optString("imageBase64", ""),
                            obj.optString("webpBase64", ""),
                            obj.optString("path", ""),
                            obj.optString("uri", ""),
                            obj.optString("imageFile", "")
                    );
                    if (src.contains("image/png")) ext = ".png";
                    else if (src.contains("video/webm")) ext = ".webm";
                    JSONArray eArr = obj.optJSONArray("emojis");
                    if (eArr != null && eArr.length() > 0) {
                        emoji = eArr.optString(0, "😀");
                    } else if (!TextUtils.isEmpty(obj.optString("emoji", ""))) {
                        emoji = obj.optString("emoji", "😀");
                    }
                } else {
                    src = String.valueOf(rawItem);
                }

                File outFile = new File(tgDir, "sticker_" + (i + 1) + ext);
                writeSourceToFile(src, outFile);
                Uri contentUri = FileProvider.getUriForFile(ctx, fileProviderAuthority, outFile);
                uris.add(contentUri);
                emojis.add(emoji);
            }

            boolean hasTg = isPackageInstalled(TELEGRAM_PACKAGE);
            boolean hasTgX = isPackageInstalled(TELEGRAM_X_PACKAGE);
            if (!hasTg && !hasTgX) {
                call.reject("تطبيق تليجرام غير مثبّت على هذا الجهاز.");
                return;
            }

            String resolvedPkg = !TextUtils.isEmpty(targetPackage) && isPackageInstalled(targetPackage)
                    ? targetPackage
                    : (hasTg ? TELEGRAM_PACKAGE : TELEGRAM_X_PACKAGE);

            for (Uri u : uris) {
                if (hasTg) ctx.grantUriPermission(TELEGRAM_PACKAGE, u, Intent.FLAG_GRANT_READ_URI_PERMISSION);
                if (hasTgX) ctx.grantUriPermission(TELEGRAM_X_PACKAGE, u, Intent.FLAG_GRANT_READ_URI_PERMISSION);
            }

            Intent intent = new Intent("org.telegram.messenger.CREATE_STICKER_PACK");
            intent.putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris);
            intent.putExtra("IMPORTER", ctx.getPackageName());
            intent.putStringArrayListExtra("EMOJIS", emojis);
            intent.setType(animated ? "video/webm" : "image/*");
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            intent.setPackage(resolvedPkg);

            getActivity().runOnUiThread(() -> {
                try {
                    getActivity().startActivity(intent);
                    JSObject ret = new JSObject();
                    ret.put("success", true);
                    ret.put("identifier", identifier);
                    ret.put("stickerCount", uris.size());
                    ret.put("targetPackage", resolvedPkg);
                    call.resolve(ret);
                } catch (Exception ex) {
                    call.reject("تعذر فتح تليجرام لاستيراد الملصقات: " + ex.getMessage());
                }
            });
        } catch (Exception e) {
            call.reject("فشل تصدير حزمة الملصقات إلى تليجرام: " + e.getMessage());
        }
    }
}
