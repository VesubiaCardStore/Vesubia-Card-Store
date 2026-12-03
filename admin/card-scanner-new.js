(() => {
    "use strict";

    // VESUBIA CARD STORE — SCANNER À CADRAGE MANUEL
    // Les quatre poignées sont déplacées au doigt ou à la souris.
    // OpenCV sert uniquement à redresser la photo après validation.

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

    if (!openButton || !panel || !video || !overlay ||
        !status || !result || !preview || !productInput) {
        console.error("Vesubia Scan : éléments HTML manquants.");
        return;
    }

    const ctx = overlay.getContext("2d");
    let stream = null;
    let worker = null;
    let workerUrl = null;
    let corners = [];
    let dragging = -1;
    let busy = false;
    let previewUrl = null;
    let validateButton = null;

    function setStatus(message) {
        status.textContent = message;
    }

    function ensureValidateButton() {
        const actions = panel.querySelector(".auto-scan-actions") || panel;
        if (validateButton) return;

        validateButton = document.createElement("button");
        validateButton.type = "button";
        validateButton.id = "auto-scan-validate";
        validateButton.textContent = "Valider la numérisation";
        validateButton.style.cssText =
            "padding:12px 20px;margin:8px;color:#e2c58e;background:#171719;" +
            "border:1px solid #9b8255;border-radius:8px;font-weight:600;";
        validateButton.addEventListener("click", captureManually);
        actions.appendChild(validateButton);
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

    function closeScanner() {
        stopCamera();
        stopWorker();
        panel.hidden = true;
        clearOverlay();
    }

    function clearOverlay() {
        ctx.clearRect(0, 0, overlay.width, overlay.height);
    }

    function setDefaultCorners() {
        const w = overlay.width;
        const h = overlay.height;
        const marginX = w * 0.18;
        const marginY = h * 0.12;

        corners = [
            { x: marginX, y: marginY },
            { x: w - marginX, y: marginY },
            { x: w - marginX, y: h - marginY },
            { x: marginX, y: h - marginY }
        ];

        drawOverlay();
    }

    function drawOverlay() {
        clearOverlay();
        if (!corners.length) return;

        ctx.save();
        ctx.beginPath();
        ctx.moveTo(corners[0].x, corners[0].y);

        for (let i = 1; i < 4; i++) {
            ctx.lineTo(corners[i].x, corners[i].y);
        }

        ctx.closePath();
        ctx.fillStyle = "rgba(53, 229, 139, 0.08)";
        ctx.fill();
        ctx.strokeStyle = "#35e58b";
        ctx.lineWidth = Math.max(3, overlay.width / 400);
        ctx.stroke();

        corners.forEach((point, index) => {
            ctx.beginPath();
            ctx.arc(
                point.x,
                point.y,
                Math.max(13, overlay.width / 45),
                0,
                Math.PI * 2
            );

            ctx.fillStyle = "#ffffff";
            ctx.fill();
            ctx.lineWidth = Math.max(3, overlay.width / 500);
            ctx.strokeStyle = "#159b60";
            ctx.stroke();

            ctx.fillStyle = "#111111";
            ctx.font = `bold ${Math.max(16, overlay.width / 35)}px Arial`;
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText(String(index + 1), point.x, point.y);
        });

        ctx.restore();
    }

    function canvasPoint(event) {
        const rect = overlay.getBoundingClientRect();

        return {
            x: (event.clientX - rect.left) * overlay.width / rect.width,
            y: (event.clientY - rect.top) * overlay.height / rect.height
        };
    }

    function nearestCorner(point) {
        let bestIndex = -1;
        let bestDistance = Infinity;
        const hitRadius = Math.max(35, overlay.width * 0.07);

        corners.forEach((corner, index) => {
            const distance = Math.hypot(
                point.x - corner.x,
                point.y - corner.y
            );

            if (distance < bestDistance) {
                bestDistance = distance;
                bestIndex = index;
            }
        });

        return bestDistance <= hitRadius ? bestIndex : -1;
    }

    overlay.style.pointerEvents = "auto";
    overlay.style.touchAction = "none";
    overlay.style.cursor = "crosshair";

    overlay.addEventListener("pointerdown", event => {
        if (!stream || busy) return;

        const point = canvasPoint(event);
        dragging = nearestCorner(point);

        if (dragging !== -1) {
            event.preventDefault();
            overlay.setPointerCapture(event.pointerId);

            setStatus(
                "Déplace le point sélectionné pour suivre le bord de la carte."
            );
        } else {
            setStatus(
                "Attrape l'un des quatre points blancs pour ajuster le cadrage."
            );
        }
    });

    overlay.addEventListener("pointermove", event => {
        if (dragging === -1 || !stream || busy) return;

        event.preventDefault();
        const point = canvasPoint(event);

        corners[dragging] = {
            x: Math.max(0, Math.min(overlay.width, point.x)),
            y: Math.max(0, Math.min(overlay.height, point.y))
        };

        drawOverlay();
    });

    function stopDragging() {
        if (dragging !== -1) {
            dragging = -1;

            setStatus(
                "Ajuste les quatre coins, puis appuie sur « Valider la numérisation »."
            );
        }
    }

    overlay.addEventListener("pointerup", stopDragging);
    overlay.addEventListener("pointercancel", stopDragging);
    overlay.addEventListener("lostpointercapture", stopDragging);

    // MOTEUR DE REDRESSEMENT
    function createWorker() {
        const workerCode = `
            let cvReady = false;

            self.Module = {
                locateFile: file =>
                    "https://docs.opencv.org/4.x/" + file,

                onRuntimeInitialized: () => {
                    cvReady = true;
                    self.postMessage({ type: "ready" });
                }
            };

            try {
                importScripts("https://docs.opencv.org/4.x/opencv.js");
            } catch (error) {
                self.postMessage({
                    type: "error",
                    message: "Chargement OpenCV impossible : " + error.message
                });
            }

            self.onmessage = event => {
                const data = event.data;

                if (data.type !== "warp" || !cvReady) return;

                let source;
                let sourcePoints;
                let destinationPoints;
                let transform;
                let output;

                try {
                    const rgba = new Uint8Array(data.pixels);

                    source = cv.matFromArray(
                        data.height,
                        data.width,
                        cv.CV_8UC4,
                        rgba
                    );

                    sourcePoints = cv.matFromArray(
                        4,
                        1,
                        cv.CV_32FC2,
                        data.corners.flatMap(point => [point.x, point.y])
                    );

                    destinationPoints = cv.matFromArray(
                        4,
                        1,
                        cv.CV_32FC2,
                        [
                            0, 0,
                            data.outputWidth - 1, 0,
                            data.outputWidth - 1, data.outputHeight - 1,
                            0, data.outputHeight - 1
                        ]
                    );

                    transform = cv.getPerspectiveTransform(
                        sourcePoints,
                        destinationPoints
                    );

                    output = new cv.Mat();

                    cv.warpPerspective(
                        source,
                        output,
                        transform,
                        new cv.Size(data.outputWidth, data.outputHeight),
                        cv.INTER_CUBIC,
                        cv.BORDER_REPLICATE
                    );

                    const pixels = new Uint8ClampedArray(output.data);

                    self.postMessage({
                        type: "warped",
                        pixels: pixels.buffer,
                        width: output.cols,
                        height: output.rows
                    }, [pixels.buffer]);

                } catch (error) {
                    self.postMessage({
                        type: "error",
                        message: error.message || "Erreur pendant le redressement."
                    });

                } finally {
                    [
                        source,
                        sourcePoints,
                        destinationPoints,
                        transform,
                        output
                    ].forEach(mat => {
                        if (mat) mat.delete();
                    });
                }
            };
        `;

        const blob = new Blob(
            [workerCode],
            { type: "application/javascript" }
        );

        workerUrl = URL.createObjectURL(blob);
        worker = new Worker(workerUrl);

        worker.onmessage = event => {
            const data = event.data;

            if (data.type === "ready") {
                setStatus(
                    "OpenCV prêt. Déplace les quatre points blancs sur les coins de ta carte."
                );
                return;
            }

            if (data.type === "error") {
                busy = false;

                if (validateButton) {
                    validateButton.disabled = false;
                    validateButton.style.opacity = "1";
                }

                setStatus(data.message);
                console.error("Vesubia Scan :", data.message);
                return;
            }

            if (data.type === "warped") {
                finishCapture(data);
            }
        };

        worker.onerror = error => {
            busy = false;

            setStatus(
                "Erreur du moteur de redressement. Vérifie ta connexion puis réessaie."
            );

            console.error("Worker Vesubia :", error);
        };
    }

    // OUVERTURE DE LA CAMÉRA
    async function startCamera() {
        closeScanner();

        panel.hidden = false;
        result.hidden = true;

        setStatus("Ouverture de la caméra...");

        if (
            !navigator.mediaDevices ||
            !navigator.mediaDevices.getUserMedia
        ) {
            setStatus("La caméra nécessite HTTPS ou localhost.");
            return;
        }

        try {
            stream = await navigator.mediaDevices.getUserMedia({
                audio: false,
                video: {
                    facingMode: { ideal: "environment" },
                    width: { ideal: 1920 },
                    height: { ideal: 1080 }
                }
            });

            video.srcObject = stream;
            await video.play();

            if (!video.videoWidth || !video.videoHeight) {
                throw new Error("La caméra n'a pas fourni d'image.");
            }

            overlay.width = video.videoWidth;
            overlay.height = video.videoHeight;

            setDefaultCorners();
            ensureValidateButton();

            validateButton.disabled = false;
            validateButton.style.opacity = "1";

            setStatus(
                "Place les quatre points blancs sur les coins de la carte."
            );

            createWorker();

        } catch (error) {
            console.error("Caméra Vesubia :", error);

            stopCamera();
            stopWorker();

            if (error.name === "NotAllowedError") {
                setStatus(
                    "Autorise l'accès à la caméra dans ton navigateur."
                );
            } else if (error.name === "NotFoundError") {
                setStatus(
                    "Aucune caméra compatible n'a été trouvée."
                );
            } else if (error.name === "NotReadableError") {
                setStatus(
                    "La caméra est déjà utilisée par une autre application."
                );
            } else {
                setStatus(
                    error.message || "Impossible d'ouvrir la caméra."
                );
            }
        }
    }

    // CAPTURE MANUELLE
    async function captureManually() {
        if (!stream || !worker || busy) {
            setStatus(
                "Attends que le moteur de redressement soit prêt."
            );
            return;
        }

        if (corners.length !== 4) {
            setStatus("Les quatre points doivent être placés.");
            return;
        }

        busy = true;
        validateButton.disabled = true;
        validateButton.style.opacity = "0.5";

        setStatus("Redressement de la carte en cours...");

        try {
            const source = document.createElement("canvas");

            source.width = video.videoWidth;
            source.height = video.videoHeight;

            const sourceContext = source.getContext("2d", {
                willReadFrequently: true
            });

            sourceContext.drawImage(
                video,
                0,
                0,
                source.width,
                source.height
            );

            const frame = sourceContext.getImageData(
                0,
                0,
                source.width,
                source.height
            );

            const ordered = corners.map(point => ({
                x: point.x,
                y: point.y
            }));

            const widthTop = Math.hypot(
                ordered[1].x - ordered[0].x,
                ordered[1].y - ordered[0].y
            );

            const widthBottom = Math.hypot(
                ordered[2].x - ordered[3].x,
                ordered[2].y - ordered[3].y
            );

            const heightLeft = Math.hypot(
                ordered[3].x - ordered[0].x,
                ordered[3].y - ordered[0].y
            );

            const heightRight = Math.hypot(
                ordered[2].x - ordered[1].x,
                ordered[2].y - ordered[1].y
            );

            const outputWidth = Math.max(
                1,
                Math.round(Math.max(widthTop, widthBottom))
            );

            const outputHeight = Math.max(
                1,
                Math.round(Math.max(heightLeft, heightRight))
            );

            worker.postMessage({
                type: "warp",
                pixels: frame.data.buffer,
                width: frame.width,
                height: frame.height,
                corners: ordered,
                outputWidth,
                outputHeight
            }, [frame.data.buffer]);

        } catch (error) {
            busy = false;

            validateButton.disabled = false;
            validateButton.style.opacity = "1";

            setStatus(
                error.message || "Impossible de préparer la photo."
            );

            console.error("Capture manuelle :", error);
        }
    }

    // FINALISATION DE LA PHOTO
    async function finishCapture(data) {
        try {
            const output = document.createElement("canvas");

            output.width = data.width;
            output.height = data.height;

            const outputContext = output.getContext("2d");
            const pixels = new Uint8ClampedArray(data.pixels);

            outputContext.putImageData(
                new ImageData(pixels, data.width, data.height),
                0,
                0
            );

            const blob = await new Promise((resolve, reject) => {
                output.toBlob(value => {
                    if (value) {
                        resolve(value);
                    } else {
                        reject(
                            new Error("Impossible d'exporter la photo.")
                        );
                    }
                }, "image/jpeg", 0.96);
            });

            if (blob.size > 5 * 1024 * 1024) {
                throw new Error(
                    "La photo corrigée dépasse la limite de 5 Mo."
                );
            }

            const file = new File(
                [blob],
                "vesubia-scan.jpg",
                {
                    type: "image/jpeg",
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

            result.hidden = false;
            panel.hidden = true;

            stopCamera();
            stopWorker();

            setStatus("Carte numérisée avec succès.");

        } catch (error) {
            busy = false;

            if (validateButton) {
                validateButton.disabled = false;
                validateButton.style.opacity = "1";
            }

            setStatus(
                error.message || "Impossible de finaliser la photo."
            );

            console.error("Finalisation Vesubia :", error);
        }
    }

    // BOUTONS
    openButton.addEventListener("click", startCamera);

    closeButton?.addEventListener("click", closeScanner);

    retryButton?.addEventListener("click", () => {
        if (previewUrl) {
            URL.revokeObjectURL(previewUrl);
            previewUrl = null;
        }

        preview.removeAttribute("src");
        result.hidden = true;

        startCamera();
    });

    // NETTOYAGE
    window.addEventListener("beforeunload", () => {
        stopCamera();
        stopWorker();

        if (previewUrl) {
            URL.revokeObjectURL(previewUrl);
        }
    });
})();