(() => {
    "use strict";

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

    if (
        !openButton || !panel || !video || !overlay ||
        !status || !result || !preview || !productInput
    ) {
        console.error("Vesubia Scan : éléments HTML manquants.");
        return;
    }

    let stream = null;
    let worker = null;
    let workerUrl = null;
    let detectionTimer = null;
    let busy = false;
    let stableFrames = 0;
    let lastCorners = null;
    let captured = false;
    let cvPromise = null;
    let previewUrl = null;

    const overlayContext = overlay.getContext("2d");

    const processingCanvas = document.createElement("canvas");
    const processingContext = processingCanvas.getContext("2d", {
        willReadFrequently: true
    });

    function setStatus(message) {
        status.textContent = message;
    }

    function clearOverlay() {
        overlayContext.clearRect(
            0, 0, overlay.width, overlay.height
        );
    }

    function resetDetection() {
        stableFrames = 0;
        lastCorners = null;
        captured = false;
        busy = false;
        clearOverlay();
    }

    function stopCamera() {
        if (detectionTimer) {
            clearInterval(detectionTimer);
            detectionTimer = null;
        }

        if (stream) {
            stream.getTracks().forEach(track => track.stop());
            stream = null;
        }

        video.pause();
        video.srcObject = null;
        busy = false;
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
    }

    function closeScanner() {
        stopCamera();
        stopWorker();
        panel.hidden = true;
        clearOverlay();
    }

    // CRÉATION DU WORKER DE DÉTECTION
    function createWorker() {
        const workerCode = `
            let cvReady = false;
            let pendingFrames = [];

            self.Module = {
                locateFile: file =>
                    "https://docs.opencv.org/4.x/" + file,

                onRuntimeInitialized: () => {
                    cvReady = true;

                    const queued = pendingFrames;
                    pendingFrames = [];

                    queued.forEach(detect);

                    self.postMessage({ ready: true });
                }
            };

            try {
                importScripts(
                    "https://docs.opencv.org/4.x/opencv.js"
                );
            } catch (error) {
                self.postMessage({
                    fatal: true,
                    error: "Impossible de charger OpenCV : " + error.message
                });
            }

            self.onmessage = event => {
                const data = event.data;

                if (!cvReady) {
                    if (data.type === "frame" && pendingFrames.length < 1) {
                        pendingFrames.push(data);
                    }
                    return;
                }

                if (data.type === "frame") {
                    detect(data);
                    return;
                }

                if (data.type === "capture") {
                    warpCard(data);
                }
            };

            // REDRESSEMENT DE LA CARTE DANS LE WORKER
            function warpCard(data) {
                let src, srcPoints, dstPoints, transform, corrected;

                try {
                    const rgba = new Uint8Array(data.pixels);

                    src = cv.matFromArray(
                        data.height,
                        data.width,
                        cv.CV_8UC4,
                        rgba
                    );

                    srcPoints = cv.matFromArray(
                        4, 1, cv.CV_32FC2,
                        data.corners.flatMap(p => [p.x, p.y])
                    );

                    dstPoints = cv.matFromArray(
                        4, 1, cv.CV_32FC2,
                        [
                            0, 0,
                            data.outputWidth - 1, 0,
                            data.outputWidth - 1, data.outputHeight - 1,
                            0, data.outputHeight - 1
                        ]
                    );

                    transform = cv.getPerspectiveTransform(srcPoints, dstPoints);
                    corrected = new cv.Mat();

                    cv.warpPerspective(
                        src,
                        corrected,
                        transform,
                        new cv.Size(data.outputWidth, data.outputHeight),
                        cv.INTER_CUBIC,
                        cv.BORDER_REPLICATE
                    );

                    const pixels = new Uint8ClampedArray(corrected.data);

                    self.postMessage({
                        captureResult: true,
                        pixels: pixels.buffer,
                        width: data.outputWidth,
                        height: data.outputHeight
                    }, [pixels.buffer]);

                } catch (error) {
                    self.postMessage({
                        captureError: error.message || "Erreur de redressement."
                    });

                } finally {
                    [src, srcPoints, dstPoints, transform, corrected]
                        .forEach(mat => {
                            if (mat) mat.delete();
                        });
                }
            }

            // DÉTECTION DES QUATRE COINS
            function detect(data) {
                const { pixels, width, height } = data;

                let src, gray, blurred, edges;
                let contours, hierarchy;

                let best = null;
                let bestArea = 0;

                try {
                    const rgba = new Uint8Array(pixels);

                    src = cv.matFromArray(
                        height,
                        width,
                        cv.CV_8UC4,
                        rgba
                    );

                    gray = new cv.Mat();
                    blurred = new cv.Mat();
                    edges = new cv.Mat();
                    contours = new cv.MatVector();
                    hierarchy = new cv.Mat();

                    cv.cvtColor(
                        src,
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
                        45,
                        130
                    );

                    cv.findContours(
                        edges,
                        contours,
                        hierarchy,
                        cv.RETR_LIST,
                        cv.CHAIN_APPROX_SIMPLE
                    );

                    const frameArea = width * height;

                    for (
                        let i = 0;
                        i < contours.size();
                        i++
                    ) {
                        const contour = contours.get(i);

                        const perimeter = cv.arcLength(
                            contour,
                            true
                        );

                        const approx = new cv.Mat();

                        cv.approxPolyDP(
                            contour,
                            approx,
                            0.02 * perimeter,
                            true
                        );

                        if (approx.rows === 4) {
                            const area = Math.abs(
                                cv.contourArea(approx)
                            );

                            const ratio = area / frameArea;

                            if (
                                ratio > 0.07 &&
                                ratio < 0.94 &&
                                area > bestArea
                            ) {
                                const points = [];

                                for (let j = 0; j < 4; j++) {
                                    points.push({
                                        x: approx.intAt(j, 0),
                                        y: approx.intAt(j, 1)
                                    });
                                }

                                const ordered = orderCorners(points);

                                if (ordered) {
                                    best = ordered;
                                    bestArea = area;
                                }
                            }
                        }

                        approx.delete();
                        contour.delete();
                    }

                    self.postMessage({
                        corners: best,
                        width,
                        height
                    });

                } catch (error) {
                    self.postMessage({
                        detectionError: error.message
                    });

                } finally {
                    [
                        src,
                        gray,
                        blurred,
                        edges,
                        contours,
                        hierarchy
                    ].forEach(mat => {
                        if (mat) mat.delete();
                    });
                }
            }

            // TRI DES COINS
            function orderCorners(points) {
                const tl = points.reduce((a, b) =>
                    a.x + a.y < b.x + b.y ? a : b
                );

                const br = points.reduce((a, b) =>
                    a.x + a.y > b.x + b.y ? a : b
                );

                const tr = points.reduce((a, b) =>
                    a.x - a.y > b.x - b.y ? a : b
                );

                const bl = points.reduce((a, b) =>
                    a.x - a.y < b.x - b.y ? a : b
                );

                const ordered = [tl, tr, br, bl];

                const unique = new Set(
                    ordered.map(p => p.x + "," + p.y)
                );

                if (unique.size !== 4) return null;

                return ordered;
            }
        `;

        const blob = new Blob(
            [workerCode],
            { type: "application/javascript" }
        );

        workerUrl = URL.createObjectURL(blob);

        return new Worker(workerUrl);
    }

    // AFFICHAGE DES QUATRE COINS
    function drawCorners(corners, width, height) {
        clearOverlay();

        if (!corners) return;

        const scaleX = overlay.width / width;
        const scaleY = overlay.height / height;

        overlayContext.beginPath();

        corners.forEach((point, index) => {
            const x = point.x * scaleX;
            const y = point.y * scaleY;

            if (index === 0) {
                overlayContext.moveTo(x, y);
            } else {
                overlayContext.lineTo(x, y);
            }
        });

        overlayContext.closePath();

        overlayContext.strokeStyle = "#35e58b";
        overlayContext.lineWidth = 4;
        overlayContext.stroke();

        corners.forEach(point => {
            overlayContext.beginPath();

            overlayContext.arc(
                point.x * scaleX,
                point.y * scaleY,
                6,
                0,
                Math.PI * 2
            );

            overlayContext.fillStyle = "#ffffff";
            overlayContext.fill();
        });
    }

    // VÉRIFICATION DE LA STABILITÉ DE LA CARTE
    function isStable(corners) {
        if (!lastCorners) {
            lastCorners = corners;
            stableFrames = 0;
            return false;
        }

        let movement = 0;

        for (let i = 0; i < 4; i++) {
            movement += Math.hypot(
                corners[i].x - lastCorners[i].x,
                corners[i].y - lastCorners[i].y
            );
        }

        lastCorners = corners;

        if (movement < 32) {
            stableFrames++;
        } else {
            stableFrames = 0;
        }

        return stableFrames >= 5;
    }

    // TRI DES COINS POUR LA CORRECTION DE PERSPECTIVE
    function orderCaptureCorners(points) {
        const sums = points.map(p => p.x + p.y);
        const diffs = points.map(p => p.x - p.y);

        const tl = points[
            sums.indexOf(Math.min(...sums))
        ];

        const br = points[
            sums.indexOf(Math.max(...sums))
        ];

        const tr = points[
            diffs.indexOf(Math.max(...diffs))
        ];

        const bl = points[
            diffs.indexOf(Math.min(...diffs))
        ];

        const ordered = [tl, tr, br, bl];

        if (
            new Set(
                ordered.map(p => p.x + "," + p.y)
            ).size !== 4
        ) {
            throw new Error(
                "Les quatre coins de la carte n'ont pas été reconnus."
            );
        }

        return ordered;
    }

    function stopDetectionOnly() {
        if (detectionTimer) {
            clearInterval(detectionTimer);
            detectionTimer = null;
        }
    }

    // CAPTURE ET REDRESSEMENT DE LA CARTE
    async function captureCard(corners, width, height) {
        if (captured || !worker) return;

        captured = true;
        stopDetectionOnly();

        setStatus("Carte détectée : préparation de la photo...");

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

            const points = orderCaptureCorners(corners).map(point => ({
                x: point.x * source.width / width,
                y: point.y * source.height / height
            }));

            const topWidth = Math.hypot(
                points[1].x - points[0].x,
                points[1].y - points[0].y
            );

            const bottomWidth = Math.hypot(
                points[2].x - points[3].x,
                points[2].y - points[3].y
            );

            const leftHeight = Math.hypot(
                points[3].x - points[0].x,
                points[3].y - points[0].y
            );

            const rightHeight = Math.hypot(
                points[2].x - points[1].x,
                points[2].y - points[1].y
            );

            const outputWidth = Math.max(
                1,
                Math.round(Math.max(topWidth, bottomWidth))
            );

            const outputHeight = Math.max(
                1,
                Math.round(Math.max(leftHeight, rightHeight))
            );

            worker.postMessage({
                type: "capture",
                pixels: frame.data.buffer,
                width: frame.width,
                height: frame.height,
                corners: points,
                outputWidth,
                outputHeight
            }, [frame.data.buffer]);

        } catch (error) {
            console.error("Capture Vesubia :", error);

            captured = false;

            setStatus(
                error.message ||
                "Erreur pendant la préparation de la photo."
            );

            if (stream && !detectionTimer) {
                startDetectionLoop();
            }
        }
    }

    // FINALISATION DE LA PHOTO ET TRANSFERT AU FORMULAIRE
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
                new Event("change", {
                    bubbles: true
                })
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
            console.error("Finalisation de la capture :", error);

            captured = false;

            setStatus(
                error.message ||
                "Impossible de finaliser la photo."
            );

            if (stream && !detectionTimer) {
                startDetectionLoop();
            }
        }
    }

    // BOUCLE DE DÉTECTION
    function startDetectionLoop() {
        if (!worker || !stream) return;

        const targetWidth = 480;

        processingCanvas.width = targetWidth;

        processingCanvas.height = Math.max(
            1,
            Math.round(
                targetWidth *
                video.videoHeight /
                video.videoWidth
            )
        );

        detectionTimer = setInterval(() => {
            if (
                busy ||
                captured ||
                !worker ||
                video.readyState < 2
            ) {
                return;
            }

            busy = true;

            try {
                processingContext.drawImage(
                    video,
                    0,
                    0,
                    processingCanvas.width,
                    processingCanvas.height
                );

                const frame = processingContext.getImageData(
                    0,
                    0,
                    processingCanvas.width,
                    processingCanvas.height
                );

                worker.postMessage({
                    type: "frame",
                    pixels: frame.data.buffer,
                    width: frame.width,
                    height: frame.height
                }, [frame.data.buffer]);

            } catch (error) {
                busy = false;

                console.error("Image scanner :", error);
            }

        }, 300);
    }

    // OUVERTURE DE LA CAMÉRA
    async function startCamera() {
        panel.hidden = false;
        result.hidden = true;

        setStatus("Ouverture de la caméra...");

        resetDetection();

        if (
            !navigator.mediaDevices ||
            !navigator.mediaDevices.getUserMedia
        ) {
            setStatus(
                "La caméra nécessite une connexion HTTPS ou localhost."
            );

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
                throw new Error(
                    "La caméra n'a pas fourni d'image."
                );
            }

            overlay.width = video.videoWidth;
            overlay.height = video.videoHeight;

            setStatus(
                "Chargement de la détection automatique..."
            );

            worker = createWorker();

            worker.onmessage = event => {
                const data = event.data;

                if (data.captureResult) {
                    finishCapture(data);
                    return;
                }

                if (data.captureError) {
                    captured = false;

                    setStatus(
                        "Erreur de redressement : " + data.captureError
                    );

                    console.error(
                        "Redressement Vesubia :",
                        data.captureError
                    );

                    if (stream && !detectionTimer) {
                        startDetectionLoop();
                    }

                    return;
                }

                if (data.ready) {
                    setStatus(
                        "Placez votre carte face à la caméra."
                    );

                    startDetectionLoop();
                    return;
                }

                if (data.fatal) {
                    busy = false;

                    setStatus(
                        data.error ||
                        "Le moteur de détection ne démarre pas."
                    );

                    console.error(data.error);
                    return;
                }

                busy = false;

                if (data.detectionError) {
                    console.error(
                        "Détection :",
                        data.detectionError
                    );

                    return;
                }

                const {
                    corners,
                    width,
                    height
                } = data;

                drawCorners(corners, width, height);

                if (!corners) {
                    stableFrames = 0;
                    lastCorners = null;

                    setStatus(
                        "Placez la carte bien à plat dans le champ."
                    );

                    return;
                }

                if (isStable(corners)) {
                    setStatus(
                        "Carte stable : capture automatique..."
                    );

                    captureCard(corners, width, height);

                } else {
                    setStatus(
                        "Carte détectée : gardez le téléphone immobile."
                    );
                }
            };

            worker.onerror = error => {
                busy = false;

                console.error("Worker Vesubia :", error);

                setStatus(
                    "Erreur du moteur de détection. Rechargez la page."
                );
            };

        } catch (error) {
            console.error("Caméra Vesubia :", error);

            stopCamera();
            stopWorker();

            let message = "Impossible d'ouvrir la caméra.";

            if (
                error.name === "NotAllowedError" ||
                error.name === "PermissionDeniedError"
            ) {
                message =
                    "Autorisez l'accès à la caméra dans votre navigateur.";

            } else if (error.name === "NotFoundError") {
                message =
                    "Aucune caméra compatible n'a été trouvée.";

            } else if (error.name === "NotReadableError") {
                message =
                    "La caméra est déjà utilisée par une autre application.";

            } else if (error.message) {
                message = error.message;
            }

            setStatus(message);
        }
    }

    // BOUTON OUVRIR
    openButton.addEventListener("click", () => {
        startCamera();
    });

    // BOUTON FERMER
    closeButton?.addEventListener("click", () => {
        closeScanner();
    });

    // BOUTON RECOMMENCER
    retryButton?.addEventListener("click", () => {
        if (previewUrl) {
            URL.revokeObjectURL(previewUrl);
            previewUrl = null;
        }

        preview.removeAttribute("src");

        result.hidden = true;

        startCamera();
    });

    // NETTOYAGE À LA FERMETURE DE LA PAGE
    window.addEventListener("beforeunload", () => {
        stopCamera();
        stopWorker();

        if (previewUrl) {
            URL.revokeObjectURL(previewUrl);
        }
    });

})();