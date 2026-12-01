
/* ===== VESUBIA COOKIE CONSENT ===== */

(() => {

    const STORAGE_KEY = "vesubia_cookie_consent_v1";

    const box = document.getElementById("cookieBox");
    const overlay = document.getElementById("cookieOverlay");
    const preferences = document.getElementById("cookiePreferences");

    const accept = document.getElementById("cookieAccept");
    const reject = document.getElementById("cookieReject");
    const customize = document.getElementById("cookieCustomize");
    const save = document.getElementById("cookieSave");
    const cancel = document.getElementById("cookieCancel");

    const analytics = document.getElementById("cookieAnalytics");
    const marketing = document.getElementById("cookieMarketing");

    if (!box || !overlay) return;

    function getConsent() {
        try {
            return JSON.parse(localStorage.getItem(STORAGE_KEY));
        } catch {
            return null;
        }
    }

    function showBanner() {
        box.hidden = false;
        overlay.hidden = false;
        preferences.hidden = true;
    }

    function hideBanner() {
        box.hidden = true;
        overlay.hidden = true;
        preferences.hidden = true;
    }

    function saveConsent(data) {
        const consent = {
            necessary: true,
            analytics: !!data.analytics,
            marketing: !!data.marketing,
            updatedAt: new Date().toISOString()
        };

        localStorage.setItem(STORAGE_KEY, JSON.stringify(consent));

        hideBanner();

        /*
         * Les préférences sont enregistrées ici.
         * Les scripts facultatifs devront être reliés
         * à ces autorisations avant leur activation.
         */
        window.dispatchEvent(
            new CustomEvent("vesubiaConsentUpdated", {
                detail: consent
            })
        );
    }

    const existingConsent = getConsent();

    if (!existingConsent) {
        showBanner();
    }

    accept.addEventListener("click", () => {
        saveConsent({
            analytics: true,
            marketing: true
        });
    });

    reject.addEventListener("click", () => {
        saveConsent({
            analytics: false,
            marketing: false
        });
    });

    customize.addEventListener("click", () => {
        preferences.hidden = false;
    });

    cancel.addEventListener("click", () => {
        preferences.hidden = true;
    });

    save.addEventListener("click", () => {
        saveConsent({
            analytics: analytics.checked,
            marketing: marketing.checked
        });
    });

    /* Permet de rouvrir les préférences */
    document.addEventListener("click", (event) => {

        const link = event.target.closest("[data-cookie-settings]");

        if (!link) return;

        event.preventDefault();

        const current = getConsent();

        analytics.checked = !!current?.analytics;
        marketing.checked = !!current?.marketing;

        showBanner();
        preferences.hidden = false;
    });

})();
