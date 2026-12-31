// ==========================================
// VESUBIA CARD STORE — ADMINISTRATION
// ==========================================

(() => {
    "use strict";

    // ==========================================
    // ÉLÉMENTS HTML
    // ==========================================

    const loginSection = document.getElementById("login-section");
    const productSection = document.getElementById("product-section");
    const loginForm = document.getElementById("login-form");
    const productForm = document.getElementById("product-form");
    const loginMessage = document.getElementById("login-message");
    const formMessage = document.getElementById("form-message");
    const logoutButton = document.getElementById("logout-button");
    const publishButton = document.getElementById("publish-button");
    const imageInput = document.getElementById("product-image");
    const originalPreview = document.getElementById("original-preview");
    const imagePreview = document.getElementById("image-preview");
    const scanCardButton = document.getElementById("scan-card-button");

    // ==========================================
    // ÉTAT
    // ==========================================

    let currentUser = null;
    let processedImageFile = null;
    let sourceImageFile = null;
    let currentImageIsRectified = false;
    let originalPreviewUrl = null;
    let previewUrl = null;
    let isProcessingImage = false;
    let isPublishing = false;

    // ==========================================
    // OUTILS
    // ==========================================

    function setMessage(element, message, isError = false) {
        if (!element) return;
        element.textContent = message;
        element.style.color = isError ? "#ff7777" : "";
    }

    function createPreviewImage(url, alt) {
        const img = document.createElement("img");
        img.src = url;
        img.alt = alt;
        img.style.maxWidth = "100%";
        img.style.height = "auto";
        img.style.display = "block";
        return img;
    }

    function clearImagePreview() {
        if (originalPreviewUrl) {
            URL.revokeObjectURL(originalPreviewUrl);
            originalPreviewUrl = null;
        }

        if (previewUrl) {
            URL.revokeObjectURL(previewUrl);
            previewUrl = null;
        }

        originalPreview?.replaceChildren();
        imagePreview?.replaceChildren();

        processedImageFile = null;
        sourceImageFile = null;
        currentImageIsRectified = false;
    }

    function showLogin(message = "", isError = false) {
        if (loginSection) loginSection.hidden = false;
        if (productSection) productSection.hidden = true;
        if (logoutButton) logoutButton.hidden = true;

        setMessage(loginMessage, message, isError);
    }

    function showProductForm(user) {
        currentUser = user;

        if (loginSection) loginSection.hidden = true;
        if (productSection) productSection.hidden = false;
        if (logoutButton) logoutButton.hidden = false;

        setMessage(loginMessage, "");
    }

    function checkDependencies() {
        if (
            typeof window.supabase === "undefined" ||
            typeof supabaseClient === "undefined"
        ) {
            setMessage(
                loginMessage,
                "Erreur : connexion Supabase indisponible.",
                true
            );

            console.error("Supabase ou supabaseClient est introuvable.");
            return false;
        }

        if (!loginForm || !productForm || !imageInput || !publishButton) {
            console.error("Éléments HTML de l'administration introuvables.");

            setMessage(
                loginMessage,
                "Erreur de chargement de l'administration. Vérifie les identifiants HTML.",
                true
            );

            return false;
        }

        return true;
    }

    // ==========================================
    // VÉRIFICATION DES DROITS ADMINISTRATEUR
    // ==========================================

    async function checkAdmin(user) {
        if (!user?.id) return false;

        const { data, error } = await supabaseClient
            .from("admin_users")
            .select("user_id")
            .eq("user_id", user.id)
            .maybeSingle();

        if (error) {
            console.error("Erreur de vérification administrateur :", error);
            throw error;
        }

        return Boolean(data);
    }

    // ==========================================
    // INITIALISATION
    // ==========================================

    async function initializeAdmin() {
        showLogin();

        if (!checkDependencies()) return;

        try {
            const { data, error } = await supabaseClient.auth.getSession();

            if (error) throw error;

            if (!data.session) return;

            const user = data.session.user;
            const isAdmin = await checkAdmin(user);

            if (!isAdmin) {
                await supabaseClient.auth.signOut();

                showLogin(
                    "Ce compte n'a pas les droits administrateur.",
                    true
                );

                return;
            }

            showProductForm(user);

        } catch (error) {
            console.error("Initialisation admin :", error);

            showLogin(
                "Impossible de vérifier la connexion : " +
                (error.message || "erreur inconnue"),
                true
            );
        }
    }

    // ==========================================
    // CONNEXION
    // ==========================================

    loginForm?.addEventListener("submit", async (event) => {
        event.preventDefault();

        if (typeof supabaseClient === "undefined") {
            showLogin("Connexion Supabase indisponible.", true);
            return;
        }

        const emailInput = document.getElementById("login-email");
        const passwordInput = document.getElementById("login-password");

        const email = emailInput?.value.trim();
        const password = passwordInput?.value;

        if (!email || !password) {
            setMessage(
                loginMessage,
                "Entre ton adresse e-mail et ton mot de passe.",
                true
            );
            return;
        }

        const submitButton = loginForm.querySelector(
            'button[type="submit"], input[type="submit"]'
        );

        if (submitButton) submitButton.disabled = true;

        setMessage(loginMessage, "Connexion en cours...");

        try {
            const { data, error } =
                await supabaseClient.auth.signInWithPassword({
                    email,
                    password
                });

            if (error) throw error;

            if (!data?.user) {
                throw new Error("Supabase n'a pas renvoyé de compte utilisateur.");
            }

            const isAdmin = await checkAdmin(data.user);

            if (!isAdmin) {
                await supabaseClient.auth.signOut();

                currentUser = null;

                showLogin(
                    "Connexion réussie, mais ce compte n'a pas les droits administrateur.",
                    true
                );

                return;
            }

            showProductForm(data.user);

        } catch (error) {
            console.error("Erreur de connexion :", error);

            const message = (error.message || "").toLowerCase();

            if (
                message.includes("invalid login credentials") ||
                message.includes("invalid_credentials")
            ) {
                showLogin("E-mail ou mot de passe incorrect.", true);
            } else {
                showLogin(
                    "Erreur de connexion : " +
                    (error.message || "vérifie la console du navigateur."),
                    true
                );
            }

        } finally {
            if (submitButton) submitButton.disabled = false;
        }
    });

    // ==========================================
    // DÉCONNEXION
    // ==========================================

    logoutButton?.addEventListener("click", async () => {
        try {
            const { error } = await supabaseClient.auth.signOut();

            if (error) throw error;

            currentUser = null;
            productForm?.reset();

            if (imageInput) imageInput.value = "";

            clearImagePreview();
            showLogin("Tu es déconnecté.");

        } catch (error) {
            console.error("Erreur de déconnexion :", error);

            setMessage(
                formMessage,
                "Impossible de te déconnecter : " +
                (error.message || "erreur inconnue"),
                true
            );
        }
    });

    // ==========================================
    // IMPORTATION ET APERÇU DE LA PHOTO
    // ==========================================

    imageInput?.addEventListener("change", async () => {
        clearImagePreview();
        setMessage(formMessage, "");

        const file = imageInput.files?.[0];

        if (!file) return;

        const allowedTypes = [
            "image/jpeg",
            "image/png",
            "image/webp"
        ];

        if (!allowedTypes.includes(file.type)) {
            setMessage(
                formMessage,
                "Choisis une image JPG, PNG ou WEBP.",
                true
            );

            imageInput.value = "";
            return;
        }

        if (file.size > 5 * 1024 * 1024) {
            setMessage(
                formMessage,
                "L'image ne doit pas dépasser 5 Mo.",
                true
            );

            imageInput.value = "";
            return;
        }

        setMessage(formMessage, "Préparation de la photo...");

        try {
            sourceImageFile = file;
            processedImageFile = file;

            // Une image issue du scanner automatique est déjà redressée.
            currentImageIsRectified =
                /^vesubia-(carte-traitee|card-final|scan)\./i.test(file.name);

            const bitmap = await createImageBitmap(file);

            try {
                const maxSize = 2400;
                const scale = Math.min(
                    1,
                    maxSize / Math.max(bitmap.width, bitmap.height)
                );

                const canvas = document.createElement("canvas");
                canvas.width = Math.max(1, Math.round(bitmap.width * scale));
                canvas.height = Math.max(1, Math.round(bitmap.height * scale));

                const context = canvas.getContext("2d");

                if (!context) {
                    throw new Error("Impossible de préparer l'aperçu.");
                }

                context.drawImage(
                    bitmap,
                    0,
                    0,
                    canvas.width,
                    canvas.height
                );

                const blob = await new Promise((resolve, reject) => {
                    canvas.toBlob((result) => {
                        if (result) resolve(result);
                        else reject(new Error("Impossible de lire cette image."));
                    }, "image/jpeg", 0.94);
                });

                const previewFile = new File(
                    [blob],
                    "vesubia-preview.jpg",
                    { type: "image/jpeg" }
                );

                originalPreviewUrl = URL.createObjectURL(previewFile);

                if (originalPreview) {
                    originalPreview.replaceChildren(
                        createPreviewImage(
                            originalPreviewUrl,
                            "Aperçu original du produit"
                        )
                    );
                }

                if (imagePreview) {
                    imagePreview.replaceChildren(
                        createPreviewImage(
                            originalPreviewUrl,
                            "Aperçu de la photo à publier"
                        )
                    );
                }

                setMessage(
                    formMessage,
                    "Photo chargée ! Tu peux publier le produit."
                );

            } finally {
                bitmap.close();
            }

        } catch (error) {
            console.error("Erreur importation Vesubia :", error);

            processedImageFile = null;

            setMessage(
                formMessage,
                "Impossible de préparer cette image : " +
                (error.message || "erreur inconnue"),
                true
            );
        }
    });

    // ==========================================
    // AMÉLIORATION DE LA PHOTO
    // ==========================================

    async function enhanceCardImage(file, quality) {
        const profiles = {
            natural:  { brightness: 1.00, contrast: 1.02, saturation: 1.02 },
            balanced: { brightness: 1.02, contrast: 1.07, saturation: 1.07 },
            premium:  { brightness: 1.035, contrast: 1.11, saturation: 1.12 }
        };

        const profile = profiles[quality] || profiles.balanced;
        const bitmap = await createImageBitmap(file);

        try {
            const canvas = document.createElement("canvas");
            const maxSize = 2000;
            const scale = Math.min(
                1,
                maxSize / Math.max(bitmap.width, bitmap.height)
            );

            canvas.width = Math.max(1, Math.round(bitmap.width * scale));
            canvas.height = Math.max(1, Math.round(bitmap.height * scale));

            const context = canvas.getContext("2d");

            if (!context) {
                throw new Error("Impossible de préparer l'amélioration.");
            }

            context.filter =
                `brightness(${profile.brightness}) contrast(${profile.contrast}) saturate(${profile.saturation})`;

            context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
            context.filter = "none";

            // Garder le PNG pour préserver la transparence des coins arrondis.
            const keepTransparency = file.type === "image/png";
            const outputType = keepTransparency ? "image/png" : "image/jpeg";
            const extension = keepTransparency ? "png" : "jpg";

            const blob = await new Promise((resolve, reject) => {
                canvas.toBlob(result => {
                    if (result) resolve(result);
                    else reject(new Error("Impossible d'exporter la photo améliorée."));
                }, outputType, keepTransparency ? undefined : 0.96);
            });

            canvas.width = 0;
            canvas.height = 0;

            return new File([blob], `vesubia-card-final.${extension}`, {
                type: outputType,
                lastModified: Date.now()
            });

        } finally {
            bitmap.close();
        }
    }

    async function renderFinalPreview(file) {
        if (previewUrl) URL.revokeObjectURL(previewUrl);

        previewUrl = URL.createObjectURL(file);

        if (imagePreview) {
            imagePreview.replaceChildren(
                createPreviewImage(previewUrl, "Photo finale améliorée")
            );
        }
    }

    // ==========================================
    // NUMÉRISATION MANUELLE SI LE BOUTON EXISTE
    // ==========================================

    scanCardButton?.addEventListener("click", async () => {
        if (isProcessingImage) return;

        const file = sourceImageFile || imageInput?.files?.[0];

        if (!file) {
            setMessage(formMessage, "Ajoute ou prends d'abord une photo.", true);
            return;
        }

        isProcessingImage = true;
        scanCardButton.disabled = true;

        const originalLabel = scanCardButton.textContent;
        scanCardButton.textContent = "Traitement en cours...";

        try {
            setMessage(
                formMessage,
                "Détection des contours et redressement de la carte..."
            );

            let rectifiedFile = file;

            const alreadyRectified =
                currentImageIsRectified ||
                /^vesubia-(carte-traitee|card-final|scan)\./i.test(file.name);

            // Ne pas recadrer une deuxième fois une image déjà traitée.
            if (!alreadyRectified) {
                if (typeof window.scanPokemonCard !== "function") {
                    throw new Error(
                        "Le moteur de numérisation est absent. Vérifie que card-scanner.js est chargé."
                    );
                }

                rectifiedFile = await window.scanPokemonCard(file);
            }

            setMessage(
                formMessage,
                "Amélioration de la luminosité, du contraste et des couleurs..."
            );

            const quality =
                document.getElementById("scan-quality")?.value || "balanced";

            const finalFile = await enhanceCardImage(rectifiedFile, quality);

            processedImageFile = finalFile;
            sourceImageFile = finalFile;
            currentImageIsRectified = true;

            await renderFinalPreview(finalFile);

            const transfer = new DataTransfer();
            transfer.items.add(finalFile);
            imageInput.files = transfer.files;

            setMessage(
                formMessage,
                "Carte redressée et améliorée ! Tu peux vérifier l'aperçu puis publier."
            );

        } catch (error) {
            console.error("Vesubia Digital Scan :", error);

            setMessage(
                formMessage,
                error.message || "Une erreur est survenue pendant le traitement.",
                true
            );

        } finally {
            isProcessingImage = false;
            scanCardButton.disabled = false;
            scanCardButton.textContent = originalLabel;
        }
    });

    // ==========================================
    // PUBLICATION DU PRODUIT
    // ==========================================

    productForm?.addEventListener("submit", async (event) => {
        event.preventDefault();

        if (isPublishing || isProcessingImage) return;

        if (!currentUser) {
            showLogin("Connecte-toi pour publier un produit.", true);
            return;
        }

        if (!productForm.reportValidity()) return;

        if (!processedImageFile) {
            setMessage(formMessage, "Ajoute d'abord une photo.", true);
            return;
        }

        isPublishing = true;

        if (publishButton) {
            publishButton.disabled = true;
            publishButton.textContent = "Publication en cours...";
        }

        let uploadedImagePath = null;

        try {
            const isAdmin = await checkAdmin(currentUser);

            if (!isAdmin) {
                throw new Error("Accès administrateur non autorisé.");
            }

            const imageFile = processedImageFile;

            const extension =
                imageFile.type === "image/png" ? "png" :
                imageFile.type === "image/webp" ? "webp" : "jpg";

            uploadedImagePath =
                currentUser.id + "/" +
                crypto.randomUUID() + "." + extension;

            const { error: uploadError } = await supabaseClient.storage
                .from("product-images")
                .upload(uploadedImagePath, imageFile, {
                    contentType: imageFile.type,
                    upsert: false
                });

            if (uploadError) throw uploadError;

            const { data: imageData } = supabaseClient.storage
                .from("product-images")
                .getPublicUrl(uploadedImagePath);

            if (!imageData?.publicUrl) {
                throw new Error("Impossible de récupérer l'adresse de l'image.");
            }

            const product = {
                name: document.getElementById("product-name").value.trim(),
                description: document.getElementById("product-description").value.trim(),
                price: Number(document.getElementById("product-price").value),
                stock: Number(document.getElementById("product-stock").value),
                category: document.getElementById("product-category").value,
                condition: document.getElementById("product-condition").value,
                image_url: imageData.publicUrl,
                featured: document.getElementById("product-featured").checked
            };

            const { error: insertError } = await supabaseClient
                .from("products")
                .insert(product);

            if (insertError) throw insertError;

            setMessage(formMessage, "Produit publié avec succès !");

            productForm.reset();

            if (imageInput) imageInput.value = "";

            clearImagePreview();

        } catch (error) {
            console.error("Erreur de publication :", error);

            if (uploadedImagePath) {
                const { error: removeError } = await supabaseClient.storage
                    .from("product-images")
                    .remove([uploadedImagePath]);

                if (removeError) {
                    console.warn("Nettoyage impossible :", removeError);
                }
            }

            setMessage(
                formMessage,
                "Erreur de publication : " +
                (error.message || "erreur inconnue"),
                true
            );

        } finally {
            isPublishing = false;

            if (publishButton) {
                publishButton.disabled = false;
                publishButton.textContent = "Publier le produit";
            }
        }
    });

    // ==========================================
    // DÉMARRAGE
    // ==========================================

    initializeAdmin();

})();