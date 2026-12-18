package ru.rav62.volumiobrowser;

import android.app.Activity;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.text.TextUtils;
import android.view.View;
import android.widget.EditText;
import android.widget.RadioButton;
import android.widget.SeekBar;
import android.widget.TextView;

public class SettingsActivity extends Activity {
    public static final String PREFS = "volumio_browser_settings";
    public static final String KEY_URL = "server_url";
    public static final String KEY_SPEECHKIT = "speechkit_api_key";
    public static final String KEY_VOICE_PROVIDER = "voice_provider";
    public static final String KEY_UI_SCALE = "ui_scale";
    public static final String KEY_TILE_SCALE = "tile_scale";
    public static final String KEY_UI_SCALE_FULL = "ui_scale_full";
    public static final String KEY_UI_SCALE_MINI = "ui_scale_mini";
    public static final String PROVIDER_SYSTEM = "system";
    public static final String PROVIDER_SPEECHKIT = "speechkit";

    private EditText hostInput;
    private EditText speechKitKeyInput;
    private RadioButton voiceProviderSystem;
    private RadioButton voiceProviderSpeechKit;
    private SeekBar tileScaleSeek;
    private SeekBar fullScaleSeek;
    private SeekBar miniScaleSeek;
    private TextView tileScaleLabel;
    private TextView fullScaleLabel;
    private TextView miniScaleLabel;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_settings);

        hostInput = findViewById(R.id.hostInput);
        speechKitKeyInput = findViewById(R.id.speechKitKeyInput);
        voiceProviderSystem = findViewById(R.id.voiceProviderSystem);
        voiceProviderSpeechKit = findViewById(R.id.voiceProviderSpeechKit);
        tileScaleSeek = findViewById(R.id.tileScaleSeek);
        fullScaleSeek = findViewById(R.id.fullScaleSeek);
        miniScaleSeek = findViewById(R.id.miniScaleSeek);
        tileScaleLabel = findViewById(R.id.tileScaleLabel);
        fullScaleLabel = findViewById(R.id.fullScaleLabel);
        miniScaleLabel = findViewById(R.id.miniScaleLabel);

        SharedPreferences preferences = getSharedPreferences(PREFS, MODE_PRIVATE);
        String currentUrl = preferences.getString(KEY_URL, "");
        if (!TextUtils.isEmpty(currentUrl)) {
            hostInput.setText(currentUrl);
            hostInput.setSelection(hostInput.getText().length());
        }
        String currentKey = preferences.getString(KEY_SPEECHKIT, "");
        if (!TextUtils.isEmpty(currentKey)) {
            speechKitKeyInput.setText(currentKey);
            speechKitKeyInput.setSelection(speechKitKeyInput.getText().length());
        }
        String currentProvider = preferences.getString(KEY_VOICE_PROVIDER, "");
        if (PROVIDER_SPEECHKIT.equals(currentProvider)
                || (currentProvider.isEmpty() && !currentKey.trim().isEmpty())) {
            voiceProviderSpeechKit.setChecked(true);
        } else {
            voiceProviderSystem.setChecked(true);
        }
        int legacyScale = preferences.getInt(KEY_UI_SCALE, 100);
        int tileScale = clamp(preferences.getInt(KEY_TILE_SCALE, 85), 70, 100);
        int fullScale = clamp(preferences.getInt(KEY_UI_SCALE_FULL, legacyScale), 100, 150);
        int miniScale = clamp(preferences.getInt(KEY_UI_SCALE_MINI, legacyScale), 100, 150);
        tileScaleSeek.setProgress(tileScale - 70);
        fullScaleSeek.setProgress(fullScale - 100);
        miniScaleSeek.setProgress(miniScale - 100);
        bindScaleSeekBar(tileScaleSeek, 70, R.string.tile_scale_label, tileScaleLabel);
        bindScaleSeekBar(fullScaleSeek, 100, R.string.full_scale_label, fullScaleLabel);
        bindScaleSeekBar(miniScaleSeek, 100, R.string.mini_scale_label, miniScaleLabel);
        updateScaleLabels();

        View.OnClickListener saveListener = view -> save();
        findViewById(R.id.saveButton).setOnClickListener(saveListener);
        findViewById(R.id.cancelButton).setOnClickListener(view -> finish());
    }

    private void save() {
        String normalized = ServerConfig.normalize(hostInput.getText().toString());
        if (normalized == null) {
            hostInput.setError(getString(R.string.invalid_address));
            hostInput.requestFocus();
            return;
        }

        String speechKitKey = speechKitKeyInput.getText().toString().trim();
        String provider = voiceProviderSpeechKit.isChecked()
                ? PROVIDER_SPEECHKIT
                : PROVIDER_SYSTEM;
        if (PROVIDER_SPEECHKIT.equals(provider) && speechKitKey.isEmpty()) {
            speechKitKeyInput.setError(getString(R.string.speechkit_key_required));
            speechKitKeyInput.requestFocus();
            return;
        }
        int tileScale = 70 + tileScaleSeek.getProgress();
        int fullScale = 100 + fullScaleSeek.getProgress();
        int miniScale = 100 + miniScaleSeek.getProgress();

        getSharedPreferences(PREFS, MODE_PRIVATE)
                .edit()
                .putString(KEY_URL, normalized)
                .putString(KEY_SPEECHKIT, speechKitKey)
                .putString(KEY_VOICE_PROVIDER, provider)
                .putInt(KEY_TILE_SCALE, tileScale)
                .putInt(KEY_UI_SCALE_FULL, fullScale)
                .putInt(KEY_UI_SCALE_MINI, miniScale)
                .putInt(KEY_UI_SCALE, fullScale)
                .apply();
        setResult(RESULT_OK);
        finish();
    }

    private void bindScaleSeekBar(SeekBar seekBar, int base, int labelRes, TextView label) {
        seekBar.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override
            public void onProgressChanged(SeekBar bar, int progress, boolean fromUser) {
                label.setText(getString(labelRes, base + progress));
            }

            @Override
            public void onStartTrackingTouch(SeekBar bar) {
            }

            @Override
            public void onStopTrackingTouch(SeekBar bar) {
            }
        });
    }

    private void updateScaleLabels() {
        tileScaleLabel.setText(getString(R.string.tile_scale_label, 70 + tileScaleSeek.getProgress()));
        fullScaleLabel.setText(getString(R.string.full_scale_label, 100 + fullScaleSeek.getProgress()));
        miniScaleLabel.setText(getString(R.string.mini_scale_label, 100 + miniScaleSeek.getProgress()));
    }

    private int clamp(int value, int min, int max) {
        return Math.max(min, Math.min(max, value));
    }
}
