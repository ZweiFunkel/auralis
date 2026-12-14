package de.novexlabs.auralis;

import java.util.LinkedHashMap;
import com.getcapacitor.JSArray;
import android.media.MediaRouter2;
import android.media.AudioAttributes;
import android.Manifest;
import android.annotation.SuppressLint;
import android.app.UiModeManager;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothClass;
import android.bluetooth.BluetoothDevice;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.media.AudioDeviceCallback;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;

/** Bridge for the web app: which device the sound goes to (car / Bluetooth), and the lock-screen player. */
@CapacitorPlugin(
    name = "Auralis",
    permissions = {
        @Permission(strings = { Manifest.permission.BLUETOOTH_CONNECT }, alias = "bt"),
        @Permission(strings = { Manifest.permission.POST_NOTIFICATIONS }, alias = "notif")
    }
)
public class AuralisPlugin extends Plugin {
    private AudioManager audio;
    private final Handler ui = new Handler(Looper.getMainLooper());

    private final AudioDeviceCallback deviceCallback = new AudioDeviceCallback() {
        @Override public void onAudioDevicesAdded(AudioDeviceInfo[] d) { push(); }
        @Override public void onAudioDevicesRemoved(AudioDeviceInfo[] d) { push(); }
    };

    @Override
    public void load() {
        audio = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
        audio.registerAudioDeviceCallback(deviceCallback, ui);
        PlaybackService.listener = action -> {
            JSObject o = new JSObject();
            o.put("action", action);
            notifyListeners("media", o);
        };
    }

    @Override
    protected void handleOnDestroy() {
        if (audio != null) audio.unregisterAudioDeviceCallback(deviceCallback);
        PlaybackService.listener = null;
    }

    private void push() { notifyListeners("output", output()); }

    private boolean has(String perm) {
        return Build.VERSION.SDK_INT < 31 || getContext().checkSelfPermission(perm) == PackageManager.PERMISSION_GRANTED;
    }

    private static boolean isBt(int t) {
        return t == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP || t == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || (Build.VERSION.SDK_INT >= 31 && t == AudioDeviceInfo.TYPE_BLE_HEADSET);
    }

    @SuppressLint("MissingPermission")
    private JSObject output() {
        JSObject o = new JSObject();
        o.put("name", "");
        o.put("type", "speaker");
        o.put("car", false);
        UiModeManager um = (UiModeManager) getContext().getSystemService(Context.UI_MODE_SERVICE);
        boolean carUi = um != null && um.getCurrentModeType() == Configuration.UI_MODE_TYPE_CAR;
        AudioDeviceInfo pick = null;
        for (AudioDeviceInfo d : audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
            int t = d.getType();
            if (isBt(t)) { pick = d; break; }
            if (pick == null && (t == AudioDeviceInfo.TYPE_WIRED_HEADPHONES || t == AudioDeviceInfo.TYPE_WIRED_HEADSET || t == AudioDeviceInfo.TYPE_USB_HEADSET)) pick = d;
        }
        if (pick != null) {
            boolean bt = isBt(pick.getType());
            o.put("type", bt ? "bluetooth" : "wired");
            CharSequence n = pick.getProductName();
            boolean car = carUi;
            if (bt && has(Manifest.permission.BLUETOOTH_CONNECT)) {
                try {
                    BluetoothAdapter ad = BluetoothAdapter.getDefaultAdapter();
                    String addr = Build.VERSION.SDK_INT >= 28 ? pick.getAddress() : "";
                    if (ad != null && addr != null && !addr.isEmpty()) {
                        for (BluetoothDevice b : ad.getBondedDevices()) {
                            if (addr.equalsIgnoreCase(b.getAddress())) {
                                if (b.getName() != null) n = b.getName();
                                BluetoothClass c = b.getBluetoothClass();
                                if (c != null && c.getDeviceClass() == BluetoothClass.Device.AUDIO_VIDEO_CAR_AUDIO) car = true;
                            }
                        }
                    }
                } catch (SecurityException ignored) { /* permission taken away meanwhile */ }
            }
            o.put("name", n == null ? "" : n.toString());
            o.put("car", car);
        } else if (carUi) {
            o.put("car", true);
        }
        return o;
    }

    @PluginMethod
    public void getOutput(PluginCall call) { call.resolve(output()); }

