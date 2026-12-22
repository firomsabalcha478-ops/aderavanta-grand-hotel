const customerAuthSection = document.getElementById('customerAuthSection');
const customerDashboard = document.getElementById('customerDashboard');
const customerLoginForm = document.getElementById('customerLoginForm');
const customerRegisterForm = document.getElementById('customerRegisterForm');
const customerLoginMessage = document.getElementById('customerLoginMessage');
const customerRegisterMessage = document.getElementById('customerRegisterMessage');
const customerDashboardMessage = document.getElementById('customerDashboardMessage');
const customerSessionInfo = document.getElementById('customerSessionInfo');
const accountLanguageToggle = document.getElementById('accountLanguageToggle');

let currentCustomer = null;
let siteLanguage = 'en';

const oromoLabels = {
    accountHomeLink: '← Aderavanta Grand Hotel',
    accountLabel: 'MANA KEESSUMMAA',
    accountHeading: 'Herrega Keessummaa',
    accountSubtitle: 'Kireeffannaa kutaa, seenaa turtii fi ajaja nyaataa keessan to\'achuuf seenaa ykn galmaa\'aa.',
    loginHeading: 'Seensa Keessummaa',
    loginHelp: 'Kireeffannaa keessan, gaaffii haqamuu fi ajaja nyaataa ilaalaa.',
    loginEmailLabel: 'Teessoo imeelii',
    loginPasswordLabel: 'Jecha iccitii',
    loginSubmitBtn: 'Seenaa',
    registerHeading: 'Herrega Haaraa Banaa',
    registerHelp: 'Kireeffannaa fi ajaja nyaataa keessan kuusuuf yeroo tokko galmaa\'aa.',
    registerNameLabel: 'Maqaa guutuu',
    registerEmailLabel: 'Teessoo imeelii',
    registerPhoneLabel: 'Lakkoofsa bilbilaa',
    registerPasswordLabel: 'Jecha iccitii (arfiilee 8+)',
    registerSubmitBtn: 'Herrega uumaa',
    quickBookLink: 'Kutaa kireeffadhaa',
    quickOrderLink: 'Nyaata ajajaa',
    refreshCustomerPortal: 'Haaromsuu',
    customerLogout: 'Ba\'aa',
    sumTotalLabel: 'Kireeffannaa waliigalaa',
    sumActiveLabel: 'Kan hojii irra jiran / dhufan',
    sumHistoryLabel: 'Seenaa kireeffannaa',
    sumOrdersLabel: 'Ajaja nyaataa',
    sumNotifLabel: 'Beeksisa hin dubbifamne',
    tabBookingsBtn: 'Kireeffannaa fi seenaa koo',
    tabOrdersBtn: 'Ajaja nyaataa koo',
    tabNotificationsLabel: 'Beeksisa',
    tabReviewsBtn: 'Yaada fi madaallii',
    tabProfileBtn: 'Eenyummaa fi jecha iccitii',
    activeBookingsHeading: 'Kireeffannaa ammaa fi dhufan',
    pastBookingsHeading: 'Seenaa kireeffannaa',
    ordersHeading: 'Ajaja nyaataa koo',
    notificationsHeading: 'Beeksisa koo',
    optNotifAll: 'Hunda',
    optNotifUnread: 'Kan hin dubbifamne',
    optNotifRead: 'Kan dubbifame',
    optNotifCatAll: 'Gosoota hunda',
    optNotifCatBooking: 'Kireeffannaa',
    optNotifCatPayment: 'Kaffaltii',
    optNotifCatOrder: 'Ajaja nyaataa',
    optNotifCatReview: 'Madaalliiwwan',
    customerNotifMarkAll: 'Hunda dubbifameera jedhaa',
    customerFeedbackHeading: 'Yaada koo fi deebii hoteelaa',
    customerSubmitReviewLink: 'Yaada barreessaa ykn ilaalaa',
    profileHeading: 'Odeeffannoo dhuunfaa',
    profileNameLabel: 'Maqaa guutuu',
    profilePhoneLabel: 'Lakkoofsa bilbilaa',
    profileEmailLabel: 'Teessoo imeelii',
    profileSaveBtn: 'Odeeffannoo olkaa\'aa',
    passwordHeading: 'Jecha iccitii jijjiiraa',
    currentPasswordLabel: 'Jecha iccitii ammaa',
    newPasswordLabel: 'Jecha iccitii haaraa (arfiilee 8+)',
    passwordSaveBtn: 'Jecha iccitii haaromsaa',
    loungeBookTitle: 'Kutaa Biraa Kireeffadhaa',
    loungeBookDesc: 'Argama kutaa ammaa ilaalaa turtii itti aanu gaafadhaa.',
    loungeDiningTitle: 'Nyaataa fi Dhugaatii Hoteelaa',
    loungeDiningDesc: 'Nyaata Aadaa fi dhugaatii mana keessatti ykn kutaa keessanitti ajajaa.',
    loungeReviewTitle: 'Yaada Turtii Qoodaa',
    loungeReviewDesc: 'Turtii xumurame madaalaa deebii hoteelaa ilaalaa.'
};
const englishLabels = {};
Object.keys(oromoLabels).forEach(id => {
    const node = document.getElementById(id);
    if (node) englishLabels[id] = node.textContent;
});

