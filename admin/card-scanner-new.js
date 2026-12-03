
(() => {
    "use strict";

    // VESUBIA CARD STORE — PHOTO PUIS RECADRAGE MANUEL
    // 1. Centrer la carte dans le guide et prendre la photo.
    // 2. Déplacer les quatre coins sur la photo figée.
    // 3. Redresser et envoyer le résultat au formulaire produit.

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
    let photoCanvas = null;
    let editor = null;
    let takeButton = null;
    let validateButton = null;
    let retakeButton = null;
    let mode = "closed";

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
            takeButton = addButton("auto-scan-take", "Prendre la photo", takePhoto);
            actions.appendChild(takeButton);
        }
        if (!validateButton) {
            validateButton = addButton(
                "auto-scan-validate",
                "Valider le cadrage",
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
        if (takeButton) takeButton.hidden = mode !== "camera";
        if (validateButton) {
            validateButton.hidden = mode !== "editor";
            validateButton.disabled = busy || !workerReady;
            validateButton.style.opacity = validateButton.disabled ? "0.5" : "1";
        }
        if (retakeButton) retakeButton.hidden = mode !== "editor";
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
        if (video) video.style.display = "block";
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

    function clearOverlay() {
        ctx.clearRect(0, 0, overlay.width, overlay.height);
    }

    // Guide de centrage visible AVANT la prise de photo.
    function drawGuide() {
        const w = overlay.width;
        const h = overlay.height;
        clearOverlay();

        const cardRatio = 0.72;
        let guideH = h * 0.78;
        let guideW = guideH * cardRatio;

        if (guideW > w * 0.82) {
            guideW = w * 0.82;
            guideH = guideW / cardRatio;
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
        const marks = [
            [x, y, 1, 1],
            [x + guideW, y, -1, 1],
            [x + guideW, y + guideH, -1, -1],
            [x, y + guideH, 1, -1]
        ];

        marks.forEach(([px, py, dx, dy]) => {
            ctx.beginPath();
            ctx.moveTo(px + dx * corner, py);
            ctx.lineTo(px, py);
            ctx.lineTo(px, py + dy * corner);
            ctx.stroke();
        });

        ctx.restore();
    }

    function setInitialCorners() {
        const w = overlay.width;
        const h = overlay.height;
        const cardRatio = 0.72;
        let boxH = h * 0.78;
        let boxW = boxH * cardRatio;

        if (boxW > w * 0.82) {
            boxW = w * 0.82;
            boxH = boxW / cardRatio;
        }

        const left = (w - boxW) / 2;
        const top = (h - boxH) / 2;

        corners = [
            { x: left, y: top },
            { x: left + boxW, y: top },
            { x: left + boxW, y: top + boxH },
            { x: left, y: top + boxH }
        ];

        drawCorners();
    }

    function drawCorners() {
        clearOverlay();
        if (corners.length !== 4) return;

        ctx.save();
        ctx.beginPath();
        ctx.moveTo(corners[0].x, corners[0].y);

        for (let i = 1; i < 4; i++) {
            ctx.lineTo(corners[i].x, corners[i].y);
        }

        ctx.closePath();
        ctx.fillStyle = "rgba(53,229,139,0.10)";
        ctx.fill();
        ctx.strokeStyle = "#35e58b";
        ctx.lineWidth = Math.max(3, overlay.width / 400);
        ctx.stroke();

        corners.forEach((point, index) => {
            const radius = Math.max(17, overlay.width / 48);

            ctx.beginPath();
            ctx.arc(point.x, point.y, radius, 0, Math.PI * 2);
            ctx.fillStyle = "#ffffff";
            ctx.fill();
            ctx.lineWidth = Math.max(3, overlay.width / 500);
            ctx.strokeStyle = "#159b60";
            ctx.stroke();

            ctx.fillStyle = "#111111";
            ctx.font = `bold ${Math.max(17, overlay.width / 35)}px Arial`;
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
        let best = -1;
        let distanceBest = Infinity;
        const radius = Math.max(45, overlay.width * 0.075);

        corners.forEach((corner, index) => {
            const distance = Math.hypot(
                point.x - corner.x,
                point.y - corner.y
            );

            if (distance < distanceBest) {
                distanceBest = distance;
                best = index;
            }
        });

        return distanceBest <= radius ? best : -1;
    }

    overlay.style.touchAction = "none";
    overlay.style.cursor = "crosshair";

    overlay.addEventListener("pointerdown", event => {
        if (mode !== "editor" || busy) return;

        const point = canvasPoint(event);
        dragging = nearestCorner(point);

        if (dragging !== -1) {
            event.preventDefault();
            overlay.setPointerCapture(event.pointerId);
            setStatus("Déplace les points blancs sur les quatre coins de la carte.");
        } else {
            setStatus("Attrape un des quatre points blancs pour ajuster le cadrage.");
        }
    });

    overlay.addEventListener("pointermove", event => {
        if (mode !== "editor" || dragging === -1 || busy) return;

        event.preventDefault();
        const point = canvasPoint(event);

        corners[dragging] = {
            x: Math.max(0, Math.min(overlay.width, point.x)),
            y: Math.max(0, Math.min(overlay.height, point.y))
        };

        drawCorners();
    });

    function stopDragging() {
        if (dragging !== -1) {
            dragging = -1;
            setStatus("Vérifie les quatre coins, puis valide le cadrage.");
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
                locateFile: file => "https://docs.opencv.org/4.x/" + file,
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

                if (data.type !== "warp") return;

                if (!cvReady) {
                    self.postMessage({
                        type: "error",
                        message: "Le moteur de redressement n'est pas encore prêt."
                    });
                    return;
                }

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
                workerReady = true;
                updateButtons();

                setStatus(
                    mode === "editor"
                        ? "Moteur prêt. Ajuste les quatre coins de la carte."
                        : "Caméra prête. Centre la carte dans le cadre vert."
                );

                return;
            }

            if (data.type === "error") {
                busy = false;
                updateButtons();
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
            updateButtons();
            setStatus("Erreur du moteur de redressement. Vérifie ta connexion.");
            console.error("Worker Vesubia :", error);
        };
    }

    // OUVERTURE DE LA CAMÉRA
    async function startCamera() {
        closeScanner();

        panel.hidden = false;
        result.hidden = true;
        mode = "camera";

        ensureButtons();
        removeEditor();

        video.style.display = "block";
        overlay.style.display = "block";

        setStatus("Ouverture de la caméra...");
        updateButtons();

        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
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

            drawGuide();
            createWorker();

            setStatus("Centre la carte dans le cadre vert, puis prends la photo.");
            updateButtons();

        } catch (error) {
            console.error("Caméra Vesubia :", error);
            stopCamera();
            stopWorker();

            if (error.name === "NotAllowedError") {
                setStatus("Autorise l'accès à la caméra dans ton navigateur.");
            } else if (error.name === "NotFoundError") {
                setStatus("Aucune caméra compatible n'a été trouvée.");
            } else if (error.name === "NotReadableError") {
                setStatus("La caméra est déjà utilisée par une autre application.");
            } else {
                setStatus(error.message || "Impossible d'ouvrir la caméra.");
            }
        }
    }

    // PRISE DE PHOTO
    function takePhoto() {
        if (!stream || mode !== "camera") return;

        try {
            photoCanvas = document.createElement("canvas");
            photoCanvas.width = video.videoWidth;
            photoCanvas.height = video.videoHeight;

            const photoContext = photoCanvas.getContext("2d", {
                willReadFrequently: true
            });

            photoContext.drawImage(
                video,
                0,
                0,
                photoCanvas.width,
                photoCanvas.height
            );

            // L'éditeur reprend exactement les dimensions de la photo.
            editor = document.createElement("div");
            editor.id = "auto-scan-editor";

            editor.style.cssText =
                "position:relative;width:min(100%,650px);margin:12px auto;" +
                "line-height:0;overflow:hidden;background:#050505;" +
                `aspect-ratio:${photoCanvas.width}/${photoCanvas.height};`;

            photoCanvas.style.cssText =
                "display:block;width:100%;height:100%;object-fit:fill;";

            overlay.style.cssText =
    "position:absolute;inset:0;width:100%;height:100%;" +
    "display:block;touch-action:none;cursor:crosshair;" +
    "pointer-events:auto;z-index:10;";

overlay.style.pointerEvents = "auto";

            cameraBox.appendChild(editor);
            editor.appendChild(photoCanvas);
            editor.appendChild(overlay);

            video.style.display = "none";
            stopCamera();

            mode = "editor";
            setInitialCorners();
            updateButtons();

            setStatus(
                workerReady
                    ? "Photo prise. Déplace les quatre points blancs sur les coins de la carte."
                    : "Photo prise. Chargement du moteur de redressement..."
            );

        } catch (error) {
            console.error("Photo Vesubia :", error);
            setStatus(error.message || "Impossible de prendre la photo.");
        }
    }

    // REPRENDRE LA PHOTO
    function retakePhoto() {
        if (busy) return;

        removeEditor();
        corners = [];
        mode = "camera";

        video.style.display = "block";
        overlay.style.display = "block";

        if (stream) {
            setStatus("Reprends la photo.");
            updateButtons();
        } else {
            startCamera();
        }
    }

    function validCorners(points) {
        if (points.length !== 4) return false;

        const [a, b, c, d] = points;

        const cross = (p1, p2, p3) =>
            (p2.x - p1.x) * (p3.y - p2.y) -
            (p2.y - p1.y) * (p3.x - p2.x);

        const crosses = [
            cross(a, b, c),
            cross(b, c, d),
            cross(c, d, a),
            cross(d, a, b)
        ];

        const allPositive = crosses.every(value => value > 0);
        const allNegative = crosses.every(value => value < 0);

        return allPositive || allNegative;
    }

    // VALIDATION ET REDRESSEMENT
    function validatePhoto() {
        if (mode !== "editor" || !photoCanvas || busy) return;

        if (!worker || !workerReady) {
            setStatus("Patiente : le moteur de redressement se charge encore.");
            return;
        }

        if (!validCorners(corners)) {
            setStatus("Les coins se croisent. Replace les quatre points dans l'ordre.");
            return;
        }

        busy = true;
        updateButtons();

        setStatus("Redressement de la carte en cours...");

        try {
            const photoContext = photoCanvas.getContext("2d", {
                willReadFrequently: true
            });

            const frame = photoContext.getImageData(
                0,
                0,
                photoCanvas.width,
                photoCanvas.height
            );

            const ordered = corners.map(point => ({
                x: point.x,
                y: point.y
            }));

            const distance = (p1, p2) =>
                Math.hypot(p2.x - p1.x, p2.y - p1.y);

            const width = Math.round(Math.max(
                distance(ordered[0], ordered[1]),
                distance(ordered[3], ordered[2])
            ));

            const height = Math.round(Math.max(
                distance(ordered[0], ordered[3]),
                distance(ordered[1], ordered[2])
            ));

            if (width < 80 || height < 80) {
                throw new Error("Le cadrage est trop petit. Agrandis la sélection.");
            }

            worker.postMessage({
                type: "warp",
                pixels: frame.data.buffer,
                width: frame.width,
                height: frame.height,
                corners: ordered,
                outputWidth: width,
                outputHeight: height
            }, [frame.data.buffer]);

        } catch (error) {
            busy = false;
            updateButtons();

            setStatus(error.message || "Impossible de préparer la photo.");
            console.error("Validation Vesubia :", error);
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
                        reject(new Error("Impossible d'exporter la photo."));
                    }
                }, "image/jpeg", 0.96);
            });

            if (blob.size > 5 * 1024 * 1024) {
                throw new Error("La photo corrigée dépasse la limite de 5 Mo.");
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
            removeEditor();

            mode = "closed";
            setStatus("Carte numérisée avec succès.");

        } catch (error) {
            busy = false;
            updateButtons();

            setStatus(error.message || "Impossible de finaliser la photo.");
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