/* ==========================================
   VESUBIA CARD STORE
   AUTO CAMERA SCANNER
   Détection et capture automatique
   Version corrigée
========================================== */

(() => {
    "use strict";

    // ==========================================
    // ÉLÉMENTS HTML
    // ==========================================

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

    if (
        !openButton ||
        !closeButton ||
        !retryButton ||
        !panel ||
        !video ||
        !overlay ||
        !status ||
        !resultPanel ||
        !preview ||
        !imageInput
    ) {
        console.error(
            "VESUBIA SCANNER : certains éléments HTML sont introuvables."
        );
        return;
    }

    // ==========================================
    // VARIABLES
    // ==========================================

    let stream = null;
    let scanning = false;
    let capturing = false;
    let opening = false;

    let stableFrames = 0;
    let lastFrameTime = 0;
    let animationId = null;
    let previewURL = null;

    const DETECTION_INTERVAL = 180;
    const STABLE_FRAMES_REQUIRED = 7;
    const MAX_DETECTION_SIZE = 640;

    // ==========================================
    // CHARGEMENT OPENCV
    // ==========================================

    let openCVPromise = null;

    function loadOpenCV() {

        if (window.cv && window.cv.Mat) {
            return Promise.resolve(window.cv);
        }

        if (openCVPromise) {
            return openCVPromise;
        }

        openCVPromise = new Promise((resolve, reject) => {

            let script = document.getElementById("vesubia-opencv");

            if (!script) {
                script = document.createElement("script");
                script.id = "vesubia-opencv";
                script.src = "https://docs.opencv.org/4.x/opencv.js";
                script.async = true;
                document.head.appendChild(script);
            }

            status.textContent = "Chargement du moteur de détection...";

            const start = Date.now();
            const timeout = 30000;

            const check = () => {

                if (window.cv && window.cv.Mat) {
                    resolve(window.cv);
                    return;
                }

                if (Date.now() - start > timeout) {
                    openCVPromise = null;
                    reject(
                        new Error("OpenCV n'a pas réussi à se charger.")
                    );
                    return;
                }

                setTimeout(check, 200);
            };

            script.addEventListener("error", () => {
                openCVPromise = null;
                reject(
                    new Error("Impossible de télécharger OpenCV.")
                );
            }, { once: true });

            check();
        });

        return openCVPromise;
    }

    // ==========================================
    // GÉOMÉTRIE
    // ==========================================

    function distance(a, b) {
        return Math.hypot(
            b.x - a.x,
            b.y - a.y
        );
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

            cv.cvtColor(
                source,
                gray,
                cv.COLOR_RGBA2GRAY
            );

            cv.GaussianBlur(
                gray,
                blurred,
                new cv.Size(5, 5),
                0
            );

            cv.Canny(
                blurred,
                edges,
                35,
                120
            );

            cv.dilate(
                edges,
                edges,
                kernel
            );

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

                try {

                    const perimeter = cv.arcLength(
                        contour,
                        true
                    );

                    if (!perimeter) continue;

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
                        ) {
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

                        // Format approximatif d'une carte Pokémon
                        if (
                            ratio < 1.25 ||
                            ratio > 1.55 ||
                            area < imageArea * 0.035 ||
                            area > imageArea * 0.88
                        ) {
                            continue;
                        }

                        const score =
                            (area / imageArea) * 10 -
                            Math.abs(ratio - 1.397) * 3;

                        if (score > bestScore) {
                            bestScore = score;
                            best = corners;
                        }

                    } finally {
                        approx.delete();
                    }

                } finally {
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
    // AFFICHAGE DU CADRAGE
    // ==========================================

    function drawDetection(corners, scaleX = 1, scaleY = 1) {

        const ctx = overlay.getContext("2d");

        ctx.clearRect(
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

        ctx.beginPath();
        ctx.moveTo(points[0].x, points[0].y);

        for (let i = 1; i < points.length; i++) {
            ctx.lineTo(points[i].x, points[i].y);
        }

        ctx.closePath();

        ctx.lineWidth = Math.max(
            3,
            overlay.width / 400
        );

        ctx.strokeStyle = "#35e68b";
        ctx.stroke();

        ctx.fillStyle = "#35e68b";

        points.forEach(point => {

            ctx.beginPath();

            ctx.arc(
                point.x,
                point.y,
                7,
                0,
                Math.PI * 2
            );

            ctx.fill();

        });
    }

    // ==========================================
    // DÉTECTION EN DIRECT
    // ==========================================

    function scanFrame(timestamp) {

        if (!scanning || capturing) return;

        animationId = requestAnimationFrame(scanFrame);

        if (
            timestamp - lastFrameTime <
            DETECTION_INTERVAL
        ) {
            return;
        }

        lastFrameTime = timestamp;

        if (
            !video.videoWidth ||
            !video.videoHeight ||
            !window.cv ||
            !window.cv.Mat
        ) {
            return;
        }

        let source = null;

        try {

            const cv = window.cv;

            const scale = Math.min(
                1,
                MAX_DETECTION_SIZE /
                Math.max(
                    video.videoWidth,
                    video.videoHeight
                )
            );

            const width = Math.round(
                video.videoWidth * scale
            );

            const height = Math.round(
                video.videoHeight * scale
            );

            const tempCanvas = document.createElement("canvas");

            tempCanvas.width = width;
            tempCanvas.height = height;

            const context = tempCanvas.getContext("2d", {
                willReadFrequently: true
            });

            context.drawImage(
                video,
                0,
                0,
                width,
                height
            );

            source = cv.imread(tempCanvas);

            const corners = detectCard(
                cv,
                source
            );

            if (corners) {

                drawDetection(
                    corners,
                    video.videoWidth / width,
                    video.videoHeight / height
                );

                stableFrames++;

                status.textContent =
                    stableFrames >= STABLE_FRAMES_REQUIRED
                        ? "Carte détectée : capture automatique..."
                        : "Carte détectée : ne bougez plus";

                if (
                    stableFrames >= STABLE_FRAMES_REQUIRED
                ) {
                    captureAutomatically();
                }

            } else {

                stableFrames = 0;

                drawDetection(null);

                status.textContent =
                    "Placez votre carte entière dans le cadre";

            }

        } catch (error) {

            console.error(
                "Erreur de détection Vesubia :",
                error
            );

            status.textContent =
                "Détection en cours...";

        } finally {

            if (source) {
                source.delete();
            }

        }
    }

    // ==========================================
    // ATTENDRE LE MOTEUR DE NUMÉRISATION
    // ==========================================

    async function waitForScannerEngine() {

        const start = Date.now();

        while (
            typeof window.scanPokemonCard !== "function" &&
            Date.now() - start < 15000
        ) {
            await new Promise(resolve =>
                setTimeout(resolve, 200)
            );
        }

        if (
            typeof window.scanPokemonCard !== "function"
        ) {
            throw new Error(
                "Le moteur de numérisation est introuvable. Vérifiez le chargement de card-scanner.js."
            );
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

        status.textContent =
            "Préparation de la photo...";

        try {

            // Attendre que le moteur de numérisation soit disponible
            await waitForScannerEngine();

            const canvas = document.createElement("canvas");

            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;

            const ctx = canvas.getContext("2d");

            ctx.drawImage(
                video,
                0,
                0,
                canvas.width,
                canvas.height
            );

            const blob = await new Promise(resolve => {

                canvas.toBlob(
                    resolve,
                    "image/jpeg",
                    0.95
                );

            });

            if (!blob) {
                throw new Error(
                    "Impossible de prendre la photo."
                );
            }

            const originalFile = new File(
                [blob],
                "vesubia-auto-camera.jpg",
                {
                    type: "image/jpeg"
                }
            );

            status.textContent =
                "Traitement et correction de la carte...";

            // Traitement par le moteur de numérisation
            const processedFile =
                await window.scanPokemonCard(originalFile);

            if (
                !processedFile ||
                !(processedFile instanceof Blob)
            ) {
                throw new Error(
                    "Le moteur de numérisation n'a pas renvoyé une image valide."
                );
            }

            const outputType = processedFile.type || "image/png";
            const extension = outputType === "image/png" ? "png" :
                outputType === "image/webp" ? "webp" : "jpg";

            const finalFile = new File(
                [processedFile],
                `vesubia-carte-traitee.${extension}`,
                { type: outputType }
            );

            // Transférer l'image au formulaire produit
            const transfer = new DataTransfer();

            transfer.items.add(finalFile);

            imageInput.files = transfer.files;

            imageInput.dispatchEvent(
                new Event("change", {
                    bubbles: true
                })
            );

            // Afficher l'aperçu final
            if (previewURL) {
                URL.revokeObjectURL(previewURL);
            }

            previewURL = URL.createObjectURL(finalFile);

            preview.src = previewURL;

            // Fermer la caméra
            stopCamera();

            panel.hidden = true;
            resultPanel.hidden = false;
            openButton.hidden = true;

        } catch (error) {

            console.error(
                "Auto Scanner Vesubia :",
                error
            );

            status.textContent =
                error.message ||
                "Erreur pendant la numérisation.";

            capturing = false;
            stableFrames = 0;

            if (stream) {
                scanning = true;
                animationId = requestAnimationFrame(scanFrame);
            }

        }
    }

    // ==========================================
    // OUVERTURE DE LA CAMÉRA
    // ==========================================

    async function openCamera() {

        if (opening || stream) return;

        opening = true;

        try {

            openButton.disabled = true;
            openButton.textContent = "Ouverture de la caméra...";

            panel.hidden = false;
            resultPanel.hidden = true;
            openButton.hidden = true;

            status.textContent =
                "Demande d'autorisation de la caméra...";

            if (
                !navigator.mediaDevices ||
                !navigator.mediaDevices.getUserMedia
            ) {
                throw new Error(
                    "Caméra indisponible. Utilisez HTTPS ou localhost."
                );
            }

            // Ouvrir la caméra immédiatement
            stream = await navigator.mediaDevices.getUserMedia({
                audio: false,
                video: {
                    facingMode: {
                        ideal: "environment"
                    },
                    width: {
                        ideal: 1280
                    },
                    height: {
                        ideal: 720
                    }
                }
            });

            video.srcObject = stream;

            await video.play();

            // Préparer le cadre vidéo
            overlay.width = video.videoWidth;
            overlay.height = video.videoHeight;

            status.textContent =
                "Chargement de la détection automatique...";

            // OpenCV est chargé APRÈS l'ouverture de la caméra
            await loadOpenCV();

            stableFrames = 0;
            lastFrameTime = 0;
            capturing = false;
            scanning = true;

            status.textContent =
                "Placez votre carte entière dans le cadre";

            animationId = requestAnimationFrame(scanFrame);

        } catch (error) {

            console.error(
                "Erreur ouverture scanner :",
                error
            );

            stopCamera();

            status.textContent =
                error.message ||
                "Impossible de démarrer le scanner.";

            openButton.hidden = false;

            alert(
                "Impossible de démarrer le scanner :\n\n" +
                (error.message || "Erreur inconnue.")
            );

        } finally {

            opening = false;

            openButton.disabled = false;
            openButton.textContent =
                "📷 Ouvrir le scanner automatique";

        }
    }

    // ==========================================
    // FERMETURE DE LA CAMÉRA
    // ==========================================

    function stopCamera() {

        scanning = false;

        if (animationId) {

            cancelAnimationFrame(animationId);

            animationId = null;

        }

        if (stream) {

            stream.getTracks().forEach(track => {
                track.stop();
            });

            stream = null;

        }

        video.pause();
        video.srcObject = null;

        const ctx = overlay.getContext("2d");

        ctx.clearRect(
            0,
            0,
            overlay.width,
            overlay.height
        );

        panel.hidden = true;
        openButton.hidden = false;

        capturing = false;
    }

    // ==========================================
    // RECOMMENCER
    // ==========================================

    function retryScan() {

        resultPanel.hidden = true;
        panel.hidden = true;

        stableFrames = 0;
        capturing = false;

        openCamera();
    }

    // ==========================================
    // AFFICHAGE
    // ==========================================

    video.style.width = "100%";
    video.style.display = "block";
    video.style.objectFit = "contain";

    overlay.style.position = "absolute";
    overlay.style.inset = "0";
    overlay.style.width = "100%";
    overlay.style.height = "100%";
    overlay.style.pointerEvents = "none";

    // ==========================================
    // ÉVÉNEMENTS
    // ==========================================

    openButton.addEventListener(
        "click",
        openCamera
    );

    closeButton.addEventListener(
        "click",
        stopCamera
    );

    retryButton.addEventListener(
        "click",
        retryScan
    );

    window.addEventListener(
        "pagehide",
        stopCamera
    );

})();