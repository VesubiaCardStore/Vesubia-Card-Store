
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);

  const openBtn = $("auto-scan-open");
  const panel = $("auto-scan-panel");
  const video = $("auto-scan-video");
  const status = $("auto-scan-status");
  const closeBtn = $("auto-scan-close");
  const result = $("auto-scan-result");
  const preview = $("auto-scan-preview");
  const retryBtn = $("auto-scan-retry");

  if (!openBtn || !panel || !video) return;

  let stream = null;
  let capturedImage = null;
  let cropCanvas = null;
  let cropContext = null;
  let corners = [];
  let activeCorner = -1;
  let displayRect = null;
  let cameraActions = null;
  let cropActions = null;

  const CARD_RATIO = 63 / 88;

  function setStatus(message) {
    if (status) status.textContent = message;
  }

  function stopCamera() {
    if (stream) {
      stream.getTracks().forEach(track => track.stop());
      stream = null;
    }
    video.srcObject = null;
  }

  function makeButton(label, action) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.addEventListener("click", action);
    button.style.cssText =
      "padding:12px 20px;border:0;border-radius:8px;font-weight:700;cursor:pointer;";
    return button;
  }

  function setupActions() {
    const actions = panel.querySelector(".auto-scan-actions");
    if (!actions) return;

    actions.style.display = "flex";
    actions.style.flexWrap = "wrap";
    actions.style.gap = "10px";
    actions.style.justifyContent = "center";

    cameraActions = makeButton("📸 Prendre la photo", capturePhoto);
    cameraActions.style.background = "#fff";
    cameraActions.style.color = "#111";
    actions.insertBefore(cameraActions, closeBtn);

    cropActions = document.createElement("div");
    cropActions.style.cssText =
      "display:none;gap:10px;justify-content:center;flex-wrap:wrap;width:100%;";

    const back = makeButton("↩ Reprendre", restartCamera);
    const validate = makeButton("Valider le cadrage", processCrop);
    validate.style.background = "#d4af37";
    validate.style.color = "#111";

    cropActions.append(back, validate);
    actions.insertBefore(cropActions, closeBtn);
  }

  async function startCamera() {
    stopCamera();
    if (result) result.hidden = true;

    panel.hidden = false;
    video.style.display = "block";

    const cameraBox = panel.querySelector(".auto-scan-camera");
    if (cameraBox) {
      cameraBox.style.position = "relative";
      cameraBox.style.width = "100%";
      cameraBox.style.height = "min(75vh, 760px)";
      cameraBox.style.minHeight = "400px";
      cameraBox.style.background = "#000";
      cameraBox.style.overflow = "hidden";
    }

    video.style.cssText =
      "width:100%;height:100%;object-fit:contain;display:block;background:#000;";

    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: "environment",
          width: { ideal: 1920 },
          height: { ideal: 1080 }
        }
      });

      video.srcObject = stream;
      await video.play();
      setStatus("Place la carte dans le cadre blanc, puis prends la photo.");
      drawGuide();
    } catch (error) {
      setStatus("Impossible d'ouvrir la caméra. Vérifie les autorisations.");
      console.error(error);
    }
  }

  function drawGuide() {
    const cameraBox = panel.querySelector(".auto-scan-camera");
    if (!cameraBox) return;

    let guide = $("auto-scan-white-guide");
    if (!guide) {
      guide = document.createElement("div");
      guide.id = "auto-scan-white-guide";
      guide.style.cssText = `
        position:absolute;
        width:min(63%, 360px);
        aspect-ratio:63 / 88;
        height:auto;
        max-height:85%;
        left:50%;
        top:50%;
        transform:translate(-50%,-50%);
        border:3px solid white;
        border-radius:8px;
        box-shadow:0 0 0 9999px rgba(0,0,0,.12);
        pointer-events:none;
        z-index:4;
      `;
      cameraBox.appendChild(guide);
    }
    guide.style.display = "block";
  }

 
 
