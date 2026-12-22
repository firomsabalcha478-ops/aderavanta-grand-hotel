// =============================================
// ADERAVANTA GRAND HOTEL
// COMPLETE JAVASCRIPT FILE
// =============================================


// =============================================
// 1. MOBILE NAVIGATION MENU
// =============================================

const menuToggle = document.getElementById("menuToggle");
const navLinks = document.getElementById("navlinks");

if (menuToggle && navLinks) {
    function setNavigationOpen(isOpen) {
        navLinks.classList.toggle("open", isOpen);
        menuToggle.setAttribute("aria-expanded", String(isOpen));
        menuToggle.setAttribute("aria-label", isOpen ? "Close navigation menu" : "Open navigation menu");
        menuToggle.textContent = isOpen ? "×" : "☰";
    }

    menuToggle.addEventListener("click", function () {
        setNavigationOpen(!navLinks.classList.contains("open"));
    });

    navLinks.querySelectorAll("a").forEach(function (link) {
        link.addEventListener("click", function () {
            setNavigationOpen(false);
        });
    });

    document.addEventListener("click", function (event) {
        if (navLinks.classList.contains("open") &&
            !navLinks.contains(event.target) &&
            !menuToggle.contains(event.target)) {
            setNavigationOpen(false);
        }
    });

    document.addEventListener("keydown", function (event) {
        if (event.key === "Escape" && navLinks.classList.contains("open")) {
            setNavigationOpen(false);
            menuToggle.focus();
        }
    });
}

// =============================================
// 2. SCROLL PROGRESS, ACTIVE NAVIGATION & REVEALS
// =============================================

const scrollProgress = document.getElementById("scrollProgress");
const backToTop = document.getElementById("backToTop");
const header = document.querySelector(".header");
const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const isAfaanOromo = function () {
    return document.documentElement.lang === "om";
};

async function readApiResponse(response) {
    const contentType = response.headers.get("content-type") || "";
    if (!contentType.toLowerCase().includes("application/json")) {
        throw new Error(response.ok
            ? "The server returned an unexpected response."
            : `Request failed (${response.status}); the server did not return JSON.`);
    }

    try {
        return await response.json();
    } catch (error) {
        throw new Error("The server returned invalid JSON. Please try again.");
    }
}

document.querySelectorAll("img:not(.hero-image):not(#galleryViewerImage)").forEach(function (image) {
    if (!image.hasAttribute("loading")) {
        image.loading = "lazy";
    }
    image.decoding = "async";
});
const navTargets = navLinks
    ? Array.from(navLinks.querySelectorAll('a[href^="#"]'))
        .map(function (link) {
            return {
                link: link,
                section: document.getElementById(link.getAttribute("href").slice(1))
            };
        })
        .filter(function (item) {
            return item.section;
        })
    : [];

let revealObserver = null;
const revealSelector = [
    ".section-heading",
    ".about-image img",
    ".about-content",
    ".floor-card",
    ".room-card",
    ".booking-info",
    ".booking-form",
    ".booking-status-check",
    ".pool-content",
    ".pool-image img",
    ".dining-image img",
    ".dining-content",
    ".food-card",
    ".facility-card",
    ".gallery-grid img",
    ".contact-card",
    ".map-container",
    ".review-card"
].join(", ");

function observeRevealTargets(root) {
    const targets = root.querySelectorAll(revealSelector);
    const staggerGroups = new Map();

    targets.forEach(function (element) {
        if (element.dataset.revealObserved) {
            return;
        }

        element.dataset.revealObserved = "true";
        element.classList.add("scroll-reveal");

        if (element.matches("img")) {
            element.classList.add("reveal-image");
        }

        const group = element.parentElement;
        const groupIndex = staggerGroups.get(group) || 0;
        staggerGroups.set(group, groupIndex + 1);
        element.style.setProperty("--reveal-delay", `${Math.min(groupIndex * 75, 300)}ms`);
        if (revealObserver) {
            revealObserver.observe(element);
        } else {
            element.classList.add("is-visible");
        }
    });
}

if (!prefersReducedMotion && "IntersectionObserver" in window) {
    document.body.classList.add("scroll-effects-ready");
    revealObserver = new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
            if (entry.isIntersecting) {
                entry.target.classList.add("is-visible");
                revealObserver.unobserve(entry.target);
            }
        });
    }, {
        threshold: 0.01,
        rootMargin: "120px 0px 120px 0px"
    });
}

observeRevealTargets(document);

let scrollUpdatePending = false;

function updateScrollUI() {
    const scrollableHeight = document.documentElement.scrollHeight - window.innerHeight;
    const scrollPercent = scrollableHeight > 0
        ? Math.min(100, Math.max(0, (window.scrollY / scrollableHeight) * 100))
        : 0;

    if (scrollProgress) {
        scrollProgress.style.width = `${scrollPercent}%`;
    }

    if (header) {
        header.classList.toggle("is-scrolled", window.scrollY > 8);
    }

    if (backToTop) {
        backToTop.classList.toggle("is-visible", window.scrollY > 500);
    }

    const activeTarget = navTargets
        .filter(function (item) {
            return item.section.getBoundingClientRect().top <= (header ? header.offsetHeight + 60 : 100);
        })
        .sort(function (first, second) {
            return first.section.getBoundingClientRect().top - second.section.getBoundingClientRect().top;
        })
        .pop();

    navTargets.forEach(function (item) {
        if (item === activeTarget) {
            item.link.setAttribute("aria-current", "location");
        } else {
            item.link.removeAttribute("aria-current");
        }
    });

    scrollUpdatePending = false;
}

window.addEventListener("scroll", function () {
    if (!scrollUpdatePending) {
        scrollUpdatePending = true;
        window.requestAnimationFrame(updateScrollUI);
    }
}, { passive: true });

window.addEventListener("resize", function () {
    if (window.innerWidth > 1200 && navLinks && menuToggle && navLinks.classList.contains("open")) {
        navLinks.classList.remove("open");
        menuToggle.setAttribute("aria-expanded", "false");
        menuToggle.setAttribute("aria-label", "Open navigation menu");
        menuToggle.textContent = "☰";
    }
    updateScrollUI();
});
updateScrollUI();

if (backToTop) {
    backToTop.addEventListener("click", function () {
        window.scrollTo({
            top: 0,
            behavior: prefersReducedMotion ? "auto" : "smooth"
        });
    });
}

// =============================================
// 3. ROOM SEARCH AND FILTERS
// =============================================

const roomSearch = document.getElementById("roomSearch");
const roomResults = document.getElementById("roomResults");
const roomCards = Array.from(document.querySelectorAll(".room-card"));
const roomFilterButtons = Array.from(document.querySelectorAll(".room-filter[data-filter]"));

if (roomSearch && roomResults && roomCards.length && roomFilterButtons.length) {
    let activeRoomFilter = "all";

    function updateRoomResults() {
        const searchTerm = roomSearch.value.trim().toLocaleLowerCase();
        let visibleCount = 0;

        roomCards.forEach(function (card) {
            const matchesCategory = activeRoomFilter === "all" ||
                card.dataset.roomCategory === activeRoomFilter;
            const matchesSearch = card.textContent.toLocaleLowerCase().includes(searchTerm);
            const isVisible = matchesCategory && matchesSearch;

            card.hidden = !isVisible;
            if (isVisible) {
                visibleCount += 1;
            }
        });

        roomResults.textContent = visibleCount === 0
            ? "No rooms match those filters. Try another search or choose All rooms."
            : `Showing ${visibleCount} ${visibleCount === 1 ? "room option" : "room options"}.`;
    }

    roomFilterButtons.forEach(function (button) {
        button.addEventListener("click", function () {
            activeRoomFilter = button.dataset.filter;

            roomFilterButtons.forEach(function (filterButton) {
                const isActive = filterButton === button;
                filterButton.classList.toggle("is-active", isActive);
                filterButton.setAttribute("aria-pressed", String(isActive));
            });

            updateRoomResults();
        });
    });

    roomSearch.addEventListener("input", updateRoomResults);
    updateRoomResults();
}

// =============================================
// 4. ROOM INVENTORY AND RESTAURANT MENU
// =============================================

const roomAvailabilityLabels = document.querySelectorAll("[data-room-availability]");
const bookingRates = new Map();
const demoRoomTypes = new Set();
const demoDataNotice = document.getElementById("demoDataNotice");

function showDemoDataNotice() {
    if (demoDataNotice) {
        demoDataNotice.hidden = false;
    }
}

if (roomAvailabilityLabels.length) {
    fetch("/api/booking-rooms")
        .then(function (response) {
            if (!response.ok) {
                throw new Error(`Room booking information request failed (${response.status}).`);
            }
            return readApiResponse(response);
        })
        .then(function (rooms) {
            if (!Array.isArray(rooms)) {
                throw new Error("Room booking information response was invalid.");
            }

            rooms.forEach(function (room) {
                if (typeof room.roomType !== "string" ||
                    !Number.isSafeInteger(room.nightlyRate) ||
                    !Number.isSafeInteger(room.capacity)) {
                    throw new Error("Room booking information contains an invalid room.");
                }
                bookingRates.set(room.roomType, room.nightlyRate);
                if (room.isDemoData === true) {
                    demoRoomTypes.add(room.roomType);
                    showDemoDataNotice();
                }
            });

            document.querySelectorAll("[data-room-rate]").forEach(function (label) {
                const rate = bookingRates.get(label.dataset.roomRate);
                label.textContent = Number.isSafeInteger(rate)
                    ? `${new Intl.NumberFormat("en").format(rate)} ETB / night${demoRoomTypes.has(label.dataset.roomRate) ? " · DEMO ONLY" : ""}`
                    : "Call us for rates";
            });
            const bookingRoomSelect = document.getElementById("room");
            if (bookingRoomSelect) {
                bookingRoomSelect.dispatchEvent(new Event("change", { bubbles: true }));
            }

            roomAvailabilityLabels.forEach(function (label) {
                label.textContent = "Choose dates in the booking form to check availability.";
            });
        })
        .catch(function (error) {
            console.error("Unable to load room booking information:", error);
            roomAvailabilityLabels.forEach(function (label) {
                label.textContent = "Room availability could not be loaded.";
            });
            document.querySelectorAll("[data-room-rate]").forEach(function (label) {
                label.textContent = "Rates are temporarily unavailable.";
            });
        });
}

