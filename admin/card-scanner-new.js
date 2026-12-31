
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

    if (!openButton || !closeButton || !panel || !video || !overlay || !status || !resultPanel || !preview || !imageInput) {
        console.error("Vesubia : éléments HTML manquants.");
        return;
    }

    let stream = null;
    let scanning = false;
    let capturing = false;
    let cvPromise = null;
    let previewURL = null;
    let animationId = null;
    let stableFrames = 0;
    let lastDetection = 0;
    let cvInstance = null;

    const DETECTION_INTERVAL = 200;
    const REQUIRED_STABLE_FRAMES = 7;
    const MAX_DETECTION_SIZE = 900;

    function setStatus(message) {
        status.textContent = message;
    }

    // ==========================================
    // CHARGEMENT OPENCV
    // ==========================================

    function loadOpenCV() {
        if (window.cv && window.cv.Mat) {
            cvInstance = window.cv;
            return Promise.resolve(cvInstance);
        }

        if (cvPromise) return cvPromise;

        cvPromise = new Promise((resolve, reject) => {
            let finished = false;

            const timeout = setTimeout(() => {
                if (finished) return;
                finished = true;
                cvPromise = null;
                reject(new Error("OpenCV ne démarre pas. Vérifie le chargement du moteur."));
            }, 60000);

            function checkReady() {
                if (finished) return;

                if (window.cv && window.cv.Mat) {
                    finished = true;
                    clearTimeout(timeout);
                    cvInstance = window.cv;
                    resolve(cvInstance);
                    return;
                }

                if (window.cv && !window.cv.Mat) {
                    window.cv.onRuntimeInitialized = checkReady;
                }

                setTimeout(checkReady, 200);
            }

            const script = document.createElement("script");
            script.id = "vesubia-opencv";
            script.src = "https://cdn.jsdelivr.net/npm/@techstark/opencv-js@4.10.0-release.1/dist/opencv.js";
            script.async = true;

            script.onerror = () => {
                if (finished) return;
                finished = true;
                clearTimeout(timeout);
                cvPromise = null;
                reject(new Error("Impossible de télécharger OpenCV."));
            };

            script.onload = checkReady;

            document.head.appendChild(script);
            checkReady();
        });

        return cvPromise;
    }

    // ==========================================
    // GÉOMÉTRIE
    // ==========================================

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

    // ==========================================
    // DÉTECTION DE LA CARTE
    // ==========================================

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
            cv.GaussianBlur(gray, blurred, new cv.Size(5, 5), 0);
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
                    ) continue;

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
                    ) continue;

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

    // ==========================================
    // DESSIN DU CADRE
    // ==========================================

    function drawDetection(corners, scaleX = 1, scaleY = 1) {
        const context = overlay.getContext("2d");
        if (!context) return;

        context.clearRect(0, 0, overlay.width, overlay.height);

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

    // ==========================================
    // BOUCLE DE DÉTECTION
    // ==========================================

    function scanFrame(timestamp) {
        if (!scanning || capturing) return;

        animationId = requestAnimationFrame(scanFrame);

        if (timestamp - lastDetection < DETECTION_INTERVAL) return;
        lastDetection = timestamp;

        if (!video.videoWidth || !cvInstance) return;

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
            source = cvInstance.imread(canvas);

            const corners = detectCard(cvInstance, source);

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
                setStatus("Place ta carte entière dans le cadre.");
            }

        } catch (error) {
            console.error("Vesubia détection :", error);
        } finally {
            if (source) source.delete();
        }
    }

    // ==========================================
    // CAPTURE AUTOMATIQUE
    // ==========================================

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

            if (typeof window.scanPokemonCard !== "function") {
                throw new Error("Le moteur de recadrage est introuvable.");
            }

            const canvas = document.createElement("canvas");
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;

            const context = canvas.getContext("2d");

            if (!context) {
                throw new Error("Impossible de capturer l'image.");
            }

            context.drawImage(video, 0, 0, canvas.width, canvas.height);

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

            setStatus("Recadrage et redressement de la carte...");

            const processedFile =
                await window.scanPokemonCard(originalFile);

            if (!(processedFile instanceof File)) {
                throw new Error("Le moteur n'a pas produit de fichier image.");
            }

            if (processedFile.size > 5 * 1024 * 1024) {
                throw new Error("L'image finale dépasse la limite de 5 Mo.");
            }

            const transfer = new DataTransfer();
            transfer.items.add(processedFile);
            imageInput.files = transfer.files;

            imageInput.dispatchEvent(
                new Event("change", { bubbles: true })
            );

            if (previewURL) URL.revokeObjectURL(previewURL);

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

            setStatus(error.message || "Impossible de traiter la carte.");

            if (stream) {
                scanning = true;
                animationId = requestAnimationFrame(scanFrame);
            }
        }
    }

    // ==========================================
    // ATTENTE DE LA VIDÉO
    // ==========================================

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

    // ==========================================
    // OUVERTURE CAMÉRA
    // ==========================================

    async function openCamera() {
        if (stream) return;

        openButton.disabled = true;
        openButton.hidden = true;
        panel.hidden = false;
        resultPanel.hidden = true;

        setStatus("Ouverture de la caméra...");

        try {
            if (!navigator.mediaDevices?.getUserMedia) {
                throw new Error("La caméra nécessite HTTPS ou localhost.");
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
            } catch (error) {
                console.warn("Caméra arrière indisponible :", error);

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

            await loadOpenCV();

            stableFrames = 0;
            lastDetection = 0;
            capturing = false;
            scanning = true;

            setStatus("Place ta carte entière dans le cadre.");

            animationId = requestAnimationFrame(scanFrame);

        } catch (error) {
            console.error("Vesubia caméra :", error);

            stopCamera();

            panel.hidden = false;
            openButton.hidden = false;

            setStatus(error.message || "Impossible d'ouvrir la caméra.");

        } finally {
            openButton.disabled = false;
        }
    }

    // ==========================================
    // ARRÊT CAMÉRA
    // ==========================================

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
            context.clearRect(0, 0, overlay.width, overlay.height);
        }

        capturing = false;
    }

    // ==========================================
    // RECOMMENCER
    // ==========================================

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

    // ==========================================
    // FERMETURE
    // ==========================================

    function closeScanner() {
        stopCamera();

        panel.hidden = true;
        resultPanel.hidden = true;
        openButton.hidden = false;

        setStatus("Scanner fermé.");
    }

    // ==========================================
    // STYLE CAMÉRA
    // ==========================================

    video.setAttribute("playsinline", "");
    video.setAttribute("autoplay", "");
    video.setAttribute("muted", "");

    video.style.position = "absolute";
    video.style.inset = "0";
    video.style.width = "100%";
    video.style.height = "100%";
    video.style.maxWidth = "none";
    video.style.display = "block";
    video.style.objectFit = "cover";
    video.style.objectPosition = "center";

    const cameraContainer = video.parentElement;

    if (cameraContainer) {
        cameraContainer.style.position = "relative";
        cameraContainer.style.width = "100%";
        cameraContainer.style.height = "min(70vh, 700px)";
        cameraContainer.style.minHeight = "400px";
        cameraContainer.style.overflow = "hidden";
        cameraContainer.style.background = "#000";
    }

    overlay.style.position = "absolute";
    overlay.style.inset = "0";
    overlay.style.width = "100%";
    overlay.style.height = "100%";
    overlay.style.pointerEvents = "none";

    // ==========================================
    // ÉVÉNEMENTS
    // ==========================================

    openButton.addEventListener("click", openCamera);
    closeButton.addEventListener("click", closeScanner);
    retryButton.addEventListener("click", retryScan);

    window.addEventListener("pagehide", stopCamera);

    console.log("Vesubia Digital Scan chargé.");

})();