function setPortalLanguage(lang) {
    siteLanguage = lang === 'om' ? 'om' : 'en';
    const useOromo = siteLanguage === 'om';
    Object.keys(oromoLabels).forEach(id => {
        const node = document.getElementById(id);
        if (node) node.textContent = useOromo ? oromoLabels[id] : englishLabels[id];
    });
    document.documentElement.lang = siteLanguage;
    accountLanguageToggle.textContent = useOromo ? 'English' : 'Afaan Oromo';
    accountLanguageToggle.setAttribute('aria-label', useOromo ? 'Switch language to English' : 'Switch language to Afaan Oromo');
    if (currentCustomer) {
        customerSessionInfo.textContent = useOromo
            ? `Maqaa ${currentCustomer.fullName} (${currentCustomer.email}) tiin seentaniittu.`
            : `Signed in as ${currentCustomer.fullName} (${currentCustomer.email}).`;
    }
}

accountLanguageToggle.addEventListener('click', () => {
    setPortalLanguage(siteLanguage === 'om' ? 'en' : 'om');
    if (currentCustomer) {
        loadCustomerPortal();
    }
});

async function request(url, options) {
    const response = await fetch(url, {
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        ...options
    });
    const text = await response.text();
    let result;
    try {
        result = text ? JSON.parse(text) : {};
    } catch (error) {
        throw new Error('The server returned an invalid response. Check that the hotel server is running.');
    }
    if (!response.ok) {
        throw new Error(result.error || `Request failed (${response.status}).`);
    }
    return result;
}

function showCustomerToast(message, isError) {
    const stack = document.getElementById('customerToastStack');
    if (!stack || !message) return;
    const toast = document.createElement('div');
    toast.className = `agh-toast ${isError ? 'is-error' : 'is-success'}`;
    const span = document.createElement('span');
    span.textContent = message;
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'agh-toast-close';
    closeBtn.setAttribute('aria-label', 'Dismiss notification');
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', () => toast.remove());
    toast.append(span, closeBtn);
    stack.appendChild(toast);
    while (stack.children.length > 4) {
        stack.firstElementChild.remove();
    }
    window.setTimeout(() => {
        if (toast.isConnected) toast.remove();
    }, 4200);
}

function showMessage(target, message, isError) {
    target.textContent = message;
    target.classList.toggle('is-error', Boolean(isError));
    target.classList.toggle('is-success', Boolean(message) && !isError);
    if (message && target.id && (isError || target.id === 'customerDashboardMessage')) {
        showCustomerToast(message, isError);
    }
}