function capturePhoto() {
  if (!video.videoWidth || !video.videoHeight) return;

  cameraActions.disabled = true;
  setStatus("Capture de la photo…");

  const maxSize = 1600;
  const ratio = Math.min(
    1,
    maxSize / Math.max(video.videoWidth, video.videoHeight)
  );

  const canvas = document.createElement("canvas");
  canvas.width = Math.round(video.videoWidth * ratio);
  canvas.height = Math.round(video.videoHeight * ratio);

  const ctx = canvas.getContext("2d", { alpha: false });
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

  canvas.toBlob((blob) => {
    if (!blob) {
      cameraActions.disabled = false;
      setStatus("Erreur pendant la capture. Réessaie.");
      return;
    }

    if (capturedImage && capturedImage.src.startsWith("blob:")) {
      URL.revokeObjectURL(capturedImage.src);
    }

    capturedImage = new Image();

    capturedImage.onload = () => {
      stopCamera();
      video.style.display = "none";

      const guide = $("auto-scan-white-guide");
      if (guide) guide.style.display = "none";

      cameraActions.style.display = "none";
      cameraActions.disabled = false;
      cropActions.style.display = "flex";

      showCropEditor();
      setStatus("Déplace les quatre coins blancs pour suivre la carte.");
    };

    capturedImage.onerror = () => {
      cameraActions.disabled = false;
      setStatus("Impossible de charger la photo.");
    };

    capturedImage.src = URL.createObjectURL(blob);
  }, "image/jpeg", 0.88);
}

  function showCropEditor() {
    const cameraBox = panel.querySelector(".auto-scan-camera");
    if (!cameraBox) return;

    cropCanvas = document.createElement("canvas");
    cropCanvas.id = "auto-scan-crop-editor";
    cropCanvas.style.cssText =
      "display:block;width:100%;height:100%;object-fit:contain;touch-action:none;background:#000;";

    cameraBox.appendChild(cropCanvas);
    cropContext = cropCanvas.getContext("2d");

    const box = cameraBox.getBoundingClientRect();
    cropCanvas.width = Math.round(box.width * devicePixelRatio);
    cropCanvas.height = Math.round(box.height * devicePixelRatio);

    const imageRatio = capturedImage.width / capturedImage.height;
    const boxRatio = cropCanvas.width / cropCanvas.height;

    let drawWidth, drawHeight, offsetX, offsetY;

    if (imageRatio > boxRatio) {
      drawWidth = cropCanvas.width;
      drawHeight = drawWidth / imageRatio;
      offsetX = 0;
      offsetY = (cropCanvas.height - drawHeight) / 2;
    } else {
      drawHeight = cropCanvas.height;
      drawWidth = drawHeight * imageRatio;
      offsetX = (cropCanvas.width - drawWidth) / 2;
      offsetY = 0;
    }

    displayRect = { x: offsetX, y: offsetY, width: drawWidth, height: drawHeight };

    const w = drawWidth * 0.68;
    const h = w / CARD_RATIO;
    const x = offsetX + (drawWidth - w) / 2;
    const y = offsetY + (drawHeight - h) / 2;

    corners = [
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y + h },
      { x, y: y + h }
    ];

    cropCanvas.addEventListener("pointerdown", pointerDown);
    cropCanvas.addEventListener("pointermove", pointerMove);
    cropCanvas.addEventListener("pointerup", pointerUp);
    cropCanvas.addEventListener("pointercancel", pointerUp);

    drawCropEditor();
  }

  function drawCropEditor() {
    if (!cropContext || !capturedImage) return;

    const c = cropCanvas;
    cropContext.clearRect(0, 0, c.width, c.height);
    cropContext.fillStyle = "#000";
    cropContext.fillRect(0, 0, c.width, c.height);

    cropContext.drawImage(
      capturedImage,
      displayRect.x,
      displayRect.y,
      displayRect.width,
      displayRect.height
    );

    cropContext.beginPath();
    corners.forEach((point, index) => {
      if (index === 0) cropContext.moveTo(point.x, point.y);
      else cropContext.lineTo(point.x, point.y);
    });
    cropContext.closePath();

    cropContext.fillStyle = "rgba(255,255,255,.12)";
    cropContext.fill();

    cropContext.strokeStyle = "#fff";
    cropContext.lineWidth = Math.max(3, c.width / 400);
    cropContext.stroke();

    corners.forEach(point => {
      cropContext.beginPath();
      cropContext.arc(point.x, point.y, c.width / 65, 0, Math.PI * 2);
      cropContext.fillStyle = "#fff";
      cropContext.fill();
      cropContext.strokeStyle = "#222";
      cropContext.lineWidth = 3;
      cropContext.stroke();
    });
  }

  function pointerPosition(event) {
    const rect = cropCanvas.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left) * cropCanvas.width / rect.width,
      y: (event.clientY - rect.top) * cropCanvas.height / rect.height
    };
  }

  function pointerDown(event) {
    const point = pointerPosition(event);
    const radius = cropCanvas.width / 18;

    activeCorner = corners.findIndex(corner =>
      Math.hypot(corner.x - point.x, corner.y - point.y) < radius
    );

    if (activeCorner !== -1) cropCanvas.setPointerCapture(event.pointerId);
  }

  function pointerMove(event) {
    if (activeCorner === -1) return;

    const point = pointerPosition(event);
    point.x = Math.max(displayRect.x, Math.min(displayRect.x + displayRect.width, point.x));
    point.y = Math.max(displayRect.y, Math.min(displayRect.y + displayRect.height, point.y));

    corners[activeCorner] = point;
    drawCropEditor();
  }

  function pointerUp() {
    activeCorner = -1;
  }

  function loadOpenCV() {
    return new Promise((resolve, reject) => {
      if (window.cv && window.cv.Mat) {
        resolve(window.cv);
        return;
      }

      let script = document.querySelector('script[data-vesubia-opencv]');
      if (!script) {
        script = document.createElement("script");
        script.src = "https://docs.opencv.org/4.x/opencv.js";
        script.async = true;
        script.dataset.vesubiaOpencv = "true";
        document.head.appendChild(script);
      }

      const started = Date.now();
      const timer = setInterval(() => {
        if (window.cv && window.cv.Mat && window.cv.getPerspectiveTransform) {
          clearInterval(timer);
          resolve(window.cv);
        } else if (Date.now() - started > 60000) {
          clearInterval(timer);
          reject(new Error("OpenCV n'a pas démarré."));
        }
      }, 200);
    });
  }

  async function processCrop() {
    const validate = cropActions.querySelectorAll("button")[1];
    validate.disabled = true;
    validate.textContent = "Traitement…";
    setStatus("Correction de la perspective et amélioration de l'image…");

    try {
      const cv = await loadOpenCV();

      const scaleX = capturedImage.width / displayRect.width;
      const scaleY = capturedImage.height / displayRect.height;

      const sourcePoints = corners.flatMap(point => [
        (point.x - displayRect.x) * scaleX,
        (point.y - displayRect.y) * scaleY
      ]);

      const outputWidth = 630;
      const outputHeight = 880;

      const src = cv.matFromArray(4, 1, cv.CV_32FC2, sourcePoints);
      const dst = cv.matFromArray(4, 1, cv.CV_32FC2, [
        0, 0,
        outputWidth - 1, 0,
        outputWidth - 1, outputHeight - 1,
        0, outputHeight - 1
      ]);

      const transform = cv.getPerspectiveTransform(src, dst);
      const inputCanvas = document.createElement("canvas");
      inputCanvas.width = capturedImage.width;
      inputCanvas.height = capturedImage.height;
      inputCanvas.getContext("2d").drawImage(capturedImage, 0, 0);

      const source = cv.imread(inputCanvas);
      const output = new cv.Mat();

      cv.warpPerspective(
        source,
        output,
        transform,
        new cv.Size(outputWidth, outputHeight),
        cv.INTER_CUBIC,
        cv.BORDER_REPLICATE
      );

      const warpedCanvas = document.createElement("canvas");
      warpedCanvas.width = outputWidth;
      warpedCanvas.height = outputHeight;
      cv.imshow(warpedCanvas, output);

      const finalCanvas = document.createElement("canvas");
      finalCanvas.width = outputWidth;
      finalCanvas.height = outputHeight;

      const ctx = finalCanvas.getContext("2d");
      ctx.filter = "brightness(1.03) contrast(1.08) saturate(1.08)";
      ctx.drawImage(warpedCanvas, 0, 0);
      ctx.filter = "none";

      const file = await new Promise(resolve =>
        finalCanvas.toBlob(resolve, "image/png")
      );

      if (!file) throw new Error("Impossible de créer l'image finale.");

      const scanFile = new File([file], "vesubia-scan.png", {
        type: "image/png"
      });

      const input = $("product-image");
      if (input) {
        const transfer = new DataTransfer();
        transfer.items.add(scanFile);
        input.files = transfer.files;
        input.dispatchEvent(new Event("change", { bubbles: true }));
      }

      [src, dst, transform, source, output].forEach(item => {
        if (item && typeof item.delete === "function") item.delete();
      });

      panel.hidden = true;
      stopCamera();
      setStatus("Carte corrigée et améliorée.");
    } catch (error) {
      console.error(error);
      setStatus("Erreur : " + error.message);
      validate.disabled = false;
      validate.textContent = "Valider le cadrage";
    }
  }

  function removeCropEditor() {
    if (cropCanvas) cropCanvas.remove();
    cropCanvas = null;
    cropContext = null;
    corners = [];
  }

  function restartCamera() {
    removeCropEditor();
    cropActions.style.display = "none";
    cameraActions.style.display = "inline-block";
    startCamera();
  }

  openBtn.addEventListener("click", () => {
    setupActions();
    startCamera();
  });

  if (closeBtn) {
    closeBtn.addEventListener("click", () => {
      stopCamera();
      removeCropEditor();
      panel.hidden = true;
    });
  }

  if (retryBtn) {
    retryBtn.addEventListener("click", () => {
      removeCropEditor();
      startCamera();
    });
  }

  window.addEventListener("beforeunload", stopCamera);
})();