const foodMenuContainer = document.getElementById("foodMenu");

if (foodMenuContainer) {
    const menuFilterContainer = document.getElementById("menuCategoryFilters");
    const menuSearch = document.getElementById("foodMenuSearch");
    const demoPricingNotice = document.getElementById("menuDemoPricingNotice");
    let menuFilters = Array.from(document.querySelectorAll(".food-filter[data-menu-filter]"));
    const cartItemsContainer = document.getElementById("orderItems");
    const cartCount = document.getElementById("cartCount");
    const orderTotal = document.getElementById("orderTotal");
    const foodOrderForm = document.getElementById("foodOrderForm");
    const foodOrderNotice = document.getElementById("foodOrderNotice");
    const serviceTypeSelect = document.getElementById("foodServiceType");
    const roomNumberInput = document.getElementById("foodRoomNumber");
    const roomNumberGroup = document.getElementById("roomNumberGroup");
    const tableNumberInput = document.getElementById("foodTableNumber");
    const tableNumberGroup = document.getElementById("tableNumberGroup");
    const submitFoodOrder = document.getElementById("submitFoodOrder");
    const foodCart = new Map();
    let activeMenuFilter = "All";
    let menuSearchTerm = "";

    function formatEtb(amount) {
        return `${new Intl.NumberFormat("en", {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2
        }).format(amount)} ETB`;
    }

    function setOrderNotice(message, isError) {
        if (!foodOrderNotice) {
            return;
        }

        foodOrderNotice.textContent = message;
        foodOrderNotice.classList.toggle("is-error", Boolean(isError));
        foodOrderNotice.classList.toggle("is-success", Boolean(message) && !isError);
    }

    function renderFoodCart() {
        if (!cartItemsContainer || !cartCount || !orderTotal || !submitFoodOrder) {
            return;
        }

        cartItemsContainer.replaceChildren();
        let quantityTotal = 0;
        let priceTotalCents = 0;

        foodCart.forEach(function (entry, foodId) {
            const row = document.createElement("div");
            row.className = "order-item";

            const itemDetails = document.createElement("div");
            itemDetails.className = "order-item-details";
            const name = document.createElement("h4");
            name.textContent = entry.food.name;
            const price = document.createElement("p");
            const unitPriceCents = Math.round(entry.food.price * 100);
            price.textContent = `${formatEtb(unitPriceCents / 100)} each · ${formatEtb(unitPriceCents * entry.quantity / 100)} total`;
            itemDetails.append(name, price);

            const controls = document.createElement("div");
            controls.className = "order-item-controls";

            const decrement = document.createElement("button");
            decrement.type = "button";
            decrement.className = "quantity-button";
            decrement.textContent = "−";
            decrement.setAttribute("aria-label", `Decrease ${entry.food.name} quantity`);
            decrement.dataset.cartAction = "decrease";
            decrement.dataset.foodId = String(foodId);

            const quantity = document.createElement("span");
            quantity.className = "cart-quantity";
            quantity.textContent = String(entry.quantity);
            quantity.setAttribute("aria-label", `Quantity ${entry.quantity}`);

            const increment = document.createElement("button");
            increment.type = "button";
            increment.className = "quantity-button";
            increment.textContent = "+";
            increment.setAttribute("aria-label", `Increase ${entry.food.name} quantity`);
            increment.dataset.cartAction = "increase";
            increment.dataset.foodId = String(foodId);
            increment.disabled = entry.quantity >= 20;

            const remove = document.createElement("button");
            remove.type = "button";
            remove.className = "remove-order-item";
            remove.textContent = "Remove";
            remove.setAttribute("aria-label", `Remove ${entry.food.name} from your order`);
            remove.dataset.cartAction = "remove";
            remove.dataset.foodId = String(foodId);

            controls.append(decrement, quantity, increment, remove);
            row.append(itemDetails, controls);
            cartItemsContainer.appendChild(row);

            quantityTotal += entry.quantity;
            priceTotalCents += unitPriceCents * entry.quantity;
        });

        if (foodCart.size === 0) {
            const emptyMessage = document.createElement("p");
            emptyMessage.className = "cart-empty";
            emptyMessage.textContent = "Your order is empty. Add a food or drink to get started.";
            cartItemsContainer.appendChild(emptyMessage);
        }

        cartCount.textContent = String(quantityTotal);
        cartCount.setAttribute("aria-label", `${quantityTotal} ${quantityTotal === 1 ? "item" : "items"}`);
        orderTotal.textContent = formatEtb(priceTotalCents / 100);
        submitFoodOrder.disabled = foodCart.size === 0;
    }

    function normalizeCategories(item) {
        const categories = Array.isArray(item.categories) ? item.categories : [item.category];
        const normalized = new Set();
        categories.forEach(function (category) {
            if (typeof category !== "string") return;
            const trimmed = category.trim();
            if (!trimmed) return;
            if (trimmed === "Lunch" || trimmed === "Dinner") {
                normalized.add("Lunch & Dinner");
            } else if (trimmed === "Drinks and Juices") {
                const name = item.name.toLocaleLowerCase();
                normalized.add(/coffee|tea|chocolate|macchiato|milk/.test(name)
                    ? "Hot Drinks"
                    : /juice|fruit|smoothie|lemonade/.test(name)
                        ? "Fresh Juices"
                        : "Cold Drinks");
            } else {
                normalized.add(trimmed);
            }
        });
        return Array.from(normalized);
    }

    function renderMenuFilters(categories) {
        if (!menuFilterContainer) return;
        menuFilterContainer.replaceChildren();
        const availableCategories = ["All", ...new Set(categories.filter(category =>
            typeof category === "string" && category.trim()
        ))];
        if (!availableCategories.includes(activeMenuFilter)) activeMenuFilter = "All";
        availableCategories.forEach(function (category) {
            const button = document.createElement("button");
            button.className = `food-filter${category === activeMenuFilter ? " is-active" : ""}`;
            button.type = "button";
            button.dataset.menuFilter = category;
            button.setAttribute("aria-pressed", String(category === activeMenuFilter));
            button.textContent = category;
            menuFilterContainer.appendChild(button);
        });
        menuFilters = Array.from(menuFilterContainer.querySelectorAll("[data-menu-filter]"));
    }

    function renderMenuCards(items, categories) {
        foodMenuContainer.replaceChildren();
        renderMenuFilters(categories);
        items.forEach(function (item) {
            const categories = normalizeCategories(item);
            const card = document.createElement("article");
            card.className = "food-card";
            card.dataset.categories = JSON.stringify(categories);
            card.foodItem = item;

            const imageFrame = document.createElement("div");
            imageFrame.className = "food-card-image";
            const categoryLabel = document.createElement("span");
            categoryLabel.className = "food-category-label";
            categoryLabel.textContent = item.category;
            if (item.image) {
                const image = document.createElement("img");
                image.src = item.image;
                image.alt = item.name;
                image.loading = "lazy";
                image.decoding = "async";
                image.addEventListener("error", function () {
                    image.remove();
                    imageFrame.classList.add("is-placeholder");
                });
                imageFrame.append(image, categoryLabel);
            } else {
                imageFrame.classList.add("is-placeholder");
                imageFrame.appendChild(categoryLabel);
            }

            const content = document.createElement("div");
            content.className = "food-card-content";
            const title = document.createElement("h3");
            title.textContent = item.name;
            const description = document.createElement("p");
            description.textContent = item.description;
            const price = document.createElement("strong");
            price.className = "food-card-price";
            price.textContent = formatEtb(item.price);

            const actions = document.createElement("div");
            actions.className = "food-card-actions";
            const quantityLabel = document.createElement("label");
            quantityLabel.className = "food-quantity-label";
            quantityLabel.textContent = "Qty";
            const quantitySelect = document.createElement("select");
            quantitySelect.className = "food-quantity-select";
            quantitySelect.setAttribute("aria-label", `Quantity for ${item.name}`);
            for (let quantity = 1; quantity <= 10; quantity += 1) {
                const option = document.createElement("option");
                option.value = String(quantity);
                option.textContent = String(quantity);
                quantitySelect.appendChild(option);
            }
            quantityLabel.appendChild(quantitySelect);

            const addButton = document.createElement("button");
            addButton.type = "button";
            addButton.className = "btn btn-primary add-to-order";
            addButton.textContent = "Add to Order";
            addButton.dataset.addFoodId = String(item.id);
            actions.append(quantityLabel, addButton);
            content.append(title, description, price, actions);
            card.append(imageFrame, content);
            foodMenuContainer.appendChild(card);
        });
        observeRevealTargets(foodMenuContainer);
        updateMenuFilter();
    }

    function updateMenuFilter() {
        const cards = Array.from(foodMenuContainer.querySelectorAll(".food-card"));
        let visibleCount = 0;

        cards.forEach(function (card) {
            let categories = [];
            try {
                categories = JSON.parse(card.dataset.categories);
            } catch (error) {
                console.error("Unable to read food categories:", error);
            }
            const isVisible = activeMenuFilter === "All" ||
                categories.includes(activeMenuFilter);
            const searchText = `${card.foodItem.name} ${card.foodItem.description} ${card.foodItem.category}`.toLocaleLowerCase();
            const matchesSearch = !menuSearchTerm || searchText.includes(menuSearchTerm);
            card.hidden = !isVisible || !matchesSearch;
            if (isVisible && matchesSearch) {
                visibleCount += 1;
            }
        });

        const existingMessage = foodMenuContainer.querySelector(".food-empty");
        if (visibleCount === 0 && !existingMessage) {
            const message = document.createElement("p");
            message.className = "food-empty";
            message.textContent = "There are no dining items in this category yet.";
            foodMenuContainer.appendChild(message);
        } else if (visibleCount > 0 && existingMessage) {
            existingMessage.remove();
        }
    }

    if (menuFilterContainer) {
        menuFilterContainer.addEventListener("click", function (event) {
            const button = event.target.closest("[data-menu-filter]");
            if (!button) return;
            activeMenuFilter = button.dataset.menuFilter;
            menuFilters.forEach(function (filterButton) {
                const isActive = filterButton === button;
                filterButton.classList.toggle("is-active", isActive);
                filterButton.setAttribute("aria-pressed", String(isActive));
            });
            updateMenuFilter();
        });
    }

    if (menuSearch) {
        menuSearch.addEventListener("input", function () {
            menuSearchTerm = menuSearch.value.trim().toLocaleLowerCase();
            updateMenuFilter();
        });
    }

    function addItemToOrder(event) {
        const button = event.target.closest("[data-add-food-id]");
        if (!button) {
            return;
        }

        const foodId = Number(button.dataset.addFoodId);
        const card = button.closest(".food-card");
        const food = card && card.foodItem;
        if (!food || !Number.isSafeInteger(foodId)) {
            return;
        }

        const quantity = Number(card.querySelector(".food-quantity-select").value);
        const currentQuantity = foodCart.has(foodId) ? foodCart.get(foodId).quantity : 0;
        if (currentQuantity + quantity > 20) {
            setOrderNotice("Each menu item is limited to 20 servings per order.", true);
            return;
        }

        foodCart.set(foodId, {
            food: food,
            quantity: currentQuantity + quantity
        });
        setOrderNotice(`${food.name} added to your order.`, false);
        renderFoodCart();
    }

    foodMenuContainer.addEventListener("click", addItemToOrder);

    if (cartItemsContainer) {
        cartItemsContainer.addEventListener("click", function (event) {
            const button = event.target.closest("[data-cart-action]");
            if (!button) {
                return;
            }

            const foodId = Number(button.dataset.foodId);
            const entry = foodCart.get(foodId);
            if (!entry) {
                return;
            }

            if (button.dataset.cartAction === "remove" || entry.quantity === 1 &&
                button.dataset.cartAction === "decrease") {
                foodCart.delete(foodId);
            } else if (button.dataset.cartAction === "decrease") {
                entry.quantity -= 1;
            } else if (button.dataset.cartAction === "increase" && entry.quantity < 20) {
                entry.quantity += 1;
            }

            setOrderNotice("", false);
            renderFoodCart();
        });
    }

    if (serviceTypeSelect && roomNumberInput && roomNumberGroup &&
        tableNumberInput && tableNumberGroup) {
        function updateServiceDetails() {
            const needsRoomNumber = serviceTypeSelect.value === "room-service";
            const needsTableNumber = serviceTypeSelect.value === "dine-in";
            roomNumberGroup.hidden = !needsRoomNumber;
            roomNumberInput.required = needsRoomNumber;
            tableNumberGroup.hidden = !needsTableNumber;
            tableNumberInput.required = needsTableNumber;
            if (!needsRoomNumber) {
                roomNumberInput.value = "";
            }
            if (!needsTableNumber) {
                tableNumberInput.value = "";
            }
        }

        serviceTypeSelect.addEventListener("change", updateServiceDetails);
        updateServiceDetails();
    }

    if (foodOrderForm && foodOrderNotice) {
        foodOrderForm.addEventListener("submit", async function (event) {
            event.preventDefault();
            if (foodCart.size === 0) {
                setOrderNotice("Add at least one food to your order.", true);
                return;
            }

            const formData = new FormData(foodOrderForm);
            const payload = {
                customerName: formData.get("customerName").trim(),
                phone: formData.get("phone").trim(),
                roomNumber: formData.get("roomNumber").trim(),
                tableNumber: formData.get("tableNumber")
                    ? Number(formData.get("tableNumber"))
                    : null,
                serviceType: formData.get("serviceType"),
                specialInstructions: formData.get("specialInstructions").trim(),
                items: Array.from(foodCart.entries()).map(function (entry) {
                    return {
                        foodId: entry[0],
                        quantity: entry[1].quantity
                    };
                })
            };

            submitFoodOrder.disabled = true;
            setOrderNotice("Submitting your order…", false);

            try {
                const response = await fetch("/api/orders", {
                    method: "POST",
                    credentials: "same-origin",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(payload)
                });
                const result = await readApiResponse(response);
                if (!response.ok) {
                    throw new Error(result.error || "Your order could not be submitted.");
                }

                foodCart.clear();
                foodOrderForm.reset();
                if (serviceTypeSelect && roomNumberInput && roomNumberGroup &&
                    tableNumberInput && tableNumberGroup) {
                    roomNumberGroup.hidden = true;
                    roomNumberInput.required = false;
                    tableNumberGroup.hidden = true;
                    tableNumberInput.required = false;
                }
                renderFoodCart();
                setOrderNotice(
                    `Order ${result.orderNumber} received. Total: ${formatEtb(result.totalPrice)}. The hotel will confirm shortly.`,
                    false
                );
            } catch (error) {
                console.error("Unable to submit food order:", error);
                setOrderNotice(error.message || "Unable to submit your order. Please try again.", true);
            } finally {
                submitFoodOrder.disabled = foodCart.size === 0;
            }
        });
    }

    const orderStatusForm = document.getElementById("orderStatusForm");
    const orderStatusResult = document.getElementById("orderStatusResult");
    if (orderStatusForm && orderStatusResult) {
        orderStatusForm.addEventListener("submit", async function (event) {
            event.preventDefault();
            const values = new FormData(orderStatusForm);
            orderStatusResult.classList.remove("is-error", "is-success");
            orderStatusResult.textContent = "Checking restaurant order…";
            try {
                const response = await fetch("/api/orders/status", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        orderNumber: values.get("orderNumber").trim(),
                        phone: values.get("phone").trim()
                    })
                });
                const result = await readApiResponse(response);
                if (!response.ok) {
                    throw new Error(result.error || "Unable to check restaurant order.");
                }
                orderStatusResult.textContent =
                    `${result.orderNumber} · ${result.status} · ${formatEtb(result.totalPrice)}`;
                orderStatusResult.classList.add("is-success");
            } catch (error) {
                console.error("Unable to check restaurant order:", error);
                orderStatusResult.textContent = error.message || "Unable to check restaurant order.";
                orderStatusResult.classList.add("is-error");
            }
        });
    }

    let foodsLoaded = false;
    let drinksLoaded = false;
    let foodItems = [];
    let drinkItems = [];
    let menuCategories = [];
    const menuErrors = [];

    function renderCombinedMenu() {
        if (!foodsLoaded || !drinksLoaded) return;
        const items = foodItems.concat(drinkItems);
        const categories = menuCategories.length
            ? menuCategories
            : Array.from(new Set(items.map(item => item.category)));
        renderMenuCards(items, categories);
        if (menuErrors.length) {
            const errorMessage = document.createElement("p");
            errorMessage.className = "menu-status is-error";
            errorMessage.textContent = menuErrors.join(" ");
            foodMenuContainer.prepend(errorMessage);
        }
    }

    function validateMenuItems(items, label) {
        if (!Array.isArray(items)) throw new Error(`${label} menu response was invalid.`);
        items.forEach(function (item) {
            if (!Number.isSafeInteger(item.id) || typeof item.name !== "string" ||
                typeof item.price !== "number" || !Number.isFinite(item.price) ||
                Math.round(item.price * 100) <= 0 || typeof item.category !== "string" ||
                typeof item.image !== "string" ||
                typeof item.description !== "string") {
                throw new Error(`${label} menu contains an invalid item.`);
            }
        });
        return items;
    }

    fetch("/api/food")
        .then(function (response) {
            if (!response.ok) throw new Error(`Food menu request failed (${response.status}).`);
            if (demoPricingNotice && response.headers.get("X-Menu-Pricing-Mode") === "demo") {
                demoPricingNotice.hidden = false;
            }
            return readApiResponse(response);
        })
        .then(function (items) {
            foodItems = validateMenuItems(items, "Food");
        })
        .catch(function (error) {
            console.error("Unable to load restaurant menu:", error);
            menuErrors.push("Some food items could not be loaded.");
        })
        .finally(function () {
            foodsLoaded = true;
            renderCombinedMenu();
        });

    fetch("/api/drinks")
        .then(function (response) {
            if (!response.ok) throw new Error(`Drinks menu request failed (${response.status}).`);
            if (demoPricingNotice && response.headers.get("X-Menu-Pricing-Mode") === "demo") {
                demoPricingNotice.hidden = false;
            }
            return readApiResponse(response);
        })
        .then(function (items) {
            drinkItems = validateMenuItems(items, "Drinks");
        })
        .catch(function (error) {
            console.error("Unable to load drinks menu:", error);
            menuErrors.push("Some drink items could not be loaded.");
        })
        .finally(function () {
            drinksLoaded = true;
            renderCombinedMenu();
        });

    fetch("/api/menu/categories")
        .then(function (response) {
            if (!response.ok) throw new Error(`Menu category request failed (${response.status}).`);
            if (demoPricingNotice && response.headers.get("X-Menu-Pricing-Mode") === "demo") {
                demoPricingNotice.hidden = false;
            }
            return readApiResponse(response);
        })
        .then(function (categories) {
            if (!Array.isArray(categories) || categories.some(category => typeof category !== "string")) {
                throw new Error("Menu categories response was invalid.");
            }
            menuCategories = categories;
        })
        .catch(function (error) {
            console.error("Unable to load restaurant menu categories:", error);
            menuErrors.push("Menu category filters could not be loaded.");
        })
        .finally(function () {
            renderCombinedMenu();
        });

    renderFoodCart();
}

