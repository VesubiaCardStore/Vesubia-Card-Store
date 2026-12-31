(() => {
    "use strict";

    // VESUBIA DIGITAL SCAN — détection automatique + coins ajustables
    // Le fond est rendu transparent par un masque de carte arrondi.

    const openButton = document.getElementById("auto-scan-open");
    const closeButton = document.getElementById("auto-scan-close");
    const panel = document.getElementById("auto-scan-panel");
    const video = document.getElementById("auto-scan-video");
    const overlay = document.getElementById("auto-scan-overlay");
    const status = document.getElementById("auto-scan-status");
    const result = document.getElementById("auto-scan-result");
    const preview = document.getElementById("auto-scan-preview");
    const retryButton = document.getElementById("auto-scan-retry");
    const productInput = document.getElementById("product-image");

    if (!openButton || !panel || !video || !overlay || !status ||
        !result || !preview || !productInput) {
        console.error("Vesubia Scan : éléments HTML manquants.");
        return;
    }

    const ctx = overlay.getContext("2d");
    const cameraBox = video.parentElement;

    let stream = null;
    let worker = null;
    let workerUrl = null;
    let workerReady = false;
    let corners = [];
    let dragging = -1;
    let busy = false;
    let previewUrl = null;
    let finalBlob = null;
    let saveButton = null;
    let photoCanvas = null;
    let editor = null;
    let takeButton = null;
    let validateButton = null;
    let retakeButton = null;
    let mode = "closed";
    let detectionFinished = false;
    let manualCorrectionNeeded = false;

    function setStatus(message) {
        status.textContent = message;
    }

    function addButton(id, label, handler) {
        const button = document.createElement("button");
        button.type = "button";
        button.id = id;
        button.textContent = label;
        button.style.cssText =
            "padding:12px 20px;margin:8px;color:#e2c58e;background:#171719;" +
            "border:1px solid #9b8255;border-radius:8px;font-weight:600;cursor:pointer;";
        button.addEventListener("click", handler);
        return button;
    }

    function ensureButtons() {
        const actions = panel.querySelector(".auto-scan-actions") || panel;

        if (!takeButton) {
            takeButton = addButton(
                "auto-scan-take",
                "Prendre la photo",
                takePhoto
            );
            actions.appendChild(takeButton);
        }

        if (!validateButton) {
            validateButton = addButton(
                "auto-scan-validate",
                "Redresser et détourer",
                validatePhoto
            );
            actions.appendChild(validateButton);
        }

        if (!retakeButton) {
            retakeButton = addButton(
                "auto-scan-retake",
                "Reprendre la photo",
                retakePhoto
            );
            actions.appendChild(retakeButton);
        }

        updateButtons();
    }

    function updateButtons() {
        if (takeButton) {
            takeButton.hidden = mode !== "camera";
            takeButton.disabled = !workerReady || busy;
            takeButton.style.opacity = takeButton.disabled ? "0.5" : "1";
        }

        if (validateButton) {
            validateButton.hidden = mode !== "editor" || !manualCorrectionNeeded;
            validateButton.disabled = busy || !workerReady || !detectionFinished;
            validateButton.style.opacity = validateButton.disabled ? "0.5" : "1";
        }

        if (retakeButton) {
            retakeButton.hidden = mode !== "editor";
        }
    }

    function stopWorker() {
        if (worker) {
            worker.terminate();
            worker = null;
        }

        if (workerUrl) {
            URL.revokeObjectURL(workerUrl);
            workerUrl = null;
        }

        workerReady = false;
        busy = false;
    }

    function stopCamera() {
        if (stream) {
            stream.getTracks().forEach(track => track.stop());
            stream = null;
        }

        video.pause();
        video.srcObject = null;
    }

    function clearOverlay() {
        ctx.clearRect(0, 0, overlay.width, overlay.height);
    }

    function removeEditor() {
        if (editor) {
            editor.remove();
            editor = null;
        }

        if (overlay.parentElement !== cameraBox) {
            cameraBox.appendChild(overlay);
        }

        photoCanvas = null;
        overlay.style.display = "none";
        overlay.style.pointerEvents = "none";

        if (video) {
            video.style.display = "block";
        }
    }

    function closeScanner() {
        stopCamera();
        stopWorker();
        removeEditor();

        panel.hidden = true;
        mode = "closed";

        clearOverlay();
        updateButtons();
    }

    function drawGuide() {
        const w = overlay.width;
        const h = overlay.height;

        clearOverlay();

        const ratio = 0.72;
        let guideH = h * 0.78;
        let guideW = guideH * ratio;

        if (guideW > w * 0.82) {
            guideW = w * 0.82;
            guideH = guideW / ratio;
        }

        const x = (w - guideW) / 2;
        const y = (h - guideH) / 2;

        const line = Math.max(4, w / 350);
        const corner = Math.min(guideW, guideH) * 0.09;

        ctx.save();

        ctx.fillStyle = "rgba(0,0,0,0.28)";
        ctx.fillRect(0, 0, w, h);
        ctx.clearRect(x, y, guideW, guideH);

        ctx.strokeStyle = "#35e58b";
        ctx.lineWidth = line;
        ctx.strokeRect(x, y, guideW, guideH);

        ctx.lineWidth = line * 2;

        [
            [x, y, 1, 1],
            [x + guideW, y, -1, 1],
            [x + guideW, y + guideH, -1, -1],
            [x, y + guideH, 1, -1]
        ].forEach(([px, py, dx, dy]) => {
            ctx.beginPath();
            ctx.moveTo(px + dx * corner, py);
            ctx.lineTo(px, py);
            ctx.lineTo(px, py + dy * corner);
            ctx.stroke();
        });

        ctx.restore();
    }

    function fallbackCorners() {
        const w = overlay.width;
        const h = overlay.height;
        const ratio = 0.72;

        let boxH = h * 0.78;
        let boxW = boxH * ratio;

        if (boxW > w * 0.82) {
            boxW = w * 0.82;
            boxH = boxW / ratio;
        }

        const left = (w - boxW) / 2;
        const top = (h - boxH) / 2;

        corners = [
            { x: left, y: top },
            { x: left + boxW, y: top },
            { x: left + boxW, y: top + boxH },
            { x: left, y: top + boxH }
        ];
    }

    function roundedRectPath(context, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);

    context.beginPath();
    context.moveTo(x + r, y);
    context.lineTo(x + w - r, y);
    context.quadraticCurveTo(x + w, y, x + w, y + r);
    context.lineTo(x + w, y + h - r);
    context.quadraticCurveTo(
        x + w,
        y + h,
        x + w - r,
        y + h
    );
    context.lineTo(x + r, y + h);
    context.quadraticCurveTo(
        x,
        y + h,
        x,
        y + h - r
    );
    context.lineTo(x, y + r);
    context.quadraticCurveTo(x, y, x + r, y);
    context.closePath();
}

// Bouton d'enregistrement ajouté automatiquement au résultat.
function ensureSaveButton() {
    if (saveButton) return;

    saveButton = addButton(
        "auto-scan-save",
        "Enregistrer dans ma galerie",
        saveToGallery
    );

    saveButton.style.background = "#8f1d2c";
    saveButton.style.color = "#fff";
    saveButton.style.borderColor = "#c94b5b";

    result.appendChild(saveButton);
}

// Enregistrement dans Photos sur iPhone via le menu de partage.
async function saveToGallery() {
    if (!finalBlob) return;

    const file = new File(
        [finalBlob],
        "vesubia-carte-scan.png",
        {
            type: "image/png",
            lastModified: Date.now()
        }
    );

    if (
        navigator.canShare &&
        navigator.canShare({ files: [file] }) &&
        navigator.share
    ) {
        try {
            await navigator.share({
                files: [file],
                title: "Carte numérisée — Vesubia"
            });

            setStatus(
                "Menu de partage ouvert : choisis « Enregistrer l’image » pour l’ajouter à Photos."
            );

            return;

        } catch (error) {
            if (error && error.name === "AbortError") return;

            console.warn(
                "Partage impossible, téléchargement de secours :",
                error
            );
        }
    }

    // Solution de secours sur les navigateurs sans partage de fichiers.
    const url = URL.createObjectURL(finalBlob);

    const link = document.createElement("a");
    link.href = url;
    link.download = "vesubia-carte-scan.png";

    document.body.appendChild(link);
    link.click();
    link.remove();

    setTimeout(() => URL.revokeObjectURL(url), 1500);

    setStatus(
        "Téléchargement lancé. Ouvre l’image téléchargée pour l’enregistrer dans ta galerie."
    );
}

async function finishCapture(data) {
    try {
        const output = document.createElement("canvas");

        output.width = data.width;
        output.height = data.height;

        const octx = output.getContext("2d");

        octx.putImageData(
            new ImageData(
                new Uint8ClampedArray(data.pixels),
                data.width,
                data.height
            ),
            0,
            0
        );

        // Le masque ne touche que l'extérieur : le noir présent dans l'illustration reste intact.
        octx.globalCompositeOperation = "destination-in";

        const radius = Math.round(data.cardWidth * 0.035);

        roundedRectPath(
            octx,
            data.pad,
            data.pad,
            data.cardWidth,
            data.cardHeight,
            radius
        );

        octx.fillStyle = "#fff";
        octx.fill();

        octx.globalCompositeOperation = "source-over";

        const blob = await new Promise((resolve, reject) => {
            output.toBlob(
                b => b
                    ? resolve(b)
                    : reject(new Error("Impossible d'exporter le PNG.")),
                "image/png"
            );
        });

        if (blob.size > 5 * 1024 * 1024) {
            throw new Error(
                "Le PNG dépasse la limite de 5 Mo. Réduis légèrement la résolution."
            );
        }

        finalBlob = blob;

        const file = new File(
            [blob],
            "vesubia-scan.png",
            {
                type: "image/png",
                lastModified: Date.now()
            }
        );

        const transfer = new DataTransfer();
        transfer.items.add(file);

        productInput.files = transfer.files;

        productInput.dispatchEvent(
            new Event("change", { bubbles: true })
        );

        if (previewUrl) {
            URL.revokeObjectURL(previewUrl);
        }

        previewUrl = URL.createObjectURL(blob);
        preview.src = previewUrl;

        preview.style.cssText =
            "display:block;width:min(100%,420px);max-height:70vh;" +
            "height:auto;object-fit:contain;margin:16px auto;" +
            "border-radius:12px;" +
            "background:repeating-conic-gradient(#ddd 0% 25%,#fff 0% 50%) 50% / 16px 16px;";

        result.hidden = false;
        result.style.display = "block";
        result.style.visibility = "visible";
        result.style.opacity = "1";

        panel.hidden = true;
        panel.style.display = "none";

        ensureSaveButton();
        saveButton.hidden = false;

        stopCamera();
        stopWorker();
        removeEditor();

        mode = "closed";

        setStatus(
            "Carte détourée avec succès. Tu peux l’enregistrer dans ta galerie."
        );

    } catch (error) {
        busy = false;
        updateButtons();

        setStatus(
            error.message || "Impossible de finaliser la photo."
        );

        console.error("Finalisation Vesubia :", error);
    }
}

openButton.addEventListener("click", startCamera);

closeButton?.addEventListener("click", closeScanner);

retryButton?.addEventListener("click", () => {
    if (previewUrl) {
        URL.revokeObjectURL(previewUrl);
        previewUrl = null;
    }

    finalBlob = null;

    preview.removeAttribute("src");

    result.hidden = true;
    result.style.display = "none";

    panel.style.display = "";

    startCamera();
});

window.addEventListener("beforeunload", () => {
    stopCamera();
    stopWorker();

    if (previewUrl) {
        URL.revokeObjectURL(previewUrl);
    }
});
})();