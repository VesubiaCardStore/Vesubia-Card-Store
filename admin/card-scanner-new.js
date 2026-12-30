/* =====================================================
   VESUBIA CARD STORE — SCANNER AUTOMATIQUE
   Détection de la carte, stabilité, capture et recadrage
   Le recadrage final est effectué par card-scanner.js
===================================================== */

(() => {
    "use strict";

    // Éléments HTML utilisés par le scanner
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

    if (![openButton, closeButton, retryButton, panel, video, overlay,
        status, resultPanel, preview, imageInput].every(Boolean)) {
        console.error("VESUBIA SCANNER : éléments HTML manquants.");
        return;
    }

    // Réglages de détection
    const DETECTION_INTERVAL = 180;
    const STABLE_FRAMES_REQUIRED = 10;
    const MAX_DETECTION_SIZE = 800;
    const MAX_MOVEMENT_RATIO = 0.018;
    const MAX_AREA_VARIATION = 0.12;
    const CARD_RATIO = 88 / 63;

    let stream = null;
    let scanning = false;
    let capturing = false;
    let opening = false;
    let stableFrames = 0;
    let lastFrameTime = 0;
    let previousDetection = null;
    let animationId = null;
    let previewURL = null;
    let openCVPromise = null;

    // Attend qu'OpenCV soit réellement prêt
    function loadOpenCV() {
        if (window.cv && window.cv.Mat && window.cv.imread) {
            return Promise.resolve(window.cv);
        }
        if (openCVPromise) return openCVPromise;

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
            const startedAt = Date.now();
            const timeout = 30000;
            let settled = false;

            const fail = message => {
                if (settled) return;
                settled = true;
                openCVPromise = null;
                reject(new Error(message));
            };

            script.addEventListener("error", () => {
                fail("Impossible de télécharger OpenCV.");
            }, { once: true });

            const check = () => {
                if (window.cv && window.cv.Mat && window.cv.imread) {
                    if (!settled) {
                        settled = true;
                        resolve(window.cv);
                    }
                    return;
                }
                if (Date.now() - startedAt > timeout) {
                    fail("OpenCV ne s'est pas chargé. Recharge la page.");
                    return;
                }
                setTimeout(check, 200);
            };
            check();
        });
        return openCVPromise;
    }

    // Géométrie des quatre coins
    function distance(a, b) {
        return Math.hypot(b.x - a.x, b.y - a.y);
    }

    function orderCorners(points) {
        const center = {
            x: points.reduce((sum, p) => sum + p.x, 0) / 4,
            y: points.reduce((sum, p) => sum + p.y, 0) / 4
        };
        const sorted = [...points].sort((a, b) =>
            Math.atan2(a.y - center.y, a.x - center.x) -
            Math.atan2(b.y - center.y, b.x - center.x)
        );
        let start = 0;
        let min = Infinity;
        sorted.forEach((p, i) => {
            const value = p.x + p.y;
            if (value < min) { min = value; start = i; }
        });
        let result = [...sorted.slice(start), ...sorted.slice(0, start)];
        const cross =
            (result[1].x - result[0].x) * (result[2].y - result[1].y) -
            (result[1].y - result[0].y) * (result[2].x - result[1].x);
        if (cross < 0) result = [result[0], result[3], result[2], result[1]];
        return result; // haut-gauche, haut-droite, bas-droite, bas-gauche
    }

    function contourArea(points) {
        return Math.abs(points.reduce((sum, p, i) => {
            const next = points[(i + 1) % points.length];
            return sum + p.x * next.y - next.x * p.y;
        }, 0) / 2);
    }

    // Cherche le quadrilatère le plus crédible dans l'image
    function detectCard(cv, source) {
        const gray = new cv.Mat();
        const blurred = new cv.Mat();
        const edges = new cv.Mat();
        const kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3));
        const contours = new cv.MatVector();
        const hierarchy = new cv.Mat();
        let best = null;
        let bestScore = -Infinity;
        const imageArea = source.cols * source.rows;

        try {
            cv.cvtColor(source, gray, cv.COLOR_RGBA2GRAY);
            cv.GaussianBlur(gray, blurred, new cv.Size(5, 5), 0);
            cv.Canny(blurred, edges, 35, 120);
            cv.dilate(edges, edges, kernel);
            cv.findContours(edges, contours, hierarchy,
                cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);

            for (let i = 0; i < contours.size(); i++) {
                const contour = contours.get(i);
                try {
                    const area = cv.contourArea(contour);
                    if (area < imageArea * 0.025 || area > imageArea * 0.90) continue;
                    const perimeter = cv.arcLength(contour, true);
                    if (!perimeter) continue;

                    // Plusieurs niveaux d'approximation pour les bords arrondis
                    for (const factor of [0.012, 0.018, 0.025, 0.035]) {
                        const approx = new cv.Mat();
                        try {
                            cv.approxPolyDP(contour, approx, perimeter * factor, true);
                            if (approx.rows !== 4 || !cv.isContourConvex(approx)) continue;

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
                            const ratio = height / Math.max(width, 1);
                            if (ratio < 1.25 || ratio > 1.55) continue;

                            const polygonArea = contourArea(corners);
                            const areaRatio = polygonArea / imageArea;
                            if (areaRatio < 0.025 || areaRatio > 0.90) continue;

                            // Favorise le format d'une carte sans accepter
                            // automatiquement le plus grand contour de l'image.
                            const ratioScore = 1 - Math.abs(ratio - CARD_RATIO) / 0.16;
                            const score = areaRatio * 5 + ratioScore * 4;
                            if (score > bestScore) {
                                bestScore = score;
                                best = corners;
                            }
                        } finally {
                            approx.delete();
                        }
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

    // Évite de déclencher tant que le téléphone ou la carte bouge
    function isDetectionStable(corners, frameWidth, frameHeight) {
        const center = {
            x: corners.reduce((sum, p) => sum + p.x, 0) / 4,
            y: corners.reduce((sum, p) => sum + p.y, 0) / 4
        };
        const area = contourArea(corners);
        const diagonal = Math.hypot(frameWidth, frameHeight);

        if (!previousDetection) {
            previousDetection = { center, area };
            stableFrames = 1;
            return false;
        }

        const movement = Math.hypot(
            center.x - previousDetection.center.x,
            center.y - previousDetection.center.y
        );
        const areaChange = Math.abs(area - previousDetection.area) /
            Math.max(previousDetection.area, 1);
        const stable = movement / diagonal <= MAX_MOVEMENT_RATIO &&
            areaChange <= MAX_AREA_VARIATION;

        previousDetection = { center, area };
        if (!stable) {
            stableFrames = 1;
            return false;
        }
        stableFrames++;
        return stableFrames >= STABLE_FRAMES_REQUIRED;
    }

    // Dessine le contour détecté sur la vidéo
    function drawDetection(corners, scaleX = 1, scaleY = 1) {
        const ctx = overlay.getContext("2d");
        ctx.clearRect(0, 0, overlay.width, overlay.height);
        if (!corners) return;

        const points = corners.map(p => ({ x: p.x * scaleX, y: p.y * scaleY }));
        ctx.beginPath();
        ctx.moveTo(points[0].x, points[0].y);
        for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
        ctx.closePath();
        ctx.lineWidth = Math.max(3, overlay.width / 400);
        ctx.strokeStyle = "#35e68b";
        ctx.stroke();
        ctx.fillStyle = "#35e68b";
        points.forEach(p => {
            ctx.beginPath();
            ctx.arc(p.x, p.y, 7, 0, Math.PI * 2);
            ctx.fill();
        });
    }

    // Analyse répétée de la vidéo en direct
    function scanFrame(timestamp) {
        if (!scanning || capturing) return;
        animationId = requestAnimationFrame(scanFrame);
        if (timestamp - lastFrameTime < DETECTION_INTERVAL) return;
        lastFrameTime = timestamp;
        if (!video.videoWidth || !video.videoHeight || !window.cv || !window.cv.Mat) return;

        let source = null;
        try {
            const cv = window.cv;
            const scale = Math.min(1, MAX_DETECTION_SIZE /
                Math.max(video.videoWidth, video.videoHeight));
            const width = Math.round(video.videoWidth * scale);
            const height = Math.round(video.videoHeight * scale);
            const canvas = document.createElement("canvas");
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext("2d", { willReadFrequently: true });
            ctx.drawImage(video, 0, 0, width, height);
            source = cv.imread(canvas);

            const corners = detectCard(cv, source);
            if (!corners) {
                stableFrames = 0;
                previousDetection = null;
                drawDetection(null);
                status.textContent = "Placez votre carte entière dans le cadre";
                return;
            }

            drawDetection(corners, video.videoWidth / width, video.videoHeight / height);
            const ready = isDetectionStable(corners, source.cols, source.rows);
            status.textContent = ready
                ? "Carte bien cadrée : capture automatique..."
                : stableFrames > 1
                    ? "Cadrage stabilisé : ne bougez plus..."
                    : "Carte détectée : stabilisez votre téléphone";

            if (ready) captureAutomatically();
        } catch (error) {
            console.error("Erreur de détection Vesubia :", error);
            status.textContent = "Détection en cours...";
        } finally {
            if (source) source.delete();
        }
    }

    // Attend que card-scanner.js ait exposé sa fonction de recadrage
    async function waitForScannerEngine() {
        const startedAt = Date.now();
        while (typeof window.scanPokemonCard !== "function" &&
            Date.now() - startedAt < 20000) {
            await new Promise(resolve => setTimeout(resolve, 200));
        }
        if (typeof window.scanPokemonCard !== "function") {
            throw new Error("Le moteur de recadrage est introuvable. Vérifie card-scanner.js.");
        }
    }

    // Capture et recadrage entièrement automatiques
    async function captureAutomatically() {
        if (capturing) return;
        capturing = true;
        scanning = false;
        if (animationId) {
            cancelAnimationFrame(animationId);
            animationId = null;
        }
        status.textContent = "Préparation de la photo...";

        try {
            await waitForScannerEngine();
            const canvas = document.createElement("canvas");
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
            const ctx = canvas.getContext("2d");
            if (!ctx) throw new Error("Impossible de préparer la photo.");
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

            const blob = await new Promise(resolve =>
                canvas.toBlob(resolve, "image/jpeg", 0.96)
            );
            if (!blob) throw new Error("Impossible de prendre la photo.");

            const originalFile = new File([blob], "vesubia-auto-camera.jpg", {
                type: "image/jpeg",
                lastModified: Date.now()
            });

            status.textContent = "Recadrage automatique des quatre bords...";
            const processedFile = await window.scanPokemonCard(originalFile);
            if (!processedFile || !(processedFile instanceof Blob)) {
                throw new Error("Le moteur de recadrage n'a pas renvoyé d'image valide.");
            }

            // Garde la bonne extension : le PNG conserve la transparence des coins.
            const outputType = processedFile.type || "image/png";
            const extension = outputType === "image/png" ? "png" :
                outputType === "image/webp" ? "webp" : "jpg";
            const finalFile = new File([processedFile],
                `vesubia-carte-traitee.${extension}`, {
                    type: outputType,
                    lastModified: Date.now()
                });

            const transfer = new DataTransfer();
            transfer.items.add(finalFile);
            imageInput.files = transfer.files;
            imageInput.dispatchEvent(new Event("change", { bubbles: true }));

            if (previewURL) URL.revokeObjectURL(previewURL);
            previewURL = URL.createObjectURL(finalFile);
            preview.src = previewURL;

            stopCamera();
            panel.hidden = true;
            resultPanel.hidden = false;
            openButton.hidden = true;
            status.textContent = "Carte numérisée avec succès.";
        } catch (error) {
            console.error("Auto Scanner Vesubia :", error);
            status.textContent = error.message || "Erreur pendant la numérisation.";
            capturing = false;
            stableFrames = 0;
            previousDetection = null;
            if (stream) {
                scanning = true;
                animationId = requestAnimationFrame(scanFrame);
            }
        }
    }

    // Ouvre la caméra arrière si elle est disponible
    async function openCamera() {
        if (opening || stream) return;
        opening = true;
        try {
            openButton.disabled = true;
            openButton.textContent = "Ouverture de la caméra...";
            panel.hidden = false;
            resultPanel.hidden = true;
            openButton.hidden = true;
            status.textContent = "Demande d'autorisation de la caméra...";

            if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
                throw new Error("Caméra indisponible. Utilise HTTPS ou localhost.");
            }

            stream = await navigator.mediaDevices.getUserMedia({
                audio: false,
                video: {
                    facingMode: { ideal: "environment" },
                    width: { ideal: 1280 },
                    height: { ideal: 720 }
                }
            });
            video.srcObject = stream;
            await video.play();

            overlay.width = video.videoWidth;
            overlay.height = video.videoHeight;
            status.textContent = "Chargement de la détection automatique...";
            await loadOpenCV();

            stableFrames = 0;
            previousDetection = null;
            lastFrameTime = 0;
            capturing = false;
            scanning = true;
            status.textContent = "Placez votre carte entière dans le cadre";
            animationId = requestAnimationFrame(scanFrame);
        } catch (error) {
            console.error("Erreur ouverture scanner :", error);
            stopCamera();
            status.textContent = error.message || "Impossible de démarrer le scanner.";
            openButton.hidden = false;
            alert("Impossible de démarrer le scanner :\n\n" +
                (error.message || "Erreur inconnue."));
        } finally {
            opening = false;
            openButton.disabled = false;
            openButton.textContent = "📷 Ouvrir le scanner automatique";
        }
    }

    // Ferme proprement la caméra et libère ses ressources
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
        if (ctx) ctx.clearRect(0, 0, overlay.width, overlay.height);
        panel.hidden = true;
        openButton.hidden = false;
        capturing = false;
        stableFrames = 0;
        previousDetection = null;
    }

    // Relance une nouvelle numérisation
    function retryScan() {
        resultPanel.hidden = true;
        panel.hidden = true;
        stableFrames = 0;
        previousDetection = null;
        capturing = false;
        openCamera();
    }

    // Présentation vidéo et calque de détection
    video.style.width = "100%";
    video.style.display = "block";
    video.style.objectFit = "contain";
    overlay.style.position = "absolute";
    overlay.style.inset = "0";
    overlay.style.width = "100%";
    overlay.style.height = "100%";
    overlay.style.pointerEvents = "none";

    // Événements
    openButton.addEventListener("click", openCamera);
    closeButton.addEventListener("click", stopCamera);
    retryButton.addEventListener("click", retryScan);
    window.addEventListener("pagehide", stopCamera);

    console.log("Vesubia — scanner automatique chargé.");
})();