[['toggleLoginPassword', 'loginPassword'], ['toggleRegisterPassword', 'registerPassword']].forEach(([btnId, inputId]) => {
    const btn = document.getElementById(btnId);
    const input = document.getElementById(inputId);
    if (!btn || !input) return;
    btn.addEventListener('click', () => {
        const nextVisible = input.type === 'password';
        input.type = nextVisible ? 'text' : 'password';
        btn.textContent = nextVisible ? 'Hide' : 'Show';
        btn.setAttribute('aria-pressed', String(nextVisible));
        btn.setAttribute('aria-label', nextVisible ? 'Hide password' : 'Show password');
    });
});

function makeElement(tag, className, value) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value !== undefined) node.textContent = value;
    return node;
}

function formatEtb(value) {
    return `${new Intl.NumberFormat('en').format(value)} ETB`;
}

function formatRestaurantEtb(value) {
    return `${new Intl.NumberFormat('en', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    }).format(Number(value))} ETB`;
}

function hotelToday() {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Africa/Addis_Ababa',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(new Date()).map(part => [part.type, part.value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
}

function showEmpty(container, message) {
    container.replaceChildren(makeElement('p', 'admin-empty', message));
}

function renderBookingCard(booking, allowCancel) {
    const card = makeElement('article', 'admin-card');
    card.appendChild(makeElement('h3', '', `${booking.bookingReference} · ${booking.roomType}`));
    card.appendChild(makeElement('p', '', `${booking.checkIn} to ${booking.checkOut} · ${booking.nights} night(s) · ${booking.roomCount} room(s)/bed(s) · ${booking.guests} guest(s)`));
    card.appendChild(makeElement('p', '', `Floor: ${booking.floor} · Assigned room(s): ${booking.assignedRooms.length ? booking.assignedRooms.join(', ') : 'Assigned at check-in'}`));
    card.appendChild(makeElement('p', '', `Total: ${formatEtb(booking.totalPrice)} · Payment: ${booking.paymentMethod} (${booking.paymentStatus})`));
    if (booking.specialRequests) {
        card.appendChild(makeElement('p', '', `Requests: ${booking.specialRequests}`));
    }

    const statusLine = makeElement('p', '');
    const badge = makeElement('span', `admin-status-badge is-${booking.status === 'confirmed' || booking.status === 'checked_in' ? 'clean' : booking.status === 'pending' ? 'inspecting' : 'maintenance'}`, booking.status.replace('_', ' ').toUpperCase());
    statusLine.append('Status: ', badge);
    card.appendChild(statusLine);

    if (booking.cancellationStatus === 'pending') {
        card.appendChild(makeElement('p', '', 'Cancellation request pending staff review.'));
    } else if (booking.cancellationStatus) {
        card.appendChild(makeElement('p', '', `Cancellation request: ${booking.cancellationStatus}`));
    }

    const invoiceBox = makeElement('div', 'admin-invoice-box');
    invoiceBox.hidden = true;
    const invoiceActions = makeElement('div', 'admin-card-actions');
    const invoiceBtn = makeElement('button', 'btn btn-outline', siteLanguage === 'om' ? 'Nagahee ilaalaa' : 'View invoice');
    invoiceBtn.type = 'button';
    invoiceBtn.addEventListener('click', async () => {
        if (!invoiceBox.hidden) {
            invoiceBox.hidden = true;
            return;
        }
        invoiceBtn.disabled = true;
        try {
            const [invoice, intents] = await Promise.all([
                request(`/api/customer/bookings/${encodeURIComponent(booking.bookingReference)}/invoice`),
                request(`/api/customer/bookings/${encodeURIComponent(booking.bookingReference)}/payment-intents`)
            ]);
            invoiceBox.replaceChildren();
            invoiceBox.appendChild(makeElement('p', '', `Charges: ${formatEtb(invoice.totalPrice)} (${invoice.nights} night(s) × ${invoice.roomCount} × ${formatEtb(invoice.nightlyRate)})`));
            invoiceBox.appendChild(makeElement('p', '', `Paid: ${formatEtb(invoice.totalPaid)} · Refunded: ${formatEtb(invoice.totalRefunded)} · Balance due: ${formatEtb(invoice.balanceDue)}`));
            if (invoice.payments.length) {
                invoice.payments.forEach(entry => {
                    invoiceBox.appendChild(makeElement('p', '', `${entry.paidAt} · ${entry.receiptNumber} · ${entry.paymentType.toUpperCase()} · ${formatEtb(entry.amount)} · ${entry.method}`));
                });
            } else {
                invoiceBox.appendChild(makeElement('p', '', 'No payment transactions recorded yet.'));
            }
            if (intents.length) {
                invoiceBox.appendChild(makeElement('p', '', siteLanguage === 'om' ? 'Yaalii kaffaltii Chapa:' : 'Online Chapa payment attempts:'));
                intents.forEach(intent => {
                    const row = makeElement('p', '', `${intent.createdAt} · ${intent.txRef} · ${formatEtb(intent.amount)} · ${intent.status.toUpperCase()} `);
                    if (intent.status === 'pending') {
                        const verifyBtn = makeElement('button', 'btn btn-outline', siteLanguage === 'om' ? 'Mirkaneessaa' : 'Verify status');
                        verifyBtn.type = 'button';
                        verifyBtn.addEventListener('click', async () => {
                            verifyBtn.disabled = true;
                            try {
                                const verified = await request('/api/customer/payments/chapa/verify', {
                                    method: 'POST',
                                    body: JSON.stringify({ txRef: intent.txRef })
                                });
                                showMessage(
                                    customerDashboardMessage,
                                    verified.status === 'paid'
                                        ? `Payment ${verified.txRef} verified (${verified.receiptNumber || 'paid'}).`
                                        : `Payment ${verified.txRef} status: ${verified.status}.`,
                                    verified.status === 'failed' || verified.status === 'cancelled' || verified.status === 'expired'
                                );
                                await loadCustomerBookings();
                            } catch (error) {
                                showMessage(customerDashboardMessage, error.message, true);
                                verifyBtn.disabled = false;
                            }
                        });
                        row.appendChild(verifyBtn);
                    }
                    invoiceBox.appendChild(row);
                });
            }
            invoiceBox.hidden = false;
        } catch (error) {
            showMessage(customerDashboardMessage, error.message, true);
        } finally {
            invoiceBtn.disabled = false;
        }
    });
    invoiceActions.appendChild(invoiceBtn);

    if (allowCancel && ['pending', 'confirmed', 'checked_in'].includes(booking.status) &&
        booking.paymentStatus !== 'paid') {
        const payOnlineBtn = makeElement('button', 'btn btn-primary', siteLanguage === 'om' ? 'Chapa tiin kaffalaa' : 'Pay online (Chapa)');
        payOnlineBtn.type = 'button';
        payOnlineBtn.addEventListener('click', async () => {
            payOnlineBtn.disabled = true;
            try {
                const session = await request('/api/customer/payments/chapa/init', {
                    method: 'POST',
                    body: JSON.stringify({ bookingReference: booking.bookingReference })
                });
                if (!session.checkoutUrl || !session.checkoutUrl.startsWith('https://')) {
                    throw new Error('Invalid Chapa checkout URL returned.');
                }
                window.location.assign(session.checkoutUrl);
            } catch (error) {
                showMessage(customerDashboardMessage, error.message, true);
                payOnlineBtn.disabled = false;
            }
        });
        invoiceActions.appendChild(payOnlineBtn);
    }

    card.append(invoiceActions, invoiceBox);

    if (allowCancel && ['pending', 'confirmed'].includes(booking.status) &&
        booking.checkIn >= hotelToday() && booking.cancellationStatus !== 'pending') {
        const actions = makeElement('div', 'admin-inline-form');
        const reasonInput = document.createElement('input');
        reasonInput.type = 'text';
        reasonInput.maxLength = 500;
        reasonInput.placeholder = siteLanguage === 'om' ? 'Sababa haqamuu (filannoo)' : 'Reason for cancellation (optional)';
        const cancelBtn = makeElement('button', 'btn btn-outline', siteLanguage === 'om' ? 'Gaaffii haqamuu ergaa' : 'Request cancellation');
        cancelBtn.type = 'button';
        cancelBtn.addEventListener('click', async () => {
            cancelBtn.disabled = true;
            try {
                await request(`/api/customer/bookings/${encodeURIComponent(booking.bookingReference)}/cancel`, {
                    method: 'POST',
                    body: JSON.stringify({ reason: reasonInput.value.trim() })
                });
                showMessage(customerDashboardMessage, `Cancellation request submitted for ${booking.bookingReference}.`, false);
                await loadCustomerBookings();
            } catch (error) {
                showMessage(customerDashboardMessage, error.message, true);
                cancelBtn.disabled = false;
            }
        });
        actions.append(reasonInput, cancelBtn);
        card.appendChild(actions);
    }

    return card;
}

