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
        overlayContext.clearRect(0, 0, overlay.width, overlay.height);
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

    // CHARGEMENT DU MOTEUR OPENCV POUR LA CORRECTION
    function loadOpenCV() {
        if (window.cv && window.cv.Mat) {
            return Promise.resolve(window.cv);
        }

        if (cvPromise) return cvPromise;

        cvPromise = new Promise((resolve, reject) => {
            const script = document.createElement("script");
            let settled = false;

            const timeout = setTimeout(() => {
                if (!settled) {
                    settled = true;
                    reject(new Error(
                        "Le chargement du moteur de correction a expiré."
                    ));
                }
            }, 30000);

            function ready() {
                if (settled) return;

                if (window.cv && window.cv.Mat) {
                    settled = true;
                    clearTimeout(timeout);
                    resolve(window.cv);
                }
            }

            script.onload = () => {
                if (window.cv && window.cv.Mat) {
                    ready();
                } else if (window.cv) {
                    window.cv.onRuntimeInitialized = ready;

                    const check = setInterval(() => {
                        if (window.cv && window.cv.Mat) {
                            clearInterval(check);
                            ready();
                        }
                    }, 100);

                    setTimeout(() => clearInterval(check), 30000);
                } else {
                    settled = true;
                    clearTimeout(timeout);
                    reject(new Error("OpenCV n'a pas pu démarrer."));
                }
            };

            script.onerror = () => {
                if (!settled) {
                    settled = true;
                    clearTimeout(timeout);
                    reject(new Error(
                        "Impossible de charger le moteur de correction."
                    ));
                }
            };

            script.src = "https://docs.opencv.org/4.x/opencv.js";
            script.async = true;
            document.head.appendChild(script);
        });

        return cvPromise;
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

                if (data.type !== "frame") return;

                if (!cvReady) {
                    if (pendingFrames.length < 1) {
                        pendingFrames.push(data);
                    }
                    return;
                }

                detect(data);
            };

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

                                // CORRECTION DE LA LECTURE DES COORDONNÉES
                                for (let j = 0; j < 4; j++) {
                                    points.push({
                                        x: approx.data32S[j * 2],
                                        y: approx.data32S[j * 2 + 1]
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
        if (captured) return;

        captured = true;

        setStatus("Carte détectée : préparation de la photo...");

        try {
            stopDetectionOnly();

            const cv = await loadOpenCV();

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

            const srcMat = cv.imread(source);

            const srcPoints = cv.matFromArray(
                4,
                1,
                cv.CV_32FC2,
                points.flatMap(p => [p.x, p.y])
            );

            const dstPoints = cv.matFromArray(
                4,
                1,
                cv.CV_32FC2,
                [
                    0, 0,
                    outputWidth - 1, 0,
                    outputWidth - 1, outputHeight - 1,
                    0, outputHeight - 1
                ]
            );

            const transform = cv.getPerspectiveTransform(
                srcPoints,
                dstPoints
            );

            const corrected = new cv.Mat();

            try {
                cv.warpPerspective(
                    srcMat,
                    corrected,
                    transform,
                    new cv.Size(outputWidth, outputHeight),
                    cv.INTER_CUBIC,
                    cv.BORDER_REPLICATE
                );

                const output = document.createElement("canvas");

                cv.imshow(output, corrected);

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

                // TRANSFERT VERS LE FORMULAIRE PRODUIT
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

            } finally {
                [
                    srcMat,
                    srcPoints,
                    dstPoints,
                    transform,
                    corrected
                ].forEach(mat => {
                    if (mat) mat.delete();
                });
            }

        } catch (error) {
            console.error("Capture Vesubia :", error);

            captured = false;

            setStatus(
                error.message ||
                "Erreur pendant la capture. Réessayez."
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
                stopDetectionOnly();

                console.error("Worker Vesubia :", error);

                setStatus(
                    "Le moteur de détection a rencontré une erreur. Vérifiez la connexion puis rechargez la page."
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