// =============================================
// 5. GALLERY PHOTO VIEWER
// =============================================

const galleryViewer = document.getElementById("galleryViewer");
const galleryViewerImage = document.getElementById("galleryViewerImage");
const galleryViewerClose = document.getElementById("galleryViewerClose");

if (galleryViewer && galleryViewerImage && galleryViewerClose) {
    const galleryImages = document.querySelectorAll(".gallery-grid img");

    galleryImages.forEach(function (image) {
        image.tabIndex = 0;
        image.setAttribute("role", "button");
        image.setAttribute("aria-label", `View larger image: ${image.alt}`);

        function openViewer() {
            galleryViewerImage.src = image.currentSrc || image.src;
            galleryViewerImage.alt = image.alt;
            galleryViewer.showModal();
            galleryViewerClose.focus();
        }

        image.addEventListener("click", openViewer);
        image.addEventListener("keydown", function (event) {
            if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                openViewer();
            }
        });
    });

    galleryViewerClose.addEventListener("click", function () {
        galleryViewer.close();
    });

    galleryViewer.addEventListener("click", function (event) {
        if (event.target === galleryViewer) {
            galleryViewer.close();
        }
    });

    galleryViewer.addEventListener("close", function () {
        galleryViewerImage.removeAttribute("src");
    });
}


