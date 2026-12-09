/* ==========================================
   VESUBIA DIGITAL SCAN — V7
   Détection extérieure optimisée
   Conservation des bordures
   Marge de sécurité : 8 mm
   Traitement allégé pour Edge
========================================== */

(() => {
    "use strict";

    const CARD_WIDTH_MM = 63;
    const CARD_HEIGHT_MM = 88;
    const CROP_MARGIN_MM = 8;
    const MAX_PROCESS_SIZE = 1600;

    function waitForOpenCV() {
        return new Promise((resolve, reject) => {
            let attempts = 0;

            function check() {
                if (window.cv && window.cv.Mat) {
                    resolve(window.cv);
                    return;
                }

                attempts++;

                if (attempts > 150) {
                    reject(new Error("OpenCV n'a pas réussi à se charger."));
                    return;
                }

                setTimeout(check, 200);
            }

            check();
        });
    }

    function loadImage(file) {
        return new Promise((resolve, reject) => {
            const img = new Image();
            const url = URL.createObjectURL(file);

            img.onload = () => {
                URL.revokeObjectURL(url);
                resolve(img);
            };

            img.onerror = () => {
                URL.revokeObjectURL(url);
                reject(new Error("Impossible de lire la photographie."));
            };

            img.src = url;
        });
    }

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

    function getCardDimensions(corners) {
        const width = (
            distance(corners[0], corners[1]) +
            distance(corners[3], corners[2])
        ) / 2;

        const height = (
            distance(corners[0], corners[3]) +
            distance(corners[1], corners[2])
        ) / 2;

        return { width, height };
    }

    function expandCorners(points, marginMM = CROP_MARGIN_MM) {
        const { width, height } = getCardDimensions(points);

        if (!width || !height) {
            throw new Error("Dimensions de carte invalides.");
        }

        const pixelsPerMM = (
            width / CARD_WIDTH_MM +
            height / CARD_HEIGHT_MM
        ) / 2;

        const margin = marginMM * pixelsPerMM;
        const lines = [];

        for (let i = 0; i < 4; i++) {
            const a = points[i];
            const b = points[(i + 1) % 4];

            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const length = Math.hypot(dx, dy);

            if (!length) {
                throw new Error("Contour de carte invalide.");
            }

            const nx = dy / length;
            const ny = -dx / length;

            lines.push({
                x1: a.x + nx * margin,
                y1: a.y + ny * margin,
                x2: b.x + nx * margin,
                y2: b.y + ny * margin
            });
        }

        function intersection(a, b) {
            const denominator =
                (a.x1 - a.x2) * (b.y1 - b.y2) -
                (a.y1 - a.y2) * (b.x1 - b.x2);

            if (Math.abs(denominator) < 0.0001) {
                throw new Error("Impossible de calculer les marges.");
            }

            const detA = a.x1 * a.y2 - a.y1 * a.x2;
            const detB = b.x1 * b.y2 - b.y1 * b.x2;

            return {
                x: (
                    detA * (b.x1 - b.x2) -
                    (a.x1 - a.x2) * detB
                ) / denominator,

                y: (
                    detA * (b.y1 - b.y2) -
                    (a.y1 - a.y2) * detB
                ) / denominator
            };
        }

        return points.map((point, i) => {
            return intersection(
                lines[(i + 3) % 4],
                lines[i]
            );
        });
    }

    function findBestQuadrilateral(cv, contours, imageArea) {
        let bestCorners = null;
        let bestScore = -Infinity;

        const factors = [0.008, 0.015, 0.025, 0.04];

        for (let i = 0; i < contours.size(); i++) {
            const contour = contours.get(i);

            try {
                const area = cv.contourArea(contour);

                if (
                    area < imageArea * 0.02 ||
                    area > imageArea * 0.90
                ) {
                    continue;
                }

                const perimeter = cv.arcLength(contour, true);

                if (!perimeter) continue;

                for (const factor of factors) {
                    const approx = new cv.Mat();

                    try {
                        cv.approxPolyDP(
                            contour,
                            approx,
                            perimeter * factor,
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
                        const dimensions = getCardDimensions(corners);

                        const ratio =
                            dimensions.height / dimensions.width;

                        if (ratio < 1.25 || ratio > 1.55) {
                            continue;
                        }

                        if (
                            dimensions.width < 50 ||
                            dimensions.height < 70
                        ) {
                            continue;
                        }

                        const ratioScore =
                            1 - Math.abs(ratio - 1.397) / 0.20;

                        const areaScore = area / imageArea;

                        const score =
                            areaScore * 10 +
                            ratioScore * 2;

                        if (score > bestScore) {
                            bestScore = score;
                            bestCorners = corners;
                        }

                    } finally {
                        approx.delete();
                    }
                }

            } finally {
                contour.delete();
            }
        }

        return bestCorners;
    }

    function detectFromEdges(cv, src, imageArea) {
        const gray = new cv.Mat();
        const blurred = new cv.Mat();
        const edges = new cv.Mat();
        const contours = new cv.MatVector();
        const hierarchy = new cv.Mat();
        let kernel = null;

        try {
            cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);

            cv.GaussianBlur(
                gray,
                blurred,
                new cv.Size(5, 5),
                0
            );

            cv.Canny(blurred, edges, 30, 120);

            kernel = cv.getStructuringElement(
                cv.MORPH_RECT,
                new cv.Size(3, 3)
            );

            cv.dilate(edges, edges, kernel);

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

    function detectFromThreshold(cv, src, imageArea) {
        const gray = new cv.Mat();
        const thresholded = new cv.Mat();
        const contours = new cv.MatVector();
        const hierarchy = new cv.Mat();

        try {
            cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);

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

            return findBestQuadrilateral(
                cv,
                contours,
                imageArea
            );

        } finally {
            gray.delete();
            thresholded.delete();
            contours.delete();
            hierarchy.delete();
        }
    }

    async function scanPokemonCard(file) {
        if (!(file instanceof File)) {
            throw new Error("Fichier image invalide.");
        }

        const cv = await waitForOpenCV();
        const img = await loadImage(file);

        const scale = Math.min(
            1,
            MAX_PROCESS_SIZE / Math.max(
                img.naturalWidth,
                img.naturalHeight
            )
        );

        const processWidth = Math.round(img.naturalWidth * scale);
        const processHeight = Math.round(img.naturalHeight * scale);

        const canvas = document.createElement("canvas");
        canvas.width = processWidth;
        canvas.height = processHeight;

        const ctx = canvas.getContext("2d", {
            willReadFrequently: true
        });

        if (!ctx) {
            throw new Error("Impossible de préparer la photographie.");
        }

        ctx.drawImage(
            img,
            0,
            0,
            processWidth,
            processHeight
        );

        const detectionSrc = cv.imread(canvas);
        let fullSrc = null;

        let dst = null;
        let srcPoints = null;
        let transform = null;
        let result = null;

        try {
            const imageArea = detectionSrc.cols * detectionSrc.rows;
            let bestCorners = null;

            bestCorners = detectFromEdges(
                cv,
                detectionSrc,
                imageArea
            );

            if (!bestCorners) {
                bestCorners = detectFromThreshold(
                    cv,
                    detectionSrc,
                    imageArea
                );
            }

            if (!bestCorners) {
                throw new Error(
                    "Carte non détectée. Vérifie que la carte est entièrement visible et que le fond contraste avec ses bordures."
                );
            }

            const inverseScale = 1 / scale;
            const fullResolutionCorners = bestCorners.map(point => ({
                x: point.x * inverseScale,
                y: point.y * inverseScale
            }));

            fullSrc = cv.imread(img);

            const corners = expandCorners(
                fullResolutionCorners,
                CROP_MARGIN_MM
            );

            const valid = corners.every(point =>
                Number.isFinite(point.x) &&
                Number.isFinite(point.y) &&
                point.x >= 0 &&
                point.y >= 0 &&
                point.x < fullSrc.cols &&
                point.y < fullSrc.rows
            );

            if (!valid) {
                throw new Error(
                    "Marge insuffisante autour de la carte. Reprends la photo avec davantage de fond visible."
                );
            }

            const width = Math.ceil(Math.max(
                distance(corners[0], corners[1]),
                distance(corners[3], corners[2])
            ));

            const height = Math.ceil(Math.max(
                distance(corners[0], corners[3]),
                distance(corners[1], corners[2])
            ));

            if (
                !Number.isFinite(width) ||
                !Number.isFinite(height) ||
                width <= 0 ||
                height <= 0 ||
                width * height > 16000000
            ) {
                throw new Error("Dimensions de découpe invalides.");
            }

            dst = cv.matFromArray(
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

            srcPoints = cv.matFromArray(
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

            transform = cv.getPerspectiveTransform(
                srcPoints,
                dst
            );

            result = new cv.Mat();

            cv.warpPerspective(
                fullSrc,
                result,
                transform,
                new cv.Size(width, height),
                cv.INTER_LINEAR,
                cv.BORDER_CONSTANT,
                new cv.Scalar(255, 255, 255, 255)
            );

            const outputCanvas = document.createElement("canvas");
            outputCanvas.width = width;
            outputCanvas.height = height;

            cv.imshow(outputCanvas, result);

            const outputFile = await new Promise((resolve, reject) => {
                outputCanvas.toBlob(blob => {
                    if (!blob) {
                        reject(
                            new Error("Impossible de générer l'image.")
                        );
                        return;
                    }

                    resolve(
                        new File(
                            [blob],
                            "vesubia-scan.jpg",
                            {
                                type: "image/jpeg",
                                lastModified: Date.now()
                            }
                        )
                    );
                }, "image/jpeg", 0.99);
            });

            console.log("VESUBIA DIGITAL SCAN V7 : scan terminé.");
            console.log("Résolution de détection :", processWidth, "x", processHeight);
            console.log("Résolution originale :", img.naturalWidth, "x", img.naturalHeight);
            console.log("Marge extérieure :", CROP_MARGIN_MM, "mm");

            return outputFile;

        } finally {
            if (dst) dst.delete();
            if (srcPoints) srcPoints.delete();
            if (transform) transform.delete();
            if (result) result.delete();

            if (fullSrc) fullSrc.delete();
            detectionSrc.delete();
        }
    }

    window.scanPokemonCard = scanPokemonCard;

})();