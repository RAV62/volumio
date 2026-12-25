package ru.rav62.volumiobrowser;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.res.ColorStateList;
import android.graphics.Bitmap;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.speech.RecognizerIntent;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.Menu;
import android.view.MenuItem;
import android.view.MotionEvent;
import android.view.View;
import android.view.inputmethod.InputMethodManager;
import android.webkit.WebChromeClient;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.ImageButton;
import android.widget.PopupMenu;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Locale;

public class MainActivity extends Activity {
    private static final long LOAD_TIMEOUT_MS = 15_000L;
    private static final int FLOATING_AUTOHIDE_MS = 5_000;
    private static final int MENU_REFRESH = 1;
    private static final int MENU_BACK = 2;
    private static final int MENU_SETTINGS = 3;
    private static final int REQUEST_VOICE_SEARCH = 100;
    private static final int REQUEST_RECORD_AUDIO = 101;
    private static final String SEARCH_PATH = "/search";
    private static final String[] VOICE_COMMANDS = {
            "включи", "включить", "поставь", "поставить", "найди", "найти",
            "запусти", "запустить", "воспроизведи", "воспроизвести", "сыграй",
            "поищи", "поиск"
    };
    private static final int AUDIO_SAMPLE_RATE = 16_000;
    private static final int MAX_RECORD_MS = 8_000;
    private static final int NO_SPEECH_STOP_MS = 6_500;
    private static final int SILENCE_MS = 1_200;
    private static final int MIN_SPEECH_MS = 300;
    private static final double SPEECH_RMS_THRESHOLD = 650.0;
    private static final String VOICE_SEARCH_SCRIPT = """
            (function () {
              var query = __QUERY__;
              var attempts = 0;
              function findInput() {
                var input = document.getElementById('search-input-form');
                if (input) { return input; }
                var inputs = document.querySelectorAll('input');
                for (var i = 0; i < inputs.length; i++) {
                  var el = inputs[i];
                  var hint = ((el.getAttribute('placeholder') || '') + ' ' +
                              (el.getAttribute('title') || '') + ' ' +
                              (el.getAttribute('aria-label') || '')).toLowerCase();
                  if (hint.indexOf('search') !== -1 || hint.indexOf('поиск') !== -1 ||
                      hint.indexOf('найти') !== -1) {
                    return el;
                  }
                }
                return null;
              }
              function submit(input) {
                var form = input.form || document.getElementById('searchForm');
                if (!form) { return; }
                try {
                  if (typeof form.requestSubmit === 'function') { form.requestSubmit(); }
                  else { form.dispatchEvent(new Event('submit', {bubbles: true, cancelable: true})); }
                } catch (e) {}
              }
              function apply(input) {
                try {
                  var descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
                  if (descriptor && descriptor.set) { descriptor.set.call(input, query); }
                  else { input.value = query; }
                } catch (e) { try { input.value = query; } catch (e2) {} }
                try { input.dispatchEvent(new Event('input', {bubbles: true})); } catch (e) {}
                try { input.dispatchEvent(new Event('change', {bubbles: true})); } catch (e) {}
                setTimeout(function () {
                  try {
                    if (window.angular) {
                      var scope = window.angular.element(input).scope();
                      if (scope && scope.browse) {
                        scope.browse.searchField = query;
                        if (scope.$root && !scope.$root.$$phase) {
                          try { scope.$apply(); } catch (e) {}
                        }
                        try {
                          if (typeof scope.browse.search === 'function') { scope.browse.search(); }
                        } catch (e) {}
                      }
                    }
                  } catch (e) {}
                  submit(input);
                  try { input.blur(); } catch (e) {}
                }, 250);
              }
              function attempt() {
                var input = findInput();
                if (input) { apply(input); return; }
                if (++attempts < 40) { setTimeout(attempt, 250); }
              }
              attempt();
            })();
            """;
    private static final String OPEN_SEARCH_VIEW_SCRIPT = """
            (function () {
              try {
                if (!window.angular) { return false; }
                var injector = window.angular.element(document.body).injector();
                if (!injector) {
                  var app = document.querySelector('[ng-app]');
                  if (app) { injector = window.angular.element(app).injector(); }
                }
                if (!injector) { return false; }
                var state = injector.get('$state');
                if (!state || !state.get || !state.get('volumio.search')) { return false; }
                state.go('volumio.search', {isDedicatedSearch: true});
                return true;
              } catch (e) {
                return false;
              }
            })();
            """;
    private static final String PAUSE_FOR_VOICE_SCRIPT = """
            (function () {
              var done = false;
              function finish(wasPlaying) {
                if (done) { return; }
                done = true;
                try { window.VolumioBrowser.onVoicePauseReady(!!wasPlaying); } catch (e) {}
              }
              try {
                fetch('/api/v1/getState', {credentials: 'same-origin'})
                  .then(function (response) {
                    if (!response.ok) { throw new Error('HTTP ' + response.status); }
                    return response.json();
                  })
                  .then(function (state) {
                    var playing = state && state.status === 'play';
                    if (!playing) { finish(false); return; }
                    return fetch('/api/v1/commands/?cmd=pause', {credentials: 'same-origin'})
                      .then(function (response) {
                        if (!response.ok) { throw new Error('HTTP ' + response.status); }
                        finish(true);
                      })
                      .catch(function () { finish(false); });
                  })
                  .catch(function () { finish(false); });
              } catch (e) {
                finish(false);
              }
            })();
            """;

    private WebView webView;
    private ProgressBar progressBar;
    private View errorPanel;
    private TextView errorTitle;
    private TextView errorMessage;
    private Button retryButton;
    private ImageButton floatingMenuButton;
    private ImageButton voiceSearchButton;
    private View quickActionsBar;
    private View bluetoothInputContainer;
    private ImageButton bluetoothInputButton;
    private TextView bluetoothInputLabel;
    private boolean bluetoothInputAvailable;
    private boolean bluetoothInputActive;
    private boolean bluetoothInputArmed;
    private boolean bluetoothInputStarting;
    private boolean bluetoothInputStreamActive;
    private boolean bluetoothOutputStreamActive;
    private boolean bluetoothInputOutputActive;
    private boolean bluetoothInputBusy;
    private boolean bluetoothInputTargetConnected = true;
    private String bluetoothInputLastTarget = "input";
    private String bluetoothInputError = "";
    private String bluetoothInputLastError = "";
    private String bluetoothInputLastNotice = "";