// =============================================
// 5. DISPLAY CURRENT YEAR IN FOOTER
// =============================================

const currentYear = document.getElementById("currentYear");

if (currentYear) {

    currentYear.textContent = new Date().getFullYear();

}


// =============================================
// 6. BOOKING FORM
// =============================================

const bookingForm = document.getElementById("bookingForm");

if (bookingForm) {

    const arrivalInput = document.getElementById("arrival");

    const departureInput = document.getElementById("departure");

    const notice = document.getElementById("notice");
    const staySummary = document.getElementById("staySummary");
    const bookingAvailability = document.getElementById("bookingAvailability");
    const submitBookingButton = document.getElementById("submitBooking");
    const roomSelect = document.getElementById("room");
    const roomCountSelect = document.getElementById("roomCount");
    const floorSelect = document.getElementById("floor");
    let availabilityRequest;

    document.querySelectorAll(".floor-card a[data-floor]").forEach(function (link) {
        link.addEventListener("click", function () {
            if (floorSelect) {
                floorSelect.value = link.dataset.floor;
            }
        });
    });

    document.querySelectorAll(".room-link[data-room]").forEach(function (link) {
        link.addEventListener("click", function () {
            if (roomSelect) {
                roomSelect.value = link.dataset.room;
                roomSelect.dispatchEvent(new Event("change", { bubbles: true }));
            }
        });
    });


    // =========================================
    // 4. SET TODAY'S DATE
    // =========================================

    const hotelDateParts = new Intl.DateTimeFormat("en-GB", {
        timeZone: "Africa/Addis_Ababa",
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
    }).formatToParts(new Date());
    const hotelDate = Object.fromEntries(hotelDateParts.map(function (part) {
        return [part.type, part.value];
    }));
    const todayDate = `${hotelDate.year}-${hotelDate.month}-${hotelDate.day}`;


    // Prevent customers from selecting past dates
    arrivalInput.min = todayDate;

    departureInput.min = todayDate;

    function getNextDate(dateValue) {
        const [dateYear, dateMonth, dateDay] = dateValue.split("-").map(Number);
        const nextDate = new Date(Date.UTC(dateYear, dateMonth - 1, dateDay + 1));
        return nextDate.toISOString().slice(0, 10);
    }

    function updateStaySummary() {
        if (!staySummary) {
            return 0;
        }

        if (!arrivalInput.value || !departureInput.value) {
            staySummary.textContent = isAfaanOromo()
                ? "Yeroo turtii keessanii ilaaluuf guyyaa seensaa fi ba'umsaa filadhaa."
                : "Choose check-in and check-out dates to see your stay length.";
            return 0;
        }

        const arrival = new Date(`${arrivalInput.value}T00:00:00Z`);
        const departure = new Date(`${departureInput.value}T00:00:00Z`);
        const nights = Math.round((departure - arrival) / 86400000);

        if (nights <= 0) {
            staySummary.textContent = isAfaanOromo()
                ? "Guyyaan ba'umsaa guyyaa seensaa booda yoo xiqqaate guyyaa tokko ta'uu qaba."
                : "Check-out must be at least one day after check-in.";
            return 0;
        }

        const nightlyRate = bookingRates.get(roomSelect.value);
        const roomCount = Number(roomCountSelect.value) || 0;
        const total = Number.isSafeInteger(nightlyRate) && roomCount
            ? nightlyRate * nights * roomCount
            : null;
        const demoLabel = demoRoomTypes.has(roomSelect.value) ? " · DEMO ONLY" : "";
        if (isAfaanOromo()) {
            staySummary.textContent = total === null
                ? `Turtii keessan: halkan ${nights}. Tilmaama ilaaluuf baay'ina kutaalee ykn sireewwanii filadhaa.`
                : `${roomSelect.value} · ${floorSelect.value || "Dabaala kamiyyuu"} · ${roomCount} · halkan ${nights} · Waliigala tilmaamaa: ${new Intl.NumberFormat("en").format(total)} ETB${demoLabel}`;
        } else {
            staySummary.textContent = total === null
                ? `Your stay: ${nights} ${nights === 1 ? "night" : "nights"}. Select rooms or beds to see the estimate.`
                : `${roomSelect.value} · ${floorSelect.value || "Any floor"} · ${roomCount} ${roomSelect.value === "Shared Bed Space" ? (roomCount === 1 ? "bed" : "beds") : (roomCount === 1 ? "room" : "rooms")} · ${nights} ${nights === 1 ? "night" : "nights"} · Estimated total: ${new Intl.NumberFormat("en").format(total)} ETB${demoLabel}`;
        }
        return nights;
    }

    async function checkBookingAvailability() {
        if (availabilityRequest) {
            availabilityRequest.abort();
        }
        availabilityRequest = new AbortController();

        const selectedRoom = roomSelect.value;
        const requestedRoomCount = Number(roomCountSelect.value) || 1;
        const selectedLabel = Array.from(roomAvailabilityLabels).find(function (label) {
            return label.dataset.roomAvailability === selectedRoom;
        });
        roomAvailabilityLabels.forEach(function (label) {
            label.textContent = "Choose dates in the booking form to check availability.";
        });

        if (!selectedRoom || !arrivalInput.value || !departureInput.value ||
            departureInput.value <= arrivalInput.value) {
            if (bookingAvailability) {
                bookingAvailability.textContent = isAfaanOromo()
                    ? "Argama ilaaluuf kutaa fi guyyaa sirrii filadhaa."
                    : "Choose a room and valid dates to check availability.";
            }
            return;
        }

        if (bookingAvailability) {
            bookingAvailability.textContent = isAfaanOromo()
                ? "Argama kutaa sakatta'aa jira…"
                : "Checking room availability…";
        }
        if (selectedLabel) {
            selectedLabel.textContent = isAfaanOromo()
                ? "Guyyaa keessaniif argama sakatta'aa jira…"
                : "Checking availability for your dates…";
        }

        const query = new URLSearchParams({
            roomType: selectedRoom,
            checkIn: arrivalInput.value,
            checkOut: departureInput.value,
            roomCount: String(requestedRoomCount),
            floor: floorSelect.value
        });
        const nights = Math.round(
            (new Date(`${departureInput.value}T00:00:00Z`) -
                new Date(`${arrivalInput.value}T00:00:00Z`)) / 86400000
        );

        try {
            const response = await fetch(`/api/booking-availability?${query}`, {
                signal: availabilityRequest.signal
            });
            const result = await readApiResponse(response);
            if (!response.ok) {
                throw new Error(result.error || "Unable to check room availability.");
            }

            if (result.isDemoData === true) {
                showDemoDataNotice();
            }
            const demoLabel = result.isDemoData === true ? " · DEMO ONLY" : "";
            if (selectedLabel) {
                selectedLabel.textContent = result.available
                    ? isAfaanOromo()
                        ? `Guyyaa keessaniif argama ${result.availableRooms} jira${demoLabel}`
                        : `${result.availableRooms} available for your dates${demoLabel}`
                    : isAfaanOromo()
                        ? `Guyyaa kanaaf kutaan hin jiru${demoLabel}`
                        : `No availability for these dates${demoLabel}`;
            }
            if (bookingAvailability) {
                if (isAfaanOromo()) {
                    bookingAvailability.textContent = result.available
                        ? `Argama: ${result.availableRooms} · Filatame: ${requestedRoomCount} · Waliigala tilmaamaa: ${new Intl.NumberFormat("en").format(result.nightlyRate * nights * requestedRoomCount)} ETB${demoLabel}`
                        : `Guyyaa kanaaf ${result.availableRooms} qofatu jira. Baay'ina hir'isaa yookaan guyyaa biraa filadhaa.${demoLabel}`;
                } else {
                    bookingAvailability.textContent = result.available
                        ? `${result.availableRooms} available · ${requestedRoomCount} selected · ${new Intl.NumberFormat("en").format(result.nightlyRate * nights * requestedRoomCount)} ETB estimated total${demoLabel}`
                        : `Only ${result.availableRooms} available for those dates. Reduce the number requested or select different dates.${demoLabel}`;
                }
            }
        } catch (error) {
            if (error.name === "AbortError") {
                return;
            }
            console.error("Unable to check room availability:", error);
            if (bookingAvailability) {
                bookingAvailability.textContent = error.message || "Room availability could not be checked.";
            }
            if (selectedLabel) {
                selectedLabel.textContent = "Availability could not be checked.";
            }
        }
    }

    // =========================================
    // 5. CHECK-IN AND CHECK-OUT VALIDATION
    // =========================================

    arrivalInput.addEventListener("change", function () {

        departureInput.min = arrivalInput.value ? getNextDate(arrivalInput.value) : todayDate;

        if (
            departureInput.value &&
            departureInput.value < departureInput.min
        ) {

            departureInput.value = "";

        }

        updateStaySummary();
        checkBookingAvailability();
    });

    departureInput.addEventListener("change", function () {
        updateStaySummary();
        checkBookingAvailability();
    });
    roomSelect.addEventListener("change", function () {
        updateStaySummary();
        checkBookingAvailability();
    });
    [arrivalInput, departureInput, roomSelect, roomCountSelect, floorSelect].forEach(function (input) {
        input.addEventListener("change", function () {
            if (notice) {
                notice.classList.remove("show", "is-error");
                notice.textContent = "";
            }
        });
    });
    roomCountSelect.addEventListener("change", function () {
        updateStaySummary();
        checkBookingAvailability();
    });
    floorSelect.addEventListener("change", function () {
        updateStaySummary();
        checkBookingAvailability();
    });
    updateStaySummary();
    checkBookingAvailability();


    // =========================================
    // 6. BOOKING FORM SUBMISSION
    // =========================================

    bookingForm.dataset.bookingApi = "true";
    let bookingIdempotencyKey = "";
    function createBookingIdempotencyKey() {
        if (window.crypto && typeof window.crypto.randomUUID === "function") {
            return window.crypto.randomUUID();
        }
        return `agh-${Date.now()}-${Math.random().toString(16).slice(2, 14)}`;
    }
    bookingForm.addEventListener("input", function () {
        bookingIdempotencyKey = "";
    });
    bookingForm.addEventListener("change", function () {
        bookingIdempotencyKey = "";
    });
    bookingForm.addEventListener("submit", async function (event) {
        event.preventDefault();

        if (!bookingForm.reportValidity()) {
            return;
        }

        if (!bookingIdempotencyKey) {
            bookingIdempotencyKey = createBookingIdempotencyKey();
        }
        const formData = new FormData(bookingForm);
        const payload = {
            customerName: formData.get("fullname").trim(),
            phone: formData.get("phone").trim(),
            email: formData.get("email").trim(),
            roomType: formData.get("room"),
            floor: formData.get("floor"),
            guests: Number(formData.get("guests")),
            roomCount: Number(formData.get("roomCount")),
            checkIn: formData.get("arrival"),
            checkOut: formData.get("departure"),
            paymentMethod: formData.get("payment"),
            specialRequests: formData.get("requests").trim(),
            idempotencyKey: bookingIdempotencyKey
        };

        submitBookingButton.disabled = true;
        submitBookingButton.textContent = "Checking availability…";
        notice.classList.remove("is-error");
        notice.classList.add("show");
        notice.textContent = "Checking availability and saving your booking…";

        try {
            const response = await fetch("/api/bookings", {
                method: "POST",
                credentials: "same-origin",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload)
            });
            const result = await readApiResponse(response);
            if (!response.ok) {
                throw new Error(result.error || "Your booking could not be completed.");
            }

            bookingIdempotencyKey = "";

            const totalPrice = new Intl.NumberFormat("en").format(result.totalPrice);
            if (result.isDemoData === true) {
                showDemoDataNotice();
            }
            const demoNotice = result.isDemoData === true
                ? " DEMO DATA ONLY - This is not a real hotel booking."
                : "";
            notice.textContent = isAfaanOromo()
                ? `Gaaffiin kireeffannaa fudhatame. Lakkoofsa ${result.bookingReference} · Mirkaneessa hoteelaa eegaa · ${result.roomType} · ${result.nights} · Waliigala ${totalPrice} ETB. Kaffaltiin eeggataa dha; kaffaltiin interneetii irratti hin raawwatamne.${demoNotice}`
                : `Booking request received. Reference ${result.bookingReference} · Status: pending hotel confirmation · ${result.roomType} · ` +
                    `${result.floor || "Any floor"} · ${result.roomCount} ` +
                    `${result.roomType === "Shared Bed Space" ? (result.roomCount === 1 ? "bed" : "beds") : (result.roomCount === 1 ? "room" : "rooms")} · ` +
                    `${result.nights} ${result.nights === 1 ? "night" : "nights"} · Total ${totalPrice} ETB. Payment is pending; no online payment was taken.${demoNotice}`;
            bookingForm.reset();
            departureInput.min = todayDate;
            updateStaySummary();
            await checkBookingAvailability();
        } catch (error) {
            console.error("Unable to submit room booking:", error);
            notice.classList.add("is-error");
            notice.textContent = error.message || "Unable to submit your booking. Please try again.";
        } finally {
            submitBookingButton.disabled = false;
            submitBookingButton.textContent = "Request Room Booking";
        }
    });

    function refreshAvailabilityWhenVisible() {
        if (!document.hidden && roomSelect.value && arrivalInput.value && departureInput.value) {
            checkBookingAvailability();
        }
    }

    window.setInterval(refreshAvailabilityWhenVisible, 60000);
    document.addEventListener("visibilitychange", refreshAvailabilityWhenVisible);

    const whatsappBookingButton = document.getElementById("whatsappBookingButton");
    if (whatsappBookingButton) {
        whatsappBookingButton.addEventListener("click", function () {
            if (!bookingForm.reportValidity()) return;

            const nights = updateStaySummary();
            if (nights < 1) {
                departureInput.reportValidity();
                return;
            }

            const guestCount = Number(document.getElementById("guests").value);
            const roomCount = Number(roomCountSelect.value);
            const nightlyRate = bookingRates.get(roomSelect.value);
            const estimatedTotal = Number.isSafeInteger(nightlyRate)
                ? `\nEstimated accommodation total: ${new Intl.NumberFormat("en").format(nightlyRate * nights * roomCount)} ETB`
                : "";
            const oromo = isAfaanOromo();
            const message = [
                oromo
                    ? "Aderavanta Grand Hotel, waa'ee turtii kana gaafachuu nan barbaada:"
                    : "Hello Aderavanta Grand Hotel, I would like to ask about this stay:",
                `${oromo ? "Maqaa" : "Name"}: ${document.getElementById("fullname").value.trim()}`,
                `${oromo ? "Bilbila" : "Phone"}: ${document.getElementById("phone").value.trim()}`,
                `${oromo ? "Kutaa" : "Room"}: ${roomSelect.value}`,
                `${oromo ? "Dabaala filatame" : "Preferred floor"}: ${floorSelect.value || (oromo ? "Filannoo hin jiru" : "No preference")}`,
                `${oromo ? "Keessummoota" : "Guests"}: ${guestCount}`,
                `${oromo ? "Baay'ina sireewwanii/kutaalee" : roomSelect.value === "Shared Bed Space" ? "Beds" : "Rooms"}: ${roomCount}`,
                `${oromo ? "Guyyaa seensaa" : "Check-in"}: ${arrivalInput.value}`,
                `${oromo ? "Guyyaa ba'umsaa" : "Check-out"}: ${departureInput.value}`,
                `${oromo ? "Halkan" : "Nights"}: ${nights}`,
                `${oromo ? "Mala kaffaltii filatame" : "Payment preference"}: ${document.getElementById("payment").value}`,
                `${oromo ? "Gaaffii addaa" : "Special requests"}: ${document.getElementById("requests").value.trim() || (oromo ? "Hin jiru" : "None")}`,
                estimatedTotal,
                "",
                oromo
                    ? "Maaloo argamaa fi gatii dhumaa mirkaneessaa. Gaaffiin kun kireeffannaa mirkanaa'e akka hin taane nan hubadha."
                    : "Please confirm availability and the final price. I understand this inquiry is not a confirmed reservation."
            ].filter(Boolean).join("\n");
            const whatsappUrl = `https://wa.me/251954278081?text=${encodeURIComponent(message)}`;
            window.open(whatsappUrl, "_blank", "noopener,noreferrer");
        });
    }

}