async function loadCustomerBookings() {
    const bookings = await request('/api/customer/bookings');
    const activeStatuses = new Set(['pending', 'confirmed', 'checked_in']);
    const active = bookings.filter(booking => activeStatuses.has(booking.status));
    const past = bookings.filter(booking => !activeStatuses.has(booking.status));

    document.getElementById('summaryTotalBookings').textContent = String(bookings.length);
    document.getElementById('summaryActiveBookings').textContent = String(active.length);
    document.getElementById('summaryPastBookings').textContent = String(past.length);

    const activeList = document.getElementById('activeBookingList');
    if (!active.length) {
        showEmpty(activeList, siteLanguage === 'om' ? 'Kireeffannaan ammaa hin jiru.' : 'You have no active or upcoming reservations.');
    } else {
        activeList.replaceChildren(...active.map(booking => renderBookingCard(booking, true)));
    }

    const pastList = document.getElementById('pastBookingList');
    if (!past.length) {
        showEmpty(pastList, siteLanguage === 'om' ? 'Seenaan kireeffannaa hin jiru.' : 'No past or cancelled bookings yet.');
    } else {
        pastList.replaceChildren(...past.map(booking => renderBookingCard(booking, false)));
    }
}

async function loadCustomerOrders() {
    const orders = await request('/api/customer/orders');
    document.getElementById('summaryCustomerOrders').textContent = String(orders.length);
    const list = document.getElementById('customerOrderList');
    if (!orders.length) {
        showEmpty(list, siteLanguage === 'om' ? 'Ajajni nyaataa hin jiru.' : 'No restaurant orders placed from your account yet.');
        return;
    }
    list.replaceChildren();
    orders.forEach(order => {
        const card = makeElement('article', 'admin-card');
        card.appendChild(makeElement('h3', '', `${order.orderNumber} · ${formatRestaurantEtb(order.totalPrice)}`));
        const locationDetail = order.roomNumber
            ? `Room ${order.roomNumber}`
            : order.tableNumber
                ? `Table ${order.tableNumber}`
                : 'Takeaway';
        card.appendChild(makeElement('p', '', `${order.serviceType} · ${locationDetail} · ${order.createdAt}`));
        const itemsText = order.items.map(item => `${item.quantity} × ${item.name} (${formatRestaurantEtb(item.unitPrice)})`).join(' · ');
        card.appendChild(makeElement('p', '', itemsText));
        if (typeof order.specialInstructions === 'string' && order.specialInstructions.trim()) {
            card.appendChild(makeElement(
                'p',
                'restaurant-order-instructions',
                `Special instructions: ${order.specialInstructions}`
            ));
        }
        const statusLine = makeElement('p', '');
        const badge = makeElement('span', `admin-status-badge is-${['ready', 'served', 'completed'].includes(order.status) ? 'clean' : order.status === 'cancelled' ? 'dirty' : 'inspecting'}`, order.status.toUpperCase());
        statusLine.append('Kitchen status: ', badge);
        card.appendChild(statusLine);
        list.appendChild(card);
    });
}

