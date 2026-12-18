package ru.rav62.volumiobrowser;

import android.app.Activity;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.text.TextUtils;
import android.view.View;
import android.widget.EditText;
import android.widget.RadioButton;
import android.widget.RadioGroup;

public class SettingsActivity extends Activity {
    public static final String PREFS = "volumio_browser_settings";
    public static final String KEY_URL = "server_url";
    public static final String KEY_SPEECHKIT = "speechkit_api_key";
    public static final String KEY_VOICE_PROVIDER = "voice_provider";
    public static final String KEY_UI_SCALE = "ui_scale";
    public static final String PROVIDER_SYSTEM = "system";
    public static final String PROVIDER_SPEECHKIT = "speechkit";

    private EditText hostInput;
    private EditText speechKitKeyInput;
    private RadioButton voiceProviderSystem;
    private RadioButton voiceProviderSpeechKit;
    private RadioGroup uiScaleGroup;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_settings);

        hostInput = findViewById(R.id.hostInput);
        speechKitKeyInput = findViewById(R.id.speechKitKeyInput);
        voiceProviderSystem = findViewById(R.id.voiceProviderSystem);
        voiceProviderSpeechKit = findViewById(R.id.voiceProviderSpeechKit);
        uiScaleGroup = findViewById(R.id.uiScaleGroup);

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
        int uiScale = preferences.getInt(KEY_UI_SCALE, 100);
        int scaleButtonId = R.id.uiScale100;
        if (uiScale == 110) {
            scaleButtonId = R.id.uiScale110;
        } else if (uiScale == 120) {
            scaleButtonId = R.id.uiScale120;
        } else if (uiScale == 130) {
            scaleButtonId = R.id.uiScale130;
        } else if (uiScale == 140) {
            scaleButtonId = R.id.uiScale140;
        } else if (uiScale == 150) {
            scaleButtonId = R.id.uiScale150;
        }
        ((RadioButton) findViewById(scaleButtonId)).setChecked(true);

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
        int uiScale = 100;
        int checkedScale = uiScaleGroup.getCheckedRadioButtonId();
        if (checkedScale == R.id.uiScale110) {
            uiScale = 110;
        } else if (checkedScale == R.id.uiScale120) {
            uiScale = 120;
        } else if (checkedScale == R.id.uiScale130) {
            uiScale = 130;
        } else if (checkedScale == R.id.uiScale140) {
            uiScale = 140;
        } else if (checkedScale == R.id.uiScale150) {
            uiScale = 150;
        }

        getSharedPreferences(PREFS, MODE_PRIVATE)
                .edit()
                .putString(KEY_URL, normalized)
                .putString(KEY_SPEECHKIT, speechKitKey)
                .putString(KEY_VOICE_PROVIDER, provider)
                .putInt(KEY_UI_SCALE, uiScale)
                .apply();
        setResult(RESULT_OK);
        finish();
    }
}
