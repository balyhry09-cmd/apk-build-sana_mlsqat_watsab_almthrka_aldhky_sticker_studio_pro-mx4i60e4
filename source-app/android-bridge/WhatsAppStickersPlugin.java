package com.stickerstudiopro.app;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Capacitor 6 Native Plugin for launching WhatsApp / WhatsApp Business
 * native "Add / Update Sticker Pack" dialog via ENABLE_STICKER_PACK Intent.
 */
@CapacitorPlugin(name = "WhatsAppStickers")
public class WhatsAppStickersPlugin extends Plugin {
    private static final String EXTRA_STICKER_PACK_ID = "sticker_pack_id";
    private static final String EXTRA_STICKER_PACK_AUTHORITY = "sticker_pack_authority";
    private static final String EXTRA_STICKER_PACK_NAME = "sticker_pack_name";
    private static final String ACTION_ENABLE_STICKER_PACK =
            "com.whatsapp.intent.action.ENABLE_STICKER_PACK";
    private static final String CONSUMER_WHATSAPP_PACKAGE = "com.whatsapp";
    private static final String BUSINESS_WHATSAPP_PACKAGE = "com.whatsapp.w4b";

    @PluginMethod
    public void addStickerPack(PluginCall call) {
        String identifier = call.getString("identifier");
        String packName = call.getString("name");
        String authority = call.getString(
                "authority",
                getContext().getPackageName() + ".stickercontentprovider"
        );
        String targetPackage = call.getString("targetPackage", "both");

        if (identifier == null || identifier.isEmpty() || packName == null || packName.isEmpty()) {
            call.reject("Missing sticker_pack_identifier or sticker_pack_name");
            return;
        }

        Intent intent = new Intent(ACTION_ENABLE_STICKER_PACK);
        intent.putExtra(EXTRA_STICKER_PACK_ID, identifier);
        intent.putExtra(EXTRA_STICKER_PACK_AUTHORITY, authority);
        intent.putExtra(EXTRA_STICKER_PACK_NAME, packName);

        if (CONSUMER_WHATSAPP_PACKAGE.equals(targetPackage)
                || BUSINESS_WHATSAPP_PACKAGE.equals(targetPackage)) {
            intent.setPackage(targetPackage);
        }

        try {
            getActivity().startActivityForResult(intent, 200);
            JSObject result = new JSObject();
            result.put("launched", true);
            result.put("target", targetPackage);
            call.resolve(result);
        } catch (ActivityNotFoundException e) {
            // If specific package wasn't found, fall back to system chooser for WhatsApp / WA Business
            try {
                intent.setPackage(null);
                getActivity().startActivityForResult(
                        Intent.createChooser(intent, "إضافة الحزمة إلى واتساب"),
                        200
                );
                JSObject result = new JSObject();
                result.put("launched", true);
                result.put("target", "chooser");
                call.resolve(result);
            } catch (Exception ex) {
                call.reject("WhatsApp or WhatsApp Business is not installed on this device.", ex);
            }
        }
    }
}