function populateProfileForm() {
    if (!currentCustomer) return;
    document.getElementById('profileFullName').value = currentCustomer.fullName;
    document.getElementById('profilePhone').value = currentCustomer.phone;
    document.getElementById('profileEmail').value = currentCustomer.email;
}

async function verifyReturnedChapaPayment() {
    const params = new URLSearchParams(window.location.search);
    const txRef = params.get('chapa_tx_ref');
    if (!txRef) return '';
    try {
        const result = await request('/api/customer/payments/chapa/verify', {
            method: 'POST',
            body: JSON.stringify({ txRef })
        });
        window.history.replaceState({}, '', '/account');
        if (result.status === 'paid') {
            return {
                text: `Payment confirmed for ${result.bookingReference} (${result.receiptNumber || result.txRef}).`,
                isError: false
            };
        }
        return {
            text: `Online payment ${result.txRef} is ${result.status}.`,
            isError: ['failed', 'cancelled', 'expired'].includes(result.status)
        };
    } catch (error) {
        window.history.replaceState({}, '', '/account');
        return { text: error.message, isError: true };
    }
}

function updateCustomerNotificationBadge(unreadCount) {
    const count = Number(unreadCount || 0);
    const sumEl = document.getElementById('summaryCustomerNotifications');
    if (sumEl) sumEl.textContent = String(count);
    const tabBadge = document.getElementById('customerNotifTabBadge');
    if (tabBadge) {
        tabBadge.textContent = String(count);
        tabBadge.hidden = count <= 0;
    }
}

