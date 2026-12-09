// ==========================================
// VESUBIA CARD STORE — ADMINISTRATION
// Version nettoyée et corrigée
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
    const logoutButton = document.getElementById("dashboard-logout");
    const publishButton = document.getElementById("publish-button");
    const imageInput = document.getElementById("product-image");
    const originalPreview = document.getElementById("original-preview");
    const imagePreview = document.getElementById("image-preview");
    const scanCardButton = document.getElementById("scan-card-button");
    const saveScannedButton = document.getElementById("save-scanned-image");

    // ==========================================
    // ÉTAT
    // ==========================================

    let currentUser = null;
    let processedImageFile = null;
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
        if (saveScannedButton) saveScannedButton.hidden = true;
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

        if (submitButton) {
            submitButton.disabled = true;
        }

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
            if (submitButton) {
                submitButton.disabled = false;
            }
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
        if (saveScannedButton) saveScannedButton.hidden = true;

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
            processedImageFile = file;

            const bitmap = await createImageBitmap(file);

            try {
                const maxPreviewSize = 1200;

                const scale = Math.min(
                    1,
                    maxPreviewSize / Math.max(bitmap.width, bitmap.height)
                );

                const canvas = document.createElement("canvas");

                canvas.width = Math.max(
                    1,
                    Math.round(bitmap.width * scale)
                );

                canvas.height = Math.max(
                    1,
                    Math.round(bitmap.height * scale)
                );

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

                const previewBlob = await new Promise((resolve, reject) => {
                    canvas.toBlob((blob) => {
                        if (blob) {
                            resolve(blob);
                        } else {
                            reject(
                                new Error("Création de l'aperçu impossible.")
                            );
                        }
                    }, "image/jpeg", 0.85);
                });

                canvas.width = 0;
                canvas.height = 0;

                const previewFile = new File(
                    [previewBlob],
                    "vesubia-preview.jpg",
                    { type: "image/jpeg" }
                );

                originalPreviewUrl = URL.createObjectURL(previewFile);

                if (originalPreview) {
                    originalPreview.replaceChildren(
                        createPreviewImage(
                            originalPreviewUrl,
                            "Aperçu original de la carte"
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
                    "Photo chargée ! Tu peux scanner ou publier."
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
    // SCANNER VESUBIA
    // ==========================================

    scanCardButton?.addEventListener("click", async () => {
        if (isProcessingImage || isPublishing) return;

        const originalFile = imageInput?.files?.[0];

        if (!originalFile) {
            setMessage(
                formMessage,
                "Choisis d'abord une photo.",
                true
            );
            return;
        }

        if (typeof window.scanPokemonCard !== "function") {
            setMessage(
                formMessage,
                "Le scanner n'est pas chargé. Actualise la page et réessaie.",
                true
            );
            return;
        }

        isProcessingImage = true;
        scanCardButton.disabled = true;
        scanCardButton.textContent = "Redressement en cours...";

        if (publishButton) {
            publishButton.disabled = true;
        }

        try {
            const scannedFile = await window.scanPokemonCard(
                processedImageFile || originalFile
            );

            if (!(scannedFile instanceof File)) {
                throw new Error("Le résultat du scan est invalide.");
            }

            processedImageFile = scannedFile;
            if (saveScannedButton) saveScannedButton.hidden = false;

            if (previewUrl) {
                URL.revokeObjectURL(previewUrl);
                previewUrl = null;
            }

            previewUrl = URL.createObjectURL(scannedFile);

            if (imagePreview) {
                imagePreview.replaceChildren(
                    createPreviewImage(
                        previewUrl,
                        "Carte redressée avec marge"
                    )
                );
            }

            setMessage(
                formMessage,
                "Scan terminé ! Vérifie le résultat avant publication."
            );

        } catch (error) {
            console.error("Erreur du scanner :", error);

            processedImageFile = originalFile;

            setMessage(
                formMessage,
                "Le scan a échoué : " +
                (error.message || "erreur inconnue") +
                ". La photo originale est conservée.",
                true
            );

        } finally {
            isProcessingImage = false;
            scanCardButton.disabled = false;
            scanCardButton.textContent = "✨ Scanner et améliorer";

            if (publishButton) {
                publishButton.disabled = false;
            }
        }
    });

    // ==========================================
    // ENREGISTREMENT DU SCAN SUR LE TÉLÉPHONE
    // ==========================================

    saveScannedButton?.addEventListener("click", async () => {
        const file = processedImageFile;
        if (!file) {
            setMessage(formMessage, "Aucun scan à enregistrer.", true);
            return;
        }

        const extension =
            file.type === "image/png" ? "png" :
            file.type === "image/webp" ? "webp" : "jpg";

        const downloadFile = new File(
            [file],
            "vesubia-scan." + extension,
            { type: file.type || "image/jpeg" }
        );

        try {
            if (
                navigator.share &&
                navigator.canShare &&
                navigator.canShare({ files: [downloadFile] })
            ) {
                await navigator.share({
                    files: [downloadFile],
                    title: "Scan Vesubia"
                });

                setMessage(
                    formMessage,
                    "Menu de partage ouvert : choisis « Enregistrer l’image » pour la garder sur ton téléphone."
                );
                return;
            }

            const url = URL.createObjectURL(downloadFile);
            const link = document.createElement("a");
            link.href = url;
            link.download = downloadFile.name;
            link.style.display = "none";
            document.body.appendChild(link);
            link.click();
            link.remove();

            window.setTimeout(() => URL.revokeObjectURL(url), 1500);

            setMessage(
                formMessage,
                "Téléchargement lancé. Vérifie le dossier Téléchargements de ton appareil."
            );

        } catch (error) {
            if (error?.name === "AbortError") return;

            console.error("Enregistrement du scan :", error);

            setMessage(
                formMessage,
                "Impossible d’ouvrir l’enregistrement. Réessaie ou utilise le téléchargement du navigateur.",
                true
            );
        }
    });

    // ==========================================
    // PUBLICATION DU PRODUIT
    // ==========================================

    productForm?.addEventListener("submit", async (event) => {
        event.preventDefault();

        if (isPublishing || isProcessingImage) return;

        if (!currentUser) {
            showLogin(
                "Connecte-toi pour publier un produit.",
                true
            );
            return;
        }

        if (!productForm.reportValidity()) return;

        if (!processedImageFile) {
            setMessage(
                formMessage,
                "Ajoute d'abord une photo.",
                true
            );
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
                throw new Error(
                    "Impossible de récupérer l'adresse de l'image."
                );
            }

            const product = {
                name: document.getElementById("product-name").value.trim(),
                description: document.getElementById("product-description").value.trim(),
                price: Number(document.getElementById("product-price").value),
                stock: Number(document.getElementById("product-stock").value),
                category: document.getElementById("product-category").value,
                image_url: imageData.publicUrl,
                featured: document.getElementById("product-featured").checked
            };

            const { error: insertError } = await supabaseClient
                .from("products")
                .insert(product);

            if (insertError) throw insertError;

            setMessage(
                formMessage,
                "Produit publié avec succès !"
            );

            productForm.reset();

            if (imageInput) {
                imageInput.value = "";
            }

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