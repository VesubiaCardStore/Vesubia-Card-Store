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

        drawCorners();
    }

    function drawCorners() {
        clearOverlay();

        if (corners.length !== 4) {
            return;
        }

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

        corners.forEach((p, i) => {
            const r = Math.max(17, overlay.width / 48);

            ctx.beginPath();
            ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
            ctx.fillStyle = "#fff";
            ctx.fill();

            ctx.lineWidth = Math.max(3, overlay.width / 500);
            ctx.strokeStyle = "#159b60";
            ctx.stroke();

            ctx.fillStyle = "#111";
            ctx.font = `bold ${Math.max(17, overlay.width / 35)}px Arial`;
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText(String(i + 1), p.x, p.y);
        });

        ctx.restore();
    }

    function canvasPoint(event) {
        const r = overlay.getBoundingClientRect();

        return {
            x: (event.clientX - r.left) * overlay.width / r.width,
            y: (event.clientY - r.top) * overlay.height / r.height
        };
    }

    function nearestCorner(point) {
        let best = -1;
        let bestDistance = Infinity;

        corners.forEach((p, i) => {
            const d = Math.hypot(point.x - p.x, point.y - p.y);

            if (d < bestDistance) {
                bestDistance = d;
                best = i;
            }
        });

        return bestDistance <= Math.max(45, overlay.width * 0.075)
            ? best
            : -1;
    }

    overlay.style.touchAction = "none";
    overlay.style.cursor = "crosshair";

    overlay.addEventListener("pointerdown", event => {
        if (mode !== "editor" || busy) return;

        dragging = nearestCorner(canvasPoint(event));

        if (dragging !== -1) {
            event.preventDefault();
            overlay.setPointerCapture(event.pointerId);

            setStatus(
                "Ajuste les points si nécessaire, puis lance le détourage."
            );
        }
    });

    overlay.addEventListener("pointermove", event => {
        if (mode !== "editor" || dragging === -1 || busy) return;

        event.preventDefault();

        const p = canvasPoint(event);

        corners[dragging] = {
            x: Math.max(0, Math.min(overlay.width, p.x)),
            y: Math.max(0, Math.min(overlay.height, p.y))
        };

        drawCorners();
    });
    *    function stopDragging() {
        if (dragging !== -1) {
            dragging = -1;
            setStatus("Cadrage ajusté. Vérifie les quatre coins.");
        }
    }

    overlay.addEventListener("pointerup", stopDragging);
    overlay.addEventListener("pointercancel", stopDragging);
    overlay.addEventListener("lostpointercapture", stopDragging);

    // OpenCV : recherche du plus grand quadrilatère compatible avec une carte.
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
            } catch (e) {
                self.postMessage({
                    type: "error",
                    message: "Chargement OpenCV impossible : " + e.message
                });
            }

            function orderPoints(points) {
                const sums = points.map(p => p.x + p.y);
                const diffs = points.map(p => p.x - p.y);

                const tl = points[sums.indexOf(Math.min(...sums))];
                const br = points[sums.indexOf(Math.max(...sums))];
                const tr = points[diffs.indexOf(Math.max(...diffs))];
                const bl = points[diffs.indexOf(Math.min(...diffs))];

                return [tl, tr, br, bl];
            }

            function detect(data) {
                let src, small, gray, blur, edges, dilated;
                let contours, hierarchy, kernel;

                try {
                    const rgba = new Uint8ClampedArray(data.pixels);

                    src = cv.matFromImageData(
                        new ImageData(rgba, data.width, data.height)
                    );

                    const scale = Math.min(
                        1,
                        1000 / Math.max(data.width, data.height)
                    );

                    small = new cv.Mat();

                    cv.resize(
                        src,
                        small,
                        new cv.Size(
                            Math.round(data.width * scale),
                            Math.round(data.height * scale)
                        ),
                        0,
                        0,
                        cv.INTER_AREA
                    );

                    gray = new cv.Mat();
                    blur = new cv.Mat();
                    edges = new cv.Mat();
                    dilated = new cv.Mat();

                    contours = new cv.MatVector();
                    hierarchy = new cv.Mat();

                    cv.cvtColor(small, gray, cv.COLOR_RGBA2GRAY);
                    cv.GaussianBlur(gray, blur, new cv.Size(5, 5), 0);
                    cv.Canny(blur, edges, 30, 100);

                    kernel = cv.Mat.ones(3, 3, cv.CV_8U);

                    cv.dilate(edges, dilated, kernel);

                    cv.findContours(
                        dilated,
                        contours,
                        hierarchy,
                        cv.RETR_LIST,
                        cv.CHAIN_APPROX_SIMPLE
                    );

                    let best = null;
                    let bestScore = -1;

                    const imageArea = small.cols * small.rows;

                    for (let i = 0; i < contours.size(); i++) {
                        const contour = contours.get(i);
                        const area = cv.contourArea(contour);

                        if (area < imageArea * 0.055) {
                            contour.delete();
                            continue;
                        }

                        const perimeter = cv.arcLength(contour, true);
                        const approx = new cv.Mat();

                        cv.approxPolyDP(
                            contour,
                            approx,
                            0.02 * perimeter,
                            true
                        );

                        if (approx.rows === 4 && cv.isContourConvex(approx)) {
                            const raw = [];
                            const coords = approx.data32S;

                            for (let j = 0; j < 4; j++) {
                                raw.push({
                                    x: coords[j * 2],
                                    y: coords[j * 2 + 1]
                                });
                            }

                            const p = orderPoints(raw);

                            const width = (
                                Math.hypot(
                                    p[1].x - p[0].x,
                                    p[1].y - p[0].y
                                ) +
                                Math.hypot(
                                    p[2].x - p[3].x,
                                    p[2].y - p[3].y
                                )
                            ) / 2;

                            const height = (
                                Math.hypot(
                                    p[3].x - p[0].x,
                                    p[3].y - p[0].y
                                ) +
                                Math.hypot(
                                    p[2].x - p[1].x,
                                    p[2].y - p[1].y
                                )
                            ) / 2;

                            const ratio = width / height;

                            if (ratio > 0.52 && ratio < 0.88) {
                                const score =
                                    area * (1 - Math.abs(ratio - 0.72) * 0.9);

                                if (score > bestScore) {
                                    bestScore = score;

                                    best = p.map(q => ({
                                        x: q.x / scale,
                                        y: q.y / scale
                                    }));
                                }
                            }
                        }

                        approx.delete();
                        contour.delete();
                    }

                    self.postMessage({
                        type: "detected",
                        corners: best
                    });

                } catch (e) {
                    self.postMessage({
                        type: "detect-error",
                        message: e.message || "Détection impossible"
                    });

                } finally {
                    [
                        src,
                        small,
                        gray,
                        blur,
                        edges,
                        dilated,
                        contours,
                        hierarchy,
                        kernel
                    ].forEach(m => {
                        if (m) m.delete();
                    });
                }
            }

            function warp(data) {
                let source, srcPts, dstPts, matrix, output;

                try {
                    source = cv.matFromImageData(
                        new ImageData(
                            new Uint8ClampedArray(data.pixels),
                            data.width,
                            data.height
                        )
                    );

                    srcPts = cv.matFromArray(
                        4,
                        1,
                        cv.CV_32FC2,
                        data.corners.flatMap(p => [p.x, p.y])
                    );

                    const pad = data.pad;
                    const w = data.cardWidth;
                    const h = data.cardHeight;

                    dstPts = cv.matFromArray(
                        4,
                        1,
                        cv.CV_32FC2,
                        [
                            pad, pad,
                            pad + w - 1, pad,
                            pad + w - 1, pad + h - 1,
                            pad, pad + h - 1
                        ]
                    );

                    matrix = cv.getPerspectiveTransform(srcPts, dstPts);
                    output = new cv.Mat();

                    cv.warpPerspective(
                        source,
                        output,
                        matrix,
                        new cv.Size(data.outputWidth, data.outputHeight),
                        cv.INTER_CUBIC,
                        cv.BORDER_CONSTANT,
                        new cv.Scalar(0, 0, 0, 0)
                    );

                    const pixels = new Uint8ClampedArray(output.data);

                    self.postMessage(
                        {
                            type: "warped",
                            pixels: pixels.buffer,
                            width: output.cols,
                            height: output.rows,
                            pad,
                            cardWidth: w,
                            cardHeight: h
                        },
                        [pixels.buffer]
                    );

                } catch (e) {
                    self.postMessage({
                        type: "error",
                        message: e.message || "Erreur pendant le redressement."
                    });

                } finally {
                    [source, srcPts, dstPts, matrix, output].forEach(m => {
                        if (m) m.delete();
                    });
                }
            }

            self.onmessage = e => {
                if (!cvReady) {
                    self.postMessage({
                        type: "error",
                        message: "Le moteur OpenCV n'est pas prêt."
                    });
                    return;
                }

                if (e.data.type === "detect") detect(e.data);
                if (e.data.type === "warp") warp(e.data);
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
                setStatus("Scanner prêt. Place la carte dans le cadre.");
                return;
            }

            if (data.type === "error") {
                busy = false;
                updateButtons();
                setStatus(data.message);
                console.error("Vesubia Scan :", data.message);
                return;
            }

            if (data.type === "detected") {
                busy = false;
                detectionFinished = true;

                if (data.corners && data.corners.length === 4) {
                    corners = data.corners;
                    drawCorners();

                    manualCorrectionNeeded = false;
                    setStatus("Carte détectée ! Redressement automatique...");
                    updateButtons();
                    validatePhoto();

                } else {
                    fallbackCorners();
                    manualCorrectionNeeded = true;

                    setStatus(
                        "Contour non détecté avec certitude. Place les quatre points sur les bords de la carte."
                    );
                    updateButtons();
                }

                return;
            }

            if (data.type === "detect-error") {
                busy = false;
                detectionFinished = true;

                fallbackCorners();
                manualCorrectionNeeded = true;

                setStatus(
                    "Détection automatique impossible. Ajuste les quatre points manuellement."
                );

                updateButtons();
                console.warn(data.message);
                return;
            }

            if (data.type === "warped") {
                finishCapture(data);
            }
        };

        worker.onerror = error => {
            busy = false;
            updateButtons();
            setStatus("Erreur du moteur de scan. Vérifie ta connexion.");
            console.error(error);
        };
    }
        async function startCamera() {
        closeScanner();

        panel.hidden = false;
        panel.style.display = "";

        result.hidden = true;
        result.style.display = "none";

        mode = "camera";

        ensureButtons();
        removeEditor();

        video.style.display = "block";
        overlay.style.display = "block";

        setStatus("Ouverture de la caméra...");
        updateButtons();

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

            drawGuide();
            createWorker();

            setStatus("Initialisation du scanner...");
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

    function takePhoto() {
        if (!stream || mode !== "camera" || !workerReady) return;

        try {
            photoCanvas = document.createElement("canvas");

            photoCanvas.width = video.videoWidth;
            photoCanvas.height = video.videoHeight;

            const pctx = photoCanvas.getContext(
                "2d",
                { willReadFrequently: true }
            );

            pctx.drawImage(
                video,
                0,
                0,
                photoCanvas.width,
                photoCanvas.height
            );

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

            cameraBox.appendChild(editor);
            editor.appendChild(photoCanvas);
            editor.appendChild(overlay);

            video.style.display = "none";

            stopCamera();

            mode = "editor";
            corners = [];
            detectionFinished = false;
            manualCorrectionNeeded = false;
            busy = true;

            updateButtons();

            setStatus(
                "Analyse automatique des contours de la carte..."
            );

            const frame = pctx.getImageData(
                0,
                0,
                photoCanvas.width,
                photoCanvas.height
            );

            worker.postMessage(
                {
                    type: "detect",
                    pixels: frame.data.buffer,
                    width: frame.width,
                    height: frame.height
                },
                [frame.data.buffer]
            );

        } catch (error) {
            busy = false;
            updateButtons();

            setStatus(error.message || "Impossible d'analyser la photo.");
            console.error(error);
        }
    }

    function retakePhoto() {
        if (busy) return;

        removeEditor();

        corners = [];
        detectionFinished = false;
        manualCorrectionNeeded = false;
        mode = "camera";

        video.style.display = "block";
        overlay.style.display = "block";

        startCamera();
    }

    function validCorners(points) {
        if (points.length !== 4) return false;

        const [a, b, c, d] = points;

        const cross = (p1, p2, p3) =>
            (p2.x - p1.x) * (p3.y - p2.y) -
            (p2.y - p1.y) * (p3.x - p2.x);

        const values = [
            cross(a, b, c),
            cross(b, c, d),
            cross(c, d, a),
            cross(d, a, b)
        ];

        return values.every(v => v > 0) || values.every(v => v < 0);
    }

    function validatePhoto() {
        if (
            mode !== "editor" ||
            !photoCanvas ||
            busy ||
            !workerReady
        ) {
            return;
        }

        if (!validCorners(corners)) {
            setStatus(
                "Les coins se croisent. Replace les quatre points dans l'ordre."
            );
            return;
        }

        busy = true;
        updateButtons();

        setStatus("Redressement et détourage automatique de la carte...");

        try {
            const frame = photoCanvas
                .getContext("2d", { willReadFrequently: true })
                .getImageData(
                    0,
                    0,
                    photoCanvas.width,
                    photoCanvas.height
                );

            const p = corners;

            const distance = (a, b) =>
                Math.hypot(b.x - a.x, b.y - a.y);

            const cardWidth = Math.round(
                Math.max(
                    distance(p[0], p[1]),
                    distance(p[3], p[2])
                )
            );

            const cardHeight = Math.round(
                Math.max(
                    distance(p[0], p[3]),
                    distance(p[1], p[2])
                )
            );

            if (cardWidth < 100 || cardHeight < 100) {
                throw new Error("La sélection est trop petite.");
            }

            // Petite marge transparente pour ne jamais rogner le bord extérieur.
            const pad = Math.max(
                8,
                Math.round(cardWidth * 0.025)
            );

            worker.postMessage(
                {
                    type: "warp",
                    pixels: frame.data.buffer,
                    width: frame.width,
                    height: frame.height,
                    corners: p.map(q => ({ x: q.x, y: q.y })),
                    cardWidth,
                    cardHeight,
                    pad,
                    outputWidth: cardWidth + pad * 2,
                    outputHeight: cardHeight + pad * 2
                },
                [frame.data.buffer]
            );

        } catch (error) {
            busy = false;
            updateButtons();

            setStatus(
                error.message || "Impossible de préparer la photo."
            );

            console.error(error);
        }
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