async function loadCustomerNotifications() {
    const status = document.getElementById('customerNotifStatus')?.value || '';
    const category = document.getElementById('customerNotifCategory')?.value || '';
    const qs = new URLSearchParams();
    if (status) qs.set('status', status);
    if (category) qs.set('category', category);
    const result = await request(`/api/customer/notifications${qs.toString() ? `?${qs.toString()}` : ''}`);
    updateCustomerNotificationBadge(result.unreadCount);
    const list = document.getElementById('customerNotificationList');
    if (!list) return;
    if (!Array.isArray(result.notifications) || !result.notifications.length) {
        showEmpty(list, siteLanguage === 'om' ? 'Beeksisni hin jiru.' : 'No notifications match your selection.');
        return;
    }
    list.replaceChildren();
    result.notifications.forEach(notif => {
        const card = makeElement('article', `admin-card${notif.isRead ? '' : ' is-unread'}`);
        card.appendChild(makeElement('h3', '', `${notif.title} · ${notif.category.toUpperCase()}`));
        card.appendChild(makeElement('p', '', notif.message));
        const meta = `${notif.createdAt}${notif.referenceId ? ` · Ref: ${notif.referenceId}` : ''}${notif.isRead ? ` · Read${notif.readAt ? ` (${notif.readAt})` : ''}` : ' · Unread'}`;
        card.appendChild(makeElement('p', '', meta));
        if (!notif.isRead) {
            const btn = makeElement('button', 'btn btn-outline', siteLanguage === 'om' ? 'Dubbifameera jedhaa' : 'Mark as read');
            btn.type = 'button';
            btn.addEventListener('click', async () => {
                btn.disabled = true;
                try {
                    const updated = await request(`/api/customer/notifications/${notif.id}/read`, {
                        method: 'PATCH',
                        body: '{}'
                    });
                    updateCustomerNotificationBadge(updated.unreadCount);
                    await loadCustomerNotifications();
                } catch (error) {
                    showMessage(customerDashboardMessage, error.message, true);
                    btn.disabled = false;
                }
            });
            card.appendChild(makeElement('div', 'admin-card-actions')).appendChild(btn);
        }
        list.appendChild(card);
    });
}