    private final Handler handler = new Handler(Looper.getMainLooper());
    private Runnable loadTimeout;
    private final Runnable floatingHideRunnable = this::hideFloatingButton;
    private final Runnable searchRetryRunnable = this::retryPendingSearch;
    private final Runnable voicePauseTimeout = () -> finishVoicePause(false);
    private String loadedUrl;
    private String pendingVoiceQuery;
    private volatile boolean speechKitBusy;
    private boolean voiceLaunchPending;
    private boolean voiceWasPlayingBeforePause;
    private Runnable voiceLaunchAfterPause;
    private boolean voiceOverlayOpen;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);
        webView = findViewById(R.id.webView);
        progressBar = findViewById(R.id.progressBar);
        errorPanel = findViewById(R.id.errorPanel);
        errorTitle = findViewById(R.id.errorTitle);
        errorMessage = findViewById(R.id.errorMessage);
        retryButton = findViewById(R.id.retryButton);
        floatingMenuButton = findViewById(R.id.floatingMenuButton);
        voiceSearchButton = findViewById(R.id.voiceSearchButton);
        quickActionsBar = findViewById(R.id.quickActionsBar);
        bluetoothInputContainer = findViewById(R.id.bluetoothInputContainer);
        bluetoothInputButton = findViewById(R.id.bluetoothInputButton);
        bluetoothInputLabel = findViewById(R.id.bluetoothInputLabel);

        Button errorSettingsButton = findViewById(R.id.errorSettingsButton);

        setupWebView();

        floatingMenuButton.setOnClickListener(view -> {
            handler.removeCallbacks(floatingHideRunnable);
            floatingMenuButton.animate().cancel();
            floatingMenuButton.setVisibility(View.VISIBLE);
            floatingMenuButton.setAlpha(1f);
            showControlMenu();
        });
        voiceSearchButton.setOnClickListener(view -> startVoiceSearch());
        bluetoothInputButton.setOnClickListener(view -> toggleBluetoothInput());
        bluetoothInputButton.setOnLongClickListener(view -> {
            switchBluetoothTarget();
            return true;
        });
        retryButton.setOnClickListener(view -> reloadPage());
        errorSettingsButton.setOnClickListener(view -> openSettings());

        String savedUrl = getSavedUrl();
        if (savedUrl.isEmpty()) {
            showNoAddressError();
            openSettings();
        } else {
            loadUrl(savedUrl);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView == null) {
            return;
        }
        String savedUrl = getSavedUrl();
        if (savedUrl.isEmpty()) {
            hideVoiceSearchButton();
            if (bluetoothInputContainer != null) {
                bluetoothInputContainer.setVisibility(View.INVISIBLE);
            }
            if (errorPanel.getVisibility() != View.VISIBLE) {
                showNoAddressError();
            }
            return;
        }

        if (!savedUrl.equals(loadedUrl)) {
            loadUrl(savedUrl);
        } else {
            if (webView.getProgress() < 100) {
                scheduleLoadTimeout(savedUrl);
            }
            if (errorPanel.getVisibility() != View.VISIBLE) {
                showFloatingButton();
                showVoiceSearchButton();
            } else {
                hideVoiceSearchButton();
            }
        }
        if (pendingVoiceQuery != null && errorPanel.getVisibility() != View.VISIBLE) {
            retryPendingSearch();
        }
        if (errorPanel.getVisibility() != View.VISIBLE) {
            applyUiScale();
        }
        updateBluetoothButtonVisibility();
        refreshBluetoothBridge();
    }

    @Override
    protected void onPause() {
        cancelLoadTimeout();
        handler.removeCallbacks(floatingHideRunnable);
        super.onPause();
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQUEST_VOICE_SEARCH) {
            return;
        }
        if (resultCode != RESULT_OK || data == null) {
            resumeVoicePlaybackIfNeeded();
            return;
        }
        ArrayList<String> results = data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
        if (results == null || results.isEmpty() || results.get(0) == null
                || results.get(0).trim().isEmpty()) {
            Toast.makeText(this, R.string.voice_search_empty, Toast.LENGTH_SHORT).show();
            resumeVoicePlaybackIfNeeded();
            return;
        }
        String query = normalizeVoiceQuery(results.get(0).trim());
        if (query.isEmpty()) {
            Toast.makeText(this, R.string.voice_search_empty, Toast.LENGTH_SHORT).show();
            resumeVoicePlaybackIfNeeded();
            return;
        }
        openSearchForQuery(query);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != REQUEST_RECORD_AUDIO) {
            return;
        }
        if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
            startVoiceRecognition();
        } else {
            Toast.makeText(this, R.string.voice_search_permission_denied, Toast.LENGTH_LONG).show();
        }
    }

    @Override
    protected void onDestroy() {
        cancelLoadTimeout();
        handler.removeCallbacks(floatingHideRunnable);
        if (webView != null) {
            webView.stopLoading();
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void setupWebView() {
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        webView.addJavascriptInterface(new VoiceOverlayBridge(), "VolumioBrowser");
        webView.addJavascriptInterface(new BluetoothBridge(), "VolumioBrowserBluetoothNative");
        webView.addOnLayoutChangeListener((view, left, top, right, bottom,
                oldLeft, oldTop, oldRight, oldBottom) -> {
            if (right - left != oldRight - oldLeft || bottom - top != oldBottom - oldTop) {
                syncWebViewportMetrics();
            }
        });

        webView.setBackgroundColor(getColor(R.color.background));
        webView.setOnTouchListener((view, event) -> {
            if (event.getActionMasked() == MotionEvent.ACTION_DOWN) {
                showFloatingButton();
            }
            return false;
        });
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                progressBar.setProgress(newProgress);
                progressBar.setVisibility(newProgress >= 100 ? View.GONE : View.VISIBLE);
            }
        });
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return handleExternalScheme(Uri.parse(url));
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return handleExternalScheme(request.getUrl());
            }

            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                hideError();
                progressBar.setVisibility(View.VISIBLE);
                bluetoothInputAvailable = false;
                bluetoothInputActive = false;
                bluetoothInputArmed = false;
                bluetoothInputStarting = false;
                bluetoothInputStreamActive = false;
                bluetoothOutputStreamActive = false;
                bluetoothInputOutputActive = false;
                bluetoothInputBusy = false;
                bluetoothInputTargetConnected = true;
                bluetoothInputLastTarget = "input";
                bluetoothInputLastNotice = "";
                if (bluetoothInputContainer != null) {
                    bluetoothInputContainer.setVisibility(View.INVISIBLE);
                }
                if (errorPanel.getVisibility() != View.VISIBLE) {
                    showFloatingButton();
                    showVoiceSearchButton();
                }
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                cancelLoadTimeout();
                progressBar.setVisibility(View.GONE);
                if (errorPanel.getVisibility() != View.VISIBLE) {
                    showFloatingButton();
                    showVoiceSearchButton();
                }
                if (pendingVoiceQuery != null && url != null && url.contains(SEARCH_PATH)) {
                    String query = pendingVoiceQuery;
                    pendingVoiceQuery = null;
                    injectVoiceQuery(query);
                }
                applyUiScale();
                syncWebViewportMetrics();
                injectBluetoothBridge();
                injectSourceBadge();
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (!request.isForMainFrame()) {
                    return;
                }
                String description = error == null || error.getDescription() == null
                        ? getString(R.string.unknown_error)
                        : error.getDescription().toString();
                showError(
                        getString(R.string.error_title),
                        getString(R.string.error_message, request.getUrl().toString(), description),
                        true
                );
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse errorResponse) {
                if (!request.isForMainFrame()) {
                    return;
                }
                showError(
                        getString(R.string.http_error_title),
                        getString(R.string.http_error_message, errorResponse.getStatusCode(), request.getUrl().toString()),
                        true
                );
            }
        });
    }

    private void showControlMenu() {
        if (webView == null) {
            return;
        }

        PopupMenu popup = new PopupMenu(this, floatingMenuButton);
        popup.setGravity(Gravity.END);
        Menu menu = popup.getMenu();
        menu.add(Menu.NONE, MENU_REFRESH, Menu.NONE, R.string.refresh);
        MenuItem backItem = menu.add(Menu.NONE, MENU_BACK, Menu.NONE, R.string.back);
        backItem.setEnabled(webView.canGoBack());
        menu.add(Menu.NONE, MENU_SETTINGS, Menu.NONE, R.string.settings_button);

        popup.setOnMenuItemClickListener(item -> {
            switch (item.getItemId()) {
                case MENU_REFRESH:
                    reloadPage();
                    return true;
                case MENU_BACK:
                    goBackOrFinish();
                    return true;
                case MENU_SETTINGS:
                    openSettings();
                    return true;
                default:
                    return false;
            }
        });
        popup.setOnDismissListener(menuPopup -> {
            if (loadedUrl != null && errorPanel.getVisibility() != View.VISIBLE) {
                showFloatingButton();
            }
        });
        popup.show();
    }

    private boolean handleExternalScheme(Uri uri) {
        String scheme = uri.getScheme();
        if ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)) {
            return false;
        }
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri));
        } catch (Exception ignored) {
            // There may be no app that can open this scheme.
        }
        return true;
    }

    private String getSavedUrl() {
        return getSharedPreferences(SettingsActivity.PREFS, MODE_PRIVATE)
                .getString(SettingsActivity.KEY_URL, "");
    }

    private void openSettings() {
        startActivity(new Intent(this, SettingsActivity.class));
    }

    private void startVoiceSearch() {
        if (loadedUrl == null) {
            openSettings();
            return;
        }
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQUEST_RECORD_AUDIO);
            return;
        }
        startVoiceRecognition();
    }

    private void startVoiceRecognition() {
        if (SettingsActivity.PROVIDER_SPEECHKIT.equals(getVoiceProvider())) {
            String apiKey = getSpeechKitKey();
            if (apiKey.isEmpty()) {
                Toast.makeText(this, R.string.speechkit_key_missing, Toast.LENGTH_LONG).show();
                return;
            }
            if (speechKitBusy) {
                return;
            }
            beginVoiceAfterPause(() -> startSpeechKitRecognition(apiKey));
        } else {
            beginVoiceAfterPause(this::launchSpeechRecognizer);
        }
    }

    private void beginVoiceAfterPause(Runnable launch) {
        if (webView == null) {
            launch.run();
            return;
        }
        voiceWasPlayingBeforePause = false;
        voiceLaunchPending = true;
        voiceLaunchAfterPause = launch;
        handler.postDelayed(voicePauseTimeout, 1500);
        webView.evaluateJavascript(PAUSE_FOR_VOICE_SCRIPT, null);
    }

    private void finishVoicePause(boolean wasPlaying) {
        if (!voiceLaunchPending) {
            return;
        }
        voiceLaunchPending = false;
        handler.removeCallbacks(voicePauseTimeout);
        voiceWasPlayingBeforePause = wasPlaying;
        Runnable launch = voiceLaunchAfterPause;
        voiceLaunchAfterPause = null;
        if (launch != null) {
            launch.run();
        }
    }

    private void resumeVoicePlaybackIfNeeded() {
        boolean shouldResume = voiceWasPlayingBeforePause;
        voiceWasPlayingBeforePause = false;
        if (!shouldResume || webView == null) {
            return;
        }
        webView.evaluateJavascript(
                "(function(){try{fetch('/api/v1/commands/?cmd=play',{credentials:'same-origin'});}catch(e){}})();",
                null);
    }

    private void prepareSearchForVoice(Runnable afterPrepared) {
        if (loadedUrl == null || webView == null) {
            afterPrepared.run();
            return;
        }
        String searchUrl = loadedUrl + SEARCH_PATH;
        String currentUrl = webView.getUrl();
        if (currentUrl != null && currentUrl.startsWith(searchUrl)) {
            afterPrepared.run();
            return;
        }
        webView.evaluateJavascript(OPEN_SEARCH_VIEW_SCRIPT, result -> {
            if (!"true".equals(result) && webView != null) {
                webView.loadUrl(searchUrl);
            }
            handler.postDelayed(this::hideKeyboard, 1200);
            afterPrepared.run();
        });
    }

    private String getVoiceProvider() {
        String provider = getSharedPreferences(SettingsActivity.PREFS, MODE_PRIVATE)
                .getString(SettingsActivity.KEY_VOICE_PROVIDER, "");
        if (provider == null || provider.isEmpty()) {
            return getSpeechKitKey().isEmpty()
                    ? SettingsActivity.PROVIDER_SYSTEM
                    : SettingsActivity.PROVIDER_SPEECHKIT;
        }
        return provider;
    }

    private String getSpeechKitKey() {
        return getSharedPreferences(SettingsActivity.PREFS, MODE_PRIVATE)
                .getString(SettingsActivity.KEY_SPEECHKIT, "")
                .trim();
    }

    private void startSpeechKitRecognition(String apiKey) {
        if (speechKitBusy) {
            return;
        }
        speechKitBusy = true;
        voiceSearchButton.setEnabled(false);
        voiceSearchButton.setAlpha(0.6f);
        voiceSearchButton.setImageTintList(ColorStateList.valueOf(getColor(R.color.danger)));
        Toast.makeText(this, R.string.voice_search_listening, Toast.LENGTH_SHORT).show();

        new Thread(() -> {
            String recognized = null;
            String failure = null;
            try {
                byte[] audio = recordSpeechKitAudio();
                recognized = SpeechKit.recognize(apiKey, audio);
            } catch (Exception exception) {
                failure = exception.getMessage() == null
                        ? exception.getClass().getSimpleName()
                        : exception.getMessage();
            }
            final String result = recognized;
            final String error = failure;
            runOnUiThread(() -> finishSpeechKitRecognition(result, error));
        }, "speechkit-voice").start();
    }

    private void finishSpeechKitRecognition(String recognized, String error) {
        speechKitBusy = false;
        if (voiceSearchButton != null) {
            voiceSearchButton.setEnabled(true);
            voiceSearchButton.setAlpha(0.92f);
            voiceSearchButton.setImageTintList(ColorStateList.valueOf(getColor(R.color.accent)));
        }
        if (isFinishing() || isDestroyed()) {
            return;
        }
        if (recognized == null) {
            Toast.makeText(this, getString(R.string.voice_search_error, error), Toast.LENGTH_LONG).show();
            resumeVoicePlaybackIfNeeded();
            return;
        }
        String query = normalizeVoiceQuery(recognized);
        if (query.isEmpty()) {
            Toast.makeText(this, R.string.voice_search_empty, Toast.LENGTH_SHORT).show();
            resumeVoicePlaybackIfNeeded();
            return;
        }
        openSearchForQuery(query);
    }

    private byte[] recordSpeechKitAudio() throws IOException {
        int minBuffer = AudioRecord.getMinBufferSize(
                AUDIO_SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT);
        if (minBuffer <= 0) {
            throw new IOException("Микрофон недоступен");
        }
        int bufferSize = Math.max(minBuffer, 3200);
        AudioRecord recorder = null;
        int[] sources = {
                MediaRecorder.AudioSource.VOICE_RECOGNITION,
                MediaRecorder.AudioSource.MIC
        };
        for (int source : sources) {
            try {
                AudioRecord candidate = new AudioRecord(
                        source,
                        AUDIO_SAMPLE_RATE,
                        AudioFormat.CHANNEL_IN_MONO,
                        AudioFormat.ENCODING_PCM_16BIT,
                        bufferSize);
                if (candidate.getState() == AudioRecord.STATE_INITIALIZED) {
                    recorder = candidate;
                    break;
                }
                candidate.release();
            } catch (Exception ignored) {
                // Try the next audio source.
            }
        }
        if (recorder == null) {
            throw new IOException("Не удалось открыть микрофон");
        }

        ByteArrayOutputStream output = new ByteArrayOutputStream();
        byte[] buffer = new byte[bufferSize];
        long start = SystemClock.elapsedRealtime();
        long speechStart = 0;
        long lastVoice = 0;
        boolean speechDetected = false;
        try {
            recorder.startRecording();
            if (recorder.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) {
                throw new IOException("Микрофон не начал запись");
            }
            while (true) {
                long now = SystemClock.elapsedRealtime();
                if (now - start > MAX_RECORD_MS) {
                    break;
                }
                int read = recorder.read(buffer, 0, buffer.length);
                if (read <= 0) {
                    break;
                }
                output.write(buffer, 0, read);
                double rms = rmsOfPcm16(buffer, read);
                if (rms > SPEECH_RMS_THRESHOLD) {
                    if (!speechDetected) {
                        speechDetected = true;
                        speechStart = now;
                    }
                    lastVoice = now;
                }
                if (speechDetected) {
                    if (now - speechStart > MIN_SPEECH_MS && now - lastVoice > SILENCE_MS) {
                        break;
                    }
                } else if (now - start > NO_SPEECH_STOP_MS) {
                    break;
                }
            }
        } finally {
            try {
                recorder.stop();
            } catch (Exception ignored) {
                // The recorder may already be stopped.
            }
            recorder.release();
        }
        return output.toByteArray();
    }

    private static double rmsOfPcm16(byte[] data, int length) {
        int samples = length / 2;
        if (samples <= 0) {
            return 0;
        }
        long sum = 0;
        for (int i = 0; i + 1 < length; i += 2) {
            int sample = (short) ((data[i] & 0xFF) | (data[i + 1] << 8));
            sum += (long) sample * sample;
        }
        return Math.sqrt((double) sum / samples);
    }

    private void launchSpeechRecognizer() {
        Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "ru-RU");
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, "ru-RU");
        intent.putExtra(RecognizerIntent.EXTRA_PROMPT, getString(R.string.voice_search_prompt));
        intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
        try {
            startActivityForResult(intent, REQUEST_VOICE_SEARCH);
        } catch (ActivityNotFoundException exception) {
            Toast.makeText(this, R.string.voice_search_unavailable, Toast.LENGTH_LONG).show();
            resumeVoicePlaybackIfNeeded();
        }
    }

    private String normalizeVoiceQuery(String raw) {
        String s = raw.trim();
        if (s.isEmpty()) {
            return s;
        }

        String lower = s.toLowerCase(Locale.ROOT);
        if (lower.startsWith("алиса")) {
            String after = s.substring("алиса".length());
            boolean calledAlice = after.startsWith(",") || after.startsWith("!")
                    || after.startsWith(".");
            String rest = after.replaceFirst("^[,!.\\s]+", "");
            if (!rest.isEmpty() && (calledAlice || startsWithCommand(rest))) {
                s = rest;
            }
        }

        boolean changed = true;
        while (changed) {
            changed = false;
            String current = s.toLowerCase(Locale.ROOT);
            if (current.startsWith("пожалуйста")) {
                String rest = s.substring("пожалуйста".length()).replaceFirst("^[,!.\\s]+", "");
                if (!rest.isEmpty()) {
                    s = rest;
                    changed = true;
                    continue;
                }
            }
            for (String command : VOICE_COMMANDS) {
                if (current.equals(command)) {
                    break;
                }
                boolean hasCommand = current.startsWith(command + " ")
                        || current.startsWith(command + ",")
                        || current.startsWith(command + "!")
                        || current.startsWith(command + ".");
                if (hasCommand) {
                    String rest = s.substring(command.length()).replaceFirst("^[,!.\\s]+", "");
                    if (!rest.isEmpty()) {
                        s = rest;
                        changed = true;
                    }
                    break;
                }
            }
        }
        return s.trim();
    }

    private boolean startsWithCommand(String text) {
        String lower = text.toLowerCase(Locale.ROOT);
        for (String command : VOICE_COMMANDS) {
            if (lower.equals(command) || lower.startsWith(command + " ")
                    || lower.startsWith(command + ",") || lower.startsWith(command + "!")
                    || lower.startsWith(command + ".")) {
                return true;
            }
        }
        return false;
    }

    private void openSearchForQuery(String query) {
        if (query == null || query.isEmpty() || loadedUrl == null) {
            return;
        }
        if (webView == null) {
            return;
        }
        showVoiceSearchOverlay(query);
    }

    private void showVoiceSearchOverlay(String query) {
        if (webView == null || query == null || query.isEmpty()) {
            return;
        }
        String script = loadAsset("voice_search.js");
        if (script == null) {
            Toast.makeText(this, R.string.voice_search_failed, Toast.LENGTH_LONG).show();
            resumeVoicePlaybackIfNeeded();
            return;
        }
        script = script.replace("__QUERY__", JSONObject.quote(query));
        webView.evaluateJavascript(script, null);
    }

    private void syncWebViewportMetrics() {
        if (webView == null) {
            return;
        }
        webView.post(() -> {
            if (webView == null) {
                return;
            }
            // Volumio caches the viewport size in --vh/--vw and normally refreshes
            // it on window.resize. Some WebViews do not deliver that event when the
            // native parent changes WebView bounds after the bottom clearance is
            // changed, leaving the old viewport clipped by the new black inset.
            webView.evaluateJavascript(
                    "(function(){var e=document.documentElement;if(!e){return;}"
                            + "e.style.setProperty('--vh',(e.clientHeight*0.01)+'px');"
                            + "e.style.setProperty('--vw',(e.clientWidth*0.01)+'px');"
                            + "})()",
                    null);
        });
    }

    private void applyUiScale() {
        if (webView == null || voiceOverlayOpen) {
            return;
        }
        SharedPreferences preferences = getSharedPreferences(SettingsActivity.PREFS, MODE_PRIVATE);
        int legacyScale = clamp(preferences.getInt(SettingsActivity.KEY_UI_SCALE, 100), 100, 200);
        int tileScale = clamp(preferences.getInt(SettingsActivity.KEY_TILE_SCALE, 85), 40, 100);
        int fullScale = clamp(preferences.getInt(SettingsActivity.KEY_UI_SCALE_FULL, legacyScale), 100, 200);
        int miniScale = clamp(preferences.getInt(SettingsActivity.KEY_UI_SCALE_MINI, legacyScale), 100, 200);
        int buttonGap = clamp(preferences.getInt(SettingsActivity.KEY_BUTTON_GAP, 8), 0, 32);
        int miniShift = clamp(preferences.getInt(SettingsActivity.KEY_MINI_SHIFT, 20), 0, 40);
        int formatSpacing = clamp(preferences.getInt(
                SettingsActivity.KEY_FORMAT_SPACING,
                SettingsActivity.DEFAULT_FORMAT_SPACING_DP), 0, SettingsActivity.MAX_FORMAT_SPACING_DP);
        int miniWidth = (int) Math.round(100.0 * miniScale / 100.0 + 2.0 * buttonGap);
        boolean hideAudioOutput = preferences.getBoolean(
                SettingsActivity.KEY_HIDE_AUDIO_OUTPUT, true);

        String css = ".searchBox{display:none !important;}"
                + ".main__source__title{display:none !important;}"
                + "#browsePanelHeading{position:relative !important;}"
                + "#search-bar-header{position:absolute !important;"
                + "top:10px !important;left:10px !important;"
                + "width:40px !important;height:40px !important;"
                + "margin:0 !important;padding:0 !important;z-index:5 !important;}"
                + "#backBtn{position:absolute !important;top:0 !important;left:0 !important;}"
                + "#filterBox{padding-left:44px !important;}"
                + "#browse .panel .body-content.new-browse{"
                + "height:calc(100% - 77px) !important;}"
                + buildTileGridCss(tileScale)
                + "#playerButtons:not(.mini) .skip-backward{margin-right:" + buttonGap + "px !important;}"
                + "#playerButtons:not(.mini) .skip-forward{margin-left:" + buttonGap + "px !important;}"
                + "#playerButtons.mini{width:" + miniWidth + "px !important;"
                + "position:absolute !important;right:0 !important;bottom:0 !important;"
                + "float:none !important;transform:translateX(-" + miniShift + "vw) !important;}"
                + "#trackInfo.mini{width:calc(" + (100 - miniShift) + "vw - "
                + (80 + miniWidth + 4) + "px) !important;}"
                + "#trackInfo-title.mini,#trackInfo-artist.mini,#trackInfo-samplerate.mini{"
                + "width:100% !important;max-width:100% !important;"
                + "overflow:hidden !important;text-overflow:ellipsis !important;}"
                + "#playerButtons.mini .skip-backward{display:block !important;}"
                + "#playerButtons.mini .playPauseBtnWrapper{width:50px !important;"
                + "margin-left:" + buttonGap + "px !important;margin-right:0 !important;}"
                + "#playerButtons.mini .playPause{"
                + "background-color:rgba(182,182,182,.2) !important;"
                + "border-radius:100px !important;}"
                + "#playerButtons.mini .playPause.play i{padding-left:4px !important;}"
                + "#playerButtons.mini .skip-forward{margin-left:" + buttonGap + "px !important;}";
        if (hideAudioOutput) {
            css += "#audioOuputButton{display:none !important;}";
        }

        if (fullScale != 100) {
            double z = fullScale / 100.0;
            css += "#playerButtons:not(.mini) .playPause{"
                    + "transform:scale(" + z + ") !important;"
                    + "transform-origin:center bottom !important;}"
                    + "#playerButtons:not(.mini) .skip-forward,"
                    + "#playerButtons:not(.mini) .skip-backward{"
                    + "transform:scale(" + z + ") !important;"
                    + "transform-origin:center bottom !important;}"
                    + "#footer .queueBtn{"
                    + "transform:scale(" + z + ") !important;"
                    + "transform-origin:center bottom !important;}"
                    + ".searchBtn{"
                    + "transform:scale(" + z + ") !important;"
                    + "transform-origin:center bottom !important;}"
                    + "#playerSeekbar:not(.mini) .slider-track{"
                    + "height:" + px(5 * z) + " !important;}";
        }
        if (miniScale != 100) {
            double z = miniScale / 100.0;
            css += "#playerButtons.mini .playPauseBtnWrapper{"
                    + "width:" + px(50 * z) + " !important;"
                    + "padding-top:0 !important;}"
                    + "#playerButtons.mini .playPause{"
                    + "width:" + px(50 * z) + " !important;"
                    + "height:" + px(50 * z) + " !important;}"
                    + "#playerButtons.mini .skip-forward,"
                    + "#playerButtons.mini .skip-backward{"
                    + "width:" + px(25 * z) + " !important;"
                    + "padding-top:0 !important;}"
                    + "#playerButtons.mini .playPause{"
                    + "display:flex !important;align-items:center !important;"
                    + "justify-content:center !important;"
                    + "transform:translateY(" + px(70 - 50 * z) + ") !important;}"
                    + "#playerButtons.mini .skip-forward,"
                    + "#playerButtons.mini .skip-backward{"
                    + "position:relative !important;}"
                    + "#playerButtons.mini .skip-forward .fa,"
                + "#playerButtons.mini .skip-backward .fa{"
                + "position:absolute !important;left:50% !important;"
                + "top:" + px(Math.max(0, 67.2 - 33.6 * z)) + " !important;"
                + "transform:translateX(-50%) !important;"
                + "margin:0 !important;}"
                + "#playerButtons.mini .fa{font-size:" + px(20 * z) + " !important;}";
        }
        // Add bottom padding inside the anchored footer, below the format row.
        // The footer grows upward and its background covers the padding, so no
        // transparent strip appears under the mini player.
        css += PlayerLayout.formatRowSpacingCss(formatSpacing);
        String body = "s.disabled=false;s.textContent=" + JSONObject.quote(css) + ";";
        String script = "(function(){var id='vb-ui-scale';"
                + "var s=document.getElementById(id);"
                + "if(!s){s=document.createElement('style');s.id=id;document.head.appendChild(s);}"
                + body + "})();";
        webView.evaluateJavascript(script, null);
    }

    private String px(double value) {
        return String.format(Locale.US, "%.1fpx", value);
    }

    private int clamp(int value, int min, int max) {
        return Math.max(min, Math.min(max, value));
    }

    private String buildTileGridCss(int scale) {
        StringBuilder css = new StringBuilder();
        css.append("#browse .music-card__wrapper > .music-card{"
                + "width:100% !important;"
                + "margin-left:0 !important;"
                + "margin-right:0 !important;}");
        appendTileGridBlock(css, 2, scale, "(max-width: 499.98px)");
        appendTileGridBlock(css, 3, scale, "(min-width: 500px) and (max-width: 767.98px)");
        appendTileGridBlock(css, 4, scale, "(min-width: 768px) and (max-width: 990px)");
        appendTileGridBlock(css, 6, scale, "(min-width: 991px)");
        return css.toString();
    }

    private void appendTileGridBlock(StringBuilder css, int columns, int scale, String media) {
        int n = Math.max(columns, (int) Math.round(columns * 100.0 / scale));
        css.append("@media ").append(media).append("{")
                .append("#browse .main__row > .music-card__wrapper{")
                .append("flex:0 0 calc((100% - ").append((n - 1) * 12).append("px) / ")
                .append(n).append(") !important;")
                .append("margin-right:12px !important;")
                .append("margin-bottom:16px !important;}")
                .append("#browse .main__row > .music-card__wrapper:nth-child(")
                .append(n).append("n){margin-right:0 !important;}")
                .append("}");
    }

    private String loadAsset(String name) {
        try (InputStream input = getAssets().open(name);
             ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int read;
            while ((read = input.read(buffer)) != -1) {
                output.write(buffer, 0, read);
            }
            return new String(output.toByteArray(), StandardCharsets.UTF_8);
        } catch (Exception exception) {
            return null;
        }
    }

    private void retryPendingSearch() {
        if (pendingVoiceQuery == null || webView == null || loadedUrl == null) {
            return;
        }
        String currentUrl = webView.getUrl();
        if (currentUrl == null || !currentUrl.contains(SEARCH_PATH)) {
            webView.loadUrl(loadedUrl + SEARCH_PATH);
        }
    }

    private void injectVoiceQuery(String query) {
        if (webView == null || query == null || query.isEmpty()) {
            return;
        }
        String script = VOICE_SEARCH_SCRIPT.replace("__QUERY__", JSONObject.quote(query));
        webView.evaluateJavascript(script, null);
        handler.postDelayed(this::hideKeyboard, 600);
        handler.postDelayed(this::hideKeyboard, 1500);
    }

    private void hideKeyboard() {
        if (webView == null) {
            return;
        }
        webView.clearFocus();
        try {
            InputMethodManager imm = (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
            if (imm != null) {
                imm.hideSoftInputFromWindow(webView.getWindowToken(), 0);
            }
        } catch (Exception ignored) {
            // Keyboard may be controlled by the recognizer dialog.
        }
    }

    private void reloadPage() {
        if (loadedUrl == null) {
            openSettings();
            return;
        }
        hideError();
        progressBar.setVisibility(View.VISIBLE);
        progressBar.setProgress(0);
        showFloatingButton();
        showVoiceSearchButton();
        webView.reload();
        scheduleLoadTimeout(loadedUrl);
    }

    private void loadUrl(String url) {
        cancelLoadTimeout();
        hideError();
        loadedUrl = url;
        progressBar.setVisibility(View.VISIBLE);
        progressBar.setProgress(0);
        showFloatingButton();
        showVoiceSearchButton();
        webView.loadUrl(url);
        scheduleLoadTimeout(url);
    }

    private void goBackOrFinish() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            finish();
        }
    }

    private void scheduleLoadTimeout(String url) {
        cancelLoadTimeout();
        loadTimeout = () -> {
            if (loadedUrl != null && errorPanel.getVisibility() != View.VISIBLE) {
                showError(
                        getString(R.string.timeout_title),
                        getString(R.string.timeout_message, url),
                        true
                );
            }
        };
        handler.postDelayed(loadTimeout, LOAD_TIMEOUT_MS);
    }

    private void cancelLoadTimeout() {
        if (loadTimeout != null) {
            handler.removeCallbacks(loadTimeout);
            loadTimeout = null;
        }
    }

    private void showNoAddressError() {
        showError(
                getString(R.string.no_address_title),
                getString(R.string.no_address_message),
                false
        );
    }

    private void showError(String title, String message, boolean showRetry) {
        cancelLoadTimeout();
        hideFloatingButtonImmediately();
        hideVoiceSearchButton();
        if (quickActionsBar != null) {
            quickActionsBar.setVisibility(View.INVISIBLE);
        }
        pendingVoiceQuery = null;
        progressBar.setVisibility(View.GONE);
        errorTitle.setText(title);
        errorMessage.setText(message);
        retryButton.setVisibility(showRetry ? View.VISIBLE : View.GONE);
        errorPanel.setVisibility(View.VISIBLE);
    }

    private void hideError() {
        errorPanel.setVisibility(View.GONE);
        updateQuickActionsBarVisibility();
    }

    private void showFloatingButton() {
        if (floatingMenuButton == null) {
            return;
        }
        handler.removeCallbacks(floatingHideRunnable);
        floatingMenuButton.animate().cancel();
        floatingMenuButton.setVisibility(View.VISIBLE);
        floatingMenuButton.setAlpha(1f);
        handler.postDelayed(floatingHideRunnable, FLOATING_AUTOHIDE_MS);
    }

    private void hideFloatingButton() {
        if (floatingMenuButton == null || floatingMenuButton.getVisibility() != View.VISIBLE) {
            return;
        }
        floatingMenuButton.animate().cancel();
        floatingMenuButton.animate()
                .alpha(0f)
                .setDuration(200)
                .withEndAction(() -> {
                    if (floatingMenuButton != null
                            && floatingMenuButton.getVisibility() == View.VISIBLE
                            && floatingMenuButton.getAlpha() == 0f) {
                        floatingMenuButton.setVisibility(View.INVISIBLE);
                    }
                })
                .start();
    }

    private void hideFloatingButtonImmediately() {
        if (floatingMenuButton == null) {
            return;
        }
        handler.removeCallbacks(floatingHideRunnable);
        floatingMenuButton.animate().cancel();
        floatingMenuButton.setAlpha(1f);
        floatingMenuButton.setVisibility(View.INVISIBLE);
    }

    private void showVoiceSearchButton() {
        if (voiceSearchButton != null) {
            boolean visible = errorPanel.getVisibility() != View.VISIBLE
                    && !bluetoothInputActive && !voiceOverlayOpen;
            voiceSearchButton.setVisibility(visible ? View.VISIBLE : View.INVISIBLE);
        }
        updateQuickActionsBarVisibility();
    }

    private void hideVoiceSearchButton() {
        if (voiceSearchButton != null) {
            voiceSearchButton.setVisibility(View.INVISIBLE);
        }
        updateQuickActionsBarVisibility();
    }

    public final class BluetoothBridge {
        @JavascriptInterface
        public void onState(final String json) {
            runOnUiThread(() -> applyBluetoothState(json));
        }

        @JavascriptInterface
        public void onBusy(final boolean busy) {
            runOnUiThread(() -> {
                bluetoothInputBusy = busy;
                updateBluetoothButtonUi();
            });
        }

        @JavascriptInterface
        public void onError(final String message) {
            runOnUiThread(() -> {
                if (message != null && !message.isEmpty()) {
                    Toast.makeText(MainActivity.this, message, Toast.LENGTH_LONG).show();
                }
            });
        }
    }

    public final class VoiceOverlayBridge {
        @JavascriptInterface
        public void setOverlayOpen(final boolean open) {
            runOnUiThread(() -> {
                voiceOverlayOpen = open;
                if (open) {
                    hideVoiceSearchButton();
                } else {
                    showVoiceSearchButton();
                }
            });
        }

        @JavascriptInterface
        public void onVoicePauseReady(final boolean wasPlaying) {
            runOnUiThread(() -> finishVoicePause(wasPlaying));
        }

        @JavascriptInterface
        public void onVoiceOverlayClosed(final String outcome) {
            runOnUiThread(() -> {
                // A cancelled or empty search returns to the paused track.
                // After a failed launch the queue may already have changed,
                // so do not blindly resume it and surprise the listener.
                if ("played".equals(outcome) || "failed".equals(outcome)) {
                    voiceWasPlayingBeforePause = false;
                } else {
                    resumeVoicePlaybackIfNeeded();
                }
            });
        }
    }

    private void injectBluetoothBridge() {
        if (webView == null || webView.getUrl() == null) {
            return;
        }
        String script = loadAsset("bluetooth_bridge.js");
        if (script == null) {
            return;
        }
        webView.evaluateJavascript(script, null);
    }

    private void injectSourceBadge() {
        if (webView == null || webView.getUrl() == null) {
            return;
        }
        String script = loadAsset("source_badge.js");
        if (script == null) {
            return;
        }
        webView.evaluateJavascript(script, null);
    }

    private void refreshBluetoothBridge() {
        if (webView == null || errorPanel.getVisibility() == View.VISIBLE) {
            return;
        }
        webView.evaluateJavascript(
                "(function(){try{if(window.VolumioBrowserBluetooth"
                        + "&&window.VolumioBrowserBluetooth.refresh){"
                        + "window.VolumioBrowserBluetooth.refresh();}}catch(e){}})()",
                null);
    }

    private void toggleBluetoothInput() {
        if (bluetoothInputButton == null) {
            return;
        }
        if (!bluetoothInputAvailable) {
            Toast.makeText(this, R.string.bluetooth_input_unavailable, Toast.LENGTH_LONG).show();
            return;
        }
        if (bluetoothInputBusy || bluetoothInputStarting) {
            return;
        }
        if (webView == null) {
            return;
        }
        bluetoothInputBusy = true;
        updateBluetoothButtonUi();
        webView.evaluateJavascript(
                "(function(){try{if(window.VolumioBrowserBluetooth){"
                        + "window.VolumioBrowserBluetooth.toggle();}}catch(e){}})()",
                null);
    }

    private void switchBluetoothTarget() {
        if (bluetoothInputButton == null) {
            return;
        }
        if (!bluetoothInputAvailable) {
            Toast.makeText(this, R.string.bluetooth_input_unavailable, Toast.LENGTH_LONG).show();
            return;
        }
        if (bluetoothInputBusy || bluetoothInputStarting) {
            return;
        }
        if (webView == null) {
            return;
        }
        bluetoothInputButton.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS);
        bluetoothInputBusy = true;
        updateBluetoothButtonUi();
        webView.evaluateJavascript(
                "(function(){try{if(window.VolumioBrowserBluetooth"
                        + "&&window.VolumioBrowserBluetooth.switchTarget){"
                        + "window.VolumioBrowserBluetooth.switchTarget();}}catch(e){}})()",
                null);
    }

    private void applyBluetoothState(String json) {
        if (json == null) {
            return;
        }
        try {
            JSONObject root = new JSONObject(json);
            if (!root.optBoolean("available", false)) {
                bluetoothInputAvailable = false;
                bluetoothInputActive = false;
                bluetoothInputArmed = false;
                bluetoothInputStarting = false;
                bluetoothInputStreamActive = false;
                bluetoothOutputStreamActive = false;
                bluetoothInputOutputActive = false;
                bluetoothInputBusy = false;
                bluetoothInputTargetConnected = false;
                bluetoothInputLastTarget = "input";
                bluetoothInputError = "";
                bluetoothInputLastNotice = "";
                updateBluetoothButtonVisibility();
                updateBluetoothButtonUi();
                showVoiceSearchButton();
                return;
            }
            bluetoothInputAvailable = true;
            JSONObject input = root.optJSONObject("input");
            if (input == null) input = new JSONObject();
            JSONObject output = root.optJSONObject("output");
            if (output == null) output = new JSONObject();
            bluetoothInputActive = input.optBoolean("active", false);
            bluetoothInputArmed = input.optBoolean("armed", false);
            bluetoothInputStarting = input.optBoolean("starting", false);
            bluetoothInputStreamActive = input.optBoolean("streamActive", false);
            bluetoothInputOutputActive = output.optBoolean("active", false);
            bluetoothOutputStreamActive = output.optBoolean("streamReady", false);
            bluetoothInputTargetConnected = root.optBoolean(
                    "targetConnected", root.optBoolean("targetPaired", true));
            bluetoothInputLastTarget = root.optString("lastTarget", "input");
            bluetoothInputBusy = false;
            String inputError = input.optString("error", "");
            String outputError = output.optString("error", "");
            bluetoothInputError = !inputError.isEmpty() ? inputError : outputError;
            if (!bluetoothInputError.isEmpty()
                    && !bluetoothInputError.equals(bluetoothInputLastError)) {
                bluetoothInputLastError = bluetoothInputError;
                Toast.makeText(this, bluetoothInputError, Toast.LENGTH_LONG).show();
            } else if (bluetoothInputError.isEmpty()) {
                bluetoothInputLastError = "";
            }
            String notice = root.optString("notice", "");
            if (!notice.isEmpty() && !notice.equals(bluetoothInputLastNotice)) {
                bluetoothInputLastNotice = notice;
                Toast.makeText(this, notice, Toast.LENGTH_SHORT).show();
            } else if (notice.isEmpty()) {
                bluetoothInputLastNotice = "";
            }
            updateBluetoothButtonVisibility();
            updateBluetoothButtonUi();
            if (bluetoothInputActive) {
                hideVoiceSearchButton();
            } else {
                showVoiceSearchButton();
            }
        } catch (Exception ex) {
            bluetoothInputAvailable = false;
            bluetoothInputBusy = false;
            updateBluetoothButtonVisibility();
            updateBluetoothButtonUi();
        }
    }

    private void updateBluetoothButtonVisibility() {
        if (bluetoothInputContainer == null) {
            return;
        }
        SharedPreferences preferences = getSharedPreferences(SettingsActivity.PREFS, MODE_PRIVATE);
        boolean showInSettings = preferences.getBoolean(
                SettingsActivity.KEY_SHOW_BLUETOOTH_BUTTON, true);
        boolean visible = bluetoothInputAvailable && bluetoothInputTargetConnected && showInSettings
                && errorPanel.getVisibility() != View.VISIBLE;
        bluetoothInputContainer.setVisibility(visible ? View.VISIBLE : View.INVISIBLE);
        updateQuickActionsBarVisibility();
    }

    private void updateQuickActionsBarVisibility() {
        if (quickActionsBar == null) {
            return;
        }
        boolean voiceVisible = voiceSearchButton != null
                && voiceSearchButton.getVisibility() == View.VISIBLE;
        boolean bluetoothVisible = bluetoothInputContainer != null
                && bluetoothInputContainer.getVisibility() == View.VISIBLE;
        boolean visible = errorPanel.getVisibility() != View.VISIBLE
                && (voiceVisible || bluetoothVisible);
        quickActionsBar.setVisibility(visible ? View.VISIBLE : View.INVISIBLE);
    }

    private void updateBluetoothButtonUi() {
        if (bluetoothInputButton == null || bluetoothInputLabel == null) {
            return;
        }
        boolean targetOutput = "output".equals(bluetoothInputLastTarget);
        int labelRes;
        int tintRes;
        if (bluetoothInputBusy || bluetoothInputStarting) {
            labelRes = R.string.bluetooth_input_busy;
            tintRes = R.color.status_waiting;
        } else if (targetOutput) {
            if (bluetoothInputOutputActive) {
                if (bluetoothOutputStreamActive) {
                    labelRes = R.string.bluetooth_input_output;
                    tintRes = R.color.status_active;
                } else {
                    labelRes = R.string.bluetooth_input_waiting;
                    tintRes = R.color.status_waiting;
                }
            } else {
                labelRes = R.string.bluetooth_input_output;
                tintRes = R.color.accent;
            }
        } else if (bluetoothInputActive) {
            if (bluetoothInputStreamActive) {
                labelRes = R.string.bluetooth_input_active;
                tintRes = R.color.status_active;
            } else {
                labelRes = R.string.bluetooth_input_waiting;
                tintRes = R.color.status_waiting;
            }
        } else if (bluetoothInputArmed) {
            labelRes = R.string.bluetooth_input_waiting;
            tintRes = R.color.status_waiting;
        } else if (bluetoothInputStreamActive) {
            labelRes = R.string.bluetooth_input_ready;
            tintRes = R.color.status_waiting;
        } else {
            labelRes = R.string.bluetooth_input_off;
            tintRes = R.color.accent;
        }
        bluetoothInputLabel.setText(labelRes);
        bluetoothInputButton.setContentDescription(getString(labelRes));
        bluetoothInputButton.setImageResource(targetOutput
                ? R.drawable.ic_headphones : R.drawable.ic_phone);
        bluetoothInputButton.setImageTintList(ColorStateList.valueOf(getColor(tintRes)));
        boolean disabled = bluetoothInputBusy || bluetoothInputStarting;
        bluetoothInputButton.setEnabled(!disabled);
        bluetoothInputButton.setAlpha(disabled ? 0.55f : 0.92f);
    }

}
