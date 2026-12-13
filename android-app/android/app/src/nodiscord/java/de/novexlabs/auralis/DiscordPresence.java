package de.novexlabs.auralis;

import android.app.Activity;

/** Stand-in used when Discord's SDK was not added (see docs/APPS.md). */
public class DiscordPresence {
    static boolean ready = false;
    static String initError = "Discord SDK not included in this build";

    static boolean appInstalled() { return false; }
    static boolean init(Activity activity, long appId) { return false; }
    static void nSet(String title, String artist, String album, String cover, long startSec, long endSec, int display, String jamCode, int jamSize) {}
    static void nClear() {}
    static String nStatus() { return ""; }
}
