// ==========================================
// VESUBIA CARD STORE - GESTION DES PRODUITS
// Fichier : admin/products.js
// ==========================================

(() => {
    "use strict";

    let currentProducts = [];
    let selectedProduct = null;
    let currentUser = null;

    let list;
    let count;
    let message;
    let modal;
    let editForm;
    let closeModal;
    let logoutButton;

    const $ = (id) => document.getElementById(id);

    function showMessage(text, isError = false) {
        if (!message) return;
        message.textContent = text;
        message.style.color = isError ? "#ff7772" : "";
    }

    function getStoragePath(publicUrl, bucket) {
        if (typeof publicUrl !== "string") return null;

        const marker = `/storage/v1/object/public/${bucket}/`;
        const index = publicUrl.indexOf(marker);

        if (index === -1) return null;

        const encodedPath = publicUrl
            .slice(index + marker.length)
            .split("?")[0];

        try {
            return decodeURIComponent(encodedPath);
        } catch {
            return encodedPath;
        }
    }

    async function checkAdmin(user) {
        const { data, error } = await window.supabaseClient
            .from("admin_users")
            .select("user_id")
            .eq("user_id", user.id)
            .maybeSingle();

        if (error) throw error;

        return Boolean(data);
    }

    function formatPrice(value) {
        return Number(value || 0).toLocaleString("fr-FR", {
            style: "currency",
            currency: "EUR"
        });
    }

    // ==========================================
    // AFFICHAGE DES PRODUITS
    // ==========================================

    function createProductCard(product) {
        const card = document.createElement("article");
        card.className = "admin-product-card";

        if (product.image_url) {
            const image = document.createElement("img");
            image.src = product.image_url;
            image.alt = product.name || "Produit";
            image.loading = "lazy";
            image.onerror = () => image.remove();

            card.appendChild(image);
        }

        const details = document.createElement("div");
        details.className = "admin-product-details";

        const title = document.createElement("h3");
        title.textContent = product.name || "Produit sans nom";

        const description = document.createElement("p");
        description.textContent = product.description || "";

        const category = document.createElement("p");
        category.textContent =
            "Catégorie : " + (product.category || "Non définie");

        const price = document.createElement("p");
        price.className = "admin-product-price";
        price.textContent = formatPrice(product.price);

        const stock = document.createElement("p");
        stock.textContent = "Stock : " + Number(product.stock || 0);

        const featured = document.createElement("p");
        featured.textContent = product.featured
            ? "★ À la une"
            : "Non mis en avant";

        const actions = document.createElement("div");
        actions.className = "admin-product-actions";

        const editButton = document.createElement("button");
        editButton.type = "button";
        editButton.className = "edit-product-button";
        editButton.textContent = "Modifier";

        editButton.addEventListener("click", () => {
            openEdit(product.id);
        });

        const deleteButton = document.createElement("button");
        deleteButton.type = "button";
        deleteButton.className = "delete-product-button";
        deleteButton.textContent = "Supprimer";

        deleteButton.addEventListener("click", () => {
            deleteProduct(product.id, deleteButton);
        });

        actions.append(editButton, deleteButton);

        details.append(
            title,
            description,
            category,
            price,
            stock,
            featured,
            actions
        );

        card.appendChild(details);

        return card;
    }

    // ==========================================
    // CHARGEMENT DES PRODUITS
    // ==========================================

    async function loadProducts() {
        if (!list) return;

        list.textContent = "Chargement des produits...";
        showMessage("");

        const { data, error } = await window.supabaseClient
            .from("products")
            .select("*")
            .order("created_at", { ascending: false });

        if (error) {
            console.error("Erreur chargement produits :", error);

            list.textContent = "Impossible de charger les produits.";
            showMessage("Erreur Supabase : " + error.message, true);

            return;
        }

        currentProducts = data || [];

        if (count) {
            count.textContent =
                currentProducts.length +
                (currentProducts.length > 1
                    ? " produits enregistrés"
                    : " produit enregistré");
        }

        list.replaceChildren();

        if (currentProducts.length === 0) {
            list.textContent = "Aucun produit pour le moment.";
            return;
        }

        currentProducts.forEach(product => {
            list.appendChild(createProductCard(product));
        });
    }

    // ==========================================
    // MODIFICATION D'UN PRODUIT
    // ==========================================

    function setFieldValue(id, value) {
        const field = $(id);

        if (!field) return;

        if (field.type === "checkbox") {
            field.checked = Boolean(value);
        } else {
            field.value = value ?? "";
        }
    }

    function openEdit(productId) {
        selectedProduct = currentProducts.find(
            product => String(product.id) === String(productId)
        );

        if (!selectedProduct) return;

        setFieldValue("edit-name", selectedProduct.name);
        setFieldValue("edit-description", selectedProduct.description);
        setFieldValue("edit-price", selectedProduct.price);
        setFieldValue("edit-stock", selectedProduct.stock);
        setFieldValue("edit-category", selectedProduct.category);
        setFieldValue("edit-featured", selectedProduct.featured);
        setFieldValue("edit-image", "");

        const editMessage = $("edit-message");

        if (editMessage) {
            editMessage.textContent = "";
        }

        if (modal) {
            modal.hidden = false;
        }
    }

    function hideModal() {
        if (modal) {
            modal.hidden = true;
        }

        selectedProduct = null;
    }

    // ==========================================
    // ENREGISTRER LES MODIFICATIONS
    // ==========================================

    async function saveEdit(event) {
        event.preventDefault();

        if (!selectedProduct || !currentUser) return;

        const saveButton = $("save-edit-button");
        const editMessage = $("edit-message");
        const imageInput = $("edit-image");

        const newImage = imageInput?.files?.[0] || null;

        if (newImage) {
            const allowedTypes = [
                "image/jpeg",
                "image/png",
                "image/webp"
            ];

            if (!allowedTypes.includes(newImage.type)) {
                if (editMessage) {
                    editMessage.textContent =
                        "Format accepté : JPG, PNG ou WEBP.";
                }

                return;
            }

            if (newImage.size > 5 * 1024 * 1024) {
                if (editMessage) {
                    editMessage.textContent =
                        "La photo dépasse 5 Mo.";
                }

                return;
            }
        }

        if (saveButton) {
            saveButton.disabled = true;
            saveButton.textContent = "Enregistrement...";
        }

        let uploadedPath = null;

        try {
            if (!(await checkAdmin(currentUser))) {
                throw new Error("Accès administrateur refusé.");
            }

            const priceValue = Number($("edit-price")?.value);
            const stockValue = Number($("edit-stock")?.value);

            if (!Number.isFinite(priceValue) || priceValue < 0) {
                throw new Error("Le prix est invalide.");
            }

            if (!Number.isInteger(stockValue) || stockValue < 0) {
                throw new Error(
                    "Le stock doit être un nombre entier positif ou nul."
                );
            }

            const updatedProduct = {
                name: $("edit-name")?.value.trim() || "",
                description:
                    $("edit-description")?.value.trim() || "",
                price: priceValue,
                stock: stockValue,
                category: $("edit-category")?.value || "",
                featured: Boolean($("edit-featured")?.checked)
            };

            if (!updatedProduct.name) {
                throw new Error("Le nom du produit est obligatoire.");
            }

            // Nouvelle photo facultative

            if (newImage) {
                const extension =
                    newImage.type === "image/jpeg" ? "jpg" :
                    newImage.type === "image/png" ? "png" : "webp";

                uploadedPath =
                    currentUser.id + "/" +
                    crypto.randomUUID() + "." + extension;

                const { error: uploadError } =
                    await window.supabaseClient.storage
                        .from("product-images")
                        .upload(uploadedPath, newImage, {
                            contentType: newImage.type,
                            upsert: false
                        });

                if (uploadError) throw uploadError;

                const { data: imageData } =
                    window.supabaseClient.storage
                        .from("product-images")
                        .getPublicUrl(uploadedPath);

                updatedProduct.image_url = imageData.publicUrl;
            }

            // Mise à jour Supabase

            const { data: updatedRows, error } =
                await window.supabaseClient
                    .from("products")
                    .update(updatedProduct)
                    .eq("id", selectedProduct.id)
                    .select("id");

            if (error) throw error;

            if (!updatedRows || updatedRows.length === 0) {
                throw new Error(
                    "Aucune ligne modifiée. Vérifie les droits RLS Supabase."
                );
            }

            // Suppression de l'ancienne photo après réussite

            if (newImage) {
                const oldPath = getStoragePath(
                    selectedProduct.image_url,
                    "product-images"
                );

                if (oldPath) {
                    const { error: removeError } =
                        await window.supabaseClient.storage
                            .from("product-images")
                            .remove([oldPath]);

                    if (removeError) {
                        console.warn(
                            "Ancienne photo non supprimée :",
                            removeError
                        );
                    }
                }
            }

            hideModal();

            showMessage("Produit modifié avec succès.");

            await loadProducts();

        } catch (error) {
            console.error("Erreur modification produit :", error);

            if (uploadedPath) {
                await window.supabaseClient.storage
                    .from("product-images")
                    .remove([uploadedPath]);
            }

            if (editMessage) {
                editMessage.textContent = "Erreur : " + error.message;
            }

        } finally {
            if (saveButton) {
                saveButton.disabled = false;
                saveButton.textContent =
                    "Enregistrer les modifications";
            }
        }
    }

    // ==========================================
    // SUPPRESSION D'UN PRODUIT
    // ==========================================

    async function deleteProduct(productId, button) {
        const product = currentProducts.find(
            item => String(item.id) === String(productId)
        );

        if (!product) return;

        const confirmed = window.confirm(
            "Supprimer définitivement « " +
            (product.name || "ce produit") +
            " » ?\n\nCette action est irréversible."
        );

        if (!confirmed) return;

        if (button) {
            button.disabled = true;
            button.textContent = "Suppression...";
        }

        try {
            if (!(await checkAdmin(currentUser))) {
                throw new Error("Accès administrateur refusé.");
            }

            const { data: deletedRows, error } =
                await window.supabaseClient
                    .from("products")
                    .delete()
                    .eq("id", productId)
                    .select("id");

            if (error) throw error;

            if (!deletedRows || deletedRows.length === 0) {
                throw new Error(
                    "Aucun produit supprimé. Vérifie les droits RLS Supabase."
                );
            }

            // Suppression de la photo

            const imagePath = getStoragePath(
                product.image_url,
                "product-images"
            );

            if (imagePath) {
                const { error: imageError } =
                    await window.supabaseClient.storage
                        .from("product-images")
                        .remove([imagePath]);

                if (imageError) {
                    console.warn(
                        "Produit supprimé, mais photo non supprimée :",
                        imageError
                    );

                    showMessage(
                        "Produit supprimé. La photo n'a pas pu être supprimée du stockage."
                    );
                } else {
                    showMessage("Produit et photo supprimés.");
                }
            } else {
                showMessage("Produit supprimé.");
            }

            await loadProducts();

        } catch (error) {
            console.error("Erreur suppression produit :", error);

            showMessage("Erreur : " + error.message, true);

            if (button) {
                button.disabled = false;
                button.textContent = "Supprimer";
            }
        }
    }

    // ==========================================
    // DÉCONNEXION
    // ==========================================

    async function logout() {
        if (logoutButton) {
            logoutButton.disabled = true;
        }

        const { error } =
            await window.supabaseClient.auth.signOut();

        if (error) {
            console.error("Erreur déconnexion :", error);

            alert(
                "Impossible de te déconnecter : " + error.message
            );

            if (logoutButton) {
                logoutButton.disabled = false;
            }

            return;
        }

        window.location.replace("admin.html");
    }

    // ==========================================
    // INITIALISATION ET SÉCURITÉ
    // ==========================================

    async function initializeProducts() {
        list = $("products-list");
        count = $("products-count");
        message = $("products-message");

        modal = $("edit-modal");
        editForm = $("edit-form");
        closeModal = $("close-modal");

        // Identifiant réel du bouton dans ton HTML
        logoutButton =
            $("dashboard-logout") || $("logout-button");

        if (!list) {
            console.error(
                "Élément #products-list introuvable dans products.html."
            );

            return;
        }

        if (!window.supabaseClient) {
            list.textContent =
                "Connexion Supabase indisponible : supabase.js n'est pas chargé.";

            return;
        }

        if (closeModal) {
            closeModal.addEventListener("click", hideModal);
        }

        if (modal) {
            modal.addEventListener("click", event => {
                if (event.target === modal) {
                    hideModal();
                }
            });
        }

        if (editForm) {
            editForm.addEventListener("submit", saveEdit);
        }

        if (logoutButton) {
            logoutButton.addEventListener("click", logout);
        }

        try {
            const { data, error } =
                await window.supabaseClient.auth.getSession();

            if (error || !data.session) {
                window.location.replace("admin.html");
                return;
            }

            currentUser = data.session.user;

            if (!(await checkAdmin(currentUser))) {
                await window.supabaseClient.auth.signOut();

                window.location.replace("admin.html");
                return;
            }

            await loadProducts();

        } catch (error) {
            console.error(
                "Erreur initialisation gestion produits :",
                error
            );

            list.textContent =
                "Impossible de charger les produits.";

            showMessage(
                error.message || "Erreur inconnue.",
                true
            );
        }
    }

    document.addEventListener(
        "DOMContentLoaded",
        initializeProducts
    );

})();