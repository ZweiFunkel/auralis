package de.novexlabs.auralis;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.IBinder;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/** Keeps the app alive while music plays and shows the lock-screen / notification player. */
public class PlaybackService extends Service {
    interface Listener { void onAction(String action); }
    static volatile Listener listener;

    private static final String CHANNEL = "playback";
    private MediaSession session;
    private String title = "", artist = "", art = "";
    private boolean playing;
    private double duration, position;
    private volatile Bitmap cover;

    @Override
    public void onCreate() {
        super.onCreate();
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "Wiedergabe", NotificationManager.IMPORTANCE_LOW);
            ch.setShowBadge(false);
            getSystemService(NotificationManager.class).createNotificationChannel(ch);
        }
        session = new MediaSession(this, "Auralis");
        session.setCallback(new MediaSession.Callback() {
            @Override public void onPlay() { send("play"); }
            @Override public void onPause() { send("pause"); }
            @Override public void onSkipToNext() { send("next"); }
            @Override public void onSkipToPrevious() { send("prev"); }
            @Override public void onSeekTo(long pos) { send("seek:" + (pos / 1000.0)); }
        });
        session.setActive(true);
    }

    private static void send(String a) { Listener l = listener; if (l != null) l.onAction(a); }

    @Override
    public int onStartCommand(Intent in, int flags, int startId) {
        String a = in == null ? null : in.getAction();
        if (a != null && a.startsWith("act:")) { send(a.substring(4)); return START_NOT_STICKY; }
        if (in != null && "update".equals(a)) {
            title = in.getStringExtra("title");
            artist = in.getStringExtra("artist");
            playing = in.getBooleanExtra("playing", false);
            duration = in.getDoubleExtra("duration", 0);
            position = in.getDoubleExtra("position", 0);
            String newArt = in.getStringExtra("art");
            if (newArt != null && !newArt.equals(art)) { art = newArt; cover = null; fetchCover(newArt); }
        }
        render();
        return START_NOT_STICKY;
    }

    private void fetchCover(final String url) {
        if (url.isEmpty()) return;
        new Thread(() -> {
            try {
                HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
                c.setConnectTimeout(8000);
                c.setReadTimeout(8000);
                try (InputStream is = c.getInputStream()) {
                    Bitmap b = BitmapFactory.decodeStream(is);
                    if (b != null && url.equals(art)) { cover = b; render(); }
                }
            } catch (Exception ignored) { /* no cover, text only */ }
        }).start();
    }

    private PendingIntent act(String a, int code) {
        Intent i = new Intent(this, PlaybackService.class).setAction("act:" + a);
        return PendingIntent.getService(this, code, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private synchronized void render() {
        Bitmap cv = cover;
        MediaMetadata.Builder md = new MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE, title)
            .putString(MediaMetadata.METADATA_KEY_ARTIST, artist)
            .putLong(MediaMetadata.METADATA_KEY_DURATION, (long) (duration * 1000));
        if (cv != null) md.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, cv);
        session.setMetadata(md.build());
        long actions = PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE
            | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS | PlaybackState.ACTION_SEEK_TO;
        session.setPlaybackState(new PlaybackState.Builder().setActions(actions)
            .setState(playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED, (long) (position * 1000), playing ? 1f : 0f).build());

        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        Notification.Builder nb = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        nb.setSmallIcon(android.R.drawable.ic_media_play)
            .setContentTitle(title).setContentText(artist)
            .setContentIntent(PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE))
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setOngoing(playing)
            .addAction(new Notification.Action.Builder(android.R.drawable.ic_media_previous, "Zurück", act("prev", 1)).build())
            .addAction(new Notification.Action.Builder(playing ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play, playing ? "Pause" : "Play", act(playing ? "pause" : "play", 2)).build())
            .addAction(new Notification.Action.Builder(android.R.drawable.ic_media_next, "Weiter", act("next", 3)).build())
            .setStyle(new Notification.MediaStyle().setMediaSession(session.getSessionToken()).setShowActionsInCompactView(0, 1, 2));
        if (cv != null) nb.setLargeIcon(cv);
        Notification n = nb.build();
        if (Build.VERSION.SDK_INT >= 29) startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        else startForeground(1, n);
        if (!playing) stopForeground(Service.STOP_FOREGROUND_DETACH); // paused: notification stays, the system may end the service
    }

    // app swiped away: nothing plays any more, so the Discord status must not keep showing the last song
    @Override
    public void onTaskRemoved(Intent rootIntent) {
        if (DiscordPresence.ready) DiscordPresence.nClear();
        new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(this::stopSelf, 800);
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        if (session != null) { session.setActive(false); session.release(); }
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent i) { return null; }
}
