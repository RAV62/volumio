package ru.rav62.volumiobrowser;

import android.app.Activity;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.text.TextUtils;
import android.view.View;
import android.widget.EditText;
import android.widget.RadioButton;

public class SettingsActivity extends Activity {
    public static final String PREFS = "volumio_browser_settings";
    public static final String KEY_URL = "server_url";
    public static final String KEY_SPEECHKIT = "speechkit_api_key";
    public static final String KEY_VOICE_PROVIDER = "voice_provider";
    public static final String PROVIDER_SYSTEM = "system";
    public static final String PROVIDER_SPEECHKIT = "speechkit";

    private EditText hostInput;
    private EditText speechKitKeyInput;
    private RadioButton voiceProviderSystem;
    private RadioButton voiceProviderSpeechKit;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_settings);

        hostInput = findViewById(R.id.hostInput);
        speechKitKeyInput = findViewById(R.id.speechKitKeyInput);
        voiceProviderSystem = findViewById(R.id.voiceProviderSystem);
        voiceProviderSpeechKit = findViewById(R.id.voiceProviderSpeechKit);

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

        getSharedPreferences(PREFS, MODE_PRIVATE)
                .edit()
                .putString(KEY_URL, normalized)
                .putString(KEY_SPEECHKIT, speechKitKey)
                .putString(KEY_VOICE_PROVIDER, provider)
                .apply();
        setResult(RESULT_OK);
        finish();
    }
}
