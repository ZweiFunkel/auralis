package de.novexlabs.auralis;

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
import android.os.Build;
import android.os.Handler;
import android.os.Looper;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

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

    @PluginMethod
    public void stopNowPlaying(PluginCall call) {
        getContext().stopService(new Intent(getContext(), PlaybackService.class));
        call.resolve();
    }
}
