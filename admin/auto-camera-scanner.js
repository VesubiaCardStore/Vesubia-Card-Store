
/* ==========================================
   VESUBIA CARD STORE
   AUTO CAMERA SCANNER
   Détection et capture automatique
========================================== */

(() => {
    "use strict";

    const openButton = document.getElementById("auto-scan-open");
    const closeButton = document.getElementById("auto-scan-close");
    const retryButton = document.getElementById("auto-scan-retry");

    const panel = document.getElementById("auto-scan-panel");
    const video = document.getElementById("auto-scan-video");
    const overlay = document.getElementById("auto-scan-overlay");
    const status = document.getElementById("auto-scan-status");

    const resultPanel = document.getElementById("auto-scan-result");
    const preview = document.getElementById("auto-scan-preview");
    const imageInput = document.getElementById("product-image");

    if (!openButton || !closeButton || !retryButton ||
        !panel || !video || !overlay || !status ||
        !resultPanel || !preview || !imageInput) {
        console.warn("Vesubia Auto Scanner : éléments HTML manquants.");
        return;
    }

    let stream = null;
    let scanning = false;
    let capturing = false;
    let stableFrames = 0;
    let lastDetection = null;
    let lastFrameTime = 0;
    let animationId = null;
    let previewURL = null;

    const DETECTION_INTERVAL = 180;
    const STABLE_FRAMES_REQUIRED = 7;
    const MAX_DETECTION_SIZE = 640;

    // ==========================================
    // CHARGEMENT OPENCV
    // ==========================================

    async function loadOpenCV() {
        if (window.cv && window.cv.Mat) return window.cv;

        if (!document.getElementById("vesubia-opencv")) {
            const script = document.createElement("script");
            script.id = "vesubia-opencv";
            script.src =
                "https://docs.opencv.org/4.x/opencv.js";
            document.head.appendChild(script);
        }

        status.textContent = "Chargement du scanner...";

        const start = Date.now();

        while (Date.now() - start < 30000) {
            if (window.cv && window.cv.Mat) {
                return window.cv;
            }
            await new Promise(resolve => setTimeout(resolve, 200));
        }

        throw new Error("OpenCV n'a pas réussi à se charger.");
    }

    // ==========================================
    // GÉOMÉTRIE
    // ==========================================

    function distance(a, b) {
        return Math.hypot(b.x - a.x, b.y - a.y);
    }

    function orderCorners(points) {
        const sum = points.map(p => p.x + p.y);
        const diff = points.map(p => p.y - p.x);

        return [
            points[sum.indexOf(Math.min(...sum))],
            points[diff.indexOf(Math.min(...diff))],
            points[sum.indexOf(Math.max(...sum))],
            points[diff.indexOf(Math.max(...diff))]
        ];
    }

    // ==========================================
    // DÉTECTION DE LA CARTE
    // ==========================================

    function detectCard(cv, source) {
        const gray = new cv.Mat();
        const blurred = new cv.Mat();
        const edges = new cv.Mat();
        const kernel = cv.getStructuringElement(
            cv.MORPH_RECT,
            new cv.Size(3, 3)
        );
        const contours = new cv.MatVector();
        const hierarchy = new cv.Mat();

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

            cv.Canny(blurred, edges, 35, 120);
            cv.dilate(edges, edges, kernel);

            cv.findContours(
                edges,
                contours,
                hierarchy,
                cv.RETR_EXTERNAL,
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
                        perimeter * 0.02,
                        true
                    );

                    if (
                        approx.rows !== 4 ||
                        !cv.isContourConvex(approx)
                    ) continue;

                    const points = [];

                    for (let j = 0; j < 4; j++) {
                        points.push({
                            x: approx.data32S[j * 2],
                            y: approx.data32S[j * 2 + 1]
                        });
                    }

                    const corners = orderCorners(points);

                    const width = (
                        distance(corners[0], corners[1]) +
                        distance(corners[3], corners[2])
                    ) / 2;

                    const height = (
                        distance(corners[0], corners[3]) +
                        distance(corners[1], corners[2])
                    ) / 2;

                    const ratio = height / width;
                    const area = cv.contourArea(contour);

                    if (
                        ratio < 1.25 ||
                        ratio > 1.55 ||
                        area < imageArea * 0.035 ||
                        area > imageArea * 0.88
                    ) continue;

                    const score =
                        (area / imageArea) * 10 -
                        Math.abs(ratio - 1.397) * 3;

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
            kernel.delete();
            contours.delete();
            hierarchy.delete();
        }
    }

    // ==========================================
    // AFFICHAGE DES COINS
    // ==========================================

    function drawDetection(corners, scaleX, scaleY) {
        const ctx = overlay.getContext("2d");

        ctx.clearRect(0, 0, overlay.width, overlay.height);

        if (!corners) return;

        const points = corners.map(point => ({
            x: point.x * scaleX,
            y: point.y * scaleY
        }));

        ctx.beginPath();
        ctx.moveTo(points[0].x, points[0].y);

        for (let i = 1; i < points.length; i++) {
            ctx.lineTo(points[i].x, points[i].y);
        }

        ctx.closePath();
        ctx.lineWidth = Math.max(3, overlay.width / 400);
        ctx.strokeStyle = "#35e68b";
        ctx.stroke();

        ctx.fillStyle = "#35e68b";

        points.forEach(point => {
            ctx.beginPath();
            ctx.arc(point.x, point.y, 7, 0, Math.PI * 2);
            ctx.fill();
        });
    }

    // ==========================================
    // BOUCLE DE DÉTECTION EN DIRECT
    // ==========================================

    function scanFrame(timestamp) {
        if (!scanning || capturing) return;

        animationId = requestAnimationFrame(scanFrame);

        if (timestamp - lastFrameTime < DETECTION_INTERVAL) return;
        lastFrameTime = timestamp;

        if (!video.videoWidth || !video.videoHeight) return;

        try {
            const cv = window.cv;

            const scale = Math.min(
                1,
                MAX_DETECTION_SIZE /
                Math.max(video.videoWidth, video.videoHeight)
            );

            const width = Math.round(video.videoWidth * scale);
            const height = Math.round(video.videoHeight * scale);

            const tempCanvas = document.createElement("canvas");
            tempCanvas.width = width;
            tempCanvas.height = height;

            const context = tempCanvas.getContext("2d", {
                willReadFrequently: true
            });

            context.drawImage(video, 0, 0, width, height);

            const source = cv.imread(tempCanvas);
            let corners = null;

            try {
                corners = detectCard(cv, source);
            } finally {
                source.delete();
            }

            if (corners) {
                drawDetection(
                    corners,
                    video.videoWidth / width,
                    video.videoHeight / height
                );

                stableFrames++;
                lastDetection = corners;

                status.textContent =
                    stableFrames >= STABLE_FRAMES_REQUIRED
                        ? "Carte détectée : capture automatique..."
                        : "Carte détectée : ne bougez plus";

                if (stableFrames >= STABLE_FRAMES_REQUIRED) {
                    captureAutomatically();
                }

            } else {
                stableFrames = 0;
                lastDetection = null;

                drawDetection(null);

                status.textContent =
                    "Placez votre carte entière dans le cadre";
            }

        } catch (error) {
            console.error("Détection Vesubia :", error);
        }
    }

    // ==========================================
    // CAPTURE AUTOMATIQUE
    // ==========================================

    async function captureAutomatically() {
        if (capturing) return;

        capturing = true;
        scanning = false;

        if (animationId) {
            cancelAnimationFrame(animationId);
            animationId = null;
        }

        status.textContent = "Numérisation de votre carte...";

        try {
            const cv = await loadOpenCV();

            // Attendre que le traitement V7 soit disponible
            const start = Date.now();

            while (
                typeof window.scanPokemonCard !== "function" &&
                Date.now() - start < 10000
            ) {
                await new Promise(resolve => setTimeout(resolve, 200));
            }

            if (typeof window.scanPokemonCard !== "function") {
                throw new Error("Le moteur de traitement V7 est introuvable.");
            }

            const canvas = document.createElement("canvas");
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;

            const ctx = canvas.getContext("2d");
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

            const blob = await new Promise(resolve => {
                canvas.toBlob(resolve, "image/jpeg", 0.95);
            });

            if (!blob) {
                throw new Error("Impossible de prendre la photo.");
            }

            const originalFile = new File(
                [blob],
                "vesubia-auto-camera.jpg",
                { type: "image/jpeg" }
            );

            // Traitement et correction de perspective V7
            const processedFile =
                await window.scanPokemonCard(originalFile);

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

        } catch (error) {
            console.error("Auto Scanner Vesubia :", error);

            status.textContent =
                error.message || "Erreur pendant la numérisation.";

            capturing = false;
            stableFrames = 0;

            if (stream) {
                scanning = true;
                animationId = requestAnimationFrame(scanFrame);
            }
        }
    }

    // ==========================================
    // OUVERTURE CAMÉRA
    // ==========================================

    async function openCamera() {
        try {
            openButton.disabled = true;
            openButton.textContent = "Chargement...";

            await loadOpenCV();

            stream = await navigator.mediaDevices.getUserMedia({
                audio: false,
                video: {
                    facingMode: { ideal: "environment" },
                    width: { ideal: 1280 },
                    height: { ideal: 720 }
                }
            });

            video.srcObject = stream;

            panel.hidden = false;
            resultPanel.hidden = true;
            openButton.hidden = true;

            await video.play();

            overlay.width = video.videoWidth;
            overlay.height = video.videoHeight;

            stableFrames = 0;
            capturing = false;
            scanning = true;

            status.textContent =
                "Placez votre carte entière dans le cadre";

            animationId = requestAnimationFrame(scanFrame);

        } catch (error) {
            console.error(error);

            alert(
                "Impossible d'ouvrir le scanner. Vérifiez les autorisations de caméra et votre connexion."
            );

            stopCamera();
        } finally {
            openButton.disabled = false;
            openButton.textContent = "📷 Ouvrir le scanner automatique";
        }
    }

    // ==========================================
    // FERMETURE CAMÉRA
    // ==========================================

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

        video.srcObject = null;

        const ctx = overlay.getContext("2d");
        ctx.clearRect(0, 0, overlay.width, overlay.height);

        panel.hidden = true;
        openButton.hidden = false;
        capturing = false;
    }

    // ==========================================
    // RECOMMENCER
    // ==========================================

    function retryScan() {
        resultPanel.hidden = true;
        openButton.hidden = false;
        openCamera();
    }

    // ==========================================
    // STYLE DU CADRAGE
    // ==========================================

    video.style.width = "100%";
    video.style.display = "block";
    video.style.objectFit = "contain";

    const cameraBox = video.parentElement;
    cameraBox.style.position = "relative";
    cameraBox.style.overflow = "hidden";

    overlay.style.position = "absolute";
    overlay.style.inset = "0";
    overlay.style.width = "100%";
    overlay.style.height = "100%";
    overlay.style.pointerEvents = "none";

    status.style.position = "absolute";
    status.style.left = "10px";
    status.style.right = "10px";
    status.style.bottom = "12px";
    status.style.textAlign = "center";
    status.style.padding = "10px";
    status.style.background = "rgba(0,0,0,0.75)";
    status.style.color = "white";
    status.style.borderRadius = "8px";
    status.style.zIndex = "2";

    // ==========================================
    // ÉVÉNEMENTS
    // ==========================================

    openButton.addEventListener("click", openCamera);
    closeButton.addEventListener("click", stopCamera);
    retryButton.addEventListener("click", retryScan);

    window.addEventListener("pagehide", stopCamera);

})();
