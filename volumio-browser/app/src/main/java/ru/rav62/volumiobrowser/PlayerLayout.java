package ru.rav62.volumiobrowser;

/** CSS applied inside the Volumio page for controls that overflow the WebUI. */
final class PlayerLayout {
    private PlayerLayout() {
    }

    /**
     * Moves the actual player footer up by the requested CSS-pixel distance.
     * The native WebView stays full-screen, so no separate black inset exists.
     */
    static String footerLiftCss(int bottomLiftDp) {
        if (bottomLiftDp <= 0) {
            return "";
        }
        return "#footer{transform:translateY(-" + bottomLiftDp + "px) !important;}";
    }
}
