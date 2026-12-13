package de.novexlabs.auralis;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(AuralisPlugin.class);
        super.onCreate(savedInstanceState);
    }

    @Override
    public void onDestroy() {
        if (isFinishing() && DiscordPresence.ready) DiscordPresence.nClear();
        super.onDestroy();
    }
}