const bookingStatusForm = document.getElementById("bookingStatusForm");
if (bookingStatusForm) {
    const statusResult = document.getElementById("bookingStatusResult");
    bookingStatusForm.addEventListener("submit", async function (event) {
        event.preventDefault();
        const values = new FormData(bookingStatusForm);
        statusResult.textContent = "Checking reservation…";
        statusResult.classList.remove("is-error", "is-success");
        try {
            const response = await fetch("/api/bookings/status", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    bookingReference: values.get("bookingReference").trim(),
                    phone: values.get("phone").trim()
                })
            });
            const result = await readApiResponse(response);
            if (!response.ok) throw new Error(result.error || "Unable to check booking status.");
            const bookingSummary = isAfaanOromo()
                ? `${result.bookingReference} · ${result.status} · ${result.roomType} · ${result.checkIn} hanga ${result.checkOut} · Halkan ${result.nights} · ${new Intl.NumberFormat("en").format(result.totalPrice)} ETB · Kaffaltii: ${result.paymentStatus}.`
                : `${result.bookingReference} · ${result.status} · ${result.roomType} · ` +
                    `${result.checkIn} to ${result.checkOut} · ${result.nights} nights · ` +
                    `${new Intl.NumberFormat("en").format(result.totalPrice)} ETB · ` +
                    `Payment: ${result.paymentStatus}.`;
            statusResult.replaceChildren();
            const summary = document.createElement("span");
            summary.textContent = bookingSummary;
            statusResult.appendChild(summary);
            const hotelDateParts = new Intl.DateTimeFormat("en-GB", {
                timeZone: "Africa/Addis_Ababa",
                year: "numeric",
                month: "2-digit",
                day: "2-digit"
            }).formatToParts(new Date());
            const hotelDate = Object.fromEntries(hotelDateParts.map(part => [part.type, part.value]));
            const today = `${hotelDate.year}-${hotelDate.month}-${hotelDate.day}`;
            if (result.cancellationStatus === "pending") {
                const pending = document.createElement("span");
                pending.textContent = isAfaanOromo()
                    ? "Gaaffiin haqamuu eeggataa jira; kutaan hanga hojjettoonni mirkaneessan qabameera."
                    : "A cancellation request is awaiting hotel review; the room remains reserved until staff decide.";
                statusResult.appendChild(pending);
            } else if (["pending", "confirmed"].includes(result.status) && result.checkIn >= today) {
                const cancelButton = document.createElement("button");
                cancelButton.type = "button";
                cancelButton.className = "btn btn-outline";
                cancelButton.textContent = isAfaanOromo()
                    ? "Gaaffii haqamuu ergaa"
                    : "Request cancellation";
                cancelButton.addEventListener("click", async () => {
                    cancelButton.disabled = true;
                    try {
                        const cancellationResponse = await fetch("/api/bookings/cancellation-requests", {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({
                                bookingReference: values.get("bookingReference").trim(),
                                phone: values.get("phone").trim()
                            })
                        });
                        const cancellation = await readApiResponse(cancellationResponse);
                        if (!cancellationResponse.ok) {
                            throw new Error(cancellation.error || "Your cancellation request could not be submitted.");
                        }
                        cancelButton.remove();
                        const pending = document.createElement("span");
                        pending.textContent = isAfaanOromo()
                            ? "Gaaffiin haqamuu fudhatame. Kutaan hanga hojjettoonni mirkaneessan qabameera."
                            : "Cancellation request received. Your room remains reserved until hotel staff approve it.";
                        statusResult.appendChild(pending);
                    } catch (error) {
                        console.error("Unable to request booking cancellation:", error);
                        cancelButton.disabled = false;
                        statusResult.appendChild(document.createTextNode(
                            ` ${error.message || "Unable to submit your cancellation request."}`
                        ));
                    }
                });
                statusResult.appendChild(cancelButton);
            }
            statusResult.classList.add("is-success");
        } catch (error) {
            console.error("Unable to check booking status:", error);
            statusResult.textContent = error.message || "Unable to check booking status.";
            statusResult.classList.add("is-error");
        }
    });
}

