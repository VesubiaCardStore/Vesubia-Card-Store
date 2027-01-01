// ==========================================
// VESUBIA CARD STORE - GESTION DES PRODUITS
// ==========================================

(() => {
    "use strict";

    let currentProducts = [];
    let selectedProduct = null;
    let currentUser = null;

    let list, count, message, modal, editForm, closeModal, logoutButton;

    const $ = id => document.getElementById(id);

    function showMessage(text, isError = false) {
        if (!message) return;
        message.textContent = text;
        message.style.color = isError ? "#ff7772" : "";
    }

    function getStoragePath(url) {
        if (!url) return null;

        const marker = "/storage/v1/object/public/product-images/";
        const index = url.indexOf(marker);

        if (index === -1) return null;

        try {
            return decodeURIComponent(
                url.slice(index + marker.length).split("?")[0]
            );
        } catch {
            return url.slice(index + marker.length).split("?")[0];
        }
    }

    async function checkAdmin(user) {
        const { data, error } = await supabaseClient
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
        editButton.addEventListener("click", () => openEdit(product.id));

        const deleteButton = document.createElement("button");
        deleteButton.type = "button";
        deleteButton.className = "delete-product-button";
        deleteButton.textContent = "Supprimer";
        deleteButton.addEventListener("click", () =>
            deleteProduct(product.id, deleteButton)
        );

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
    // CHARGEMENT
    // ==========================================

    async function loadProducts() {
        list.textContent = "Chargement des produits...";
        showMessage("");

        const { data, error } = await supabaseClient
            .from("products")
            .select("*")
            .order("created_at", { ascending: false });

        if (error) {
            console.error("Erreur chargement :", error);
            list.textContent = "Impossible de charger les produits.";
            showMessage(error.message, true);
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

        if (!currentProducts.length) {
            list.textContent = "Aucun produit pour le moment.";
            return;
        }

        currentProducts.forEach(product => {
            list.appendChild(createProductCard(product));
        });
    }

    // ==========================================
    // MODIFICATION
    // ==========================================

    function setField(id, value) {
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

        setField("edit-name", selectedProduct.name);
        setField("edit-description", selectedProduct.description);
        setField("edit-price", selectedProduct.price);
        setField("edit-stock", selectedProduct.stock);
        setField("edit-category", selectedProduct.category);
        setField("edit-featured", selectedProduct.featured);
        setField("edit-image", "");

        if ($("edit-message")) {
            $("edit-message").textContent = "";
        }

        if (modal) modal.hidden = false;
    }

    function hideModal() {
        if (modal) modal.hidden = true;
        selectedProduct = null;
    }

    // ==========================================
    // ENREGISTREMENT DES MODIFICATIONS
    // ==========================================

    async function saveEdit(event) {
        event.preventDefault();

        if (!selectedProduct || !currentUser) return;

        const button = $("save-edit-button");
        const editMessage = $("edit-message");
        const newImage = $("edit-image")?.files?.[0] || null;

        if (newImage) {
            if (!["image/jpeg", "image/png", "image/webp"].includes(newImage.type)) {
                editMessage.textContent = "Format accepté : JPG, PNG ou WEBP.";
                return;
            }

            if (newImage.size > 5 * 1024 * 1024) {
                editMessage.textContent = "La photo dépasse 5 Mo.";
                return;
            }
        }

        if (button) {
            button.disabled = true;
            button.textContent = "Enregistrement...";
        }

        let uploadedPath = null;

        try {
            if (!(await checkAdmin(currentUser))) {
                throw new Error("Accès administrateur refusé.");
            }

            const price = Number($("edit-price").value);
            const stock = Number($("edit-stock").value);

            if (!Number.isFinite(price) || price < 0) {
                throw new Error("Prix invalide.");
            }

            if (!Number.isInteger(stock) || stock < 0) {
                throw new Error("Stock invalide.");
            }

            const updatedProduct = {
                name: $("edit-name").value.trim(),
                description: $("edit-description").value.trim(),
                price,
                stock,
                category: $("edit-category").value,
                featured: $("edit-featured").checked
            };

            if (!updatedProduct.name) {
                throw new Error("Le nom est obligatoire.");
            }

            if (newImage) {
                const extension = {
                    "image/jpeg": "jpg",
                    "image/png": "png",
                    "image/webp": "webp"
                }[newImage.type];

                uploadedPath =
                    currentUser.id + "/" +
                    crypto.randomUUID() + "." + extension;

                const { error: uploadError } = await supabaseClient.storage
                    .from("product-images")
                    .upload(uploadedPath, newImage, {
                        contentType: newImage.type,
                        upsert: false
                    });

                if (uploadError) throw uploadError;

                const { data: imageData } = supabaseClient.storage
                    .from("product-images")
                    .getPublicUrl(uploadedPath);

                updatedProduct.image_url = imageData.publicUrl;
            }

            const { data: updatedRows, error } = await supabaseClient
                .from("products")
                .update(updatedProduct)
                .eq("id", selectedProduct.id)
                .select("id");

            if (error) throw error;

            if (!updatedRows || updatedRows.length === 0) {
                throw new Error("Aucun produit modifié. Vérifie les droits Supabase.");
            }

            if (newImage) {
                const oldPath = getStoragePath(selectedProduct.image_url);

                if (oldPath) {
                    const { error: removeError } = await supabaseClient.storage
                        .from("product-images")
                        .remove([oldPath]);

                    if (removeError) {
                        console.warn("Ancienne photo non supprimée :", removeError);
                    }
                }
            }

            hideModal();
            showMessage("Produit modifié avec succès !");
            await loadProducts();

        } catch (error) {
            console.error(error);

            if (uploadedPath) {
                await supabaseClient.storage
                    .from("product-images")
                    .remove([uploadedPath]);
            }

            if (editMessage) {
                editMessage.textContent = "Erreur : " + error.message;
            }

        } finally {
            if (button) {
                button.disabled = false;
                button.textContent = "Enregistrer les modifications";
            }
        }
    }

    // ==========================================
    // SUPPRESSION
    // ==========================================

    async function deleteProduct(productId, button) {
        const product = currentProducts.find(
            item => String(item.id) === String(productId)
        );

        if (!product) return;

        if (!confirm(
            "Supprimer définitivement « " +
            product.name +
            " » ?\n\nCette action est irréversible."
        )) return;

        button.disabled = true;
        button.textContent = "Suppression...";

        try {
            if (!(await checkAdmin(currentUser))) {
                throw new Error("Accès administrateur refusé.");
            }

            const { data: deletedRows, error } = await supabaseClient
                .from("products")
                .delete()
                .eq("id", productId)
                .select("id");

            if (error) throw error;

            if (!deletedRows || deletedRows.length === 0) {
                throw new Error("Aucun produit supprimé. Vérifie les droits Supabase.");
            }

            const imagePath = getStoragePath(product.image_url);

            if (imagePath) {
                const { error: imageError } = await supabaseClient.storage
                    .from("product-images")
                    .remove([imagePath]);

                if (imageError) {
                    console.warn("Photo non supprimée :", imageError);
                    showMessage("Produit supprimé, mais la photo est toujours stockée.");
                } else {
                    showMessage("Produit et photo supprimés.");
                }
            } else {
                showMessage("Produit supprimé.");
            }

            await loadProducts();

        } catch (error) {
            console.error(error);
            showMessage("Erreur : " + error.message, true);

            button.disabled = false;
            button.textContent = "Supprimer";
        }
    }

    // ==========================================
    // DÉCONNEXION
    // ==========================================

    async function logout() {
        if (logoutButton) logoutButton.disabled = true;

        const { error } = await supabaseClient.auth.signOut();

        if (error) {
            alert("Erreur de déconnexion : " + error.message);
            if (logoutButton) logoutButton.disabled = false;
            return;
        }

        window.location.replace("admin.html");
    }

    // ==========================================
    // INITIALISATION
    // ==========================================

    async function initializeProducts() {
        list = $("products-list");
        count = $("products-count");
        message = $("products-message");

        modal = $("edit-modal");
        editForm = $("edit-form");
        closeModal = $("close-modal");

        logoutButton =
            $("dashboard-logout") || $("logout-button");

        if (!list) {
            console.error("products-list introuvable.");
            return;
        }

        // On vérifie bien la connexion Supabase.
        if (typeof supabaseClient === "undefined" || !supabaseClient) {
            list.textContent = "Connexion Supabase indisponible.";
            showMessage("Vérifie le chargement de supabase.js.", true);
            return;
        }

        if (closeModal) {
            closeModal.addEventListener("click", hideModal);
        }

        if (modal) {
            modal.addEventListener("click", event => {
                if (event.target === modal) hideModal();
            });
        }

        if (editForm) {
            editForm.addEventListener("submit", saveEdit);
        }

        if (logoutButton) {
            logoutButton.addEventListener("click", logout);
        }

        try {
            const { data, error } = await supabaseClient.auth.getSession();

            if (error || !data.session) {
                window.location.replace("admin.html");
                return;
            }

            currentUser = data.session.user;

            if (!(await checkAdmin(currentUser))) {
                await supabaseClient.auth.signOut();
                window.location.replace("admin.html");
                return;
            }

            await loadProducts();

        } catch (error) {
            console.error("Erreur initialisation :", error);
            list.textContent = "Impossible de charger les produits.";
            showMessage(error.message, true);
        }
    }

    document.addEventListener("DOMContentLoaded", initializeProducts);

})();