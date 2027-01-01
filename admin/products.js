
// ==========================================
// VESUBIA CARD STORE
// GESTION DES PRODUITS ET CARTES RARES
// ==========================================

(() => {
    "use strict";

    const $ = id => document.getElementById(id);

    let currentUser = null;
    let products = [];
    let rareCards = [];
    let selectedProduct = null;
    let selectedRareCard = null;

    let productsList;
    let productsCount;
    let productsMessage;

    let rareList;
    let rareCount;
    let rareMessage;

    let productModal;
    let productForm;
    let logoutButton;

    // ==========================================
    // OUTILS COMMUNS
    // ==========================================

    function setMessage(element, text, isError = false) {
        if (!element) return;

        element.textContent = text;
        element.style.color = isError ? "#ff7777" : "";
    }

    function formatPrice(value) {
        return Number(value || 0).toLocaleString("fr-FR", {
            style: "currency",
            currency: "EUR"
        });
    }

    function getStoragePath(url, bucket) {
        if (!url) return null;

        const marker = `/storage/v1/object/public/${bucket}/`;
        const index = url.indexOf(marker);

        if (index === -1) return null;

        const path = url.slice(index + marker.length).split("?")[0];

        try {
            return decodeURIComponent(path);
        } catch {
            return path;
        }
    }

    function getExtension(file) {
        if (file.type === "image/jpeg") return "jpg";
        if (file.type === "image/png") return "png";
        if (file.type === "image/webp") return "webp";
        return null;
    }

    function validateImage(file) {
        if (!file) return;

        if (!getExtension(file)) {
            throw new Error("Format accepté : JPG, PNG ou WEBP.");
        }

        if (file.size > 5 * 1024 * 1024) {
            throw new Error("La photo ne doit pas dépasser 5 Mo.");
        }
    }

    async function uploadImage(file, bucket) {
        validateImage(file);

        const path = currentUser.id + "/" +
            crypto.randomUUID() + "." + getExtension(file);

        const { error } = await supabaseClient.storage
            .from(bucket)
            .upload(path, file, {
                contentType: file.type,
                upsert: false
            });

        if (error) throw error;

        const { data } = supabaseClient.storage
            .from(bucket)
            .getPublicUrl(path);

        return {
            path,
            url: data.publicUrl
        };
    }

    async function removeImage(url, bucket) {
        const path = getStoragePath(url, bucket);
        if (!path) return;

        const { error } = await supabaseClient.storage
            .from(bucket)
            .remove([path]);

        if (error) {
            console.warn("Photo non supprimée du stockage :", error);
        }
    }

    async function checkAdmin() {
        const { data, error } = await supabaseClient
            .from("admin_users")
            .select("user_id")
            .eq("user_id", currentUser.id)
            .maybeSingle();

        if (error) throw error;
        if (!data) throw new Error("Accès administrateur refusé.");
    }

    // ==========================================
    // ONGLETS
    // ==========================================

    function showTab(tab) {
        const productsPanel = $("products-panel");
        const rarePanel = $("rare-panel");

        productsPanel.hidden = tab !== "products";
        rarePanel.hidden = tab !== "rare";

        $("tab-products").classList.toggle("active", tab === "products");
        $("tab-rare").classList.toggle("active", tab === "rare");
    }

    // ==========================================
    // PRODUITS CLASSIQUES
    // ==========================================

    async function loadProducts() {
        productsList.textContent = "Chargement des produits...";
        setMessage(productsMessage, "");

        const { data, error } = await supabaseClient
            .from("products")
            .select("*")
            .order("created_at", { ascending: false });

        if (error) {
            productsList.textContent = "Impossible de charger les produits.";
            setMessage(productsMessage, error.message, true);
            console.error(error);
            return;
        }

        products = data || [];

        productsCount.textContent =
            products.length + (products.length > 1
                ? " produits enregistrés"
                : " produit enregistré");

        productsList.replaceChildren();

        if (!products.length) {
            productsList.textContent = "Aucun produit enregistré.";
            return;
        }

        products.forEach(product => {
            productsList.appendChild(createProductCard(product));
        });
    }

    function createProductCard(product) {
        const card = document.createElement("article");
        card.className = "admin-product-card";

        if (product.image_url) {
            const img = document.createElement("img");
            img.src = product.image_url;
            img.alt = product.name || "Produit";
            img.loading = "lazy";
            img.onerror = () => img.remove();
            card.appendChild(img);
        }

        const details = document.createElement("div");
        details.className = "admin-product-details";

        const title = document.createElement("h3");
        title.textContent = product.name || "Produit sans nom";

        const description = document.createElement("p");
        description.textContent = product.description || "";

        const category = document.createElement("p");
        category.textContent = "Catégorie : " + (product.category || "Non définie");

        const price = document.createElement("p");
        price.textContent = formatPrice(product.price);

        const stock = document.createElement("p");
        stock.textContent = "Stock : " + (product.stock ?? 0);

        const actions = document.createElement("div");
        actions.className = "admin-product-actions";

        const edit = document.createElement("button");
        edit.type = "button";
        edit.textContent = "Modifier";
        edit.addEventListener("click", () => openProductEdit(product));

        const remove = document.createElement("button");
        remove.type = "button";
        remove.textContent = "Supprimer";
        remove.addEventListener("click", () => deleteProduct(product, remove));

        actions.append(edit, remove);
        details.append(title, description, category, price, stock, actions);
        card.appendChild(details);

        return card;
    }

    function openProductEdit(product) {
        selectedProduct = product;

        $("edit-name").value = product.name || "";
        $("edit-description").value = product.description || "";
        $("edit-price").value = product.price ?? 0;
        $("edit-stock").value = product.stock ?? 0;
        $("edit-category").value = product.category || "cartes";
        $("edit-featured").checked = Boolean(product.featured);
        $("edit-image").value = "";
        $("edit-message").textContent = "";

        productModal.hidden = false;
    }

    function closeProductEdit() {
        productModal.hidden = true;
        productForm.reset();
        selectedProduct = null;
    }

    async function saveProductEdit(event) {
        event.preventDefault();

        if (!selectedProduct) return;

        const button = $("save-edit-button");
        const errorMessage = $("edit-message");
        let uploaded = null;

        button.disabled = true;
        button.textContent = "Enregistrement...";

        try {
            await checkAdmin();

            const price = Number($("edit-price").value);
            const stock = Number($("edit-stock").value);

            if (!Number.isFinite(price) || price < 0) {
                throw new Error("Prix invalide.");
            }

            if (!Number.isInteger(stock) || stock < 0) {
                throw new Error("Stock invalide.");
            }

            const payload = {
                name: $("edit-name").value.trim(),
                description: $("edit-description").value.trim(),
                price,
                stock,
                category: $("edit-category").value,
                featured: $("edit-featured").checked
            };

            if (!payload.name) {
                throw new Error("Le nom est obligatoire.");
            }

            const image = $("edit-image").files[0];

            if (image) {
                uploaded = await uploadImage(image, "product-images");
                payload.image_url = uploaded.url;
            }

            const { data, error } = await supabaseClient
                .from("products")
                .update(payload)
                .eq("id", selectedProduct.id)
                .select("id");

            if (error) throw error;

            if (!data || !data.length) {
                throw new Error("Modification refusée par Supabase (droits RLS).");
            }

            if (image) {
                await removeImage(selectedProduct.image_url, "product-images");
            }

            closeProductEdit();
            setMessage(productsMessage, "Produit modifié avec succès.");
            await loadProducts();

        } catch (error) {
            console.error(error);

            if (uploaded) {
                await supabaseClient.storage
                    .from("product-images")
                    .remove([uploaded.path]);
            }

            setMessage(errorMessage, "Erreur : " + error.message, true);

        } finally {
            button.disabled = false;
            button.textContent = "Enregistrer les modifications";
        }
    }

    async function deleteProduct(product, button) {
        if (!confirm(
            "Supprimer définitivement « " + product.name +
            " » ? Cette action est irréversible."
        )) return;

        button.disabled = true;

        try {
            await checkAdmin();

            const { data, error } = await supabaseClient
                .from("products")
                .delete()
                .eq("id", product.id)
                .select("id");

            if (error) throw error;

            if (!data || !data.length) {
                throw new Error("Suppression refusée par Supabase (droits RLS).");
            }

            await removeImage(product.image_url, "product-images");

            setMessage(productsMessage, "Produit supprimé.");
            await loadProducts();

        } catch (error) {
            console.error(error);
            setMessage(productsMessage, error.message, true);
            button.disabled = false;
        }
    }

    // ==========================================
    // CARTES RARES
    // ==========================================

    async function loadRareCards() {
        rareList.textContent = "Chargement des cartes rares...";
        setMessage(rareMessage, "");

        const { data, error } = await supabaseClient
            .from("rare_cards")
            .select("*")
            .order("id", { ascending: false });

        if (error) {
            rareList.textContent = "Impossible de charger les cartes rares.";
            setMessage(rareMessage, error.message, true);
            console.error(error);
            return;
        }

        rareCards = data || [];

        rareCount.textContent =
            rareCards.length + (rareCards.length > 1
                ? " cartes rares enregistrées"
                : " carte rare enregistrée");

        rareList.replaceChildren();

        if (!rareCards.length) {
            rareList.textContent = "Aucune carte rare enregistrée.";
            return;
        }

        rareCards.forEach(card => {
            rareList.appendChild(createRareCard(card));
        });
    }

    function createRareCard(card) {
        const article = document.createElement("article");
        article.className = "rare-admin-card";

        if (card.image_url) {
            const img = document.createElement("img");
            img.src = card.image_url;
            img.alt = card.name || "Carte rare";
            img.loading = "lazy";
            img.onerror = () => img.remove();
            article.appendChild(img);
        }

        const title = document.createElement("h3");
        title.textContent = card.name || "Carte sans nom";

        const set = document.createElement("p");
        set.textContent = card.card_set || "Extension non précisée";

        const price = document.createElement("p");
        price.textContent = formatPrice(card.price);

        const stock = document.createElement("p");
        stock.textContent = "Stock : " + (card.stock ?? 0);

        const condition = document.createElement("p");
        condition.textContent = "État : " + (card.condition || "Non précisé");

        const visibility = document.createElement("p");
        visibility.textContent = card.available === false
            ? "Masquée de la boutique"
            : "Visible dans la boutique";

        const actions = document.createElement("div");
        actions.className = "management-card-actions";

        const edit = document.createElement("button");
        edit.type = "button";
        edit.className = "management-edit";
        edit.textContent = "Modifier";
        edit.addEventListener("click", () => openRareEdit(card));

        const hide = document.createElement("button");
        hide.type = "button";
        hide.className = "management-hide";
        hide.textContent = card.available === false
            ? "Remettre en boutique"
            : "Masquer";

        hide.addEventListener("click", () => toggleRareVisibility(card));

        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "management-delete";
        remove.textContent = "Supprimer";
        remove.addEventListener("click", () => deleteRareCard(card, remove));

        actions.append(edit, hide, remove);
        article.append(title, set, price, stock, condition, visibility, actions);

        return article;
    }

    function openRareEdit(card) {
        selectedRareCard = card;

        const form = $("rare-edit-form");

        const fields = [
            "name", "card_set", "card_number", "language",
            "rarity", "tier", "grader", "grade",
            "certification", "condition", "price",
            "stock", "description"
        ];

        fields.forEach(key => {
            const field = form.elements.namedItem(key);
            if (field) field.value = card[key] ?? "";
        });

        form.elements.namedItem("available").checked =
            card.available !== false;

        form.elements.namedItem("image").value = "";

        $("rare-edit-message").textContent = "";
        $("rare-edit-modal").classList.add("open");
    }

    function closeRareEdit() {
        $("rare-edit-modal").classList.remove("open");
        $("rare-edit-form").reset();
        selectedRareCard = null;
    }

    async function saveRareEdit(event) {
        event.preventDefault();

        if (!selectedRareCard) return;

        const form = $("rare-edit-form");
        const button = $("rare-save-button");
        const errorMessage = $("rare-edit-message");

        const fields = form.elements;
        const image = fields.namedItem("image").files[0];

        let uploaded = null;

        button.disabled = true;
        button.textContent = "Enregistrement...";

        try {
            await checkAdmin();

            const price = Number(fields.namedItem("price").value);
            const stock = Number(fields.namedItem("stock").value);

            if (!Number.isFinite(price) || price < 0) {
                throw new Error("Prix invalide.");
            }

            if (!Number.isInteger(stock) || stock < 0) {
                throw new Error("Stock invalide.");
            }

            const payload = {
                name: fields.namedItem("name").value.trim(),
                card_set: fields.namedItem("card_set").value.trim() || null,
                card_number: fields.namedItem("card_number").value.trim() || null,
                language: fields.namedItem("language").value.trim() || null,
                rarity: fields.namedItem("rarity").value.trim() || null,
                tier: fields.namedItem("tier").value.trim() || null,
                grader: fields.namedItem("grader").value.trim() || null,
                grade: fields.namedItem("grade").value.trim() || null,
                certification: fields.namedItem("certification").value.trim() || null,
                condition: fields.namedItem("condition").value,
                price,
                stock,
                description: fields.namedItem("description").value.trim() || null,
                available: fields.namedItem("available").checked
            };

            if (!payload.name) {
                throw new Error("Le nom de la carte est obligatoire.");
            }

            if (image) {
                uploaded = await uploadImage(image, "rare-card-images");
                payload.image_url = uploaded.url;
            }

            const { data, error } = await supabaseClient
                .from("rare_cards")
                .update(payload)
                .eq("id", selectedRareCard.id)
                .select("id");

            if (error) throw error;

            if (!data || !data.length) {
                throw new Error("Modification refusée par Supabase (droits RLS).");
            }

            if (image) {
                await removeImage(selectedRareCard.image_url, "rare-card-images");
            }

            closeRareEdit();
            setMessage(rareMessage, "Carte rare modifiée avec succès.");
            await loadRareCards();

        } catch (error) {
            console.error(error);

            if (uploaded) {
                await supabaseClient.storage
                    .from("rare-card-images")
                    .remove([uploaded.path]);
            }

            setMessage(errorMessage, "Erreur : " + error.message, true);

        } finally {
            button.disabled = false;
            button.textContent = "Enregistrer les modifications";
        }
    }

    async function toggleRareVisibility(card) {
        const next = card.available === false;

        if (!confirm(
            next
                ? "Remettre cette carte dans la boutique ?"
                : "Masquer cette carte de la boutique ?"
        )) return;

        try {
            await checkAdmin();

            const { error } = await supabaseClient
                .from("rare_cards")
                .update({ available: next })
                .eq("id", card.id);

            if (error) throw error;

            setMessage(
                rareMessage,
                next ? "Carte remise en boutique." : "Carte masquée."
            );

            await loadRareCards();

        } catch (error) {
            setMessage(rareMessage, error.message, true);
        }
    }

    async function deleteRareCard(card, button) {
        if (!confirm(
            "Supprimer définitivement « " + card.name +
            " » ?\n\nCette action est irréversible."
        )) return;

        button.disabled = true;

        try {
            await checkAdmin();

            const { data, error } = await supabaseClient
                .from("rare_cards")
                .delete()
                .eq("id", card.id)
                .select("id");

            if (error) throw error;

            if (!data || !data.length) {
                throw new Error("Suppression refusée par Supabase (droits RLS).");
            }

            await removeImage(card.image_url, "rare-card-images");

            setMessage(rareMessage, "Carte rare supprimée.");
            await loadRareCards();

        } catch (error) {
            console.error(error);
            setMessage(rareMessage, error.message, true);
            button.disabled = false;
        }
    }

    // ==========================================
    // DÉCONNEXION
    // ==========================================

    async function logout() {
        logoutButton.disabled = true;

        const { error } = await supabaseClient.auth.signOut();

        if (error) {
            alert("Erreur de déconnexion : " + error.message);
            logoutButton.disabled = false;
            return;
        }

        window.location.replace("admin.html");
    }

    // ==========================================
    // INITIALISATION
    // ==========================================

    async function initialize() {
        productsList = $("products-list");
        productsCount = $("products-count");
        productsMessage = $("products-message");

        rareList = $("rare-list");
        rareCount = $("rare-count");
        rareMessage = $("rare-message");

        productModal = $("edit-modal");
        productForm = $("edit-form");
        logoutButton = $("dashboard-logout");

        if (typeof supabaseClient === "undefined" || !supabaseClient) {
            productsList.textContent = "Connexion Supabase indisponible.";
            rareList.textContent = "Connexion Supabase indisponible.";
            return;
        }

        try {
            const { data, error } = await supabaseClient.auth.getSession();

            if (error || !data.session) {
                window.location.replace("admin.html");
                return;
            }

            currentUser = data.session.user;
            await checkAdmin();

            $("tab-products").addEventListener("click", () => showTab("products"));
            $("tab-rare").addEventListener("click", () => showTab("rare"));

            $("close-modal").addEventListener("click", closeProductEdit);

            // Bouton Annuler du formulaire produit
            const cancelProductButton = $("close-modal-cancel");

            if (cancelProductButton) {
                cancelProductButton.addEventListener("click", closeProductEdit);
            }

            productModal.addEventListener("click", event => {
                if (event.target === productModal) {
                    closeProductEdit();
                }
            });

            productForm.addEventListener("submit", saveProductEdit);

            $("rare-edit-form").addEventListener("submit", saveRareEdit);
            $("rare-cancel-button").addEventListener("click", closeRareEdit);

            $("rare-edit-modal").addEventListener("click", event => {
                if (event.target.id === "rare-edit-modal") {
                    closeRareEdit();
                }
            });

            logoutButton.addEventListener("click", logout);

            await Promise.all([
                loadProducts(),
                loadRareCards()
            ]);

        } catch (error) {
            console.error("Erreur initialisation :", error);
            setMessage(productsMessage, error.message, true);
            setMessage(rareMessage, error.message, true);
        }
    }

    document.addEventListener("DOMContentLoaded", initialize);

})();
