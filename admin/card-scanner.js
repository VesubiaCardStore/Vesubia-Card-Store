
/* ==========================================
   VESUBIA DIGITAL SCAN — V8
   Détection extérieure
   Redressement automatique
   Recadrage sans marge
   Coins arrondis transparents
========================================== */

(() => {
    "use strict";

    const MAX_PROCESS_SIZE = 1600;
    const CARD_RATIO = 88 / 63;
    const MIN_CARD_AREA = 0.02;
    const MAX_CARD_AREA = 0.90;
    const CORNER_RADIUS_RATIO = 0.055;

    // ==========================================
    // CHARGEMENT OPENCV
    // ==========================================

    function waitForOpenCV() {
        return new Promise((resolve, reject) => {
            const startedAt = Date.now();
            const timeout = 30000;

            function check() {
                if (
                    window.cv &&
                    window.cv.Mat &&
                    window.cv.imread &&
                    window.cv.warpPerspective
                ) {
                    resolve(window.cv);
                    return;
                }

                if (Date.now() - startedAt > timeout) {
                    reject(new Error(
                        "OpenCV ne s'est pas chargé. Recharge la page et réessaie."
                    ));
                    return;
                }

                setTimeout(check, 200);
            }

            check();
        });
    }

    // ==========================================
    // CHARGEMENT IMAGE
    // ==========================================

    function loadImage(file) {
        return new Promise((resolve, reject) => {
            const image = new Image();
            const url = URL.createObjectURL(file);

            image.onload = () => {
                URL.revokeObjectURL(url);
                resolve(image);
            };

            image.onerror = () => {
                URL.revokeObjectURL(url);
                reject(new Error(
                    "Impossible de lire la photographie."
                ));
            };

            image.src = url;
        });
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
        const center = {
            x: points.reduce((sum, p) => sum + p.x, 0) / 4,
            y: points.reduce((sum, p) => sum + p.y, 0) / 4
        };

        const sorted = [...points].sort((a, b) => {
            return Math.atan2(
                a.y - center.y,
                a.x - center.x
            ) - Math.atan2(
                b.y - center.y,
                b.x - center.x
            );
        });

        let start = 0;
        let smallest = Infinity;

        sorted.forEach((point, index) => {
            const value = point.x + point.y;

            if (value < smallest) {
                smallest = value;
                start = index;
            }
        });

        const ordered = [
            ...sorted.slice(start),
            ...sorted.slice(0, start)
        ];

        const cross =
            (ordered[1].x - ordered[0].x) *
            (ordered[2].y - ordered[1].y) -
            (ordered[1].y - ordered[0].y) *
            (ordered[2].x - ordered[1].x);

        if (cross < 0) {
            return [
                ordered[0],
                ordered[3],
                ordered[2],
                ordered[1]
            ];
        }

        return ordered;
    }

    function getDimensions(corners) {
        const width = Math.max(
            distance(corners[0], corners[1]),
            distance(corners[3], corners[2])
        );

        const height = Math.max(
            distance(corners[0], corners[3]),
            distance(corners[1], corners[2])
        );

        return { width, height };
    }

    // ==========================================
    // RECHERCHE DU CONTOUR
    // ==========================================

    function findBestQuadrilateral(cv, contours, imageArea) {
        let bestCorners = null;
        let bestScore = -Infinity;

        const approximationFactors = [
            0.008,
            0.015,
            0.025,
            0.04
        ];

        for (let i = 0; i < contours.size(); i++) {
            const contour = contours.get(i);

            try {
                const area = cv.contourArea(contour);

                if (
                    area < imageArea * MIN_CARD_AREA ||
                    area > imageArea * MAX_CARD_AREA
                ) {
                    continue;
                }

                const perimeter = cv.arcLength(contour, true);

                if (!perimeter) continue;

                for (const factor of approximationFactors) {
                    const approximation = new cv.Mat();

                    try {
                        cv.approxPolyDP(
                            contour,
                            approximation,
                            perimeter * factor,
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
                        const dimensions = getDimensions(corners);

                        const ratio =
                            dimensions.height / dimensions.width;

                        if (
                            ratio < 1.25 ||
                            ratio > 1.55 ||
                            dimensions.width < 50 ||
                            dimensions.height < 70
                        ) {
                            continue;
                        }

                        const ratioScore =
                            1 - Math.abs(ratio - CARD_RATIO) / 0.20;

                        const areaScore = area / imageArea;

                        const score =
                            areaScore * 10 +
                            ratioScore * 3;

                        if (score > bestScore) {
                            bestScore = score;
                            bestCorners = corners;
                        }

                    } finally {
                        approximation.delete();
                    }
                }

            } finally {
                contour.delete();
            }
        }

        return bestCorners;
    }

    // ==========================================
    // DÉTECTION PAR CONTOURS
    // ==========================================

    function detectFromEdges(cv, source, imageArea) {
        const gray = new cv.Mat();
        const blurred = new cv.Mat();
        const edges = new cv.Mat();
        const contours = new cv.MatVector();
        const hierarchy = new cv.Mat();
        let kernel = null;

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
                30,
                120
            );

            kernel = cv.getStructuringElement(
                cv.MORPH_RECT,
                new cv.Size(3, 3)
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

            return findBestQuadrilateral(
                cv,
                contours,
                imageArea
            );

        } finally {
            gray.delete();
            blurred.delete();
            edges.delete();
            contours.delete();
            hierarchy.delete();

            if (kernel) kernel.delete();
        }
    }

    // ==========================================
    // DÉTECTION DE SECOURS — OTSU
    // ==========================================

    function detectFromThreshold(cv, source, imageArea) {
        const gray = new cv.Mat();
        const thresholded = new cv.Mat();
        const contours = new cv.MatVector();
        const hierarchy = new cv.Mat();

        try {
            cv.cvtColor(
                source,
                gray,
                cv.COLOR_RGBA2GRAY
            );

            cv.threshold(
                gray,
                thresholded,
                0,
                255,
                cv.THRESH_BINARY + cv.THRESH_OTSU
            );

            cv.findContours(
                thresholded,
                contours,
                hierarchy,
                cv.RETR_EXTERNAL,
                cv.CHAIN_APPROX_SIMPLE
            );

            let corners = findBestQuadrilateral(
                cv,
                contours,
                imageArea
            );

            if (corners) return corners;

            cv.threshold(
                gray,
                thresholded,
                0,
                255,
                cv.THRESH_BINARY_INV + cv.THRESH_OTSU
            );

            const inverseContours = new cv.MatVector();
            const inverseHierarchy = new cv.Mat();

            try {
                cv.findContours(
                    thresholded,
                    inverseContours,
                    inverseHierarchy,
                    cv.RETR_EXTERNAL,
                    cv.CHAIN_APPROX_SIMPLE
                );

                corners = findBestQuadrilateral(
                    cv,
                    inverseContours,
                    imageArea
                );

            } finally {
                inverseContours.delete();
                inverseHierarchy.delete();
            }

            return corners;

        } finally {
            gray.delete();
            thresholded.delete();
            contours.delete();
            hierarchy.delete();
        }
    }

    // ==========================================
    // COINS ARRONDIS TRANSPARENTS
    // ==========================================

    function roundCardCorners(canvas, width, height) {
        const ctx = canvas.getContext("2d");

        if (!ctx) {
            throw new Error(
                "Impossible de préparer les coins arrondis."
            );
        }

        const radius = Math.min(
            width * CORNER_RADIUS_RATIO,
            height * 0.04
        );

        ctx.globalCompositeOperation = "destination-in";
        ctx.beginPath();

        ctx.moveTo(radius, 0);
        ctx.lineTo(width - radius, 0);

        ctx.quadraticCurveTo(
            width,
            0,
            width,
            radius
        );

        ctx.lineTo(width, height - radius);

        ctx.quadraticCurveTo(
            width,
            height,
            width - radius,
            height
        );

        ctx.lineTo(radius, height);

        ctx.quadraticCurveTo(
            0,
            height,
            0,
            height - radius
        );

        ctx.lineTo(0, radius);

        ctx.quadraticCurveTo(
            0,
            0,
            radius,
            0
        );

        ctx.closePath();
        ctx.fill();
        ctx.globalCompositeOperation = "source-over";
    }

    // ==========================================
    // SCANNER PRINCIPAL
    // ==========================================

    async function scanPokemonCard(file) {
        if (!(file instanceof File)) {
            throw new Error("Fichier image invalide.");
        }

        const cv = await waitForOpenCV();
        const image = await loadImage(file);

        if (!image.naturalWidth || !image.naturalHeight) {
            throw new Error("Photographie vide ou invalide.");
        }

        // Réduction pour limiter la charge sur le téléphone
        const scale = Math.min(
            1,
            MAX_PROCESS_SIZE / Math.max(
                image.naturalWidth,
                image.naturalHeight
            )
        );

        const processWidth = Math.round(
            image.naturalWidth * scale
        );

        const processHeight = Math.round(
            image.naturalHeight * scale
        );

        const inputCanvas = document.createElement("canvas");
        inputCanvas.width = processWidth;
        inputCanvas.height = processHeight;

        const inputContext = inputCanvas.getContext("2d", {
            willReadFrequently: true
        });

        if (!inputContext) {
            throw new Error(
                "Impossible de préparer la photographie."
            );
        }

        inputContext.drawImage(
            image,
            0,
            0,
            processWidth,
            processHeight
        );

        const source = cv.imread(inputCanvas);

        let destinationPoints = null;
        let sourcePoints = null;
        let transform = null;
        let result = null;

        try {
            const imageArea = source.cols * source.rows;

            // Détection principale
            let corners = detectFromEdges(
                cv,
                source,
                imageArea
            );

            // Détection de secours
            if (!corners) {
                corners = detectFromThreshold(
                    cv,
                    source,
                    imageArea
                );
            }

            if (!corners) {
                throw new Error(
                    "Carte non détectée. Place la carte sur un fond contrasté et assure-toi que ses quatre bords sont visibles."
                );
            }

            // Aucun agrandissement : contour détecté uniquement
            const dimensions = getDimensions(corners);

            const width = Math.round(dimensions.width);
            const height = Math.round(dimensions.height);

            if (
                width <= 0 ||
                height <= 0 ||
                width * height > 8000000
            ) {
                throw new Error(
                    "Dimensions de découpe invalides."
                );
            }

            // Vérification des quatre coins
            const valid = corners.every(point =>
                Number.isFinite(point.x) &&
                Number.isFinite(point.y) &&
                point.x >= 0 &&
                point.y >= 0 &&
                point.x < source.cols &&
                point.y < source.rows
            );

            if (!valid) {
                throw new Error(
                    "Les bords de la carte sont incomplets."
                );
            }

            // Points de destination
            destinationPoints = cv.matFromArray(
                4,
                1,
                cv.CV_32FC2,
                [
                    0, 0,
                    width, 0,
                    width, height,
                    0, height
                ]
            );

            // Points détectés sur la photographie
            sourcePoints = cv.matFromArray(
                4,
                1,
                cv.CV_32FC2,
                [
                    corners[0].x, corners[0].y,
                    corners[1].x, corners[1].y,
                    corners[2].x, corners[2].y,
                    corners[3].x, corners[3].y
                ]
            );

            // Calcul de perspective
            transform = cv.getPerspectiveTransform(
                sourcePoints,
                destinationPoints
            );

            result = new cv.Mat();

            cv.warpPerspective(
                source,
                result,
                transform,
                new cv.Size(width, height),
                cv.INTER_LINEAR,
                cv.BORDER_CONSTANT,
                new cv.Scalar(255, 255, 255, 255)
            );

            // Export de l'image redressée
            const outputCanvas = document.createElement("canvas");
            outputCanvas.width = width;
            outputCanvas.height = height;

            cv.imshow(outputCanvas, result);

            // Arrondi des quatre coins
            roundCardCorners(
                outputCanvas,
                width,
                height
            );

            // Export PNG avec transparence
            const outputFile = await new Promise((resolve, reject) => {
                outputCanvas.toBlob(blob => {
                    if (!blob) {
                        reject(new Error(
                            "Impossible de générer l'image finale."
                        ));
                        return;
                    }

                    resolve(new File(
                        [blob],
                        "vesubia-scan.png",
                        {
                            type: "image/png",
                            lastModified: Date.now()
                        }
                    ));
                }, "image/png");
            });

            console.log(
                "VESUBIA DIGITAL SCAN V8 : scan terminé.",
                width,
                "x",
                height
            );

            return outputFile;

        } finally {
            if (destinationPoints) destinationPoints.delete();
            if (sourcePoints) sourcePoints.delete();
            if (transform) transform.delete();
            if (result) result.delete();

            source.delete();
        }
    }

    // ==========================================
    // FONCTION PUBLIQUE
    // ==========================================

    window.scanPokemonCard = scanPokemonCard;

    console.log("Vesubia Digital Scan V8 chargé.");

})();
