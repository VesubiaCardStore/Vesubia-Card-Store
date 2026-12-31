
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

    if (!openButton || !video || !panel || !imageInput) {
        console.error("Vesubia : éléments du scanner manquants.");
        return;
    }

    let stream = null;
    let cvReady = false;
    let scanning = false;
    let capturing = false;
    let animationId = null;
    let stableFrames = 0;
    let lastDetection = 0;
    let previewURL = null;
    let cvPromise = null;

    const $status = message => {
        if (status) status.textContent = message;
    };

    // CHARGEMENT OPENCV
    function loadOpenCV() {
        if (window.cv?.Mat) {
            cvReady = true;
            return Promise.resolve(window.cv);
        }

        if (cvPromise) return cvPromise;

        cvPromise = new Promise((resolve, reject) => {
            let finished = false;

            const timeout = setTimeout(() => {
                if (finished) return;
                finished = true;
                cvPromise = null;
                reject(new Error("OpenCV ne répond pas. Recharge la page et réessaie."));
            }, 90000);

            const finish = () => {
                if (finished) return;

                if (window.cv?.Mat) {
                    finished = true;
                    clearTimeout(timeout);
                    cvReady = true;
                    resolve(window.cv);
                }
            };

            let script = document.getElementById("vesubia-opencv");

            if (!script) {
                window.Module = window.Module || {};
                window.Module.onRuntimeInitialized = finish;

                script = document.createElement("script");
                script.id = "vesubia-opencv";
                script.src = "https://docs.opencv.org/4.x/opencv.js";
                script.async = true;

                script.onerror = () => {
                    if (finished) return;
                    finished = true;
                    clearTimeout(timeout);
                    cvPromise = null;
                    reject(new Error("Impossible de télécharger OpenCV."));
                };

                document.head.appendChild(script);
            }

            const check = () => {
                if (finished) return;
                finish();
                if (!finished) setTimeout(check, 250);
            };

            check();
        });

        return cvPromise;
    }

    // DÉTECTION DE LA CARTE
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
                let approx = null;

                try {
                    const perimeter = cv.arcLength(contour, true);
                    if (!perimeter) continue;

                    approx = new cv.Mat();

                    cv.approxPolyDP(
                        contour,
                        approx,
                        perimeter * 0.018,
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

                    const sums = points.map(p => p.x + p.y);
                    const diffs = points.map(p => p.x - p.y);

                    const corners = [
                        points[sums.indexOf(Math.min(...sums))],
                        points[diffs.indexOf(Math.max(...diffs))],
                        points[sums.indexOf(Math.max(...sums))],
                        points[diffs.indexOf(Math.min(...diffs))]
                    ];

                    const dist = (a, b) =>
                        Math.hypot(b.x - a.x, b.y - a.y);

                    const width = Math.max(
                        dist(corners[0], corners[1]),
                        dist(corners[3], corners[2])
                    );

                    const height = Math.max(
                        dist(corners[0], corners[3]),
                        dist(corners[1], corners[2])
                    );

                    const ratio = height / width;
                    const area = cv.contourArea(contour);

                    if (
                        ratio < 1.20 ||
                        ratio > 1.65 ||
                        area < imageArea * 0.025 ||
                        area > imageArea * 0.92
                    ) continue;

                    const score =
                        area / imageArea * 10 -
                        Math.abs(ratio - 1.397) * 2;

                    if (score > bestScore) {
                        bestScore = score;
                        best = corners;
                    }
                } finally {
                    if (approx) approx.delete();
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

    // AFFICHAGE DU CADRE
    function drawDetection(corners, scaleX, scaleY) {
        const ctx = overlay.getContext("2d");
        if (!ctx) return;

        ctx.clearRect(0, 0, overlay.width, overlay.height);
        if (!corners) return;

        ctx.beginPath();

        corners.forEach((point, index) => {
            const x = point.x * scaleX;
            const y = point.y * scaleY;

            if (index === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        });

        ctx.closePath();
        ctx.strokeStyle = "#e52b43";
        ctx.lineWidth = Math.max(3, overlay.width / 350);
        ctx.stroke();
    }

    // BOUCLE DE DÉTECTION
    function scanFrame(timestamp) {
        if (!scanning || capturing) return;

        animationId = requestAnimationFrame(scanFrame);

        if (timestamp - lastDetection < 200) return;
        lastDetection = timestamp;

        if (!video.videoWidth || !cvReady) return;

        const scale = Math.min(
            1,
            800 / Math.max(video.videoWidth, video.videoHeight)
        );

        const width = Math.round(video.videoWidth * scale);
        const height = Math.round(video.videoHeight * scale);

        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;

        const ctx = canvas.getContext("2d");
        if (!ctx) return;

        ctx.drawImage(video, 0, 0, width, height);

        let source = null;

        try {
            source = cv.imread(canvas);
            const corners = detectCard(cv, source);

            if (corners) {
                stableFrames++;

                drawDetection(
                    corners,
                    video.videoWidth / width,
                    video.videoHeight / height
                );

                $status(
                    stableFrames >= 6
                        ? "Carte détectée : capture..."
                        : "Carte détectée : ne bouge plus."
                );

                if (stableFrames >= 6) captureAutomatically();
            } else {
                stableFrames = 0;
                drawDetection(null);
                $status("Place ta carte entière dans le cadre.");
            }
        } catch (error) {
            console.error("Détection :", error);
        } finally {
            if (source) source.delete();
        }
    }

    // CAPTURE ET RECADRAGE
    async function captureAutomatically() {
        if (capturing || !stream) return;

        capturing = true;
        scanning = false;

        if (animationId !== null) {
            cancelAnimationFrame(animationId);
            animationId = null;
        }

        try {
            $status("Capture de la carte...");

            if (typeof window.scanPokemonCard !== "function") {
                throw new Error("Le moteur de recadrage est introuvable.");
            }

            const canvas = document.createElement("canvas");
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;

            const ctx = canvas.getContext("2d");
            if (!ctx) throw new Error("Capture impossible.");

            ctx.drawImage(video, 0, 0);

            const blob = await new Promise((resolve, reject) => {
                canvas.toBlob(
                    result => result
                        ? resolve(result)
                        : reject(new Error("Capture impossible.")),
                    "image/jpeg",
                    0.96
                );
            });

            const originalFile = new File(
                [blob],
                "vesubia-camera-original.jpg",
                { type: "image/jpeg" }
            );

            $status("Recadrage automatique...");

            const processedFile =
                await window.scanPokemonCard(originalFile);

            if (!(processedFile instanceof File)) {
                throw new Error("Le recadrage n'a pas produit d'image.");
            }

            if (processedFile.size > 5 * 1024 * 1024) {
                throw new Error("L'image finale dépasse 5 Mo.");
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

            $status("Carte numérisée avec succès.");

        } catch (error) {
            console.error("Capture Vesubia :", error);

            capturing = false;
            stableFrames = 0;

            $status(error.message || "Erreur pendant la capture.");

            if (stream) {
                scanning = true;
                animationId = requestAnimationFrame(scanFrame);
            }
        }
    }

    // OUVERTURE CAMÉRA
    async function openCamera() {
        if (stream) return;

        openButton.disabled = true;
        openButton.hidden = true;
        panel.hidden = false;
        resultPanel.hidden = true;

        $status("Ouverture de la caméra...");

        try {
            if (!navigator.mediaDevices?.getUserMedia) {
                throw new Error("La caméra nécessite une connexion HTTPS.");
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
            } catch {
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

            await new Promise((resolve, reject) => {
                if (video.videoWidth > 0) return resolve();

                const timeout = setTimeout(
                    () => reject(new Error("La caméra ne démarre pas.")),
                    12000
                );

                video.onloadedmetadata = () => {
                    clearTimeout(timeout);
                    resolve();
                };
            });

            overlay.width = video.videoWidth;
            overlay.height = video.videoHeight;

            $status("Chargement du moteur de détection...");

            await loadOpenCV();

            stableFrames = 0;
            lastDetection = 0;
            capturing = false;
            scanning = true;

            $status("Place ta carte entière dans le cadre.");
            animationId = requestAnimationFrame(scanFrame);

        } catch (error) {
            console.error("Caméra Vesubia :", error);
            stopCamera();

            panel.hidden = false;
            openButton.hidden = false;

            $status(error.message || "Impossible d'ouvrir la caméra.");
        } finally {
            openButton.disabled = false;
        }
    }

    // ARRÊT CAMÉRA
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

        const ctx = overlay.getContext("2d");
        if (ctx) ctx.clearRect(0, 0, overlay.width, overlay.height);

        capturing = false;
    }

    // RECOMMENCER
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

    // FERMER
    function closeScanner() {
        stopCamera();
        panel.hidden = true;
        resultPanel.hidden = true;
        openButton.hidden = false;
        $status("Scanner fermé.");
    }

    // AFFICHAGE CAMÉRA
    video.style.width = "100%";
    video.style.height = "100%";
    video.style.display = "block";
    video.style.objectFit = "cover";
    video.style.objectPosition = "center";

    overlay.style.position = "absolute";
    overlay.style.inset = "0";
    overlay.style.width = "100%";
    overlay.style.height = "100%";
    overlay.style.pointerEvents = "none";

    // ÉVÉNEMENTS
    openButton.addEventListener("click", openCamera);
    closeButton?.addEventListener("click", closeScanner);
    retryButton?.addEventListener("click", retryScan);

    window.addEventListener("pagehide", stopCamera);

    console.log("Vesubia Digital Scan chargé.");
})();