async function loadCustomerFeedback() {
    const [reviews, eligible] = await Promise.all([
        request('/api/customer/reviews'),
        request('/api/customer/reviews/eligible-bookings')
    ]);
    const noteEl = document.getElementById('customerReviewEligibleNote');
    if (noteEl) {
        if (siteLanguage === 'om') {
            noteEl.textContent = eligible.length
                ? `Turtiiwwan xumuraman ${eligible.length} yaada barreessuuf qophaa'an qabdu.`
                : 'Turtiiwwan xumuraman hundi madaalamaniiru ykn ba\'umsa eegaa jiru.';
        } else {
            noteEl.textContent = eligible.length
                ? `You have ${eligible.length} completed stay(s) ready to review on the Reviews page.`
                : 'All completed stays linked to your account have been reviewed, or await checkout.';
        }
    }
    const list = document.getElementById('customerFeedbackList');
    if (!list) return;
    if (!reviews.length) {
        showEmpty(list, siteLanguage === 'om' ? 'Hanga ammaatti yaada hin galchine.' : 'You have not submitted any stay reviews yet.');
        return;
    }
    list.replaceChildren();
    reviews.forEach(review => {
        const card = makeElement('article', 'admin-card');
        card.appendChild(makeElement('h3', '', `${review.rating}/5 · ${siteLanguage === 'om' ? 'Haala' : 'Status'}: ${review.status.toUpperCase()}`));
        card.appendChild(makeElement('p', '', review.reviewText));
        const breakdown = [
            [siteLanguage === 'om' ? 'Qulqullina' : 'Cleanliness', review.cleanlinessRating],
            [siteLanguage === 'om' ? 'Tajaajila' : 'Service', review.serviceRating],
            [siteLanguage === 'om' ? 'Nyaata' : 'Food', review.foodRating]
        ].filter(([, val]) => Number.isInteger(val)).map(([k, v]) => `${k}: ${v}/5`).join(' · ');
        if (breakdown) card.appendChild(makeElement('p', '', breakdown));
        card.appendChild(makeElement('p', '', `${siteLanguage === 'om' ? 'Galmaa\'e' : 'Submitted'}: ${review.createdAt}`));
        if (review.adminResponse) {
            card.appendChild(makeElement('p', 'review-response', `${siteLanguage === 'om' ? 'Deebii hoteelaa' : 'Hotel response'}: ${review.adminResponse}${review.respondedAt ? ` (${review.respondedAt})` : ''}`));
        }
        list.appendChild(card);
    });
}

async function loadCustomerPortal() {
    showMessage(customerDashboardMessage, 'Loading your dashboard…', false);
    try {
        populateProfileForm();
        const verificationFeedback = await verifyReturnedChapaPayment();
        await Promise.all([
            loadCustomerBookings(),
            loadCustomerOrders(),
            loadCustomerNotifications(),
            loadCustomerFeedback()
        ]);
        if (verificationFeedback) {
            showMessage(customerDashboardMessage, verificationFeedback.text, verificationFeedback.isError);
        } else {
            showMessage(customerDashboardMessage, '', false);
        }
    } catch (error) {
        showMessage(customerDashboardMessage, error.message, true);
    }
}

function setCustomerAuthenticated(authenticated, customer) {
    currentCustomer = authenticated && customer ? customer : null;
    customerAuthSection.hidden = authenticated;
    customerDashboard.hidden = !authenticated;
    if (currentCustomer) {
        setPortalLanguage(siteLanguage);
        loadCustomerPortal();
    }
}

customerLoginForm.addEventListener('submit', async event => {
    event.preventDefault();
    const values = new FormData(customerLoginForm);
    showMessage(customerLoginMessage, 'Signing in…', false);
    try {
        const result = await request('/api/customer/login', {
            method: 'POST',
            body: JSON.stringify({
                email: values.get('email').trim(),
                password: values.get('password')
            })
        });
        customerLoginForm.reset();
        showMessage(customerLoginMessage, '', false);
        setCustomerAuthenticated(true, result.customer);
    } catch (error) {
        showMessage(customerLoginMessage, error.message, true);
    }
});