    /** every speaker / headphone the phone can play on right now; "active" = where music goes */
    @SuppressLint("MissingPermission")
    @PluginMethod
    public void getOutputs(PluginCall call) {
        LinkedHashMap<String, JSObject> found = new LinkedHashMap<>();
        for (AudioDeviceInfo d : audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
            int t = d.getType();
            String type = t == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER ? "speaker"
                : isBt(t) && t != AudioDeviceInfo.TYPE_BLUETOOTH_SCO ? "bluetooth"
                : t == AudioDeviceInfo.TYPE_WIRED_HEADPHONES || t == AudioDeviceInfo.TYPE_WIRED_HEADSET || t == AudioDeviceInfo.TYPE_USB_HEADSET ? "wired"
                : t == AudioDeviceInfo.TYPE_HDMI || t == AudioDeviceInfo.TYPE_USB_DEVICE || t == AudioDeviceInfo.TYPE_DOCK ? "other" : null;
            if (type == null) continue;
            CharSequence n = d.getProductName();
            String name = type.equals("speaker") || n == null ? "" : n.toString();
            JSObject o = new JSObject();
            o.put("type_id", t);
            o.put("type", type);
            o.put("name", name);
            o.put("active", false);
            found.put(type + "|" + name, o);
        }
        ArrayList<JSObject> list = new ArrayList<>(found.values());
        JSObject on = null;
        if (Build.VERSION.SDK_INT >= 33) {
            AudioAttributes music = new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).build();
            for (AudioDeviceInfo route : audio.getAudioDevicesForAttributes(music)) {
                for (JSObject o : list) if (on == null && o.getInteger("type_id") == route.getType()) on = o;
            }
        }
        // older phones do not say: Android itself prefers Bluetooth, then a cable, then the speaker
        if (on == null) for (String want : new String[] { "bluetooth", "wired", "other", "speaker" }) {
            for (JSObject o : list) if (on == null && want.equals(o.getString("type"))) on = o;
        }
        if (on != null) on.put("active", true);
        JSArray a = new JSArray();
        for (JSObject o : list) a.put(o);
        JSObject r = new JSObject();
        r.put("devices", a);
        call.resolve(r);
    }

    /** Android only lets the user move the sound: open its own output chooser */
    @PluginMethod
    public void openOutputPicker(PluginCall call) {
        try {
            if (Build.VERSION.SDK_INT >= 34 && MediaRouter2.getInstance(getContext()).showSystemOutputSwitcher()) { call.resolve(); return; }
            if (Build.VERSION.SDK_INT >= 31) {
                Intent i = new Intent("com.android.systemui.action.LAUNCH_MEDIA_OUTPUT_DIALOG").setPackage("com.android.systemui");
                i.putExtra("package_name", getContext().getPackageName());
                getContext().sendBroadcast(i);
            } else if (Build.VERSION.SDK_INT == 30) {
                Intent i = new Intent("com.android.settings.panel.action.MEDIA_OUTPUT");
                i.putExtra("com.android.settings.panel.extra.PACKAGE_NAME", getContext().getPackageName());
                getActivity().startActivity(i);
            } else {
                getActivity().startActivity(new Intent(Settings.ACTION_BLUETOOTH_SETTINGS));
            }
            call.resolve();
        } catch (Exception e) {
            try { getActivity().startActivity(new Intent(Settings.ACTION_BLUETOOTH_SETTINGS)); call.resolve(); }
            catch (Exception none) { call.reject("picker"); }
        }
    }

    /** asks for the Bluetooth name (needed to read it) and for notifications (lock-screen player) */
    @PluginMethod
    public void init(PluginCall call) {
        ArrayList<String> need = new ArrayList<>();
        if (Build.VERSION.SDK_INT >= 31 && getPermissionState("bt") != PermissionState.GRANTED) need.add("bt");
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notif") != PermissionState.GRANTED) need.add("notif");
        if (need.isEmpty()) { call.resolve(output()); return; }
        requestPermissionForAliases(need.toArray(new String[0]), call, "afterInit");
    }

    @PermissionCallback
    private void afterInit(PluginCall call) { call.resolve(output()); push(); }

    @PluginMethod
    public void setNowPlaying(PluginCall call) {
        Intent i = new Intent(getContext(), PlaybackService.class);
        i.setAction("update");
        i.putExtra("title", call.getString("title", ""));
        i.putExtra("artist", call.getString("artist", ""));
        i.putExtra("art", call.getString("art", ""));
        i.putExtra("playing", Boolean.TRUE.equals(call.getBoolean("playing", false)));
        i.putExtra("duration", call.getDouble("duration", 0d));
        i.putExtra("position", call.getDouble("position", 0d));
        try {
            if (Build.VERSION.SDK_INT >= 26) getContext().startForegroundService(i); else getContext().startService(i);
        } catch (Exception e) { /* the system refused a service start; the audio keeps going */ }
        call.resolve();
    }

    /** Discord status from the phone (needs the Discord app installed and signed in) */
    @PluginMethod
    public void discordSet(PluginCall call) {
        Double app = call.getDouble("appId", 0d);
        String appId = call.getString("appIdText", "");
        try {
            if (!DiscordPresence.init(getActivity(), Long.parseUnsignedLong(appId))) { call.reject("sdk: " + DiscordPresence.initError); return; }
        } catch (Exception e) { call.reject("appid"); return; }
        DiscordPresence.nSet(call.getString("title", ""), call.getString("artist", ""), call.getString("album", ""), call.getString("cover", ""),
            call.getLong("start", 0L), call.getLong("end", 0L), call.getInt("display", 1), call.getString("jam", ""), call.getInt("jamSize", 0));
        call.resolve();
    }

    @PluginMethod
    public void discordClear(PluginCall call) {
        if (DiscordPresence.ready) DiscordPresence.nClear();
        call.resolve();
    }

    @PluginMethod
    public void discordAvailable(PluginCall call) {
        JSObject o = new JSObject();
        o.put("status", DiscordPresence.ready ? DiscordPresence.nStatus() : "");
        o.put("initError", DiscordPresence.initError);
        o.put("app", DiscordPresence.appInstalled());
        call.resolve(o);
    }

    /** which version of the app this is (the web app compares it with the one the server offers) */
    @PluginMethod
    public void appVersion(PluginCall call) {
        JSObject o = new JSObject();
        try {
            o.put("version", getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0).versionName);
            call.resolve(o);
        } catch (PackageManager.NameNotFoundException e) { call.reject("version"); }
    }

    private volatile boolean updating = false;

    /** loads the new app from this server and hands it to Android, which asks before installing */
    @PluginMethod
    public void installUpdate(PluginCall call) {
        Context ctx = getContext();
        if (Build.VERSION.SDK_INT >= 26 && !ctx.getPackageManager().canRequestPackageInstalls()) {
            getActivity().startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + ctx.getPackageName())));
            call.reject("permission");
            return;
        }
        String server = getBridge().getServerUrl();
        if (server == null || !server.startsWith("https://")) { call.reject("server"); return; }
        if (updating) { call.reject("busy"); return; }
        updating = true;
        new Thread(() -> {
            HttpURLConnection c = null;
            try {
                File f = new File(ctx.getCacheDir(), "Auralis-update.apk");
                c = (HttpURLConnection) new URL(server.replaceAll("/+$", "") + "/api/android/download").openConnection();
                c.setConnectTimeout(15000);
                c.setReadTimeout(30000);
                if (c.getResponseCode() != 200) throw new java.io.IOException("HTTP " + c.getResponseCode());
                long want = c.getContentLength(), got = 0;
                try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(f)) {
                    byte[] buf = new byte[65536];
                    for (int n; (n = in.read(buf)) > 0; ) { out.write(buf, 0, n); got += n; }
                }
                if (want > 0 && got != want) throw new java.io.IOException("incomplete");
                // Android itself checks that the file is signed like the installed app
                Intent i = new Intent(Intent.ACTION_VIEW);
                i.setDataAndType(FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", f), "application/vnd.android.package-archive");
                i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(i);
                call.resolve();
            } catch (Exception e) {
                call.reject("download: " + e.getMessage());
            } finally {
                if (c != null) c.disconnect();
                updating = false;
            }
        }).start();
    }

    @PluginMethod
    public void stopNowPlaying(PluginCall call) {
        getContext().stopService(new Intent(getContext(), PlaybackService.class));
        call.resolve();
    }
}
