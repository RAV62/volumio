package ru.rav62.volumiobrowser;

import java.net.MalformedURLException;
import java.net.URL;
import java.util.Locale;

/**
 * Turns what the user typed into a WebView URL.
 *
 * Accepted values: "192.168.1.22", "192.168.1.22:3000",
 * "volumio.local", "http://volumio.local", "https://volumio.local".
 */
public final class ServerConfig {
    private ServerConfig() {
    }

    public static String normalize(String rawValue) {
        if (rawValue == null) {
            return null;
        }

        String value = rawValue.trim();
        if (value.isEmpty()) {
            return null;
        }

        if (!value.matches("(?i)^[a-z][a-z0-9+.-]*://.*")) {
            value = "http://" + value;
        }

        try {
            URL url = new URL(value);
            String protocol = url.getProtocol().toLowerCase(Locale.ROOT);
            if (!protocol.equals("http") && !protocol.equals("https")) {
                return null;
            }
            if (url.getUserInfo() != null) {
                return null;
            }
            String host = url.getHost();
            if (host == null || host.isEmpty()) {
                return null;
            }

            StringBuilder result = new StringBuilder(protocol).append("://").append(host);
            if (url.getPort() != -1) {
                result.append(':').append(url.getPort());
            }
            return result.toString();
        } catch (MalformedURLException exception) {
            return null;
        }
    }
}
