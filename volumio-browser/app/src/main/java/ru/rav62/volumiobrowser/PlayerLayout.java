package ru.rav62.volumiobrowser;

/** CSS applied inside the Volumio page for controls that overflow the WebUI. */
final class PlayerLayout {
    private PlayerLayout() {
    }

    /**
     * Adds real bottom padding to the mini-player footer, below the format row
     * (FLAC/MP3 and audio parameters). The footer stays anchored to the bottom
     * edge and grows upward; its background fills the new padding, so there is
     * no transparent strip below it. Content-box keeps the existing content
     * height intact while adding the requested space.
     */
    static String formatRowSpacingCss(int spacingDp) {
        if (spacingDp <= 0) {
            return "";
        }
        return "#footer.mini{box-sizing:content-box !important;padding-bottom:"
                + spacingDp + "px !important;}";
    }
}
