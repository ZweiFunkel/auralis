package de.novexlabs.auralis;

import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(AuralisPlugin.class);
        super.onCreate(savedInstanceState);
        // the phone's back button / gesture goes back inside Auralis; at the first page it only puts the app into the background
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView web = getBridge().getWebView();
                if (web.canGoBack()) web.goBack(); else moveTaskToBack(true);
            }
        });
    }

    @Override
    public void onDestroy() {
        if (isFinishing() && DiscordPresence.ready) DiscordPresence.nClear();
        super.onDestroy();
    }
}
