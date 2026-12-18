package ru.rav62.volumiobrowser;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import org.junit.Test;

public class ServerConfigTest {
    @Test
    public void addsHttpScheme() {
        assertEquals("http://192.168.1.22", ServerConfig.normalize("192.168.1.22"));
        assertEquals("http://volumio.local", ServerConfig.normalize("  volumio.local  "));
    }

    @Test
    public void keepsPortAndHttps() {
        assertEquals("http://192.168.1.22:3000", ServerConfig.normalize("192.168.1.22:3000"));
        assertEquals("https://volumio.local", ServerConfig.normalize("https://volumio.local/some/path"));
    }

    @Test
    public void rejectsInvalidValues() {
        assertNull(ServerConfig.normalize(null));
        assertNull(ServerConfig.normalize("   "));
        assertNull(ServerConfig.normalize("ftp://192.168.1.22"));
        assertNull(ServerConfig.normalize("http://user:password@192.168.1.22"));
    }
}
