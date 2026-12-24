package ru.rav62.volumiobrowser;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

public class PlayerLayoutTest {
    @Test
    public void zeroSpacingLeavesFooterUntouched() {
        assertEquals("", PlayerLayout.formatRowSpacingCss(0));
        assertEquals("", PlayerLayout.formatRowSpacingCss(-10));
    }

    @Test
    public void positiveSpacingAddsRealBottomPaddingToTheMiniPlayerFooter() {
        assertEquals(
                "#footer.mini{box-sizing:content-box !important;padding-bottom:8px !important;}",
                PlayerLayout.formatRowSpacingCss(8));
    }
}