customerRegisterForm.addEventListener('submit', async event => {
    event.preventDefault();
    const values = new FormData(customerRegisterForm);
    showMessage(customerRegisterMessage, 'Creating account…', false);
    try {
        const result = await request('/api/customer/register', {
            method: 'POST',
            body: JSON.stringify({
                fullName: values.get('fullName').trim(),
                email: values.get('email').trim(),
                phone: values.get('phone').trim(),
                password: values.get('password')
            })
        });
        customerRegisterForm.reset();
        showMessage(customerRegisterMessage, '', false);
        setCustomerAuthenticated(true, result.customer);
    } catch (error) {
        showMessage(customerRegisterMessage, error.message, true);
    }
});

document.getElementById('customerProfileForm').addEventListener('submit', async event => {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const message = document.getElementById('profileMessage');
    try {
        const result = await request('/api/customer/profile', {
            method: 'PATCH',
            body: JSON.stringify({
                fullName: values.get('fullName').trim(),
                phone: values.get('phone').trim()
            })
        });
        currentCustomer = result.customer;
        setPortalLanguage(siteLanguage);
        showMessage(message, 'Profile updated.', false);
    } catch (error) {
        showMessage(message, error.message, true);
    }
});

document.getElementById('customerPasswordForm').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const message = document.getElementById('passwordMessage');
    try {
        await request('/api/customer/password', {
            method: 'PATCH',
            body: JSON.stringify({
                currentPassword: values.get('currentPassword'),
                newPassword: values.get('newPassword')
            })
        });
        form.reset();
        showMessage(message, 'Password updated.', false);
    } catch (error) {
        showMessage(message, error.message, true);
    }
});

document.getElementById('customerLogout').addEventListener('click', async () => {
    try {
        await request('/api/customer/logout', { method: 'POST', body: '{}' });
    } catch (error) {
        showMessage(customerDashboardMessage, error.message, true);
    }
    setCustomerAuthenticated(false, null);
});

document.getElementById('refreshCustomerPortal').addEventListener('click', loadCustomerPortal);
document.getElementById('customerNotifStatus')?.addEventListener('change', () => {
    loadCustomerNotifications().catch(error => showMessage(customerDashboardMessage, error.message, true));
});
document.getElementById('customerNotifCategory')?.addEventListener('change', () => {
    loadCustomerNotifications().catch(error => showMessage(customerDashboardMessage, error.message, true));
});
document.getElementById('customerNotifMarkAll')?.addEventListener('click', async () => {
    const category = document.getElementById('customerNotifCategory')?.value || '';
    try {
        const result = await request('/api/customer/notifications/read-all', {
            method: 'POST',
            body: JSON.stringify({ category })
        });
        updateCustomerNotificationBadge(result.unreadCount);
        await loadCustomerNotifications();
        showMessage(customerDashboardMessage, `${result.updatedCount || 0} notification(s) marked read.`, false);
    } catch (error) {
        showMessage(customerDashboardMessage, error.message, true);
    }
});

document.querySelectorAll('[data-customer-tab]').forEach(button => {
    button.addEventListener('click', () => {
        const target = button.dataset.customerTab;
        document.querySelectorAll('[data-customer-tab]').forEach(tab => {
            const active = tab === button;
            tab.classList.toggle('is-active', active);
            tab.setAttribute('aria-selected', String(active));
        });
        document.querySelectorAll('.admin-panel').forEach(panel => {
            panel.hidden = panel.id !== `customerPanel${target[0].toUpperCase()}${target.slice(1)}`;
        });
    });
});

request('/api/customer/session')
    .then(result => setCustomerAuthenticated(result.authenticated, result.customer))
    .catch(error => showMessage(customerLoginMessage, error.message, true));
