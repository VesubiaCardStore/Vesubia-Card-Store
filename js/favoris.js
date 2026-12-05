document.addEventListener("DOMContentLoaded", async () => {
    const KEY = "vesubia_favorites";
    const container = document.getElementById("favorite-products");
    const totalElement = document.getElementById("favorites-total");

    if (!container) return;

    function getIds() {
        try {
            return new Set(
                JSON.parse(localStorage.getItem(KEY) || "[]").map(String)
            );
        } catch {
            return new Set();
        }
    }

    function formatPrice(price) {
        const value = Number(price);

        return Number.isFinite(value)
            ? value.toLocaleString("fr-FR", {
                style: "currency",
                currency: "EUR"
            })
            : "Prix sur demande";
    }

    function render(products) {
        const ids = getIds();
        const favorites = products.filter(product =>
            ids.has(String(product.id))
        );

        container.replaceChildren();

        if (!favorites.length) {
            const empty = document.createElement("p");
            empty.className = "products-empty";
            empty.textContent = "Vous n'avez pas encore ajouté de favoris.";
            container.appendChild(empty);

            if (totalElement) totalElement.textContent = "0,00 €";
            return;
        }

        let total = 0;

        favorites.forEach(product => {
            const article = document.createElement("article");
            article.className = "product-card";

            const imageWrapper = document.createElement("div");
            imageWrapper.className = "product-image";

            const image = document.createElement("img");
            image.src = product.image_url || "";
            image.alt = product.name || "Produit Vesubia Card Store";
            image.loading = "lazy";
            imageWrapper.appendChild(image);

            const remove = document.createElement("button");
            remove.type = "button";
            remove.className = "wishlist-button is-favorite";
            remove.setAttribute("aria-label", "Retirer des favoris");
            remove.innerHTML = '<i class="fa-solid fa-heart"></i>';

            remove.addEventListener("click", () => {
                const next = getIds();
                next.delete(String(product.id));
                localStorage.setItem(KEY, JSON.stringify([...next]));
                render(products);
            });

            imageWrapper.appendChild(remove);

            const info = document.createElement("div");
            info.className = "product-info";

            const title = document.createElement("h2");
            title.textContent = product.name || "Produit";

            const bottom = document.createElement("div");
            bottom.className = "product-bottom";

            const price = document.createElement("span");
            price.className = "product-price";
            price.textContent = formatPrice(product.price);

            const link = document.createElement("a");
            link.href = `produit.html?id=${encodeURIComponent(product.id)}`;
            link.className = "product-button";
            link.textContent = "Découvrir";

            bottom.append(price, link);
            info.append(title, bottom);
            article.append(imageWrapper, info);
            container.appendChild(article);

            const numericPrice = Number(product.price);
            if (Number.isFinite(numericPrice)) total += numericPrice;
        });

        if (totalElement) totalElement.textContent = formatPrice(total);
    }

    container.textContent = "Chargement de vos favoris...";

    if (typeof supabaseClient === "undefined") {
        container.textContent = "Connexion à la boutique impossible.";
        return;
    }

    const { data, error } = await supabaseClient
        .from("products")
        .select("*")
        .order("created_at", { ascending: false });

    if (error) {
        console.error("Erreur chargement favoris :", error);
        container.textContent = "Impossible de charger vos favoris.";
        return;
    }

    render(data || []);

    document.addEventListener("vesubia:favorites-updated", () => {
        render(data || []);
    });
});