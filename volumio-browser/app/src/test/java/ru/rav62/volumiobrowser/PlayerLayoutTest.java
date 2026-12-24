package ru.rav62.volumiobrowser;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

public class PlayerLayoutTest {
    @Test
    public void zeroLiftLeavesFooterUntouched() {
        assertEquals("", PlayerLayout.footerLiftCss(0));
        assertEquals("", PlayerLayout.footerLiftCss(-10));
    }

    @Test
    public void positiveLiftMovesTheRealFooterUpward() {
        assertEquals(
                "#footer{transform:translateY(-32px) !important;}",
                PlayerLayout.footerLiftCss(32));
    }
}
