package de.novexlabs.auralis;

import android.app.Activity;

/** Loads the Discord Social SDK and the small native bridge (auralis_discord) and starts the SDK once. */
public class DiscordPresence {
    static boolean appInstalled() { return com.discord.socialsdk.NativeCalls.isDiscordAppInstalled(); }
    static boolean ready = false;

    static native void nInit(long appId);
    static native void nSet(String title, String artist, String album, String cover, long startSec, long endSec, int display, String jamCode, int jamSize);
    static native void nClear();
    static native String nStatus();
    static String initError = "";

    static synchronized boolean init(Activity activity, long appId) {
        if (ready) return true;
        try {
            System.loadLibrary("discord_partner_sdk");
            System.loadLibrary("auralis_discord");
            com.discord.socialsdk.DiscordSocialSdkInit.setEngineActivity(activity);
            nInit(appId);
            ready = true;
        } catch (Throwable t) {
            initError = String.valueOf(t);
            return false;
        }
        return true;
    }
}