// =============================================
// 7. GUEST REVIEWS
// =============================================

const reviewList = document.getElementById("reviewList");
const reviewSummary = document.getElementById("reviewsSummary");

async function loadGuestReviews() {
    if (!reviewList || !reviewSummary) return;
    try {
        const response = await fetch("/api/reviews", { cache: "no-store" });
        const result = await readApiResponse(response);
        if (!response.ok) throw new Error(result.error || "Unable to load guest reviews.");
        if (!Number.isSafeInteger(result.reviewCount) || !Array.isArray(result.reviews)) {
            throw new Error("Guest review response was invalid.");
        }

        reviewSummary.textContent = result.reviewCount
            ? `${result.averageRating.toFixed(1)} / 5 · ${result.reviewCount} ${result.reviewCount === 1 ? "published review" : "published reviews"}`
            : "No published guest reviews yet.";
        reviewList.replaceChildren();
        if (!result.reviews.length) {
            const empty = document.createElement("p");
            empty.className = "review-empty";
            empty.textContent = "Be one of the first guests to share your experience.";
            reviewList.appendChild(empty);
            return;
        }

        result.reviews.slice(0, 3).forEach(function (review) {
            const card = document.createElement("article");
            card.className = "review-card";
            const name = document.createElement("h3");
            name.textContent = review.guestName;
            const stars = document.createElement("p");
            stars.className = "review-stars";
            stars.setAttribute("aria-label", `${review.rating} out of 5 stars`);
            stars.textContent = `${"★".repeat(review.rating)}${"☆".repeat(5 - review.rating)}`;
            const text = document.createElement("p");
            text.textContent = review.reviewText;
            const date = document.createElement("time");
            date.className = "review-date";
            date.dateTime = review.createdAt;
            date.textContent = new Date(`${review.createdAt.replace(" ", "T")}Z`).toLocaleDateString();
            card.append(name, stars, text, date);
            if (review.verifiedStay) {
                const verified = document.createElement("p");
                verified.className = "review-verified";
                verified.textContent = "Verified stay";
                card.appendChild(verified);
            }
            if (review.adminResponse) {
                const response = document.createElement("p");
                response.className = "review-response";
                response.textContent = `Hotel response: ${review.adminResponse}`;
                card.appendChild(response);
            }
            reviewList.appendChild(card);
        });
        observeRevealTargets(reviewList);
    } catch (error) {
        console.error("Unable to load guest reviews:", error);
        reviewSummary.textContent = error.message || "Guest reviews could not be loaded.";
        reviewList.replaceChildren();
    }
}
loadGuestReviews();

// =============================================
// 8. ENGLISH AND AFAAN OROMO
// =============================================

