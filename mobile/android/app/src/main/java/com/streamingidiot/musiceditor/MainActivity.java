package com.streamingidiot.musiceditor;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;
import com.streamingidiot.sidance.SIDanceFolderPlugin;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // SI Dance Files: the one folder where every SI app keeps its .dance files (see SIDanceFolderPlugin.java)
        registerPlugin(SIDanceFolderPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
