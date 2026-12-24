package ru.rav62.volumiobrowser;

import android.app.Activity;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.text.TextUtils;
import android.view.View;
import android.widget.CheckBox;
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
    public static final String KEY_BUTTON_GAP = "button_gap";
    public static final String KEY_MINI_SHIFT = "mini_shift";
    // The old inset and footer-lift values are deliberately not migrated:
    // both changed the area below the player instead of spacing the format row.
    public static final String KEY_FORMAT_SPACING = "format_row_spacing";
    public static final String KEY_HIDE_AUDIO_OUTPUT = "hide_audio_output";
    public static final String KEY_SHOW_BLUETOOTH_BUTTON = "show_bluetooth_button";
    public static final String PROVIDER_SYSTEM = "system";
    public static final String PROVIDER_SPEECHKIT = "speechkit";
    public static final int DEFAULT_FORMAT_SPACING_DP = 8;
    public static final int MAX_FORMAT_SPACING_DP = 32;

    private EditText hostInput;
    private EditText speechKitKeyInput;
    private RadioButton voiceProviderSystem;
    private RadioButton voiceProviderSpeechKit;
    private SeekBar tileScaleSeek;
    private SeekBar fullScaleSeek;
    private SeekBar miniScaleSeek;
    private SeekBar buttonGapSeek;
    private SeekBar miniShiftSeek;
    private SeekBar formatSpacingSeek;
    private TextView tileScaleLabel;
    private TextView fullScaleLabel;
    private TextView miniScaleLabel;
    private TextView buttonGapLabel;
    private TextView miniShiftLabel;
    private TextView formatSpacingLabel;
    private CheckBox hideAudioOutputCheck;
    private CheckBox showBluetoothButtonCheck;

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
        buttonGapSeek = findViewById(R.id.buttonGapSeek);
        miniShiftSeek = findViewById(R.id.miniShiftSeek);
        formatSpacingSeek = findViewById(R.id.formatSpacingSeek);
        tileScaleLabel = findViewById(R.id.tileScaleLabel);
        fullScaleLabel = findViewById(R.id.fullScaleLabel);
        miniScaleLabel = findViewById(R.id.miniScaleLabel);
        buttonGapLabel = findViewById(R.id.buttonGapLabel);
        miniShiftLabel = findViewById(R.id.miniShiftLabel);
        formatSpacingLabel = findViewById(R.id.formatSpacingLabel);
        hideAudioOutputCheck = findViewById(R.id.hideAudioOutputCheck);
        showBluetoothButtonCheck = findViewById(R.id.showBluetoothButtonCheck);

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
        int tileScale = clamp(preferences.getInt(KEY_TILE_SCALE, 85), 40, 100);
        int fullScale = clamp(preferences.getInt(KEY_UI_SCALE_FULL, legacyScale), 100, 200);
        int miniScale = clamp(preferences.getInt(KEY_UI_SCALE_MINI, legacyScale), 100, 200);
        int buttonGap = clamp(preferences.getInt(KEY_BUTTON_GAP, 8), 0, 32);
        int miniShift = clamp(preferences.getInt(KEY_MINI_SHIFT, 20), 0, 40);
        int formatSpacing = clamp(
                preferences.getInt(KEY_FORMAT_SPACING, DEFAULT_FORMAT_SPACING_DP),
                0,
                MAX_FORMAT_SPACING_DP);
        tileScaleSeek.setProgress(tileScale - 40);
        fullScaleSeek.setProgress(fullScale - 100);
        miniScaleSeek.setProgress(miniScale - 100);
        buttonGapSeek.setProgress(buttonGap);
        miniShiftSeek.setProgress(miniShift);
        formatSpacingSeek.setProgress(formatSpacing);
        bindScaleSeekBar(tileScaleSeek, 40, R.string.tile_scale_label, tileScaleLabel);
        bindScaleSeekBar(fullScaleSeek, 100, R.string.full_scale_label, fullScaleLabel);
        bindScaleSeekBar(miniScaleSeek, 100, R.string.mini_scale_label, miniScaleLabel);
        bindScaleSeekBar(buttonGapSeek, 0, R.string.button_gap_label, buttonGapLabel);
        bindScaleSeekBar(miniShiftSeek, 0, R.string.mini_shift_label, miniShiftLabel);
        bindScaleSeekBar(formatSpacingSeek, 0, R.string.format_spacing_label, formatSpacingLabel);
        hideAudioOutputCheck.setChecked(preferences.getBoolean(KEY_HIDE_AUDIO_OUTPUT, true));
        showBluetoothButtonCheck.setChecked(preferences.getBoolean(KEY_SHOW_BLUETOOTH_BUTTON, true));
        updateScaleLabels();

        View.OnClickListener saveListener = view -> save();
        findViewById(R.id.saveButton).setOnClickListener(saveListener);
        findViewById(R.id.cancelButton).setOnClickListener(view -> finish());

        TextView versionText = findViewById(R.id.versionText);
        versionText.setText(getString(R.string.app_version, getVersionName()));
    }

    private String getVersionName() {
        try {
            PackageManager manager = getPackageManager();
            PackageInfo info = manager.getPackageInfo(getPackageName(), 0);
            return info.versionName == null ? "" : info.versionName;
        } catch (PackageManager.NameNotFoundException exception) {
            return "";
        }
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
        int tileScale = 40 + tileScaleSeek.getProgress();
        int fullScale = 100 + fullScaleSeek.getProgress();
        int miniScale = 100 + miniScaleSeek.getProgress();
        int buttonGap = buttonGapSeek.getProgress();
        int miniShift = miniShiftSeek.getProgress();
        int formatSpacing = formatSpacingSeek.getProgress();
        boolean hideAudioOutput = hideAudioOutputCheck.isChecked();
        boolean showBluetoothButton = showBluetoothButtonCheck.isChecked();

        getSharedPreferences(PREFS, MODE_PRIVATE)
                .edit()
                .putString(KEY_URL, normalized)
                .putString(KEY_SPEECHKIT, speechKitKey)
                .putString(KEY_VOICE_PROVIDER, provider)
                .putInt(KEY_TILE_SCALE, tileScale)
                .putInt(KEY_UI_SCALE_FULL, fullScale)
                .putInt(KEY_UI_SCALE_MINI, miniScale)
                .putInt(KEY_BUTTON_GAP, buttonGap)
                .putInt(KEY_MINI_SHIFT, miniShift)
                .putInt(KEY_FORMAT_SPACING, formatSpacing)
                .putBoolean(KEY_HIDE_AUDIO_OUTPUT, hideAudioOutput)
                .putBoolean(KEY_SHOW_BLUETOOTH_BUTTON, showBluetoothButton)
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
        tileScaleLabel.setText(getString(R.string.tile_scale_label, 40 + tileScaleSeek.getProgress()));
        fullScaleLabel.setText(getString(R.string.full_scale_label, 100 + fullScaleSeek.getProgress()));
        miniScaleLabel.setText(getString(R.string.mini_scale_label, 100 + miniScaleSeek.getProgress()));
        buttonGapLabel.setText(getString(R.string.button_gap_label, buttonGapSeek.getProgress()));
        miniShiftLabel.setText(getString(R.string.mini_shift_label, miniShiftSeek.getProgress()));
        formatSpacingLabel.setText(getString(R.string.format_spacing_label, formatSpacingSeek.getProgress()));
    }

    private int clamp(int value, int min, int max) {
        return Math.max(min, Math.min(max, value));
    }
}