const languageToggle = document.getElementById("languageToggle");
const originalSiteText = new WeakMap();
const afaanOromoTranslations = [
    ['#navlinks a[href="#home"]', "Fuula Jalqabaa"],
    ['#navlinks a[href="#about"]', "Waa'ee Keenya"],
    ['#navlinks a[href="#floors"]', "Dabaalee Hoteelichaa"],
    ['#navlinks a[href="#rooms"]', "Kutaa fi Bakka Ciisichaa"],
    ['#navlinks a[href="#booking"]', "Kutaa Kireeffadhu"],
    ['#navlinks a[href="#pool"]', "Boolii"],
    ['#navlinks a[href="#dining"]', "Nyaataa fi Dhugaatii"],
    ['#navlinks a[href="#restaurant-order"]', "Ajaja Nyaataa"],
    ['#navlinks a[href="#services"]', "Tajaajiloota"],
    ['#navlinks a[href="#gallery"]', "Suuraalee"],
    ['#navlinks a[href="/reviews"]', "Yaada Keessummootaa"],
    ['#navlinks a[href="#contact"]', "Nu Quunnamaa"],
    ['#navlinks a[href="#location"]', "Bakka Keenya"],
    ['#navlinks a[href="/account"]', "Herrega Koo"],
    ['#navlinks .language-toggle', "English"],
    ['.hero-subtitle', "Bakka Qananiin Keessummeessummaa Olaanaa Itti Argamu"],
    ['.hero h1', "Mana Keessanitti Dhaga'aa, Yeroo Hundaa Gammadaa"],
    ['.hero-description', "Daldalaaf yoo imaltan, maatii keessan wajjin boqottan, yookaan Adaamaa daawwattan, turtii keessan yaadatamaa akka ta'uuf isin gargaarra."],
    ['.hero-buttons .btn-primary', "Turtii Keessan Kireeffadhaa"],
    ['.hero-buttons .btn-outline', "Kutaa Keenya Ilaalaa"],
    ['#heroCredDesk', "Adaamaa, Itoophiyaa · Simannaa Sa'aatii 24"],
    ['#heroCredHours', "Seensa 14:00 · Ba'umsa 12:00"],
    ['#heroCredLive', "Argama Kutaa fi Nyaata Kallattii"],
    ['#about .section-label', "WAA'EE HOTEELLA KEENYAA"],
    ['#about h2', "Aderavanta Grand Hotel Baga Nagaan Dhuftan"],
    ['#floors .section-heading .section-label', "GAMOO HOTEELICHAA"],
    ['#floors .section-heading h2', "Dabaalee Hoteelichaa Daawwadhaa"],
    ['#rooms .section-heading .section-label', "BAKKA TURTII"],
    ['#rooms .section-heading h2', "Kutaa Isiniif Ta'u Filadhaa"],
    ['#rooms .section-heading p:not(.section-label)', "Kutaa namoota dhuunfaa, hiriyoota, maatii fi gareewwaniif mijatu filadhaa. Guyyoota keessan filachuun argama kutaa fi gatii waliigalaa ilaalaa."],
    ['#booking .booking-info .section-label', "TURTII KEESSAN KIREESSADHAA"],
    ['#booking .booking-info h2', "Kutaa Keessan Har'a Kireeffadhaa"],
    ['#booking .booking-info > p:not(.section-label)', "Guyyoota turtii fi gosa kutaa filadhaa. Argamni kutaa fi waliigalli kaffaltii yeroo gaafata kireeffannaa ergitan mirkanaa'a."],
    ['#booking .booking-contact h3', "Gargaarsa Barbaadduu?"],
    ['#bookingForm h3', "Odeeffannoo Kireeffannaa"],
    ['label[for="roomSearch"]', "Kutaalee barbaadaa"],
    ['.whatsapp-booking-btn + .form-note', "WhatsApp gaaffii kireeffannaa qofa bana. Kutaa hin qabsiisu; mirkaneessa hoteelaa eegaa."],
    ['#notice + .form-note', "Gaaffiin kireeffannaa keessanii argama kutaa irratti hundaa'uun mirkanaa'ee kuufama. Unka kana erguun battalumatti kaffaltii hin muru; Herrega Keessummaa keessatti Chapa tiin kaffaluu ykn nagahee ilaaluu ni dandeessu."],
    ['label[for="fullname"]', "Maqaa Guutuu *"],
    ['label[for="phone"]', "Lakkoofsa Bilbilaa *"],
    ['label[for="email"]', "Teessoo Imeelii *"],
    ['label[for="room"]', "Gosa Kutaa *"],
    ['label[for="floor"]', "Dabaala Filatame"],
    ['label[for="guests"]', "Baay'ina Keessummootaa *"],
    ['label[for="payment"]', "Mala Kaffaltii Filatame *"],
    ['label[for="roomCount"]', "Baay'ina Kutaalee ykn Sireewwanii *"],
    ['label[for="arrival"]', "Guyyaa Seensaa *"],
    ['label[for="departure"]', "Guyyaa Ba'umsaa *"],
    ['label[for="requests"]', "Gaaffii Addaa"],
    ['#submitBooking', "Gaaffii Kireeffannaa Ergaa"],
    ['#whatsappBookingButton', "Waa'ee turtii kana WhatsApp irratti gaafadhaa"],
    ['#bookingStatusTitle', "Haala Kireeffannaa Keessanii Ilaalaa"],
    ['#bookingStatusTitle + p', "Lakkoofsa kireeffannaa fi lakkoofsa bilbilaa galchaa."],
    ['#bookingStatusTitle + p + p', "Haqsuuf, gaaffii keessan guyyaa seensaa dura hojjettootaaf ergaa. Hojjettoonni hanga mirkaneessanitti kutaan qabameera; deebiin kaffaltii hoteelaan adda baafamee ilaalama."],
    ['label[for="statusBookingReference"]', "Lakkoofsa kireeffannaa"],
    ['label[for="statusBookingPhone"]', "Lakkoofsa bilbilaa"],
    ['#pool .pool-content h2', "Boolii"],
    ['#dining .dining-content h2', "Nyaataa fi Dhugaatii"],
    ['#menuDemoPricingNotice', "Gatii agarsiisaa misoomaa: gatiin ETB asitti tarreeffaman fakkeenya yeroo gabaabaati; gatii hoteelaa idilee miti."],
    ['#foodMenuSearchLabel', "Menyuu keessaa barbaadaa"],
    ['#restaurantOrderTitle', "Ajaja Nyaataa Keessan"],
    ['#orderCartTitle', "Cuunfaa Ajajaa"],
    ['#foodOrderForm h4', "Odeeffannoo Ajaja Nyaataa"],
    ['label[for="foodCustomerName"]', "Maqaa guutuu *"],
    ['label[for="foodCustomerPhone"]', "Lakkoofsa bilbilaa *"],
    ['label[for="foodServiceType"]', "Gosa tajaajilaa *"],
    ['label[for="foodTableNumber"]', "Lakkoofsa minjaalaa *"],
    ['label[for="foodRoomNumber"]', "Lakkoofsa kutaa keessanii *"],
    ['label[for="foodSpecialInstructions"]', "Qajeelfama addaa (filannoo)"],
    ['#submitFoodOrder', "Ajaja Nyaataa Ergaa"],
    ['#orderStatusTitle', "Ajaja Nyaataa Keessan Hordofaa"],
    ['label[for="statusOrderReference"]', "Lakkoofsa ajajaa"],
    ['label[for="statusOrderPhone"]', "Lakkoofsa bilbilaa"],
    ['#orderStatusForm button[type="submit"]', "Ajaja Ilaalaa"],
    ['#services', "Tajaajiloota Keenya"],
    ['#sigSpaceReceptionTag', "Tajaajila Sa'aatii 24"],
    ['#sigSpaceReceptionTitle', "Simannaa fi Gargaarsa Keessummootaa"],
    ['#sigSpaceReceptionDesc', "Qindoomina simannaa sa'aatii 24, seensa sa'aatii 14:00 irraa eegalee fi deeggarsa turtii dhuunfaa."],
    ['#sigSpaceConfTag', "Daldalaa fi Walgahii"],
    ['#sigSpaceConfTitle', "Kutaalee Walgahii fi Koonfaransii"],
    ['#sigSpaceConfDesc', "Bakka qulqulluu walgahii hojii, marii dhuunfaa fi sagantaalee gammachuu Adaamaa keessatti qophaa'an."],
    ['#sigSpaceLoungeTag', "Boqonnaa Tasgabbaa'aa"],
    ['#sigSpaceLoungeTitle', "Laawunjii Hoteelaa fi Bakka Boqonnaa"],
    ['#sigSpaceLoungeDesc', "Iddoowwan boqonnaa keessummootaa, bakka taa'umsaa fi boqonnaa boolii tasgabbaa'aa."],
    ['#reviewsTitle', "Yaada fi Madaallii Keessummootaa"],
    ['#reviews .section-heading > p:not(.section-label)', "Muuxannoo dhugaa keessummootaa dubbisaa; turtii keessan Aderavanta keessatti taasiftan waliin qoodaa."],
    ['#reviews .reviews-actions a:first-child', "Yaada hunda dubbisaa"],
    ['#reviews .reviews-actions a:last-child', "Yaada keessan qoodaa"],
    ['#gallery .section-heading h2', "Suuraalee Hoteelichaa Ilaalaa"],
    ['#contact h2', "Isin Simachuuf As Jirra"],
    ['#contact .contact-content > p:not(.section-label)', "Tajaajila keessummaa, kireeffannaa fi gaaffii turtii keessanii irratti gareen keenya isin gargaaruuf qophaa'a."],
    ['#contact .contact-card:nth-child(1) h3', "Bilbila"],
    ['#contact .contact-card:nth-child(2) h3', "Imeelii"],
    ['#contact .contact-card:nth-child(3) h3', "Telegram"],
    ['#contact .contact-card:nth-child(4) h3', "WhatsApp"],
    ['#contact .contact-card:nth-child(4) a', "Garee keenya waliin haasa'aa"],
    ['#contact .contact-card:nth-child(5) h3', "GitHub"],
    ['#contact .contact-card:nth-child(6) h3', "Bakka"],
    ['#contact .contact-card:nth-child(6) p', "Adaamaa, Itoophiyaa"],
    ['#location .section-heading h2', "Bakka Keenya"],
    ['#location .section-heading p:not(.section-label)', "Aderavanta Grand Hotel Adaamaa, Itoophiyaa keessatti argama."],
    ['#location .map-link a', "Google Maps Banadhaa"]
];

