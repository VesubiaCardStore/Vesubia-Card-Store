
/* =====================================================
   VESUBIA CARD STORE
   DIGITAL SCAN — AUTO CAMERA
   Version corrigée
===================================================== */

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

    if (
        !openButton || !closeButton || !retryButton ||
        !panel || !video || !overlay || !status ||
        !resultPanel || !preview || !imageInput
    ) {
        console.error("Vesubia Scan : éléments HTML manquants.");
        return;
    }

    let stream = null;
    let scanning = false;
    let capturing = false;
    let opening = false;
    let animationId = null;
    let stableFrames = 0;
    let lastDetectionTime = 0;
    let previewURL = null;
    let cvPromise = null;

    const DETECTION_INTERVAL = 180;
    const REQUIRED_STABLE_FRAMES = 7;
    const MAX_DETECTION_SIZE = 800;

    // =====================================================
    // MESSAGES
    // =====================================================

    function setStatus(message) {
        status.textContent = message;
    }

    // =====================================================
    // CHARGEMENT OPENCV
    // =====================================================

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
                script.src = "https://docs.opencv.org/4.x/opencv.js";
                script.async = true;
                document.head.appendChild(script);
            }

            let finished = false;

            const timeout = setTimeout(() => {
                if (finished) return;

                finished = true;
                cvPromise = null;
                reject(new Error("Le chargement du moteur de scan a expiré."));
            }, 45000);

            const check = () => {
                if (finished) return;

                if (window.cv && window.cv.Mat) {
                    finished = true;
                    clearTimeout(timeout);
                    resolve(window.cv);
                    return;
                }

                setTimeout(check, 150);
            };

            script.onerror = () => {
                if (finished) return;

                finished = true;
                clearTimeout(timeout);
                cvPromise = null;

                reject(new Error("Impossible de charger OpenCV."));
            };

            check();
        });

        return cvPromise;
    }

    // =====================================================
    // GÉOMÉTRIE
    // =====================================================

    function distance(a, b) {
        return Math.hypot(b.x - a.x, b.y - a.y);
    }

    function orderCorners(points) {
        const sums = points.map(p => p.x + p.y);
        const differences = points.map(p => p.x - p.y);

        return [
            points[sums.indexOf(Math.min(...sums))],
            points[differences.indexOf(Math.max(...differences))],
            points[sums.indexOf(Math.max(...sums))],
            points[differences.indexOf(Math.min(...differences))]
        ];
    }

    // =====================================================
    // DÉTECTION DE LA CARTE
    // =====================================================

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

        let bestCorners = null;
        let bestScore = -Infinity;

        try {
            cv.cvtColor(source, gray, cv.COLOR_RGBA2GRAY);

            cv.GaussianBlur(
                gray,
                blurred,
                new cv.Size(5, 5),
                0
            );

            cv.Canny(blurred, edges, 35, 120);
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
                let approximation = null;

                try {
                    const perimeter = cv.arcLength(contour, true);

                    if (!perimeter) continue;

                    approximation = new cv.Mat();

                    cv.approxPolyDP(
                        contour,
                        approximation,
                        perimeter * 0.018,
                        true
                    );

                    if (
                        approximation.rows !== 4 ||
                        !cv.isContourConvex(approximation)
                    ) {
                        continue;
                    }

                    const points = [];

                    for (let j = 0; j < 4; j++) {
                        points.push({
                            x: approximation.data32S[j * 2],
                            y: approximation.data32S[j * 2 + 1]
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

                    if (!width || !height) continue;

                    const ratio = height / width;
                    const area = cv.contourArea(contour);

                    if (
                        ratio < 1.20 ||
                        ratio > 1.65 ||
                        area < imageArea * 0.025 ||
                        area > imageArea * 0.92
                    ) {
                        continue;
                    }

                    const score =
                        (area / imageArea) * 10 -
                        Math.abs(ratio - 1.397) * 2;

                    if (score > bestScore) {
                        bestScore = score;
                        bestCorners = corners;
                    }

                } finally {
                    if (approximation) approximation.delete();
                    contour.delete();
                }
            }

            return bestCorners;

        } finally {
            gray.delete();
            blurred.delete();
            edges.delete();
            contours.delete();
            hierarchy.delete();
            kernel.delete();
        }
    }

    // =====================================================
    // DESSIN DU CADRE
    // =====================================================

    function drawDetection(corners, scaleX, scaleY) {
        const context = overlay.getContext("2d");

        context.clearRect(
            0,
            0,
            overlay.width,
            overlay.height
        );

        if (!corners) return;

        const points = corners.map(point => ({
            x: point.x * scaleX,
            y: point.y * scaleY
        }));

        context.beginPath();
        context.moveTo(points[0].x, points[0].y);

        for (let i = 1; i < points.length; i++) {
            context.lineTo(points[i].x, points[i].y);
        }

        context.closePath();

        context.strokeStyle = "#e52b43";
        context.lineWidth = Math.max(3, overlay.width / 350);
        context.stroke();

        context.fillStyle = "#e52b43";

        points.forEach(point => {
            context.beginPath();
            context.arc(point.x, point.y, 6, 0, Math.PI * 2);
            context.fill();
        });
    }

    // =====================================================
    // ATTENTE DU MOTEUR DE TRAITEMENT
    // =====================================================

    async function waitForScannerEngine() {
        const start = Date.now();

        while (Date.now() - start < 15000) {
            if (typeof window.scanPokemonCard === "function") {
                return;
            }

            await new Promise(resolve => setTimeout(resolve, 150));
        }

        throw new Error(
            "Le moteur de recadrage est absent. Vérifie card-scanner.js."
        );
    }

    // =====================================================
    // BOUCLE DE DÉTECTION
    // =====================================================

    function scanFrame(timestamp) {
        if (!scanning || capturing) return;

        animationId = requestAnimationFrame(scanFrame);

        if (timestamp - lastDetectionTime < DETECTION_INTERVAL) {
            return;
        }

        lastDetectionTime = timestamp;

        if (
            !video.videoWidth ||
            !video.videoHeight ||
            !window.cv?.Mat
        ) {
            return;
        }

        const scale = Math.min(
            1,
            MAX_DETECTION_SIZE /
            Math.max(video.videoWidth, video.videoHeight)
        );

        const width = Math.max(1, Math.round(video.videoWidth * scale));
        const height = Math.max(1, Math.round(video.videoHeight * scale));

        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;

        const context = canvas.getContext("2d", {
            willReadFrequently: true
        });

        if (!context) return;

        context.drawImage(video, 0, 0, width, height);

        let source = null;

        try {
            source = window.cv.imread(canvas);

            const corners = detectCard(window.cv, source);

            if (corners) {
                drawDetection(
                    corners,
                    video.videoWidth / width,
                    video.videoHeight / height
                );

                stableFrames++;

                setStatus(
                    stableFrames >= REQUIRED_STABLE_FRAMES
                        ? "Carte détectée : capture automatique..."
                        : "Carte détectée : ne bouge plus."
                );

                if (stableFrames >= REQUIRED_STABLE_FRAMES) {
                    captureAutomatically();
                }

            } else {
                stableFrames = 0;
                drawDetection(null);

                setStatus(
                    "Place ta carte entière dans le cadre."
                );
            }

        } catch (error) {
            console.error("Vesubia détection :", error);
        } finally {
            if (source) source.delete();
        }
    }

    // =====================================================
    // CAPTURE AUTOMATIQUE
    // =====================================================

    async function captureAutomatically() {
        if (capturing || !stream) return;

        capturing = true;
        scanning = false;

        if (animationId !== null) {
            cancelAnimationFrame(animationId);
            animationId = null;
        }

        try {
            setStatus("Capture de la carte...");

            await waitForScannerEngine();

            if (!video.videoWidth || !video.videoHeight) {
                throw new Error("La caméra ne fournit aucune image.");
            }

            const canvas = document.createElement("canvas");
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;

            const context = canvas.getContext("2d");

            if (!context) {
                throw new Error("Impossible de capturer l'image.");
            }

            context.drawImage(
                video,
                0,
                0,
                canvas.width,
                canvas.height
            );

            setStatus("Recadrage et redressement de la carte...");

            const blob = await new Promise((resolve, reject) => {
                canvas.toBlob(result => {
                    if (result) resolve(result);
                    else reject(new Error("La capture a échoué."));
                }, "image/jpeg", 0.96);
            });

            const originalFile = new File(
                [blob],
                "vesubia-camera-original.jpg",
                {
                    type: "image/jpeg",
                    lastModified: Date.now()
                }
            );

            const processedFile =
                await window.scanPokemonCard(originalFile);

            if (!(processedFile instanceof File)) {
                throw new Error("Le moteur n'a pas produit de fichier image.");
            }

            if (processedFile.size > 5 * 1024 * 1024) {
                throw new Error(
                    "L'image finale dépasse la limite de 5 Mo."
                );
            }

            const transfer = new DataTransfer();
            transfer.items.add(processedFile);
            imageInput.files = transfer.files;

            imageInput.dispatchEvent(
                new Event("change", { bubbles: true })
            );

            if (previewURL) {
                URL.revokeObjectURL(previewURL);
            }

            previewURL = URL.createObjectURL(processedFile);
            preview.src = previewURL;

            stopCamera();

            panel.hidden = true;
            resultPanel.hidden = false;
            openButton.hidden = true;

            setStatus("Carte numérisée avec succès.");

        } catch (error) {
            console.error("Vesubia capture :", error);

            capturing = false;
            stableFrames = 0;

            setStatus(
                error.message || "Impossible de traiter la carte."
            );

            if (stream) {
                scanning = true;
                animationId = requestAnimationFrame(scanFrame);
            }
        }
    }

    // =====================================================
    // ATTENTE DE LA VIDÉO
    // =====================================================

    function waitForVideo() {
        return new Promise((resolve, reject) => {
            if (video.readyState >= 2 && video.videoWidth > 0) {
                resolve();
                return;
            }

            const timeout = setTimeout(() => {
                cleanup();
                reject(new Error("La caméra ne démarre pas."));
            }, 12000);

            function onReady() {
                if (video.videoWidth > 0 && video.videoHeight > 0) {
                    cleanup();
                    resolve();
                }
            }

            function cleanup() {
                clearTimeout(timeout);
                video.removeEventListener("loadedmetadata", onReady);
                video.removeEventListener("playing", onReady);
            }

            video.addEventListener("loadedmetadata", onReady);
            video.addEventListener("playing", onReady);

            onReady();
        });
    }

    // =====================================================
    // OUVERTURE DE LA CAMÉRA
    // =====================================================

    async function openCamera() {
        if (opening || stream) return;

        opening = true;

        openButton.disabled = true;
        openButton.hidden = true;

        panel.hidden = false;
        resultPanel.hidden = true;

        setStatus("Ouverture de la caméra...");

        try {
            if (!navigator.mediaDevices?.getUserMedia) {
                throw new Error(
                    "La caméra nécessite HTTPS ou localhost."
                );
            }

            // Ouvrir la caméra immédiatement.
            try {
                stream = await navigator.mediaDevices.getUserMedia({
                    audio: false,
                    video: {
                        facingMode: { ideal: "environment" },
                        width: { ideal: 1280 },
                        height: { ideal: 720 }
                    }
                });
            } catch (firstError) {
                console.warn(
                    "Caméra arrière indisponible, nouvel essai :",
                    firstError
                );

                stream = await navigator.mediaDevices.getUserMedia({
                    audio: false,
                    video: true
                });
            }

            video.srcObject = stream;
            video.muted = true;
            video.playsInline = true;
            video.autoplay = true;

            await video.play();
            await waitForVideo();

            overlay.width = video.videoWidth;
            overlay.height = video.videoHeight;

            setStatus("Chargement du moteur de détection...");

            // OpenCV se charge après le démarrage de la vidéo.
            await loadOpenCV();

            stableFrames = 0;
            lastDetectionTime = 0;
            capturing = false;
            scanning = true;

            setStatus("Place ta carte entière dans le cadre.");

            animationId = requestAnimationFrame(scanFrame);

        } catch (error) {
            console.error("Vesubia caméra :", error);

            stopCamera();

            panel.hidden = false;
            openButton.hidden = false;

            setStatus(
                error.message || "Impossible d'ouvrir la caméra."
            );

        } finally {
            opening = false;
            openButton.disabled = false;
        }
    }

    // =====================================================
    // ARRÊT DE LA CAMÉRA
    // =====================================================

    function stopCamera() {
        scanning = false;

        if (animationId !== null) {
            cancelAnimationFrame(animationId);
            animationId = null;
        }

        if (stream) {
            stream.getTracks().forEach(track => track.stop());
            stream = null;
        }

        video.pause();
        video.srcObject = null;

        const context = overlay.getContext("2d");

        if (context) {
            context.clearRect(
                0,
                0,
                overlay.width,
                overlay.height
            );
        }

        capturing = false;
    }

    // =====================================================
    // RECOMMENCER
    // =====================================================

    function retryScan() {
        if (previewURL) {
            URL.revokeObjectURL(previewURL);
            previewURL = null;
        }

        preview.removeAttribute("src");

        resultPanel.hidden = true;
        panel.hidden = false;
        openButton.hidden = false;

        openCamera();
    }

    // =====================================================
    // FERMETURE
    // =====================================================

    function closeScanner() {
        stopCamera();

        panel.hidden = true;
        resultPanel.hidden = true;
        openButton.hidden = false;

        setStatus("Scanner fermé.");
    }

    // =====================================================
    // STYLE DU CADRAGE
    // =====================================================

    video.style.width = "100%";
    video.style.height = "100%";
    video.style.display = "block";
    video.style.objectFit = "contain";

    overlay.style.position = "absolute";
    overlay.style.inset = "0";
    overlay.style.width = "100%";
    overlay.style.height = "100%";
    overlay.style.pointerEvents = "none";

    // =====================================================
    // ÉVÉNEMENTS
    // =====================================================

    openButton.addEventListener("click", openCamera);
    closeButton.addEventListener("click", closeScanner);
    retryButton.addEventListener("click", retryScan);

    window.addEventListener("pagehide", stopCamera);

    console.log("Vesubia Digital Scan — Auto Camera chargé.");

})();
