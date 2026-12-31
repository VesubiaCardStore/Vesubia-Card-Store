
/* ============================================
   VESUBIA DIGITAL SCAN
   V8 — SCANNER AUTOMATIQUE
   Détection + recadrage + amélioration + aperçu
============================================ */

(() => {
    "use strict";

    const $ = id => document.getElementById(id);

    const openButton = $("auto-scan-open");
    const closeButton = $("auto-scan-close");
    const retryButton = $("auto-scan-retry");

    const panel = $("auto-scan-panel");
    const video = $("auto-scan-video");
    const overlay = $("auto-scan-overlay");
    const status = $("auto-scan-status");

    const resultPanel = $("auto-scan-result");
    const preview = $("auto-scan-preview");
    const imageInput = $("product-image");

    if (!openButton || !video || !imageInput ||
        !panel || !overlay || !status ||
        !resultPanel || !preview || !closeButton ||
        !retryButton) {
        console.error("Vesubia Scan : HTML incomplet.");
        return;
    }

    let stream = null;
    let scanning = false;
    let capturing = false;
    let opening = false;
    let animationId = null;
    let stableFrames = 0;
    let lastDetection = 0;
    let previewURL = null;

    const REQUIRED_FRAMES = 6;
    const DETECTION_INTERVAL = 180;
    const MAX_DETECTION_SIZE = 900;

    // ============================================
    // OPENCV
    // ============================================

    let cvPromise = null;

    function loadOpenCV() {
        if (window.cv && window.cv.Mat) {
            return Promise.resolve(window.cv);
        }

        if (cvPromise) return cvPromise;

        cvPromise = new Promise((resolve, reject) => {
            let script = $("vesubia-opencv");

            if (!script) {
                script = document.createElement("script");
                script.id = "vesubia-opencv";
                script.src =
                    "https://docs.opencv.org/4.x/opencv.js";
                script.async = true;
                document.head.appendChild(script);
            }

            const timeout = setTimeout(() => {
                reject(new Error("Chargement OpenCV trop long."));
                cvPromise = null;
            }, 30000);

            const check = () => {
                if (window.cv && window.cv.Mat) {
                    clearTimeout(timeout);
                    resolve(window.cv);
                    return;
                }

                if (window.cv && window.cv.onRuntimeInitialized === undefined) {
                    // OpenCV peut être encore en initialisation.
                }

                setTimeout(check, 150);
            };

            script.onerror = () => {
                clearTimeout(timeout);
                cvPromise = null;
                reject(new Error("Impossible de charger OpenCV."));
            };

            check();
        });

        return cvPromise;
    }

    // ============================================
    // GÉOMÉTRIE
    // ============================================

    function distance(a, b) {
        return Math.hypot(b.x - a.x, b.y - a.y);
    }

    function orderCorners(points) {
        const sums = points.map(p => p.x + p.y);
        const diffs = points.map(p => p.x - p.y);

        return [
            points[sums.indexOf(Math.min(...sums))],
            points[diffs.indexOf(Math.max(...diffs))],
            points[sums.indexOf(Math.max(...sums))],
            points[diffs.indexOf(Math.min(...diffs))]
        ];
    }

    function expandCorners(corners, amount = 0.012) {
        const center = {
            x: corners.reduce((s, p) => s + p.x, 0) / 4,
            y: corners.reduce((s, p) => s + p.y, 0) / 4
        };

        return corners.map(p => ({
            x: p.x + (p.x - center.x) * amount,
            y: p.y + (p.y - center.y) * amount
        }));
    }

    // ============================================
    // DÉTECTION DES CONTOURS
    // ============================================

    function detectCard(cv, source) {
        const gray = new cv.Mat();
        const blurred = new cv.Mat();
        const edges = new cv.Mat();
        const contours = new cv.MatVector();
        const hierarchy = new cv.Mat();
        const kernel = cv.getStructuringElement(
            cv.MORPH_RECT,
            new cv.Size(3, 3)
        );

        let best = null;
        let bestScore = -Infinity;

        try {
            cv.cvtColor(source, gray, cv.COLOR_RGBA2GRAY);

            cv.GaussianBlur(
                gray,
                blurred,
                new cv.Size(5, 5),
                0
            );

            cv.Canny(blurred, edges, 35, 115);

            cv.dilate(edges, edges, kernel);

            cv.findContours(
                edges,
                contours,
                hierarchy,
                cv.RETR_LIST,
                cv.CHAIN_APPROX_SIMPLE
            );

            const imageArea = source.cols * source.rows;

            for (let i = 0; i < contours.size(); i++) {
                const contour = contours.get(i);
                const perimeter = cv.arcLength(contour, true);

                if (!perimeter) {
                    contour.delete();
                    continue;
                }

                const approx = new cv.Mat();

                try {
                    cv.approxPolyDP(
                        contour,
                        approx,
                        perimeter * 0.018,
                        true
                    );

                    if (approx.rows !== 4 ||
                        !cv.isContourConvex(approx)) {
                        continue;
                    }

                    const points = [];

                    for (let j = 0; j < 4; j++) {
                        points.push({
                            x: approx.data32S[j * 2],
                            y: approx.data32S[j * 2 + 1]
                        });
                    }

                    const corners = orderCorners(points);

                    const width = Math.max(
                        distance(corners[0], corners[1]),
                        distance(corners[3], corners[2])
                    );

                    const height = Math.max(
                        distance(corners[0], corners[3]),
                        distance(corners[1], corners[2])
                    );

                    const ratio = height / width;
                    const area = cv.contourArea(contour);

                    if (
                        ratio < 1.20 ||
                        ratio > 1.65 ||
                        area < imageArea * 0.035 ||
                        area > imageArea * 0.90
                    ) continue;

                    const score =
                        area / imageArea * 10 -
                        Math.abs(ratio - 1.397) * 2;

                    if (score > bestScore) {
                        bestScore = score;
                        best = corners;
                    }
                } finally {
                    approx.delete();
                    contour.delete();
                }
            }

            return best;
        } finally {
            gray.delete();
            blurred.delete();
            edges.delete();
            contours.delete();
            hierarchy.delete();
            kernel.delete();
        }
    }

    // ============================================
    // AFFICHAGE DU CADRE
    // ============================================

    function drawDetection(corners, scale = 1) {
        const ctx = overlay.getContext("2d");

        ctx.clearRect(
            0, 0,
            overlay.width,
            overlay.height
        );

        if (!corners) return;

        const points = corners.map(p => ({
            x: p.x * scale,
            y: p.y * scale
        }));

        ctx.beginPath();
        ctx.moveTo(points[0].x, points[0].y);

        points.slice(1).forEach(p => {
            ctx.lineTo(p.x, p.y);
        });

        ctx.closePath();
        ctx.strokeStyle = "#e52b43";
        ctx.lineWidth = Math.max(3, overlay.width / 350);
        ctx.stroke();
    }

    // ============================================
    // RECADRAGE ET REDRESSEMENT
    // ============================================

    function rectifyCard(cv, imageCanvas) {
        const source = cv.imread(imageCanvas);

        try {
            const corners = detectCard(cv, source);

            if (!corners) {
                throw new Error(
                    "Carte non détectée. Replace la carte entièrement dans le cadre et recommence."
                );
            }

            // Petite marge extérieure pour préserver
            // les coins arrondis et les bordures.
            const p = expandCorners(corners, 0.018);

            const width = Math.round(Math.max(
                distance(p[0], p[1]),
                distance(p[3], p[2])
            ));

            const height = Math.round(Math.max(
                distance(p[0], p[3]),
                distance(p[1], p[2])
            ));

            const outputWidth = Math.min(1800, Math.max(400, width));
            const outputHeight = Math.round(
                outputWidth * 1.397
            );

            const sourcePoints = cv.matFromArray(
                4, 1, cv.CV_32FC2,
                [
                    p[0].x, p[0].y,
                    p[1].x, p[1].y,
                    p[2].x, p[2].y,
                    p[3].x, p[3].y
                ]
            );

            const destinationPoints = cv.matFromArray(
                4, 1, cv.CV_32FC2,
                [
                    0, 0,
                    outputWidth - 1, 0,
                    outputWidth - 1, outputHeight - 1,
                    0, outputHeight - 1
                ]
            );

            const matrix = cv.getPerspectiveTransform(
                sourcePoints,
                destinationPoints
            );

            const output = new cv.Mat();

            try {
                cv.warpPerspective(
                    source,
                    output,
                    matrix,
                    new cv.Size(outputWidth, outputHeight),
                    cv.INTER_CUBIC,
                    cv.BORDER_REPLICATE
                );

                const canvas = document.createElement("canvas");
                cv.imshow(canvas, output);

                return canvas;
            } finally {
                sourcePoints.delete();
                destinationPoints.delete();
                matrix.delete();
                output.delete();
            }
        } finally {
            source.delete();
        }
    }

    // ============================================
    // AMÉLIORATION AUTOMATIQUE
    // ============================================

    function enhanceAutomatically(canvas) {
        const ctx = canvas.getContext("2d", {
            willReadFrequently: false
        });

        const result = document.createElement("canvas");

        result.width = canvas.width;
        result.height = canvas.height;

        const output = result.getContext("2d");

        // Correction douce : garder les vraies couleurs.
        output.filter =
            "brightness(1.025) contrast(1.055) saturate(1.045)";

        output.drawImage(canvas, 0, 0);

        output.filter = "none";

        return result;
    }

    function canvasToFile(canvas) {
        return new Promise((resolve, reject) => {
            canvas.toBlob(blob => {
                if (!blob) {
                    reject(new Error("Export de la photo impossible."));
                    return;
                }

                resolve(new File(
                    [blob],
                    "vesubia-carte-finale.jpg",
                    {
                        type: "image/jpeg",
                        lastModified: Date.now()
                    }
                ));
            }, "image/jpeg", 0.96);
        });
    }

    // ============================================
    // DÉTECTION EN DIRECT
    // ============================================

    function scanFrame(timestamp) {
        if (!scanning || capturing) return;

        animationId = requestAnimationFrame(scanFrame);

        if (timestamp - lastDetection < DETECTION_INTERVAL) {
            return;
        }

        lastDetection = timestamp;

        if (!video.videoWidth || !window.cv?.Mat) return;

        const scale = Math.min(
            1,
            MAX_DETECTION_SIZE /
            Math.max(video.videoWidth, video.videoHeight)
        );

        const canvas = document.createElement("canvas");

        canvas.width = Math.round(video.videoWidth * scale);
        canvas.height = Math.round(video.videoHeight * scale);

        const ctx = canvas.getContext("2d", {
            willReadFrequently: true
        });

        ctx.drawImage(
            video,
            0, 0,
            canvas.width,
            canvas.height
        );

        let source = null;

        try {
            source = window.cv.imread(canvas);

            const corners = detectCard(window.cv, source);

            if (corners) {
                drawDetection(
                    corners,
                    1 / scale
                );

                stableFrames++;

                status.textContent =
                    "Carte détectée : ne bouge plus...";

                if (stableFrames >= REQUIRED_FRAMES) {
                    captureAutomatically();
                }
            } else {
                stableFrames = 0;
                drawDetection(null);

                status.textContent =
                    "Place ta carte entière dans le cadre.";
            }
        } catch (error) {
            console.error("Détection :", error);
        } finally {
            if (source) source.delete();
        }
    }

    // ============================================
    // CAPTURE ET TRAITEMENT AUTOMATIQUE
    // ============================================

    async function captureAutomatically() {
        if (capturing) return;

        capturing = true;
        scanning = false;

        if (animationId) {
            cancelAnimationFrame(animationId);
            animationId = null;
        }

        status.textContent = "Capture de la carte...";

        try {
            const canvas = document.createElement("canvas");

            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;

            const ctx = canvas.getContext("2d");

            ctx.drawImage(
                video,
                0, 0,
                canvas.width,
                canvas.height
            );

            status.textContent = "Recadrage automatique des contours...";

            const rectified = rectifyCard(window.cv, canvas);

            status.textContent = "Correction de l'image...";

            const enhanced = enhanceAutomatically(rectified);

            const finalFile = await canvasToFile(enhanced);

            // Préparer le fichier pour la publication.
            const transfer = new DataTransfer();
            transfer.items.add(finalFile);
            imageInput.files = transfer.files;

            // Arrêter la caméra.
            stopCamera();

            // Afficher le résultat final.
            if (previewURL) {
                URL.revokeObjectURL(previewURL);
            }

            previewURL = URL.createObjectURL(finalFile);
            preview.src = previewURL;

            panel.hidden = true;
            resultPanel.hidden = false;
            openButton.hidden = true;

            imageInput.dispatchEvent(
                new Event("change", { bubbles: true })
            );

            status.textContent = "Carte prête à publier.";

        } catch (error) {
            console.error("Vesubia Scan :", error);

            capturing = false;
            stableFrames = 0;

            status.textContent =
                error.message || "Erreur pendant le scan.";

            if (stream) {
                scanning = true;
                animationId = requestAnimationFrame(scanFrame);
            }
        }
    }

    // ============================================
    // OUVERTURE CAMÉRA
    // ============================================

    async function openCamera() {
        if (opening || stream) return;

        opening = true;

        try {
            openButton.disabled = true;
            openButton.hidden = true;

            panel.hidden = false;
            resultPanel.hidden = true;

            status.textContent = "Ouverture de la caméra...";

            if (!navigator.mediaDevices?.getUserMedia) {
                throw new Error(
                    "La caméra nécessite HTTPS ou localhost."
                );
            }

            const cv = await loadOpenCV();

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

            overlay.width = video.videoWidth;
            overlay.height = video.videoHeight;

            stableFrames = 0;
            lastDetection = 0;
            capturing = false;
            scanning = true;

            status.textContent =
                "Place ta carte entière dans le cadre.";

            animationId = requestAnimationFrame(scanFrame);

        } catch (error) {
            console.error("Caméra Vesubia :", error);

            stopCamera();

            status.textContent =
                error.message || "Impossible d'ouvrir la caméra.";

            alert(status.textContent);
        } finally {
            opening = false;
            openButton.disabled = false;
        }
    }

    // ============================================
    // FERMETURE
    // ============================================

    function stopCamera() {
        scanning = false;

        if (animationId) {
            cancelAnimationFrame(animationId);
            animationId = null;
        }

        if (stream) {
            stream.getTracks().forEach(track => track.stop());
            stream = null;
        }

        video.pause();
        video.srcObject = null;

        const ctx = overlay.getContext("2d");

        ctx.clearRect(
            0, 0,
            overlay.width,
            overlay.height
        );

        capturing = false;
    }

    function retryScan() {
        resultPanel.hidden = true;
        panel.hidden = false;
        openButton.hidden = false;

        openCamera();
    }

    // ============================================
    // ÉVÉNEMENTS
    // ============================================

    openButton.addEventListener("click", openCamera);

    closeButton.addEventListener("click", () => {
        stopCamera();
        panel.hidden = true;
        openButton.hidden = false;
    });

    retryButton.addEventListener("click", retryScan);

    window.addEventListener("pagehide", stopCamera);

    video.style.width = "100%";
    video.style.display = "block";
    video.style.objectFit = "contain";

    overlay.style.position = "absolute";
    overlay.style.inset = "0";
    overlay.style.width = "100%";
    overlay.style.height = "100%";
    overlay.style.pointerEvents = "none";

})();
