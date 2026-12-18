package ru.rav62.volumiobrowser;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * Minimal Yandex SpeechKit v1 client for short LPCM utterances.
 */
public final class SpeechKit {
    private static final String ENDPOINT =
            "https://stt.api.cloud.yandex.net/speech/v1/stt:recognize"
                    + "?lang=ru-RU&format=lpcm&sampleRateHertz=16000&topic=general";

    private SpeechKit() {
    }

    public static String recognize(String apiKey, byte[] pcm16kMono) throws IOException {
        if (apiKey == null || apiKey.trim().isEmpty()) {
            throw new IOException("Не указан API-ключ SpeechKit");
        }
        if (pcm16kMono == null || pcm16kMono.length == 0) {
            throw new IOException("Нет аудио для распознавания");
        }

        HttpURLConnection connection = (HttpURLConnection) new URL(ENDPOINT).openConnection();
        connection.setRequestMethod("POST");
        connection.setConnectTimeout(15_000);
        connection.setReadTimeout(30_000);
        connection.setDoOutput(true);
        connection.setUseCaches(false);
        connection.setFixedLengthStreamingMode(pcm16kMono.length);
        connection.setRequestProperty("Authorization", "Api-Key " + apiKey.trim());
        connection.setRequestProperty("Content-Type", "audio/lpcm");
        connection.setRequestProperty("Accept", "application/json");

        try {
            try (OutputStream output = connection.getOutputStream()) {
                output.write(pcm16kMono);
            }

            int code = connection.getResponseCode();
            InputStream stream = code >= 200 && code < 300
                    ? connection.getInputStream()
                    : connection.getErrorStream();
            String body = readAll(stream);

            if (code < 200 || code >= 300) {
                String message = "SpeechKit HTTP " + code;
                try {
                    JSONObject error = new JSONObject(body);
                    if (error.has("error_message")) {
                        message += ": " + error.optString("error_message");
                    }
                } catch (JSONException ignored) {
                    // Keep the HTTP status if the server did not return JSON.
                }
                throw new IOException(message);
            }

            try {
                JSONObject json = new JSONObject(body);
                String result = json.optString("result", "").trim();
                if (result.isEmpty()) {
                    throw new IOException("SpeechKit не распознал речь");
                }
                return result;
            } catch (JSONException exception) {
                throw new IOException("SpeechKit вернул некорректный ответ");
            }
        } finally {
            connection.disconnect();
        }
    }

    private static String readAll(InputStream stream) throws IOException {
        if (stream == null) {
            return "";
        }
        try (InputStream input = stream; ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[4096];
            int read;
            while ((read = input.read(buffer)) != -1) {
                output.write(buffer, 0, read);
            }
            return new String(output.toByteArray(), StandardCharsets.UTF_8);
        }
    }
}