function setSiteLanguage(language) {
    const useOromo = language === "om";
    afaanOromoTranslations.forEach(function ([selector, oromoText]) {
        document.querySelectorAll(selector).forEach(function (element) {
            if (!originalSiteText.has(element)) {
                originalSiteText.set(element, element.textContent);
            }
            element.textContent = useOromo ? oromoText : originalSiteText.get(element);
        });
    });

    const optionTranslations = [
        ['#room option[value=""]', "Gosa kutaa filadhaa"],
        ['#floor option[value=""]', "Filannoo hin jiru"],
        ['#guests option[value=""]', "Baay'ina keessummootaa filadhaa"],
        ['#payment option[value=""]', "Mala kaffaltii filadhaa"],
        ['#roomCount option[value=""]', "Baay'ina kutaalee ykn sireewwanii filadhaa"],
        ['#bookingStatusForm button[type="submit"]', "Kireeffannaa Ilaalaa"],
        ['#floor option[value="First Floor"]', "Dabaala Tokkoffaa"],
        ['#floor option[value="Second Floor"]', "Dabaala Lammaffaa"],
        ['#floor option[value="Third Floor"]', "Dabaala Sadaffaa"],
        ['#floor option[value="Fourth Floor"]', "Dabaala Afraffaa"]
    ];
    optionTranslations.forEach(function ([selector, oromoText]) {
        document.querySelectorAll(selector).forEach(function (element) {
            if (!originalSiteText.has(element)) {
                originalSiteText.set(element, element.textContent);
            }
            element.textContent = useOromo ? oromoText : originalSiteText.get(element);
        });
    });

    const placeholders = [
        [document.getElementById("fullname"), "Maqaa keessan guutuu galchaa."],
        [document.getElementById("phone"), "09XXXXXXXX"],
        [document.getElementById("email"), "example@gmail.com"],
        [document.getElementById("requests"), "Gaaffii dabalataa asitti barreessaa…"],
        [document.getElementById("roomSearch"), "“Maatii” ykn “Deluxe” yaalaa"],
        [document.getElementById("foodMenuSearch"), "Nyaataa fi dhugaatii barbaadaa"]
    ];
    placeholders.forEach(function ([element, oromoText]) {
        if (!element) return;
        if (!element.dataset.englishPlaceholder) {
            element.dataset.englishPlaceholder = element.placeholder;
        }
        element.placeholder = useOromo ? oromoText : element.dataset.englishPlaceholder;
    });

    document.documentElement.lang = useOromo ? "om" : "en";
    const navLink = document.getElementById("customerNavLink");
    if (navLink && navLink.dataset.customerFirstName) {
        navLink.textContent = `${navLink.textContent} (${navLink.dataset.customerFirstName})`;
    }
    languageToggle.textContent = useOromo ? "English" : "Afaan Oromo";
    languageToggle.setAttribute(
        "aria-label",
        useOromo ? "Switch language to English" : "Switch language to Afaan Oromo"
    );
    languageToggle.dataset.language = useOromo ? "om" : "en";
    const arrivalInput = document.getElementById("arrival");
    if (arrivalInput) {
        arrivalInput.dispatchEvent(new Event("change", { bubbles: true }));
    }
}

if (languageToggle) {
    languageToggle.addEventListener("click", function () {
        setSiteLanguage(languageToggle.dataset.language === "om" ? "en" : "om");
    });
    setSiteLanguage("en");
}

fetch("/api/customer/session", { credentials: "same-origin" })
    .then(readApiResponse)
    .then(function (result) {
        if (!result || !result.authenticated || !result.customer) return;
        const customer = result.customer;
        const navLink = document.getElementById("customerNavLink");
        if (navLink) {
            navLink.dataset.customerFirstName = customer.fullName.split(" ")[0];
            setSiteLanguage(document.documentElement.lang);
        }
        const prefillPairs = [
            ["fullname", customer.fullName],
            ["phone", customer.phone],
            ["email", customer.email],
            ["foodCustomerName", customer.fullName],
            ["foodCustomerPhone", customer.phone]
        ];
        prefillPairs.forEach(function ([id, value]) {
            const input = document.getElementById(id);
            if (input && !input.value && value) {
                input.value = value;
            }
        });
    })
    .catch(function () {});

// =============================================
// 9. PHASE 9 FLOATING CART, ROOM QUICK VIEW & TOASTS
// =============================================

(function initPhase9PublicExperience() {
    const publicToastStack = document.getElementById("publicToastStack");
    function showPublicToast(message, type = "info") {
        if (!publicToastStack || !message) return;
        const toast = document.createElement("div");
        toast.className = `agh-toast is-${type}`;
        const span = document.createElement("span");
        span.textContent = message;
        const closeBtn = document.createElement("button");
        closeBtn.type = "button";
        closeBtn.className = "agh-toast-close";
        closeBtn.setAttribute("aria-label", "Dismiss notification");
        closeBtn.textContent = "×";
        closeBtn.addEventListener("click", () => toast.remove());
        toast.append(span, closeBtn);
        publicToastStack.appendChild(toast);
        window.setTimeout(() => {
            if (toast.isConnected) toast.remove();
        }, 4200);
    }

    const floatingBar = document.getElementById("floatingCartBar");
    const floatingCount = document.getElementById("floatingCartCount");
    const floatingTotal = document.getElementById("floatingCartTotal");
    const floatingLabel = document.getElementById("floatingCartLabel");
    const floatingJump = document.getElementById("floatingCartJump");
    const cartCountEl = document.getElementById("cartCount");
    const orderTotalEl = document.getElementById("orderTotal");
    const orderSectionEl = document.getElementById("restaurant-order");

    function syncFloatingCart() {
        if (!floatingBar || !cartCountEl || !orderTotalEl) return;
        const count = Number(cartCountEl.textContent) || 0;
        if (floatingCount) floatingCount.textContent = String(count);
        if (floatingTotal) floatingTotal.textContent = orderTotalEl.textContent || "0 ETB";
        const oromo = typeof isAfaanOromo === "function" && isAfaanOromo();
        if (floatingLabel) floatingLabel.textContent = oromo ? "Ajaja Nyaataa Keessan" : "Your Restaurant Order";
        if (floatingJump) floatingJump.textContent = oromo ? "Ajaja Ilaali" : "Review Order";
        if (count > 0) {
            floatingBar.hidden = false;
            floatingBar.classList.add("is-visible");
        } else {
            floatingBar.classList.remove("is-visible");
            floatingBar.hidden = true;
        }
    }

    if (cartCountEl && orderTotalEl && typeof MutationObserver === "function") {
        const observer = new MutationObserver(syncFloatingCart);
        observer.observe(cartCountEl, { childList: true, characterData: true, subtree: true });
        observer.observe(orderTotalEl, { childList: true, characterData: true, subtree: true });
    }
    const langToggleBtn = document.getElementById("languageToggle");
    if (langToggleBtn) {
        langToggleBtn.addEventListener("click", () => window.setTimeout(syncFloatingCart, 20));
    }
    if (floatingJump && orderSectionEl) {
        floatingJump.addEventListener("click", () => {
            window.setTimeout(syncFloatingCart, 100);
        });
    }
    syncFloatingCart();

    const foodMenuEl = document.getElementById("foodMenu");
    if (foodMenuEl) {
        foodMenuEl.addEventListener("click", event => {
            const btn = event.target.closest(".add-to-order");
            if (!btn) return;
            const oromo = typeof isAfaanOromo === "function" && isAfaanOromo();
            showPublicToast(
                oromo ? "Nyaanni gara ajaja keessaniitti dabalameera." : "Added item to your restaurant order.",
                "success"
            );
        });
    }

    const quickModal = document.getElementById("roomQuickViewModal");
    const quickTitle = document.getElementById("roomQuickViewTitle");
    const quickImg = document.getElementById("roomQuickViewImg");
    const quickTag = document.getElementById("roomQuickViewTag");
    const quickDesc = document.getElementById("roomQuickViewDesc");
    const quickAmenities = document.getElementById("roomQuickViewAmenities");
    const quickRate = document.getElementById("roomQuickViewRate");
    const quickAvail = document.getElementById("roomQuickViewAvailability");
    const quickBookBtn = document.getElementById("roomQuickViewBookBtn");
    const quickClose = document.getElementById("roomQuickViewClose");
    const quickDismiss = document.getElementById("roomQuickViewDismiss");

    document.addEventListener("click", event => {
        const trigger = event.target.closest("[data-room-quick-view]");
        if (!trigger || !quickModal) return;
        const card = trigger.closest(".room-card");
        if (!card) return;
        const roomName = trigger.getAttribute("data-room-quick-view") || "";
        const img = card.querySelector("img");
        const tag = card.querySelector(".room-tag");
        const desc = card.querySelector(".room-info > p:not(.room-rate):not(.room-availability)");
        const rate = card.querySelector(".room-rate");
        const avail = card.querySelector(".room-availability");

        if (quickTitle) quickTitle.textContent = card.querySelector("h3")?.textContent || roomName;
        if (quickImg && img) {
            quickImg.src = img.currentSrc || img.src;
            quickImg.alt = img.alt || roomName;
        }
        if (quickTag) quickTag.textContent = tag?.textContent || "";
        if (quickDesc) quickDesc.textContent = desc?.textContent || "";
        if (quickAmenities) {
            quickAmenities.replaceChildren();
            card.querySelectorAll(".room-amenities li").forEach(li => {
                const clone = document.createElement("li");
                clone.textContent = li.textContent;
                quickAmenities.appendChild(clone);
            });
        }
        if (quickRate) quickRate.textContent = rate?.textContent || "";
        if (quickAvail) quickAvail.textContent = avail?.textContent || "";
        if (quickBookBtn) quickBookBtn.setAttribute("data-room", roomName);

        if (typeof quickModal.showModal === "function") {
            quickModal.showModal();
        } else {
            quickModal.setAttribute("open", "");
        }
    });

    function closeQuickView() {
        if (!quickModal) return;
        if (typeof quickModal.close === "function" && quickModal.open) {
            quickModal.close();
        } else {
            quickModal.removeAttribute("open");
        }
    }

    if (quickClose) quickClose.addEventListener("click", closeQuickView);
    if (quickDismiss) quickDismiss.addEventListener("click", closeQuickView);
    if (quickModal) {
        quickModal.addEventListener("click", event => {
            if (event.target === quickModal) closeQuickView();
        });
    }
    if (quickBookBtn) {
        quickBookBtn.addEventListener("click", () => {
            const roomName = quickBookBtn.getAttribute("data-room");
            const roomSelect = document.getElementById("room");
            if (roomSelect && roomName) {
                roomSelect.value = roomName;
                roomSelect.dispatchEvent(new Event("change", { bubbles: true }));
            }
            closeQuickView();
        });
    }
})();


// =============================================
// END OF ADERAVANTA GRAND HOTEL JAVASCRIPT
// =============================================